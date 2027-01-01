import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import { loadStarkProver } from '../src/stark/index.js';

type VectorNote = { owner: Hex; blinding: Hex; amount: string; owner_commitment: Hex; note: Hex; nullifier?: Hex };
type Vector = {
  name: string;
  chain_id: Hex;
  proxy: Address;
  chamber_id: Hex;
  reserve: Address;
  custody: Hex;
  token: Address;
  users: { owner: Hex; ukx: Hex; leaf: Hex }[];
  inputs: VectorNote[];
  outputs: VectorNote[];
};
const vectors = JSON.parse(readFileSync(new URL('./note-vectors.json', import.meta.url), 'utf8')) as Vector[];
const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));

it('derives every note, nullifier, Chamber ID and user leaf of the shared vectors', async () => {
  const prover = await loadStarkProver({ wasm });
  let leaves = 0;
  let nullifiers = 0;
  try {
    for (const v of vectors) {
      expect(await prover.chamberId(BigInt(v.chain_id), v.proxy), v.name).toBe(v.chamber_id);
      for (const { owner, ukx, leaf } of v.users) {
        expect(await prover.userLeaf(owner, ukx), v.name).toBe(leaf);
        leaves++;
      }
      for (const { owner, blinding, amount, owner_commitment, note, nullifier } of [...v.inputs, ...v.outputs]) {
        const spec = { chamber_id: v.chamber_id, reserve: v.reserve, asset: v.token, amount, owner, blinding };
        const made = await prover.note(spec);
        expect(made, v.name).toMatchObject({ custody: v.custody, owner_commitment, note });
        if (!nullifier) continue;
        expect(made.nullifier, v.name).toBe(nullifier);
        nullifiers++;
      }
    }
  } finally {
    prover.terminate();
  }
  expect(vectors.length).toBe(4);
  expect(nullifiers).toBe(8);
  expect(leaves).toBeGreaterThan(0);
});
