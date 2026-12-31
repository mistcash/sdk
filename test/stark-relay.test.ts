import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, getAddress, toHex, zeroAddress, zeroHash } from 'viem';
import { encodeRelay, encodeStarkPublic, relayPayload, withRelayFee } from '../src/stark/index.js';
import { starkRelayRouterAbi } from '../src/stark/abi.generated.js';
import type { Note, SpendInputs, SpendProof, SpendRequest } from '../src/stark/index.js';

const vectors = JSON.parse(readFileSync(new URL('./stark-vectors.json', import.meta.url), 'utf8')) as (SpendInputs &
  Pick<SpendProof, 'pi_bytes'>)[];

const router = '0x1111111111111111111111111111111111111111' as const;
const relayer = '0x2222222222222222222222222222222222222222' as const;
const recipient = '0x3333333333333333333333333333333333333333' as const;
const memo = toHex(77n, { size: 32 });
const badChecksum = '0x787bc77F1700DCE0f8c1581c18A12d3153D1b150';
const chainId = 31337n;

const note = (amount: string, tag: number) =>
  ({ amount, owner_commitment: toHex(tag, { size: 32 }) }) as Pick<Note, 'amount' | 'owner_commitment'>;
/** Spends 9,500 into 500 and 9,000, so it withdraws nothing. */
const transfer = (extra: Partial<SpendRequest> = {}) =>
  ({
    inputs: [note('9500', 3), note('0', 4)] as Note[],
    outputs: [note('500', 1), note('9000', 2)],
    auth_done: true,
    tx_leaves: [],
    zkstate_leaves: [],
    reserve_config: zeroHash,
    ...extra,
  }) as SpendRequest;
/** Spends 9,500 into 9,000 and withdraws the other 500. */
const withdrawal = (extra: Partial<SpendRequest> = {}) =>
  transfer({ outputs: [note('0', 1), note('9000', 2)], withdraw_to: recipient, ...extra });
const opts = {
  chainId,
  router,
  relayer,
  fee: '1000',
  change: 1 as const,
  reserveFee: { feeBps: 25n, denominator: 10000n },
};

describe('relay payload', () => {
  it('matches keccak256(abi.encode(...)) computed with cast', () => {
    expect(relayPayload(chainId, router, { relayer, relayerFee: 12345n, recipient, memo })).toBe('0x5c7fb897b5d316a5c29669106f183d802c8c8d6f4430d79d1dfb1de685b10aa9');
    expect(
      relayPayload(1n, '0x5FbDB2315678afecb367f032d93F642f64180aa3', {
        relayer: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        relayerFee: 1000000n,
        recipient: zeroAddress,
        memo: zeroHash,
      }),
    ).toBe('0x34b3b7bdac3aa211e418d4ee77fa5c461aa1775fabf89cc54c1eb75716f989da');
  });

  it('commits to every field', () => {
    const terms = { relayer, relayerFee: 1n, recipient, memo };
    const payloads = [
      relayPayload(chainId, router, terms),
      relayPayload(chainId + 1n, router, terms),
      relayPayload(chainId, '0x4444444444444444444444444444444444444444', terms),
      relayPayload(chainId, router, { ...terms, relayer: recipient }),
      relayPayload(chainId, router, { ...terms, relayerFee: 2n }),
      relayPayload(chainId, router, { ...terms, recipient: zeroAddress }),
      relayPayload(chainId, router, { ...terms, memo: zeroHash }),
    ];
    expect(new Set(payloads).size).toBe(payloads.length);
  });

  it('rejects malformed terms', () => {
    const terms = { relayer, relayerFee: 1n, recipient, memo };
    expect(() => relayPayload(0n, router, terms)).toThrow(/chain ID/);
    for (const bad of ['0x12', badChecksum, zeroAddress] as const) {
      expect(() => relayPayload(chainId, bad, terms)).toThrow(/address/);
      expect(() => relayPayload(chainId, router, { ...terms, relayer: bad })).toThrow(/address/);
    }
    expect(() => relayPayload(chainId, router, { ...terms, recipient: badChecksum })).toThrow(/address/);
    expect(() => relayPayload(chainId, router, { ...terms, relayerFee: -1n })).toThrow(/uint256/);
    expect(() => relayPayload(chainId, router, { ...terms, memo: '0x01' })).toThrow(/bytes32/);
    for (const paid of [{ relayer: router }, { recipient: router }])
      expect(() => relayPayload(chainId, router, { ...terms, ...paid })).toThrow(/router cannot be paid/);
  });
});

describe('withRelayFee', () => {
  it('adds a fee-only withdrawal to a private transfer and reduces change', () => {
    const { request, terms } = withRelayFee(transfer(), { ...opts, memo });
    expect(terms).toEqual({ relayer, relayerFee: 998n, recipient: zeroAddress, memo });
    expect(request.withdraw_to).toBe(router);
    expect(request.tx_payload).toBe(relayPayload(chainId, router, terms));
    expect(request.outputs).toEqual([note('500', 1), note('8000', 2)]);
  });

  it('moves a withdrawal to the router with the fee added', () => {
    const { request, terms } = withRelayFee(withdrawal(), { ...opts, fee: '400' });
    expect(terms).toEqual({ relayer, relayerFee: 399n, recipient, memo: zeroHash });
    expect(request.withdraw_to).toBe(router);
    expect(request.outputs.map((o) => o.amount)).toEqual(['0', '8600']);
    expect(request.tx_payload).toBe(relayPayload(chainId, router, terms));
  });

  it('takes the fee from the named change output and drops its stale note', () => {
    const change = { ...note('9000', 2), note: toHex(5, { size: 32 }), nullifier: toHex(6, { size: 32 }) };
    const { request } = withRelayFee(transfer({ outputs: [change, note('500', 1)] }), { ...opts, change: 0 });
    expect(request.outputs).toEqual([note('8000', 2), note('500', 1)]);
  });

  it('does not change the input request', () => {
    const request = transfer();
    withRelayFee(request, opts);
    expect(request).toEqual(transfer());
  });

  it('refuses a withdrawal without a recipient, whose remainder the relayer could take', () => {
    expect(() => withRelayFee(withdrawal({ withdraw_to: undefined }), opts)).toThrow(/withdraw_to/);
    expect(() => withRelayFee(withdrawal({ withdraw_to: zeroAddress }), opts)).toThrow(/withdraw_to/);
    expect(() => withRelayFee(transfer({ withdraw_to: recipient }), opts)).toThrow(/withdraw_to/);
    expect(() => withRelayFee(transfer({ inputs: [note('9499', 3), note('0', 4)] as SpendRequest['inputs'] }), opts))
      .toThrow(/exceed/);
  });

  it('refuses to pay the router, which could not pass the money on', () => {
    expect(() => withRelayFee(withdrawal({ withdraw_to: router }), opts)).toThrow(/router/);
    expect(() => withRelayFee(transfer(), { ...opts, relayer: router })).toThrow(/router/);
  });

  it('refuses an unusable fee or request', () => {
    expect(() => withRelayFee(transfer({ tx_payload: memo }), opts)).toThrow(/memo/);
    expect(() => withRelayFee(transfer({ tx_payload: zeroHash }), opts)).not.toThrow();
    expect(() => withRelayFee(transfer({ auth_done: false }), opts)).toThrow(/secret/);
    expect(() => withRelayFee(transfer(), { ...opts, change: 2 as never })).toThrow(/change/);
    expect(() => withRelayFee(transfer(), { ...opts, fee: '9001' })).toThrow(/Change/);
    expect(() => withRelayFee(transfer(), { ...opts, minRelayerFee: 999n })).toThrow(/below/);
    expect(() => withRelayFee(transfer(), { ...opts, fee: '0', minRelayerFee: 0n })).toThrow(/below/);
    for (const fee of ['', '-1', '01', '0x10', String(1n << 120n)])
      expect(() => withRelayFee(transfer(), { ...opts, fee })).toThrow(/decimal/);
    const all = { feeBps: 10000n, denominator: 10000n };
    expect(() => withRelayFee(transfer(), { ...opts, reserveFee: all })).toThrow(/below/);
    for (const reserveFee of [{ feeBps: 1n, denominator: 0n }, { feeBps: 2n, denominator: 1n }])
      expect(() => withRelayFee(transfer(), { ...opts, reserveFee })).toThrow(/reserve fee/);
  });
});

describe('encodeRelay', () => {
  const terms = { relayer, relayerFee: 998n, recipient, memo };
  const relay = { chainId, router, terms };
  function proofOf(change: Partial<SpendInputs> = {}): SpendProof {
    const { pi_bytes: _, ...vector } = vectors[0];
    const public_inputs: SpendInputs = {
      ...vector,
      owner: zeroHash,
      auth_done: 1,
      withdraw_amount: '1000',
      withdraw_to: router,
      tx_payload: relayPayload(chainId, router, terms),
      ...change,
    };
    return {
      profile: 'P100',
      codec: 'mist-evm',
      proof: toHex(7, { size: 96 }),
      pi_bytes: encodeStarkPublic(public_inputs),
      public_inputs,
      prove_seconds: 0,
    };
  }

  it('decodes back to the spend and its terms', () => {
    const proof = proofOf();
    const call = encodeRelay(proof, relay);
    expect(call.to).toBe(router);
    const { functionName, args } = decodeFunctionData({ abi: starkRelayRouterAbi, data: call.data });
    expect(functionName).toBe('relay');
    const p = proof.public_inputs;
    expect(args).toEqual([
      proof.proof,
      expect.objectContaining({
        nullifier1: BigInt(p.nullifier1),
        withdrawAmount: 1000n,
        withdrawTo: getAddress(router),
        txPayload: BigInt(p.tx_payload),
        authDone: true,
      }),
      p.auditor_data,
      terms,
    ]);
  });

  it('refuses terms the proof does not commit to', () => {
    for (const changed of [{ relayer: recipient }, { relayerFee: 999n }, { recipient: relayer }, { memo: zeroHash }])
      expect(() => encodeRelay(proofOf(), { ...relay, terms: { ...terms, ...changed } })).toThrow(/other relay terms/);
    expect(() => encodeRelay(proofOf(), { ...relay, chainId: 1n })).toThrow(/other relay terms/);
    expect(() => encodeRelay(proofOf(), { ...relay, router: '0x4444444444444444444444444444444444444444' }))
      .toThrow(/other relay terms/);
  });

  it('refuses a spend the router would reject', () => {
    expect(() => encodeRelay(proofOf({ withdraw_to: recipient }), relay)).toThrow(/pay this router/);
    expect(() => encodeRelay(proofOf({ withdraw_amount: '0' }), relay)).toThrow(/pay this router/);
    expect(() => encodeRelay(proofOf({ auth_done: 0 }), relay)).toThrow(/pay this router/);
    expect(() => encodeRelay({ ...proofOf(), pi_bytes: proofOf({ withdraw_amount: '1' }).pi_bytes }, relay))
      .toThrow(/disagree/);
  });
});
