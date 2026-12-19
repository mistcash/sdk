import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, getAddress, keccak256, toHex, zeroAddress } from 'viem';
import { encodeRelay, relayPayload, relayRouterCalls, withRelayFee } from '../src/stark/index.js';
import type { Note, SpendInputs, SpendProof, SpendRequest } from '../src/stark/index.js';

const vectors = JSON.parse(readFileSync(new URL('./stark-vectors.json', import.meta.url), 'utf8')) as (SpendInputs &
  Pick<SpendProof, 'pi_bytes'>)[];

const router = '0x1111111111111111111111111111111111111111' as const;
const relayer = '0x2222222222222222222222222222222222222222' as const;
const recipient = '0x3333333333333333333333333333333333333333' as const;
const chainId = 31337n;
const reserveFee = { feeBps: 25n, denominator: 10000n };

const note = (amount: string, tag: number) =>
  ({ amount, owner_commitment: toHex(tag, { size: 32 }) }) as Pick<Note, 'amount' | 'owner_commitment'>;
const base = (extra: Partial<SpendRequest> = {}) =>
  ({
    inputs: [{} as Note, {} as Note],
    outputs: [note('500', 1), note('9000', 2)],
    auth_done: true,
    tx_leaves: [],
    zkstate_leaves: [],
    reserve_config: toHex(0, { size: 32 }),
    ...extra,
  }) as SpendRequest;
const opts = {
  chainId,
  router,
  relayer,
  fee: '1000',
  change: 1 as const,
  reserveFee,
};

describe('relay payload', () => {
  it('matches independently computed vectors', () => {
    const terms = { relayer, relayerFee: 12345n, recipient };
    // keccak256(abi.encode(31337, router, relayer, 12345, recipient)) computed with cast
    expect(relayPayload(chainId, router, terms)).toBe(
      '0x31918b460bd7595cea57157d005841411137206e45503c04bd29f3356c83bce9',
    );
    // Same preimage assembled by hand: five 32-byte words.
    const word = (h: string) => h.replace('0x', '').toLowerCase().padStart(64, '0');
    const preimage = `0x${word(toHex(chainId))}${word(router)}${word(relayer)}${word(toHex(12345n))}${word(recipient)}`;
    expect(relayPayload(chainId, router, terms)).toBe(keccak256(preimage as `0x${string}`));
    expect(
      relayPayload(1n, '0x5FbDB2315678afecb367f032d93F642f64180aa3', {
        relayer: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        relayerFee: 1000000n,
        recipient: zeroAddress,
      }),
    ).toBe('0x0216b99c2d5e0d137827e76e60f71558169f6eaed5edb6eba833fae1a324ec90');
  });

  it('commits to every field', () => {
    const terms = { relayer, relayerFee: 1n, recipient };
    const p = relayPayload(chainId, router, terms);
    expect(relayPayload(chainId + 1n, router, terms)).not.toBe(p);
    expect(relayPayload(chainId, relayer, terms)).not.toBe(p);
    expect(relayPayload(chainId, router, { ...terms, relayer: router })).not.toBe(p);
    expect(relayPayload(chainId, router, { ...terms, relayerFee: 2n })).not.toBe(p);
    expect(relayPayload(chainId, router, { ...terms, recipient: zeroAddress })).not.toBe(p);
    expect(() => relayPayload(chainId, '0x12' as never, terms)).toThrow(/address/);
  });
});

describe('withRelayFee', () => {
  it('adds a fee leg to a private transfer and reduces change', () => {
    const { request, terms } = withRelayFee(base(), opts);
    expect(terms).toEqual({
      relayer,
      relayerFee: 998n,
      recipient: zeroAddress,
    });
    expect(request.withdraw_to).toBe(router);
    expect(request.tx_payload).toBe(relayPayload(chainId, router, terms));
    expect(request.outputs.map((o) => o.amount)).toEqual(['500', '8000']);
    expect(request.outputs[1].owner_commitment).toBe(toHex(2, { size: 32 }));
  });

  it('moves a public withdrawal to the router with the fee added', () => {
    const { request, terms } = withRelayFee(base({ withdraw_to: recipient }), {
      ...opts,
      change: 0,
      fee: '400',
    });
    expect(terms).toEqual({ relayer, relayerFee: 399n, recipient });
    expect(request.withdraw_to).toBe(router);
    expect(request.outputs.map((o) => o.amount)).toEqual(['100', '9000']);
    expect(request.tx_payload).toBe(relayPayload(chainId, router, terms));
  });

  it('does not change the input request', () => {
    const req = base();
    withRelayFee(req, opts);
    expect(req.withdraw_to).toBeUndefined();
    expect(req.outputs[1].amount).toBe('9000');
  });

  it('throws on unsafe requests', () => {
    expect(() => withRelayFee(base({ tx_payload: toHex(1, { size: 32 }) }), opts)).toThrow(/tx_payload/);
    expect(() => withRelayFee(base({ auth_done: false }), opts)).toThrow(/secret/);
    expect(() => withRelayFee(base(), { ...opts, fee: '9001' })).toThrow(/Change/);
    expect(() => withRelayFee(base(), { ...opts, minRelayerFee: 999n })).toThrow(/below/);
    expect(() =>
      withRelayFee(base(), {
        ...opts,
        fee: '1',
        reserveFee: { feeBps: 10000n, denominator: 10000n },
      }),
    ).toThrow(/below/);
    expect(() => withRelayFee(base(), { ...opts, fee: '0' })).toThrow(/fee/);
    expect(() =>
      withRelayFee(base(), {
        ...opts,
        reserveFee: { feeBps: 1n, denominator: 0n },
      }),
    ).toThrow(/reserve/);
  });

  it('accepts a zero payload as unset', () => {
    expect(() => withRelayFee(base({ tx_payload: toHex(0, { size: 32 }) }), opts)).not.toThrow();
  });
});

describe('encodeRelay', () => {
  it('decodes back to the spend inputs and terms', () => {
    const terms = { relayer, relayerFee: 998n, recipient: zeroAddress };
    for (const { pi_bytes, ...p } of vectors) {
      const proof: SpendProof = {
        profile: 'P100',
        codec: 'mist-evm',
        proof: toHex(7, { size: 96 }),
        pi_bytes,
        public_inputs: p,
        prove_seconds: 0,
      };
      const call = encodeRelay(proof, terms, router);
      expect(call.to).toBe(router);
      const d = decodeFunctionData({ abi: relayRouterCalls, data: call.data });
      expect(d.functionName).toBe('relay');
      const [bytes, inputs, auditor, t] = d.args as unknown as [string, Record<string, unknown>, string, unknown];
      expect(bytes).toBe(proof.proof);
      expect(inputs).toMatchObject({
        nullifier1: BigInt(p.nullifier1),
        withdrawAmount: BigInt(p.withdraw_amount),
        withdrawTo: getAddress(p.withdraw_to),
        txPayload: BigInt(p.tx_payload),
        authDone: p.auth_done === 1,
      });
      expect(auditor).toBe(p.auditor_data);
      expect(t).toEqual(terms);
    }
  });

  it('rejects mismatched proofs and bad terms', () => {
    const { pi_bytes, ...p } = vectors[0];
    const proof = {
      profile: 'P100',
      codec: 'mist-evm',
      proof: toHex(7, { size: 96 }),
      pi_bytes,
      public_inputs: p,
      prove_seconds: 0,
    } as SpendProof;
    const terms = { relayer, relayerFee: 1n, recipient };
    expect(() =>
      encodeRelay({ ...proof, public_inputs: { ...p, auth_done: p.auth_done ? 0 : 1 } }, terms, router),
    ).toThrow(/disagree/);
    expect(() => encodeRelay(proof, { ...terms, relayer: '0x1' as never }, router)).toThrow(/address/);
    expect(() => encodeRelay(proof, terms, '0x1' as never)).toThrow(/address/);
  });
});
