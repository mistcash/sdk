// Relay real P100 spends through a RelayRouter deployed on a local Anvil chain.
// Usage: npm run stark:relay -- <run directory of a local devnet>. Reads the router from the core checkout at MIST_CORE.
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createPublicClient, decodeFunctionData, encodeFunctionData, erc20Abi, http, parseEventLogs, toFunctionSelector, toHex,
  walletActions, zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';
import { encodeRelay, loadStarkProver, readStarkState, relayPayload, withRelayFee } from '@mistcash/sdk';
import { starkChamberAbi, starkRelayRouterAbi, starkReserveAbi } from '@mistcash/sdk/abi';

const run = process.argv[2];
assert(run, 'Pass the run directory of a local deployment');
const read = (file) => readFileSync(join(run, file), 'utf8').trim();
const rpc = read('state/rpc');
assert.match(rpc, /^http:\/\/127\.0\.0\.1:\d+$/);
const client = createPublicClient({ chain: anvil, transport: http(rpc), cacheTime: 0 }).extend(walletActions);
assert.equal(await client.getChainId(), anvil.id);
assert.match(await client.request({ method: 'web3_clientVersion' }), /^anvil\//);
const chainId = BigInt(anvil.id);

// The open reserve: registration is off and it charges a fee.
const { chamber, defaultReserve: reserve, usdc: asset } = JSON.parse(read('book.json'));
const account = (name) => privateKeyToAccount(read('keys/' + name));
const deployer = account('deployer'), relayer = account('relayer'), copier = account('alice');
const recipient = account('bob').address;
const get = (functionName, args) => client.readContract({ address: reserve, abi: starkReserveAbi, functionName, args });
const reserveFee = { feeBps: await get('feeBps'), denominator: await get('FEE_DENOMINATOR') };
assert(reserveFee.feeBps > 0n);
const net = (gross) => gross - (gross * reserveFee.feeBps) / reserveFee.denominator;
const balance = (owner) =>
  client.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });

async function send(signer, to, data) {
  const hash = await client.sendTransaction({ account: signer, to, data });
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', hash);
  return receipt;
}

const setFee = (feeBps) =>
  send(deployer, reserve, encodeFunctionData({ abi: starkReserveAbi, functionName: 'setFee', args: [feeBps] }));

const core = resolve(import.meta.dirname, '..', process.env.MIST_CORE ?? '../core');
const { bytecode } = JSON.parse(readFileSync(join(core, 'contracts/build/RelayRouter.sol/RelayRouter.json'), 'utf8'));
const { contractAddress: router } = await send(
  deployer, undefined, bytecode.object + chamber.slice(2).toLowerCase().padStart(64, '0'),
);
const onRouter = { address: router, abi: starkRelayRouterAbi };

for (const terms of [
  { relayer: relayer.address, relayerFee: 0n, recipient: zeroAddress, memo: toHex(0, { size: 32 }) },
  { relayer: relayer.address, relayerFee: 12345n, recipient, memo: toHex(randomBytes(32)) },
  { relayer: recipient, relayerFee: (1n << 256n) - 1n, recipient: relayer.address, memo: toHex(randomBytes(32)) },
]) {
  const payload = await client.readContract({ ...onRouter, functionName: 'payload', args: [terms] });
  assert.equal(relayPayload(chainId, router, terms), toHex(payload, { size: 32 }));
}
console.log('Payloads match the deployed router.');

const wasm = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')));
const prover = await loadStarkProver({ wasm });
try {
  const state = () => readStarkState(client, prover, chamber, reserve);
  const { chamberId, registration_required } = await state();
  assert.equal(registration_required, false);
  const sender = await prover.identity();
  const payee = await prover.identity();
  const note = (owner, amount, blinding) =>
    prover.note({ chamber_id: chamberId, reserve, asset, owner, amount: String(amount), blinding });

  const paid = 10_000_000n;
  const funds = await note(sender.owner, net(paid));
  await send(deployer, asset, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [reserve, paid] }));
  await send(deployer, chamber, encodeFunctionData({
    abi: starkChamberAbi, functionName: 'deposit', args: [reserve, BigInt(funds.owner_commitment), paid, asset],
  }));

  // Spend `input`, pay `fee` to the relayer and prove it. `out` goes to the payee and the rest is change.
  async function prove(input, out, withdraw, fee, memo) {
    const change = BigInt(input.amount) - out - withdraw;
    const outputs = [await note(payee.owner, out), await note(sender.owner, change)];
    const { request, terms } = withRelayFee(
      {
        ...(await state()).request,
        inputs: [input, await note(sender.owner, 0n)].map((n) => ({ ...n, owner_secret: sender.owner_secret })),
        outputs,
        auth_done: true,
        withdraw_to: withdraw ? recipient : undefined,
        ukx: toHex(randomBytes(32)),
        key_index: 0,
      },
      { chainId, router, relayer: relayer.address, fee: String(fee), change: 1, reserveFee, memo },
    );
    const { proof, data } = await prover.prove(request);
    // The fee came out of the change, so its note has the same blinding and a new amount.
    const kept = await note(sender.owner, request.outputs[1].amount, outputs[1].blinding);
    return { terms, data, kept, paid: outputs[0], proof, call: encodeRelay(proof, { chainId, router, terms }) };
  }
  const holds = async (...notes) => {
    const { leaves } = (await state()).trees.notes;
    for (const n of notes) assert(leaves.includes(n.note));
  };

  // A private transfer pays only the relayer.
  const memo = toHex(randomBytes(32));
  const transfer = await prove(funds, 3_000_000n, 0n, 50_000n, memo);
  assert.deepEqual([transfer.terms.recipient, transfer.terms.memo], [zeroAddress, memo]);
  // The router refuses the same proof under other terms.
  const { args } = decodeFunctionData({ abi: starkRelayRouterAbi, data: transfer.call.data });
  const forged = encodeFunctionData({
    abi: starkRelayRouterAbi, functionName: 'relay', args: [...args.slice(0, 3), { ...transfer.terms, relayer: copier.address }],
  });
  const refuses = (data, error) =>
    assert.rejects(client.call({ account: relayer, to: router, data }), (e) => {
      assert.equal(e.walk((cause) => cause.data)?.data.slice(0, 10), toFunctionSelector(error));
      return true;
    });
  await refuses(forged, 'PayloadMismatch()');
  // A changed reserve fee breaks the terms in either direction.
  await setFee(0n);
  await refuses(transfer.call.data, 'ZeroRecipient()');
  await setFee(100n);
  await refuses(transfer.call.data, 'FeeAboveReceived(uint256,uint256)');
  await setFee(reserveFee.feeBps);
  let before = [await balance(relayer.address), await balance(recipient)];
  await send(relayer, transfer.call.to, transfer.call.data);
  assert.equal(await balance(relayer.address), before[0] + net(50_000n));
  assert.equal(await balance(recipient), before[1]);
  await holds(transfer.paid, transfer.kept);
  console.log('Private transfer relayed.');

  // A copy sent straight to the Chamber waits in the router until someone settles it.
  const withdrawal = await prove(transfer.kept, 0n, 2_000_000n, 40_000n);
  before = [await balance(relayer.address), await balance(recipient), await balance(copier.address)];
  await send(copier, chamber, withdrawal.data);
  assert.equal(await balance(router), net(2_040_000n));
  const nullifier = BigInt(withdrawal.proof.public_inputs.nullifier1);
  const settled = await send(copier, router, encodeFunctionData({
    abi: starkRelayRouterAbi, functionName: 'settle', args: [nullifier, withdrawal.terms],
  }));
  const [event] = parseEventLogs({ abi: starkRelayRouterAbi, eventName: 'Relayed', logs: settled.logs });
  assert.deepEqual([event.args.nullifier1, event.args.relayerFee], [nullifier, net(40_000n)]);
  assert.equal(await balance(relayer.address), before[0] + net(40_000n));
  assert.equal(await balance(recipient), before[1] + net(2_040_000n) - net(40_000n));
  assert.equal(await balance(copier.address), before[2]);
  assert.equal(await balance(router), 0n);

  // Through `relay`, after the reserve fee rises: the relayer's fee is fixed and the recipient gets less.
  const last = await prove(withdrawal.kept, 0n, 1_000_000n, 40_000n);
  before = [await balance(relayer.address), await balance(recipient)];
  await setFee(100n);
  await send(relayer, last.call.to, last.call.data);
  await setFee(reserveFee.feeBps);
  assert.equal(await balance(relayer.address), before[0] + net(40_000n));
  assert.equal(await balance(recipient), before[1] + (1_040_000n * 99n) / 100n - net(40_000n));
  assert.equal(await balance(router), 0n);
  await holds(withdrawal.kept, last.kept);
  console.log('Withdrawals relayed and settled.');
} finally {
  prover.terminate();
}
