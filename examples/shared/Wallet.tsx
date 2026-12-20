'use client';

import { useState } from 'react';
import {
  createPublicClient, createWalletClient, custom, erc20Abi, formatUnits, isAddress, parseUnits, zeroAddress,
  type EIP1193Provider, type Hex,
} from 'viem';
import { anvil } from 'viem/chains';
import {
  encodePublicExit, loadStarkProver, readStarkState, walletOwner, type Note, type Timing,
} from '@mistcash/sdk';
import { starkChamberAbi, starkReserveAbi } from '@mistcash/sdk/abi';

type Config = { chamber?: string; reserve?: string; token?: string };

async function connect({ chamber, reserve, token }: Config) {
  if (!chamber || !reserve || !token || !isAddress(chamber) || !isAddress(reserve) || !isAddress(token))
    throw Error('Configure chamber, defaultReserve and usdc from the local deployment.');
  const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
  if (!provider) throw Error('Install a browser wallet.');
  const transport = custom(provider);
  const client = createPublicClient({ transport });
  const wallet = createWalletClient({ chain: anvil, transport });
  const [account] = await wallet.requestAddresses();
  if (!account) throw Error('Connect a wallet account.');
  if (await client.getChainId() !== anvil.id) throw Error('Switch the wallet to local Anvil (31337).');

  const hub = { address: chamber, abi: starkChamberAbi } as const;
  const pool = { address: reserve, abi: starkReserveAbi } as const;
  const asset = { address: token, abi: erc20Abi } as const;
  const [decimals, fee, denominator, screener, registrationRequired] = await Promise.all([
    client.readContract({ ...asset, functionName: 'decimals' }),
    client.readContract({ ...pool, functionName: 'feeBps' }),
    client.readContract({ ...pool, functionName: 'FEE_DENOMINATOR' }),
    client.readContract({ ...hub, functionName: 'reserveScreeners', args: [reserve] }),
    client.readContract({ ...pool, functionName: 'registrationRequired' }),
  ]);
  if (screener !== zeroAddress || registrationRequired) throw Error('Choose the open defaultReserve.');
  const prover = await loadStarkProver({ webgpu: true });
  const state = () => readStarkState(client, prover, hub.address, pool.address);
  const owner = walletOwner(account);
  const makeNote = (chamber_id: Hex, amount: bigint) =>
    prover.note({ chamber_id, reserve: pool.address, asset: asset.address, owner, amount: amount.toString() });

  // Save openings before prompting the wallet. After a reload, check which note actually settled.
  const key = ['mist', anvil.id, chamber, reserve, token, account].join(':');
  const saved = (): Note[] => JSON.parse(localStorage.getItem(key) ?? '[]');
  function save(note: Note) {
    if (BigInt(note.amount)) localStorage.setItem(key, JSON.stringify([...saved(), note]));
  }
  async function refresh() {
    const balance = await client.readContract({ ...asset, functionName: 'balanceOf', args: [account] });
    for (const note of saved()) {
      if (!BigInt(note.amount)) continue;
      const index = await client.readContract({ ...hub, functionName: 'noteIndexPlusOne', args: [BigInt(note.note)] });
      if (index && !(await client.readContract({ ...hub, functionName: 'nullified', args: [BigInt(note.nullifier)] })))
        return { balance, note };
    }
    return { balance, note: undefined };
  }
  async function confirm(hash: Hex) {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw Error('Transaction reverted.');
  }
  async function deposit(amount: bigint) {
    if ((await refresh()).note) throw Error('An unspent note exists. Reload before continuing.');
    const { chamberId } = await state();
    const note = await makeNote(chamberId, amount - amount * fee / denominator);
    await confirm(await wallet.writeContract({ ...asset, account, functionName: 'approve', args: [pool.address, amount] }));
    const { result: [hash, id], request } = await client.simulateContract({
      ...hub, account, functionName: 'deposit',
      args: [pool.address, BigInt(note.owner_commitment), amount, asset.address],
    });
    if (id !== 0n || hash !== BigInt(note.note)) throw Error('Unexpected deposit amount or screening policy.');
    save(note);
    await confirm(await wallet.writeContract(request));
  }
  async function withdraw(note: Note, amount: bigint) {
    if (amount > BigInt(note.amount)) throw Error('Withdrawal exceeds the note.');
    const { request, chamberId } = await state();
    const dummy = await makeNote(chamberId, 0n);
    const change = await makeNote(chamberId, BigInt(note.amount) - amount);
    const { data, timing } = await prover.prove({
      ...request, inputs: [note, dummy], outputs: [change, await makeNote(chamberId, 0n)],
      auth_done: false, withdraw_to: account,
    });
    save(change);
    await confirm(await wallet.sendTransaction({ account, to: hub.address, data }));
    return timing;
  }
  async function exit(note: Note) {
    await confirm(await wallet.sendTransaction({ account, to: hub.address, data: encodePublicExit(note, account) }));
  }
  async function checkWallet() {
    if (await client.getChainId() !== anvil.id || (await wallet.getAddresses())[0] !== account)
      throw Error('Wallet changed. Reload and reconnect.');
  }
  return { account, decimals, fee, prover, refresh, checkWallet, deposit, withdraw, exit };
}

type Session = Awaited<ReturnType<typeof connect>>;

export function Wallet(config: Config) {
  const [session, setSession] = useState<Session>();
  const [view, setView] = useState<Awaited<ReturnType<Session['refresh']>>>();
  const [amount, setAmount] = useState('');
  const [timing, setTiming] = useState<Timing>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const note = view?.note;

  async function run(action: 'Connect' | 'Deposit' | 'Withdraw' | 'Exit') {
    setError('');
    setBusy(action);
    try {
      const s = session ?? await connect(config);
      setSession(s);
      await s.checkWallet();
      if (action === 'Exit' && note) await s.exit(note);
      if (action === 'Deposit' || action === 'Withdraw') {
        if (!/^\d+(\.\d+)?$/.test(amount) || (amount.split('.')[1]?.length ?? 0) > s.decimals)
          throw Error('Enter a valid amount.');
        const value = parseUnits(amount, s.decimals);
        if (value <= 0n) throw Error('Enter a positive amount.');
        if (note) setTiming(await s.withdraw(note, value));
        else await s.deposit(value);
      }
      setView(await s.refresh());
      setAmount('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <main style={{ maxWidth: 560, margin: '48px auto', fontFamily: 'system-ui', lineHeight: 1.5 }}>
      <h1>MIST on Anvil</h1>
      <p>Use test USDC only. The wallet address is public. Keep this browser’s local data to spend your note.</p>
      {session && view ? (
        <>
          <code>{session.account}</code>
          <p>Wallet {formatUnits(view.balance, session.decimals)} USDC · Note {formatUnits(BigInt(note?.amount ?? 0), session.decimals)} USDC</p>
          <p>The reserve deducts {formatUnits(session.fee, 2)}% from each deposit and withdrawal.</p>
          <label>USDC <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
          <button disabled={!!busy} onClick={() => run(note ? 'Withdraw' : 'Deposit')}>
            {note ? 'Prove withdrawal' : 'Approve and deposit'}
          </button>
          {note && <p>
            A public exit reveals the note opening and withdraws the entire note without proving.
            {' '}<button disabled={!!busy} onClick={() => run('Exit')}>Public exit</button>
          </p>}
          {timing && <details><summary>Local proof timings</summary><pre>{JSON.stringify({ setup: session.prover.setup, timing }, null, 2)}</pre></details>}
        </>
      ) : <button disabled={!!busy} onClick={() => run('Connect')}>Connect wallet</button>}
      {busy && <p role="status">{busy} in progress…</p>}
      {error && <p role="alert" style={{ color: 'crimson' }}>{error}</p>}
    </main>
  );
}
