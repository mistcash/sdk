import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, isAddressEqual, keccak256, zeroAddress, zeroHash } from 'viem';
import type { Address, Hex } from 'viem';
import { chamberCalls, relayRouterCalls } from './bindings.generated.js';
import { amount, withdrawalAddress, word } from './fields.js';
import { encodeStarkSpend } from './index.js';
import type { SpendProof, SpendRequest } from './index.js';

/** Who a relayed spend pays. The spend commits to these terms through `tx_payload`. */
export type RelayTerms = {
  relayer: Address;
  /** Base units the router pays the relayer. */
  relayerFee: bigint;
  /** Gets what is left after the relayer fee. Zero for a private transfer. */
  recipient: Address;
  /** 32 public bytes for the sender's own use. Encrypt anything private. The router never reads them. */
  memo: Hex;
};

function checkTerms(router: Address, terms: RelayTerms) {
  withdrawalAddress(router);
  withdrawalAddress(terms.relayer);
  if (terms.recipient !== zeroAddress) withdrawalAddress(terms.recipient);
  if ([terms.relayer, terms.recipient].some((to) => isAddressEqual(to, router))) throw Error('The router cannot be paid');
  if (typeof terms.relayerFee !== 'bigint' || terms.relayerFee < 0n || terms.relayerFee >= 1n << 256n)
    throw Error('Expected a uint256 relayer fee');
  word(terms.memo);
}

/** `RelayRouter.payload(terms)` as the 32-byte `tx_payload` of a spend request. */
export function relayPayload(chainId: bigint, router: Address, terms: RelayTerms): Hex {
  if (typeof chainId !== 'bigint' || chainId <= 0n) throw Error('Expected a chain ID');
  checkTerms(router, terms);
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'uint256' },
        { type: 'address' },
        { type: 'address' },
        { type: 'uint256' },
        { type: 'address' },
        { type: 'bytes32' },
      ],
      [chainId, router, terms.relayer, terms.relayerFee, terms.recipient, terms.memo],
    ),
  );
}

export type RelayFee = {
  chainId: bigint;
  router: Address;
  relayer: Address;
  /** Base units added to the withdrawal to the router, before the reserve fee. */
  fee: string;
  /** Which output holds the change. The fee is taken from it. */
  change: 0 | 1;
  /** The reserve's `feeBps()` and `FEE_DENOMINATOR()`. The router receives `fee` minus this share. */
  reserveFee: { feeBps: bigint; denominator: bigint };
  /** Reject a fee whose net after the reserve fee is below this. Defaults to 1. */
  minRelayerFee?: bigint;
  /** 32 public bytes to bind to the spend. Encrypt anything private. Defaults to zero. */
  memo?: Hex;
};

/**
 * Pay a relayer from a spend. The withdrawal goes to the router with `fee` added, taken out of
 * the `change` output, and `tx_payload` commits to the relay terms.
 *
 * A private transfer withdraws only `fee`, and `terms.recipient` is zero. A withdrawal sends the
 * router its amount plus `fee`, and `terms.recipient` is the request's `withdraw_to`. Prove the
 * returned request, then pass `terms` to `encodeRelay`.
 */
export function withRelayFee(request: SpendRequest, opts: RelayFee): { request: SpendRequest; terms: RelayTerms } {
  if (request.auth_done !== true) throw Error('Relayed spends need a secret-authorised spend');
  if (request.tx_payload !== undefined && BigInt(word(request.tx_payload)) !== 0n)
    throw Error('The relay terms take tx_payload. Pass your own 32 bytes as memo');
  if (opts.change !== 0 && opts.change !== 1) throw Error('change must be 0 or 1');
  const fee = amount(opts.fee);
  const { feeBps, denominator } = opts.reserveFee;
  if (denominator <= 0n || feeBps < 0n || feeBps > denominator) throw Error('Invalid reserve fee');
  const relayerFee = fee - (fee * feeBps) / denominator;
  const least = opts.minRelayerFee ?? 1n;
  if (relayerFee < (least > 1n ? least : 1n)) throw Error('Fee is below the relayer fee after the reserve fee');

  // The router pays whatever the terms leave over to the relayer, so a withdrawal must name its recipient.
  const total = (notes: readonly { amount: string }[]) => notes.reduce((sum, note) => sum + amount(note.amount), 0n);
  const withdrawn = total(request.inputs) - total(request.outputs);
  const recipient = request.withdraw_to ?? zeroAddress;
  if (withdrawn < 0n) throw Error('The outputs exceed the inputs');
  if (withdrawn > 0n !== (recipient !== zeroAddress)) throw Error('Set withdraw_to exactly when the spend withdraws');
  const change = request.outputs[opts.change];
  const left = amount(change.amount) - fee;
  if (left < 0n) throw Error('Change cannot cover the fee');

  const terms: RelayTerms = { relayer: opts.relayer, relayerFee, recipient, memo: opts.memo ?? zeroHash };
  const tx_payload = relayPayload(opts.chainId, opts.router, terms);
  const outputs: SpendRequest['outputs'] = [...request.outputs];
  outputs[opts.change] = { owner_commitment: change.owner_commitment, amount: left.toString() };
  return { terms, request: { ...request, outputs, withdraw_to: opts.router, tx_payload } };
}

/** Calldata for `RelayRouter.relay` from the proof of a request built with `withRelayFee`. */
export function encodeRelay(
  proof: SpendProof,
  { chainId, router, terms }: { chainId: bigint; router: Address; terms: RelayTerms },
): { to: Address; data: Hex } {
  const { functionName, args } = decodeFunctionData({ abi: chamberCalls, data: encodeStarkSpend(proof) });
  if (functionName !== 'handleZkp') throw Error('Expected a spend');
  const [bytes, inputs, auditorData] = args;
  if (inputs.txPayload !== BigInt(relayPayload(chainId, router, terms))) throw Error('The proof commits to other relay terms');
  if (!isAddressEqual(inputs.withdrawTo, router) || !inputs.withdrawAmount || !inputs.authDone)
    throw Error('The proof does not pay this router');
  return {
    to: router,
    data: encodeFunctionData({ abi: relayRouterCalls, functionName: 'relay', args: [bytes, inputs, auditorData, terms] }),
  };
}
