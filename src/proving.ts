// Prover adapter extracted from `playground/app.js` (`spendNotes`) and
// `playground/chain.js` (wasm bootstrapping).
// The SDK never bundles `mist.wasm` (~20 MB): hosts inject `spend`/`decrypt`
// from their own loader (`core-deploy/js` `createMist`, a browser fetcher, or
// a test mock) via `ProverAdapter`.

import { PUBLIC_INPUTS } from './contracts.js';
import { rand } from './identity.js';
import type { Hex } from './types.js';

export interface SpendInNote {
  Blinding: string;
  Amount: bigint;
}

export interface SpendOutNote {
  id: string | null;
  Owner: string;
  Blinding: string;
  Amount: bigint;
}

/** The JSON the Go prover consumes (`app.js` `req`). */
export interface SpendRequest {
  ChainID: string;
  Chamber: Hex;
  Reserve: Hex;
  Token: Hex;
  ReserveConfig: string;
  Owner: string;
  OwnerSecret: string;
  UserKeyExchange: string;
  KeyIndex: number;
  In: SpendInNote[];
  Out: SpendOutNote[];
  Withdraw: bigint;
  WithdrawTo: Hex | '0';
  /** Public input the proof binds: a decimal field element. */
  TxPayload: string;
  TxLeaves: string[];
  StateLeaves: string[];
  UserLeaves: string[];
}

export interface SpendSuccess {
  status: 'success';
  proof: string[];
  publicInputs: string[];
  commitments?: string[];
}

export interface SpendFailure {
  status: 'error' | string;
  error?: string;
}

export type SpendResult = SpendSuccess | SpendFailure;

/** Injected prover surface. `hash2` may be sync wasm or async (worker). */
export interface ProverAdapter {
  hash2: (a: string, b: string) => string | Promise<string>;
  spend: (json: string) => SpendResult | Promise<SpendResult>;
  decrypt?: (ukx: string, commitments: string[]) => { keyIndex: number; plaintext: string[] } | null | Promise<{ keyIndex: number; plaintext: string[] } | null>;
}

/** Build the prover request; mirrors `app.js spendNotes` field order. */
export function buildSpendRequest(opts: {
  chainId: string | number;
  chamber: Hex;
  reserve: Hex;
  token: Hex;
  reserveConfig: string;
  owner: string;
  ownerSecret: string;
  userKeyExchange: string;
  keyIndex?: number;
  inputs: SpendInNote[];
  outputs: SpendOutNote[];
  withdraw: bigint;
  withdrawTo: Hex | '0';
  /** Free metadata the proof binds as a public input; 0 when omitted. */
  txPayload?: bigint;
  txLeaves: string[];
  stateLeaves: string[];
  userLeaves: string[];
}): SpendRequest {
  return {
    ChainID: String(opts.chainId),
    Chamber: opts.chamber,
    Reserve: opts.reserve,
    Token: opts.token,
    ReserveConfig: opts.reserveConfig,
    Owner: opts.owner,
    OwnerSecret: opts.ownerSecret,
    UserKeyExchange: opts.userKeyExchange,
    KeyIndex: opts.keyIndex ?? randomKeyIndex(),
    In: [...opts.inputs, { Blinding: rand(), Amount: 0n }].slice(0, 2),
    Out: opts.outputs,
    Withdraw: opts.withdraw,
    WithdrawTo: opts.withdrawTo,
    TxPayload: String(opts.txPayload ?? 0n),
    TxLeaves: opts.txLeaves,
    StateLeaves: opts.stateLeaves,
    UserLeaves: opts.userLeaves,
  };
}

/** Serialize a SpendRequest to JSON, emitting bigints as bare numbers. */
export function serializeSpendRequest(req: SpendRequest): string {
  const maxUint64 = 2n ** 64n;
  for (const n of req.In) {
    if (n.Amount < 0n || n.Amount >= maxUint64) throw new Error(`In.Amount ${n.Amount} out of uint64 range`);
  }
  for (const n of req.Out) {
    if (n.Amount < 0n || n.Amount >= maxUint64) throw new Error(`Out.Amount ${n.Amount} out of uint64 range`);
  }
  if (req.Withdraw < 0n || req.Withdraw >= maxUint64) throw new Error(`Withdraw ${req.Withdraw} out of uint64 range`);
  const raw = JSON.stringify(req, (_key, value) => typeof value === 'bigint' ? `__BN_${value}_BN__` : value);
  return raw.replace(/"__BN_(\d+)_BN__"/g, '$1');
}

/** Run the prover and normalize failures to thrown Errors with timing. */
export async function proveSpend(
  prover: ProverAdapter,
  req: SpendRequest,
): Promise<{ res: SpendSuccess; secs: number }> {
  const t = Date.now();
  const res = await prover.spend(serializeSpendRequest(req));
  if (res.status !== 'success') {
    throw new Error((res as SpendFailure).error ?? 'Prover rejected the spend');
  }
  const ok = res as SpendSuccess;
  if (ok.proof.length !== 8) throw new Error(`Prover returned ${ok.proof.length} proof elements, expected 8`);
  if (ok.publicInputs.length !== PUBLIC_INPUTS.length) throw new Error(`Prover returned ${ok.publicInputs.length} public inputs, expected ${PUBLIC_INPUTS.length}`);
  return { res: ok, secs: (Date.now() - t) / 1000 };
}

/** Fold an auditor ciphertext to its commitment (for `openPayload` checks). */
export async function foldCiphertext(hash2: (a: string, b: string) => string | Promise<string>, ciphertext: string[]): Promise<string> {
  let acc = ciphertext[0];
  for (const c of ciphertext.slice(1)) {
    acc = await hash2(acc, c);
  }
  return acc;
}

const KEY_INDEX_MAX = 256; // KeyIndexBits = 8

/** CSPRNG key index in [0, 255]. */
export function randomKeyIndex(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] % KEY_INDEX_MAX;
}

/**
 * Pick an unused key index for a given ukx. Draws from the CSPRNG among
 * indices not yet used. Throws when all 256 are exhausted.
 */
export function pickUnusedKeyIndex(used: Set<number>): number {
  if (used.size >= KEY_INDEX_MAX) throw new Error('All 256 key indices used for this ukx');
  const available = KEY_INDEX_MAX - used.size;
  let idx = crypto.getRandomValues(new Uint32Array(1))[0] % available;
  for (let i = 0; i < KEY_INDEX_MAX; i++) {
    if (!used.has(i)) {
      if (idx === 0) return i;
      idx--;
    }
  }
  throw new Error('All 256 key indices used for this ukx');
}
