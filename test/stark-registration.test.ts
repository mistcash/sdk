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
const ukx = toHex(1, { size: 32 });
const key = { ukx, key_index: 0 };

// Root of the single H_user(owner, ukx) leaf above, with ten levels of zero siblings.
const userRoot = '0x8b5eaa09b78f40db38b967c81655963c646a604758adaf992476b1227ca36bcc';

async function request(prover: StarkProver, required: boolean, registered: boolean): Promise<SpendRequest> {
  const config = toHex(5, { size: 32 });
  const flag = toHex(Number(required), { size: 32 });
  const registration = toEventSelector('ReserveRegistered(address,address,uint256,uint256,uint256,bool)');
  const logs = [{
    address: chamber, blockNumber: 1n, logIndex: 0,
    topics: [registration, padHex(reserve), owner],
    data: concatHex([zeroHash, config, zeroHash, flag]),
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
  const { users, state } = await prover.trees(chamber, reserve, logs);
  expect(state.reserves?.[0].registration_required).toBe(required);
  const spec = { chamber_id: await prover.chamberId(31337n, chamber), owner, asset, reserve };
  const real = await prover.note({ ...spec, amount: '7', blinding: required ? zeroHash : undefined });
  const dummy = await prover.note({ ...spec, amount: '0' });
  return {
    inputs: [real, dummy],
    outputs: [await prover.note({ ...spec, amount: '3' }), await prover.note({ ...spec, amount: '4' })],
    auth_done: false,
    tx_leaves: [real.note],
    zkstate_leaves: state.leaves,
    reserve_config: config,
    registration_required: required,
    users_leaves: users.leaves,
  };
}

it('keeps registration optional with users and verifies every supplied key', async () => {
  const prover = await loadStarkProver({ wasm });
  try {
    const req = await request(prover, false, true);
    expect((await prover.preview(req)).auditor_data).toBe('0x');
    const encrypted = await prover.preview({ ...req, ...key });
    expect(encrypted.auditor_data).toHaveLength(306);
    expect(encrypted.auditor_data.startsWith(zeroHash)).toBe(false);
    await expect(prover.preview({ ...req, ...key, ukx: owner })).rejects.toThrow(/registered/);
  } finally {
    prover.terminate();
  }
}, 30_000);

it.each([false, true])('binds the public fallback with registered users = %s', async (registered) => {
  const prover = await loadStarkProver({ wasm });
  try {
    const req = await request(prover, true, registered);
    await expect(prover.prove(req)).rejects.toThrow(/public_spend/);
    await expect(prover.preview({ ...req, registration_required: false })).rejects.toThrow(/zkState/);
    const preview = await prover.preview({ ...req, public_spend: true });
    expect(preview.auditor_data).toBe(concatHex([
      zeroHash,
      req.outputs[0].owner_commitment, req.outputs[1].owner_commitment,
      padHex('0x03', { size: 16, dir: 'right' }), padHex('0x04', { size: 16, dir: 'right' }),
      padHex(asset, { size: 24, dir: 'right' }),
    ]));
    const pi = encodeStarkPublic(preview);
    expect(decodeStarkPublic(pi)).toEqual(preview);
    if (registered) {
      const encrypted = await prover.preview({ ...req, ...key });
      expect(encrypted.auditor_data.startsWith(zeroHash)).toBe(false);
    } else {
      await expect(prover.preview({ ...req, ...key })).rejects.toThrow(/registered/);
    }
  } finally {
    prover.terminate();
  }
}, 30_000);
