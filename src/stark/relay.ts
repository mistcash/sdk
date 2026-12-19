import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, isAddress, keccak256, zeroAddress } from 'viem';
import type { Address, Hex } from 'viem';
import { chamberCalls } from './bindings.generated.js';
import { encodeStarkSpend } from './index.js';
import type { SpendProof, SpendRequest } from './index.js';

/** The `RelayRouter` terms the spend commits to through `tx_payload`. Amounts are base units. */
export type RelayTerms = {
  relayer: Address;
  relayerFee: bigint;
  recipient: Address;
};

/** The `relay` and `payload` entries of `RelayRouter`. */
export const relayRouterCalls = [
  {
    type: 'function',
    name: 'payload',
    stateMutability: 'view',
    inputs: [
      {
        name: 'terms',
        type: 'tuple',
        components: [
          { name: 'relayer', type: 'address' },
          { name: 'relayerFee', type: 'uint256' },
          { name: 'recipient', type: 'address' },
        ],
      },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'relay',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'proof', type: 'bytes' },
      {
        name: 'inputs',
        type: 'tuple',
        components: [
          { name: 'nullifier1', type: 'uint256' },
          { name: 'nullifier2', type: 'uint256' },
          { name: 'newNote1', type: 'uint256' },
          { name: 'newNote2', type: 'uint256' },
          { name: 'transactionsRoot', type: 'uint256' },
          { name: 'stateRoot', type: 'uint256' },
          { name: 'withdrawAmount', type: 'uint128' },
          { name: 'withdrawAsset', type: 'address' },
          { name: 'withdrawReserve', type: 'address' },
          { name: 'withdrawTo', type: 'address' },
          { name: 'txPayload', type: 'uint256' },
          { name: 'owner', type: 'uint256' },
          { name: 'authDone', type: 'bool' },
        ],
      },
      { name: 'auditorData', type: 'bytes' },
      {
        name: 'terms',
        type: 'tuple',
        components: [
          { name: 'relayer', type: 'address' },
          { name: 'relayerFee', type: 'uint256' },
          { name: 'recipient', type: 'address' },
        ],
      },
    ],
    outputs: [],
  },
] as const;

function checkTerms(t: RelayTerms) {
  if (!isAddress(t.relayer, { strict: false }) || !isAddress(t.recipient, { strict: false }))
    throw Error('Expected an EVM address');
  if (typeof t.relayerFee !== 'bigint' || t.relayerFee < 0n || t.relayerFee >= 1n << 256n)
    throw Error('Expected a uint256 relayer fee');
}

/** `RelayRouter.payload(terms)` as the 32-byte `tx_payload` of a spend request. */
export function relayPayload(chainId: bigint, router: Address, terms: RelayTerms): Hex {
  if (!isAddress(router, { strict: false })) throw Error('Expected an EVM address');
  if (typeof chainId !== 'bigint' || chainId < 0n) throw Error('Expected a chain ID');
  checkTerms(terms);
  return keccak256(
    encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'address' }],
      [chainId, router, terms.relayer, terms.relayerFee, terms.recipient],
    ),
  );
}

export type RelayFee = {
  chainId: bigint;
  router: Address;
  relayer: Address;
  /** Gross base units the withdrawal leg to the router adds, before the reserve fee. */
  fee: string;
  /** Which output holds the change. The fee is taken from it. */
  change: 0 | 1;
  /** The reserve's `feeBps()` and `FEE_DENOMINATOR()`. The router receives `fee` minus this share. */
  reserveFee: { feeBps: bigint; denominator: bigint };
  /** Reject a fee whose net after the reserve fee is below this. Defaults to 1. */
  minRelayerFee?: bigint;
};

/**
 * Pay a relayer from a spend. The withdrawal goes to the router with `fee` added, taken out of
 * the `change` output, and `tx_payload` commits to the relay terms.
 *
 * Without a withdrawal the spend stays a private transfer: the router receives only `fee` and
 * `terms.recipient` is zero. With a withdrawal to `recipient`, the router receives the original
 * amount plus `fee`, and `terms.recipient` is that recipient. `terms.relayerFee` is `fee` minus the
 * reserve fee on it. Prove the returned request, then pass `terms` to `encodeRelay`.
 */
export function withRelayFee(request: SpendRequest, opts: RelayFee): { request: SpendRequest; terms: RelayTerms } {
  if (request.auth_done !== true) throw Error('Relayed spends need a secret-authorised spend');
  if (request.tx_payload !== undefined && BigInt(request.tx_payload) !== 0n)
    throw Error('Spend already has a tx_payload');
  if (opts.change !== 0 && opts.change !== 1) throw Error('change must be 0 or 1');
  if (!/^[1-9][0-9]*$/.test(opts.fee) || opts.fee.length > 37) throw Error('Expected a positive decimal fee');
  const fee = BigInt(opts.fee);
  const { feeBps, denominator } = opts.reserveFee;
  if (denominator <= 0n || feeBps < 0n || feeBps > denominator) throw Error('Invalid reserve fee');
  const relayerFee = fee - (fee * feeBps) / denominator;
  if (relayerFee < (opts.minRelayerFee ?? 1n)) throw Error('Fee is below the relayer fee after the reserve fee');
  const out = request.outputs[opts.change];
  const left = BigInt(out.amount) - fee;
  if (left < 0n) throw Error('Change cannot cover the fee');
  const hasWithdrawal = request.withdraw_to !== undefined && request.withdraw_to !== zeroAddress;
  const terms: RelayTerms = {
    relayer: opts.relayer,
    relayerFee,
    recipient: hasWithdrawal ? (request.withdraw_to as Address) : zeroAddress,
  };
  const outputs = [...request.outputs] as SpendRequest['outputs'];
  outputs[opts.change] = { ...out, amount: left.toString() };
  return {
    terms,
    request: {
      ...request,
      outputs,
      withdraw_to: opts.router,
      tx_payload: relayPayload(opts.chainId, opts.router, terms),
    },
  };
}

/** Calldata for `RelayRouter.relay` from a proof of a request built with `withRelayFee`. */
export function encodeRelay(proof: SpendProof, terms: RelayTerms, router: Address): { to: Address; data: Hex } {
  if (!isAddress(router, { strict: false })) throw Error('Expected an EVM address');
  checkTerms(terms);
  const { args } = decodeFunctionData({
    abi: chamberCalls,
    data: encodeStarkSpend(proof),
  });
  const [bytes, inputs, auditorData] = args as readonly [Hex, never, Hex];
  return {
    to: router,
    data: encodeFunctionData({
      abi: relayRouterCalls,
      functionName: 'relay',
      args: [bytes, inputs, auditorData, terms],
    }),
  };
}
