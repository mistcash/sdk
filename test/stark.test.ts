import { readFileSync } from 'node:fs';
import { it, expect, describe } from 'vitest';
import { decodeFunctionData, getAddress, size, toHex, zeroAddress } from 'viem';
import {
  decodeStarkPublic,
  encodePublicExit,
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

  it('routes a full withdrawal to proofExit and rejects ambiguous markers', () => {
    const zero = toHex(0n, { size: 32 });
    const inputs: SpendInputs = { ...vectors[1], new_note1: zero, new_note2: zero, auditor_data: '0x' };
    const encode = (public_inputs: SpendInputs) => encodeStarkSpend({
      codec: 'mist-evm', profile: 'P100', public_inputs, pi_bytes: encodeStarkPublic(public_inputs),
      proof: toHex(1n, { size: 80 }), prove_seconds: 0,
    });
    const call = decodeFunctionData({ abi: starkChamberAbi, data: encode(inputs) });
    expect(call.functionName).toBe('proofExit');
    expect(call.args).toHaveLength(2);
    expect(call.args?.[1]).toMatchObject({
      newNote1: 0n, newNote2: 0n, withdrawTo: getAddress(inputs.withdraw_to),
      withdrawAmount: BigInt(inputs.withdraw_amount), nullifier1: BigInt(inputs.nullifier1),
    });
    expect(() => encode({ ...inputs, new_note2: vectors[1].new_note2 })).toThrow(/exit/i);
    expect(() => encode({ ...inputs, new_note1: vectors[1].new_note1 })).toThrow(/exit/i);
    expect(() => encode({ ...inputs, auditor_data: vectors[1].auditor_data })).toThrow(/exit/i);
    expect(() => encode({ ...inputs, withdraw_amount: '0' })).toThrow(/exit/i);
  });

  it('encodes a public exit only for the calling note owner', () => {
    const caller = '0x0000000000000000000000000000000000000001';
    const note = {
      reserve: getAddress(vectors[1].withdraw_reserve),
      asset: getAddress(vectors[1].withdraw_asset),
      blinding: toHex(123n, { size: 32 }),
      amount: String((1n << 120n) - 1n),
      owner: walletOwner(caller),
    };
    const decoded = decodeFunctionData({ abi: starkChamberAbi, data: encodePublicExit(note, caller) });
    expect(decoded.functionName).toBe('publicExit');
    expect(decoded.args).toEqual([note.reserve, note.asset, BigInt(note.amount), note.blinding]);
    expect(() => encodePublicExit(note, zeroAddress)).toThrow(/owner/);
    expect(() => encodePublicExit({ ...note, amount: '0' }, caller)).toThrow(/empty/);
    expect(() => encodePublicExit({ ...note, owner: walletOwner(zeroAddress) }, zeroAddress)).toThrow(/owner/);
    expect(() => encodePublicExit({ ...note, reserve: zeroAddress }, caller)).toThrow(/address/);
  });

  it('matches every public byte and encodes the typed ABI', () => {
    expect(vectors).toHaveLength(4);
    const calls: string[] = [];
    for (const { pi_bytes, ...p } of vectors) {
      expect(encodeStarkPublic(p)).toBe(pi_bytes);
      expect(encodeStarkPublic(decodeStarkPublic(pi_bytes))).toBe(pi_bytes);
      expect(size(pi_bytes)).toBe(504);
      const proof: SpendProof = {
        profile: 'P100',
        codec: 'mist-evm',
        proof: toHex(1, { size: 80 }),
        pi_bytes,
        public_inputs: p,
        prove_seconds: 0,
      };
      const args = decodeFunctionData({ abi: starkChamberAbi, data: encodeStarkSpend(proof) });
      calls.push(args.functionName);
      expect(args.args?.[1]).toMatchObject({
        authDone: p.auth_done === 1,
        withdrawAmount: BigInt(p.withdraw_amount),
        txPayload: BigInt(p.tx_payload),
      });
      if (args.functionName === 'proofExit') {
        expect(args.args).toHaveLength(2);
        expect(p.auditor_data).toBe('0x');
        expect(BigInt(p.new_note1) | BigInt(p.new_note2)).toBe(0n);
      } else {
        expect(args.args?.[2]).toBe(p.auditor_data);
      }
      expect(() =>
        encodeStarkSpend({ ...proof, public_inputs: { ...p, auth_done: p.auth_done ? 0 : 1 } }),
      ).toThrow(/disagree/);
      // @ts-expect-error A proof read from a file can carry the wrong profile.
      expect(() => encodeStarkSpend({ ...proof, profile: 'P128J' })).toThrow(/profile/);
      // @ts-expect-error The SDK encodes P100 calldata only.
      expect(() => encodeStarkSpend(proof, 'P128C')).toThrow(/profile/);
    }
    expect(calls).toEqual(['handleZkp', 'handleZkp', 'handleZkp', 'proofExit']);
  });
  it('rejects noncanonical address and authorization padding when decoding', () => {
    const pi = vectors[0].pi_bytes;
    for (const offset of [228, 255, 276, 345, 351]) {
      const i = offset * 2 + 2;
      const bad = (pi.slice(0, i) + '01' + pi.slice(i + 2)) as `0x${string}`;
      expect(() => decodeStarkPublic(bad)).toThrow(/padding/);
    }
    expect(() => decodeStarkPublic('0x01')).toThrow(/504/);
  });
  it('rejects aliases before calldata leaves the SDK', () => {
    const p = vectors[0];
    expect(() => encodeStarkPublic({ ...p, withdraw_amount: String(1n << 120n) })).toThrow(/decimal/);
    expect(() => encodeStarkPublic({ ...p, auditor_data: '0xff' })).toThrow(/auditor/);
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
      await expect(prover.prove({ ...req, users_leaves: [a.owner] })).rejects.toThrow(/key_index/);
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
