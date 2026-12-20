import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { concatHex, padHex, toEventSelector, toHex, zeroHash } from 'viem';
import {
  decodeStarkPublic,
  encodeStarkPublic,
  loadStarkProver,
  type SpendRequest,
  type StarkProver,
} from '../src/stark/index.js';

const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));
const chamber = toHex(2, { size: 20 });
const reserve = toHex(3, { size: 20 });
const asset = toHex(4, { size: 20 });
const owner = toHex(9, { size: 32 });
const recipient = toHex(10, { size: 32 });
const ukx = toHex(1, { size: 32 });
const key = { ukx, key_index: 0 };

// Root of the single H_user(owner, ukx) leaf above, with ten levels of zero siblings.
const userRoot = '0x8b5eaa09b78f40db38b967c81655963c646a604758adaf992476b1227ca36bcc';

async function request(prover: StarkProver, required: boolean, registered: boolean): Promise<SpendRequest> {
  const config = toHex(5, { size: 32 });
  const registration = toEventSelector('ReserveRegistered(address,address,uint256,uint256,uint256,bool)');
  const logs = [{
    address: chamber, blockNumber: 1n, logIndex: 0,
    topics: [registration, padHex(reserve), owner],
    data: concatHex([zeroHash, config, zeroHash, toHex(1, { size: 32 })]),
  }];
  if (registered) {
    logs.push({
      address: reserve, blockNumber: 2n, logIndex: 0,
      topics: [toEventSelector('UserRegistered(uint256,uint256,uint256)'), await prover.userLeaf(owner, ukx)],
      data: concatHex([zeroHash, userRoot]),
    }, {
      address: chamber, blockNumber: 2n, logIndex: 1,
      topics: [toEventSelector('ReserveConfigUpdated(address,uint256,uint256)'), padHex(reserve)],
      data: concatHex([config, userRoot]),
    });
  }
  if (!required) {
    logs.push({
      address: chamber, blockNumber: 3n, logIndex: 0,
      topics: [toEventSelector('ReserveRegistrationUpdated(address,bool)'), padHex(reserve)],
      data: zeroHash,
    });
  }
  const { users, state } = await prover.trees(chamber, reserve, logs);
  expect(state.reserves?.[0].registration_required).toBe(required);
  const spec = { chamber_id: await prover.chamberId(31337n, chamber), owner, asset, reserve };
  const real = await prover.note({ ...spec, amount: '7' });
  const dummy = await prover.note({ ...spec, amount: '0' });
  return {
    inputs: [real, dummy],
    outputs: [await prover.note({ ...spec, owner: recipient, amount: '3' }), await prover.note({ ...spec, amount: '4' })],
    auth_done: false,
    tx_leaves: [real.note],
    zkstate_leaves: state.leaves,
    reserve_config: config,
    registration_required: required,
    users_leaves: users.leaves,
  };
}

it('rejects even a valid key after the reserve disables registration', async () => {
  const prover = await loadStarkProver({ wasm });
  try {
    const req = await request(prover, false, true);
    expect((await prover.preview(req)).auditor_data).toBe('0x');
    await expect(prover.preview({ ...req, ...key })).rejects.toThrow(/disabled/);
    await expect(prover.preview({ ...req, public_spend: true })).rejects.toThrow(/public_spend/);
  } finally {
    prover.terminate();
  }
}, 30_000);

it.each([false, true])('binds public recipients and amounts with registered users = %s', async (registered) => {
  const prover = await loadStarkProver({ wasm });
  try {
    const req = await request(prover, true, registered);
    expect(req.inputs[0].blinding).not.toBe(zeroHash);
    await expect(prover.prove(req)).rejects.toThrow(/public_spend/);
    await expect(prover.preview({ ...req, registration_required: false })).rejects.toThrow(/zkState/);
    const spend = { ...req, public_spend: true };
    await expect(prover.preview({ ...spend, outputs: req.inputs })).rejects.toThrow(/output note already exists/);
    const [payment, change] = req.outputs;
    for (const bad of [{ owner: undefined }, { blinding: undefined }]) {
      await expect(prover.preview({
        ...spend, outputs: [payment, { ...change, ...bad }],
      })).rejects.toThrow(/owner and blinding/);
    }
    await expect(prover.preview({
      ...spend, outputs: [{ ...payment, owner: zeroHash }, change],
    })).rejects.toThrow(/nonzero owner/);
    for (const bad of [{ owner }, { blinding: zeroHash }]) {
      await expect(prover.preview({ ...spend, outputs: [{ ...payment, ...bad }, change] })).rejects.toThrow(/opening/);
    }
    const preview = await prover.preview(spend);
    expect(preview.owner).toBe(owner);
    expect(preview.auditor_data).toBe(concatHex([
      zeroHash, recipient, owner,
      padHex('0x03', { size: 16, dir: 'right' }), padHex('0x04', { size: 16, dir: 'right' }),
      padHex(asset, { size: 24, dir: 'right' }),
    ]));
    expect(decodeStarkPublic(encodeStarkPublic(preview))).toEqual(preview);
    await expect(prover.preview({ ...req, ...key, ukx: owner })).rejects.toThrow(/registered/);
    if (registered) {
      const encrypted = await prover.preview({ ...req, ...key });
      expect(encrypted.auditor_data).toHaveLength(306);
      expect(encrypted.auditor_data.startsWith(zeroHash)).toBe(false);
    } else {
      await expect(prover.preview({ ...req, ...key })).rejects.toThrow(/registered/);
    }
  } finally {
    prover.terminate();
  }
}, 30_000);

it('reveals one MIST sender, hides its secret and encodes a zero recipient for a dummy', async () => {
  const prover = await loadStarkProver({ wasm });
  try {
    const req = await request(prover, true, false);
    const spec = { chamber_id: req.inputs[0].chamber_id, asset, reserve };
    const [alice, bob] = await Promise.all([prover.identity(), prover.identity()]);
    const real = { ...await prover.note({ ...spec, owner: alice.owner, amount: '7' }), ...alice };
    const dummy = { ...await prover.note({ ...spec, owner: alice.owner, amount: '0' }), ...alice };
    const payment = await prover.note({ ...spec, owner: bob.owner, amount: '7' });
    const spend: SpendRequest = {
      ...req, inputs: [real, dummy], tx_leaves: [real.note], public_spend: true, auth_done: true,
      outputs: [payment, { amount: '0', owner_commitment: dummy.owner_commitment }],
    };
    const preview = await prover.preview(spend);
    expect(preview.owner).toEqual(alice.owner);
    expect(preview.auditor_data.startsWith(concatHex([zeroHash, bob.owner, zeroHash]))).toBe(true);
    const pi = encodeStarkPublic(preview);
    expect(pi).not.toContain(alice.owner_secret.slice(2));
    expect(pi).not.toContain(payment.blinding.slice(2));
    const other = { ...await prover.note({ ...spec, owner: bob.owner, amount: '0' }), ...bob };
    await expect(prover.preview({ ...spend, inputs: [real, other] })).rejects.toThrow(/same owner/);
  } finally {
    prover.terminate();
  }
}, 30_000);
