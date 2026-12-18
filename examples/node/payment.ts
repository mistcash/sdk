import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createPublicClient, encodeFunctionData, erc20Abi, http, parseEventLogs,
  toHex, walletActions, zeroHash, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';
import { loadStarkProver, readStarkState, type Note } from '@mistcash/sdk';
import { starkChamberAbi, starkReserveAbi } from '@mistcash/sdk/abi';

// Only use a disposable, local e2e/run.sh --until deploy --keep directory.
const run = process.argv[2];
assert(run, 'Usage: npm start -- <local run directory>');
const read = (file: string) => readFileSync(join(run, file), 'utf8').trim();
const rpc = read('state/rpc');
assert.match(rpc, /^http:\/\/127\.0\.0\.1:\d+$/);
const client = createPublicClient({ chain: anvil, transport: http(rpc), cacheTime: 0 }).extend(walletActions);
assert.equal(await client.getChainId(), anvil.id);
assert.match(await client.request({ method: 'web3_clientVersion' }), /^anvil\//);

const { chamber, reserve, token }: Record<string, Address> = JSON.parse(read('book.json'));
const account = (name: string) => privateKeyToAccount(read('keys/' + name) as Hex);
const admin = account('deployer'), screener = account('screener'), relayer = account('relayer');
const alice = account('alice'), bob = account('bob');
const balance = (owner: Address) =>
  client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });

async function send(signer: typeof alice, to: Address, data: Hex) {
  const hash = await client.sendTransaction({ account: signer, to, data });
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', hash);
  return receipt;
}

const wasm = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')));
const prover = await loadStarkProver({ wasm });
const state = () => readStarkState(client, prover, chamber, reserve);
const { chamberId } = await state();
const note = (owner: Hex, amount: bigint) =>
  prover.note({ chamber_id: chamberId, reserve, asset: token, owner, amount: String(amount) });

// The admin registers a leaf. Only the member and auditor share ukx.
async function joinReserve() {
  const identity = await prover.identity();
  const ukx = toHex(randomBytes(32));
  const leaf = await prover.userLeaf(identity.owner, ukx);
  await send(admin, reserve, encodeFunctionData({
    abi: starkReserveAbi, functionName: 'addUser', args: [BigInt(leaf)],
  }));
  return { ...identity, ukx };
}

const sender = await joinReserve();
const recipient = await joinReserve();
const amount = 100n;
const deposit = await note(sender.owner, amount);
const before = await balance(reserve);
const received = await balance(bob.address);

await send(admin, reserve, encodeFunctionData({
  abi: starkReserveAbi, functionName: 'setScreener', args: [screener.address],
}));
await send(alice, token, encodeFunctionData({
  abi: erc20Abi, functionName: 'approve', args: [reserve, amount],
}));
const queued = await send(alice, chamber, encodeFunctionData({
  abi: starkChamberAbi, functionName: 'deposit',
  args: [reserve, BigInt(deposit.owner_commitment), amount, token],
}));
const [event] = parseEventLogs({
  abi: starkChamberAbi, eventName: 'DepositQueued', logs: queued.logs,
});
assert(event, 'Expected a queued deposit');
assert.equal(event.args.noteHash, BigInt(deposit.note));
await send(screener, chamber, encodeFunctionData({
  abi: starkChamberAbi, functionName: 'approveDeposits', args: [[event.args.depositId], zeroHash],
}));
assert.equal(await balance(reserve), before + amount);
console.log('Deposit approved. Proving transfer…');

// Each member spends once, with a fresh ukx. Never reuse a key index with the same ukx.
async function spend(member: typeof sender, input: Note, output: Note, withdrawTo?: Address) {
  const dummy = () => note(member.owner, 0n);
  const { data } = await prover.prove({
    ...(await state()).request,
    inputs: [
      { ...input, owner_secret: member.owner_secret },
      { ...await dummy(), owner_secret: member.owner_secret },
    ],
    outputs: [output, await dummy()],
    auth_done: true,
    ukx: member.ukx,
    key_index: 0,
    withdraw_to: withdrawTo,
  });
  const receipt = await send(relayer, chamber, data);
  assert(await client.readContract({
    address: chamber, abi: starkChamberAbi, functionName: 'nullified', args: [BigInt(input.nullifier)],
  }));
  return receipt.transactionHash;
}

const payment = await note(recipient.owner, amount);
const transfer = await spend(sender, deposit, payment);
assert.equal(await balance(reserve), before + amount);
console.log('Transfer confirmed. Proving withdrawal…');
const withdrawal = await spend(recipient, payment, await note(recipient.owner, 0n), bob.address);
assert.equal(await balance(reserve), before);
assert.equal(await balance(bob.address), received + amount);

// The auditor can check the messages without either owner's secret.
const members = [sender, recipient].map(({ owner, ukx }) => ({ owner, ukx }));
const audit = await prover.audit(chamber, deposit.custody, members, (await state()).logs);
assert.deepEqual(audit.messages.map(m => [m.transaction_hash, m.member, m.out1_amount, m.notes_match]), [
  [transfer, sender.owner, String(amount), true],
  [withdrawal, recipient.owner, '0', true],
]);
prover.terminate();
console.log('Withdrawal and both audit messages verified.');
