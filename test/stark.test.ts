import { readFileSync } from 'node:fs';
import { it, expect, describe } from 'vitest';
import { decodeFunctionData, size, toHex, zeroAddress } from 'viem';
import * as sdk from '../src/stark/index.js';
import {
  decodeStarkPublic,
  encodeStarkPublic,
  encodeStarkSpend,
  loadStarkProver,
  walletOwner,
} from '../src/stark/index.js';
import { starkChamberAbi } from '../src/stark/abi.generated.js';
import type { SpendProof, SpendInputs, SpendRequest } from '../src/stark/index.js';

const vectors = JSON.parse(
  readFileSync(new URL('./stark-vectors.json', import.meta.url), 'utf8'),
) as (SpendInputs & Pick<SpendProof, 'pi_bytes'>)[];
const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));

describe('STARK Chamber boundary', () => {
  it('keeps secret owner identifiers out of the default public vectors', () => {
    const secretSpends = vectors.filter((p) => p.auth_done === 1);
    expect(secretSpends.length).toBeGreaterThan(0);
    for (const spend of secretSpends) expect(BigInt(spend.owner)).toBe(0n);
  });

  it('rejects a foreign profile before instantiating any prover', async () => {
    // @ts-expect-error JavaScript callers can still supply other profiles.
    await expect(loadStarkProver({ wasm: new Uint8Array(), profile: 'P128J' })).rejects.toThrow(/profile/);
  });

  it('has no exit API: every withdrawal is a handleZkp proof spend', () => {
    for (const name of ['encodePublicExit', 'opening']) expect(name in sdk).toBe(false);
    const chamber = starkChamberAbi.filter((i) => i.type === 'function').map((i) => i.name);
    expect(chamber).not.toContain('publicExit');
  });

  it('matches every public byte and encodes the typed ABI', () => {
    expect(vectors).toHaveLength(4);
    for (const { pi_bytes, ...p } of vectors) {
      expect(encodeStarkPublic(p)).toBe(pi_bytes);
      expect(encodeStarkPublic(decodeStarkPublic(pi_bytes))).toBe(pi_bytes);
      expect(size(pi_bytes)).toBe(568);
      const proof: SpendProof = {
        profile: 'P100',
        codec: 'mist-evm',
        proof: toHex(1, { size: 80 }),
        pi_bytes,
        public_inputs: p,
        prove_seconds: 0,
      };
      const args = decodeFunctionData({ abi: starkChamberAbi, data: encodeStarkSpend(proof) });
      expect(args.functionName).toBe('handleZkp');
      expect(args.args?.[1]).toMatchObject({
        authDone: p.auth_done === 1,
        withdrawAmount: BigInt(p.withdraw_amount),
        txPayload: BigInt(p.tx_payload),
      });
      expect(args.args?.[2]).toBe(p.auditor_data);
      expect(() =>
        encodeStarkSpend({ ...proof, public_inputs: { ...p, auth_done: p.auth_done ? 0 : 1 } }),
      ).toThrow(/disagree/);
      // @ts-expect-error A proof read from a file can carry the wrong profile.
      expect(() => encodeStarkSpend({ ...proof, profile: 'P128J' })).toThrow(/profile/);
      // @ts-expect-error The SDK encodes P100 calldata only.
      expect(() => encodeStarkSpend(proof, 'P128C')).toThrow(/profile/);
    }
  });
  it('rejects noncanonical address and authorization padding when decoding', () => {
    const pi = vectors[0].pi_bytes;
    for (const offset of [228, 255, 276, 345, 351]) {
      const i = offset * 2 + 2;
      const bad = (pi.slice(0, i) + '01' + pi.slice(i + 2)) as `0x${string}`;
      expect(() => decodeStarkPublic(bad)).toThrow(/padding/);
    }
    expect(() => decodeStarkPublic('0x01')).toThrow(/568/);
  });
  it('rejects aliases before calldata leaves the SDK', () => {
    const p = vectors[0];
    expect(() => encodeStarkPublic({ ...p, withdraw_amount: String(1n << 120n) })).toThrow(/decimal/);
    expect(() => encodeStarkPublic({ ...p, auditor_data: '0xff' })).toThrow(/auditor/);
    // The auditor data is a 32-byte txKey and a 184-byte ciphertext.
    const bytes = (n: number) => ('0x' + '11'.repeat(n)) as `0x${string}`;
    expect(() => encodeStarkPublic({ ...p, auditor_data: bytes(152) })).toThrow(/216/);
    expect(() => encodeStarkPublic({ ...p, auditor_data: bytes(217) })).toThrow(/216/);
    const full = encodeStarkPublic({ ...p, auditor_data: bytes(216) });
    expect(size(full)).toBe(568);
    expect(decodeStarkPublic(full).auditor_data).toBe(bytes(216));
    expect(size(encodeStarkPublic({ ...p, auditor_data: '0x' }))).toBe(568);
    expect(() => encodeStarkPublic({ ...p, new_note1: '0x01' })).toThrow(/bytes32/);
    const badChecksum = '0x787bc77F1700DCE0f8c1581c18A12d3153D1b150';
    expect(() => encodeStarkPublic({ ...vectors[1], withdraw_to: badChecksum })).toThrow(/address/);
    expect(() => encodeStarkPublic({ ...p, owner: ('0x' + 'z'.repeat(64)) as `0x${string}` })).toThrow();
  });
  it('runs the real WASM and rejects duplicate notes and unbound messaging requests', async () => {
    const prover = await loadStarkProver({ wasm, webgpu: true });
    try {
      expect((await prover.backend()).kind).toBe('wasm');
      const [a, b] = await Promise.all([prover.identity(), prover.identity()]);
      expect(a.owner).not.toBe(b.owner);
      const chamber_id = await prover.chamberId(31337n, zeroAddress);
      const spec = {
        chamber_id,
        owner: walletOwner(zeroAddress),
        amount: String((1n << 120n) - 1n),
        asset: zeroAddress,
        reserve: zeroAddress,
      };
      const note = await prover.note(spec);
      expect(note.amount).toBe(spec.amount);
      expect(note.note).not.toBe((await prover.note(spec)).note);
      const req: SpendRequest = {
        inputs: [note, note],
        outputs: [note, note],
        auth_done: false,
        tx_leaves: [note.note],
        zkstate_leaves: [],
        reserve_config: chamber_id,
      };
      const badChecksum = '0x787bc77F1700DCE0f8c1581c18A12d3153D1b150';
      await expect(prover.prove({ ...req, withdraw_to: badChecksum })).rejects.toThrow(/address/);
      await expect(prover.prove(req)).rejects.toThrow(/duplicate input/);
      const ukx = toHex(7n, { size: 32 });
      await expect(prover.prove({ ...req, ukx })).rejects.toThrow(/key_index/);
      await expect(prover.prove({ ...req, key_index: 0 })).rejects.toThrow(/ukx/);
      await expect(prover.prove({ ...req, ukx: toHex(0n, { size: 32 }), key_index: 0 })).rejects.toThrow(/ukx/);
      await expect(prover.prove({ ...req, ukx, key_index: 256 })).rejects.toThrow(/byte/);
      await expect(prover.prove({ ...req, ukx, key_index: 0, public_spend: true })).rejects.toThrow(/public_spend/);
      const other = { ...note, owner: b.owner };
      await expect(prover.prove({ ...req, inputs: [note, other], public_spend: true })).rejects.toThrow(/one owner/);
      // A nonempty users tree needs no key unless the reserve requires one; the Rust checks decide.
      await expect(prover.prove({ ...req, users_leaves: [a.owner] })).rejects.not.toThrow(/key_index|ukx/);
      const p = vectors[0];
      const verdict = await prover.verify({
        profile: 'P100',
        codec: 'mist-evm',
        proof: '0xdead',
        pi_bytes: p.pi_bytes,
        public_inputs: p,
        prove_seconds: 0,
      });
      expect(verdict.valid).toBe(false);
      await expect(
        // @ts-expect-error A proof read from a file can name another profile.
        prover.verify({ profile: 'P128C', codec: 'mist-evm', proof: '0xdead', pi_bytes: p.pi_bytes, public_inputs: p, prove_seconds: 0 }),
      ).rejects.toThrow(/wrong proof profile/);
    } finally {
      prover.terminate();
    }
    await expect(prover.identity()).rejects.toThrow(/terminated/);
  }, 30000);
});
