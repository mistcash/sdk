import { concatHex, encodeFunctionData, isAddress, isHex, padHex, size, toHex, zeroAddress, zeroHash } from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import {
  chamberCalls,
  mistSpendVerifierCalls,
  reserveCalls,
  starkConfigIds,
  starkDefaultProfile,
  starkProfiles,
} from './bindings.generated.js';
import { sha256 as wasmSha256 } from '../../wasm/stark.json';
import type { Backend, Timing } from './runtime.js';
export { starkConfigIds, starkDefaultProfile, starkProfiles } from './bindings.generated.js';
export * from './deployments.generated.js';
export type { Backend, Timing } from './runtime.js';

export type Profile = typeof starkDefaultProfile;
export type OwnerKey = { owner: Hex; owner_secret: Hex };
export type NoteSpec = {
  chamber_id: Hex;
  reserve: Address;
  asset: Address;
  amount: string;
  owner: Hex;
  blinding?: Hex;
};
export type Note = Required<NoteSpec> & {
  owner_secret?: Hex;
  owner_commitment: Hex;
  custody: Hex;
  note: Hex;
  nullifier: Hex;
};
export type Output = Pick<Note, 'owner_commitment' | 'amount'>;
export type SpendRequest = {
  inputs: [Note, Note];
  outputs: [Output, Output];
  auth_done: boolean;
  withdraw_to?: Address;
  tx_payload?: Hex;
  tx_leaves: Hex[];
  zkstate_leaves: Hex[];
  reserve_config: Hex;
  /** Reserve policy from readStarkState, independent of users_leaves. */
  registration_required: boolean;
  /** Publish output commitments, amounts and asset when spending zero-blinded inputs without a key. */
  public_spend?: boolean;
  users_leaves?: Hex[];
  ukx?: Hex;
  key_index?: number;
};
export type SpendInputs = {
  nullifier1: Hex;
  nullifier2: Hex;
  new_note1: Hex;
  new_note2: Hex;
  transactions_root: Hex;
  state_root: Hex;
  withdraw_amount: string;
  withdraw_asset: Address;
  withdraw_reserve: Address;
  withdraw_to: Address;
  tx_payload: Hex;
  owner: Hex;
  auth_done: 0 | 1;
  auditor_data: Hex;
};
export type SpendProof = {
  profile: Profile;
  codec: 'mist-evm';
  proof: Hex;
  public_inputs: SpendInputs;
  pi_bytes: Hex;
  prove_seconds: number;
};
export type Log = {
  address: Address;
  topics: readonly Hex[];
  data: Hex;
  blockNumber: bigint | Hex;
  logIndex: number | Hex;
  transactionHash?: Hex;
};
type Tree = { leaves: Hex[]; root: Hex };
export type Trees = {
  notes: Tree;
  users: Tree;
  state: Tree & {
    reserves?: {
      reserve: Address;
      reserve_config: Hex;
      registration_required: boolean;
      users_root: Hex;
      leaf: Hex;
      index: number;
    }[];
  };
};
export type AuditReport = {
  unknown: Hex[];
  messages: Array<{
    tx_key: Hex;
    member: Hex;
    key_index: number;
    out1_owner_commitment: Hex;
    out2_owner_commitment: Hex;
    out1_amount: string;
    out2_amount: string;
    asset: Address;
    notes_match?: boolean;
    transaction_hash?: Hex;
  }>;
};
export type Options = {
  webgpu?: boolean;
  wasmUrl?: string | URL;
  workerUrl?: string | URL;
  /** Where the worker loads `stark-gpu.js` with `webgpu`. Defaults to the file beside this module. */
  gpuUrl?: string | URL;
  /** For Node and other non-worker hosts. Proving blocks this thread. */
  wasm?: Uint8Array;
};
function word(v: Hex): Hex {
  if (!isHex(v, { strict: true }) || v.length !== 66) throw Error('Expected bytes32');
  return v;
}
function addr(v: Address) {
  if (!isAddress(v, { strict: false })) throw Error('Expected an EVM address');
  return padHex(v, { size: 24, dir: 'right' });
}
function amount(v: string) {
  // A 120-bit amount fits in 37 decimal digits. Bound the input before parsing.
  if (typeof v !== 'string' || v.length > 37 || !/^(0|[1-9][0-9]*)$/.test(v) || BigInt(v) >= 1n << 120n)
    throw Error('Expected a decimal string below 2^120');
  return BigInt(v);
}

export function walletOwner(wallet: Address): Hex {
  if (typeof wallet !== 'string' || !isAddress(wallet)) throw Error('Invalid wallet address');
  return padHex(wallet, { size: 32 });
}

type ExitNote = Pick<Note, 'reserve' | 'asset' | 'amount' | 'blinding' | 'owner'>;
export type StarkWithdrawal =
  | { kind: 'publicExit'; note: ExitNote; caller: Address }
  | {
      kind: 'handleZkp';
      inputs: Pick<SpendInputs, 'withdraw_reserve' | 'withdraw_asset' | 'withdraw_amount' | 'withdraw_to'>;
    };

function withdrawalAddress(value: Address) {
  if (typeof value !== 'string' || !isAddress(value) || value === zeroAddress)
    throw Error('Expected a nonzero lowercase or checksummed address');
  return value;
}

function opening(note: ExitNote, caller: Address) {
  if (caller === zeroAddress || walletOwner(caller).toLowerCase() !== word(note.owner).toLowerCase())
    throw Error('Public exit requires the note owner to call');
  const gross = amount(note.amount);
  if (!gross) throw Error('Cannot exit an empty note');
  return {
    reserve: withdrawalAddress(note.reserve),
    asset: withdrawalAddress(note.asset),
    gross,
    blinding: word(note.blinding),
  };
}

/** Reveal a wallet-owned note opening to withdraw to the calling wallet or contract. */
export function encodePublicExit(note: ExitNote, caller: Address): Hex {
  const { reserve, asset, gross, blinding } = opening(note, caller);
  return encodeFunctionData({
    abi: chamberCalls,
    functionName: 'publicExit',
    args: [reserve, asset, gross, blinding],
  });
}

function withdrawal(request: StarkWithdrawal) {
  if (request.kind === 'publicExit') {
    const { reserve, asset, gross } = opening(request.note, request.caller);
    return { reserve, asset, gross, capApplies: false };
  }
  if (request.kind !== 'handleZkp') throw Error('Unknown withdrawal method');
  const { withdraw_to, withdraw_amount, withdraw_asset, withdraw_reserve } = request.inputs;
  withdrawalAddress(withdraw_to);
  const gross = amount(withdraw_amount);
  if (!gross) throw Error('Expected a positive withdrawal');
  return {
    reserve: withdrawalAddress(withdraw_reserve),
    asset: withdrawalAddress(withdraw_asset),
    gross,
    capApplies: true,
  };
}

/** Read policy at one block. Keep the amount, recipient and note opening local. */
export async function quoteStarkWithdrawal(client: PublicClient, chamber: Address, request: StarkWithdrawal) {
  withdrawalAddress(chamber);
  const { reserve, asset, gross, capApplies } = withdrawal(request);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const base = { address: reserve, abi: reserveCalls, blockNumber };
  const [paused, cap, feeBps, denominator, vault] = await Promise.all([
    client.readContract({ address: chamber, abi: chamberCalls, functionName: 'spendsPaused', blockNumber }),
    client.readContract({ ...base, functionName: 'assetMaxAmount', args: [asset] }),
    client.readContract({ ...base, functionName: 'feeBps' }),
    client.readContract({ ...base, functionName: 'FEE_DENOMINATOR' }),
    client.readContract({ ...base, functionName: 'feeVault' }),
  ]);
  if (paused) throw Error('Spends are paused');
  if (capApplies && cap && gross > cap) throw Error('Withdrawal exceeds the reserve cap');
  if (!denominator || feeBps > denominator) throw Error('Invalid reserve fee');
  if (feeBps && vault === zeroAddress) throw Error('Reserve fee vault is missing');
  const fee = (gross * feeBps) / denominator;
  return { blockNumber, cap, capApplies, feeBps, gross, fee, net: gross - fee };
}

/** The exact 504 bytes passed by Chamber to the verifier. */
export function encodeStarkPublic(p: SpendInputs): Hex {
  if (p.auth_done !== 0 && p.auth_done !== 1) throw Error('Invalid auth_done');
  const ad = p.auditor_data;
  if (!isHex(ad, { strict: true }) || (ad !== '0x' && ad.length !== 306))
    throw Error('Expected 0 or 152 auditor bytes');
  const value = amount(p.withdraw_amount);
  if (value) withdrawalAddress(p.withdraw_to);
  const le = Uint8Array.from({ length: 16 }, (_, i) => Number((value >> BigInt(8 * i)) & 255n));
  return concatHex([
    word(p.nullifier1),
    word(p.nullifier2),
    word(p.new_note1),
    word(p.new_note2),
    word(p.transactions_root),
    word(p.state_root),
    toHex(le),
    addr(p.withdraw_asset),
    addr(p.withdraw_reserve),
    addr(p.withdraw_to),
    word(p.tx_payload),
    word(p.owner),
    padHex(toHex(p.auth_done, { size: 1 }), { size: 8, dir: 'right' }),
    padHex(ad, { size: 152 }),
  ]);
}

/** Decode the 504-byte statement and reject non-canonical padding or amounts. */
export function decodeStarkPublic(pi: Hex): SpendInputs {
  if (!isHex(pi, { strict: true }) || pi.length !== 1010) throw Error('Expected 504 public bytes');
  const bytes = (i: number, n = 32): Hex => `0x${pi.slice(2 + 2 * i, 2 + 2 * (i + n))}`;
  let value = 0n;
  for (let i = 207; i >= 192; i--) value = (value << 8n) + BigInt(bytes(i, 1));
  const ad = bytes(352, 152);
  const p: SpendInputs = {
    nullifier1: bytes(0),
    nullifier2: bytes(32),
    new_note1: bytes(64),
    new_note2: bytes(96),
    transactions_root: bytes(128),
    state_root: bytes(160),
    withdraw_amount: value.toString(),
    withdraw_asset: bytes(208, 20),
    withdraw_reserve: bytes(232, 20),
    withdraw_to: bytes(256, 20).toLowerCase() as Address,
    tx_payload: bytes(280),
    owner: bytes(312),
    auth_done: Number(bytes(344, 1)) as 0 | 1,
    auditor_data: BigInt(ad) === 0n ? '0x' : ad,
  };
  if (encodeStarkPublic(p).toLowerCase() !== pi.toLowerCase()) throw Error('Non-canonical public padding');
  return p;
}

/** Calldata for the typed three-argument Chamber. Only a P100 proof can be encoded. */
export function encodeStarkSpend(file: SpendProof): Hex {
  const p = file.public_inputs;
  if (
    file.codec !== 'mist-evm' ||
    arguments.length !== 1 ||
    file.profile !== starkDefaultProfile ||
    !isHex(file.proof, { strict: true }) ||
    file.proof.length % 2 ||
    size(file.proof) < 80
  )
    throw Error('Wrong STARK profile, codec or proof length');
  if (encodeStarkPublic(p).toLowerCase() !== file.pi_bytes.toLowerCase())
    throw Error('Public inputs disagree with pi_bytes');
  if (BigInt(p.nullifier1) === BigInt(p.nullifier2)) throw Error('Duplicate nullifier');
  return encodeFunctionData({
    abi: chamberCalls,
    functionName: 'handleZkp',
    args: [
      file.proof,
      {
        nullifier1: BigInt(p.nullifier1),
        nullifier2: BigInt(p.nullifier2),
        newNote1: BigInt(p.new_note1),
        newNote2: BigInt(p.new_note2),
        transactionsRoot: BigInt(p.transactions_root),
        stateRoot: BigInt(p.state_root),
        withdrawAmount: amount(p.withdraw_amount),
        withdrawAsset: p.withdraw_asset,
        withdrawReserve: p.withdraw_reserve,
        withdrawTo: p.withdraw_to,
        txPayload: BigInt(p.tx_payload),
        owner: BigInt(p.owner),
        authDone: p.auth_done === 1,
      },
      p.auditor_data,
    ],
  });
}

type Reply = { result: unknown; timing: Timing; wasmSha256?: string };
async function transport(opts: Options) {
  if (opts.wasm) {
    // Snapshot the caller's bytes before the first await. The runtime loads on first use.
    const source = Uint8Array.from(opts.wasm);
    const { runtime } = await import('./runtime.js');
    const local = await runtime(source, wasmSha256, { gpu: opts.webgpu ? () => import('./gpu.js') : undefined });
    let stopped = false;
    let queue = Promise.resolve();
    return {
      send(request: { op: string; [key: string]: unknown }) {
        const next = queue.then(async () => {
          if (stopped) throw Error('Prover terminated');
          if (request.op === 'backend') return { result: local.backend() } as Reply;
          return local.call(request);
        });
        queue = next.then(
          () => {},
          () => {},
        );
        return next;
      },
      terminate() {
        stopped = true;
        local.destroy();
      },
    };
  }
  const url = opts.wasmUrl
    ? new URL(opts.wasmUrl, location.href)
    : new URL('../wasm/mist-stark.wasm', import.meta.url);
  // Bundlers copy the worker as is, so it imports the WebGPU module from a URL this module resolves.
  const gpuUrl = !opts.webgpu
    ? undefined
    : opts.gpuUrl
      ? new URL(opts.gpuUrl, location.href)
      : new URL('./stark-gpu.js', import.meta.url);
  const worker = new Worker(opts.workerUrl ?? new URL('./stark-worker.js', import.meta.url), {
    type: 'module',
  });
  const pending = new Map<number, { resolve: (x: Reply) => void; reject: (e: Error) => void }>();
  let seq = 0,
    stopped = false;
  function terminate(error = Error('Prover terminated')) {
    stopped = true;
    worker.terminate();
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }
  worker.onmessage = ({ data }) => {
    const entry = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) entry?.reject(Error(data.error));
    else entry?.resolve(data);
  };
  worker.onerror = (e) => terminate(Error(e.message || 'Worker failed to start'));
  worker.onmessageerror = () => terminate(Error('Invalid worker response'));
  const send = (request: object) =>
    new Promise<Reply>((resolve, reject) => {
      if (stopped) return reject(Error('Prover terminated'));
      const id = ++seq;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, request });
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  try {
    const init = await send({ op: 'init', url: url.href, gpuUrl: gpuUrl?.href });
    if (init.wasmSha256 !== wasmSha256) throw Error('STARK worker WASM digest mismatch');
  } catch (e) {
    terminate();
    throw e;
  }
  return { send, terminate };
}

function checked(request: SpendRequest) {
  if (request.withdraw_to !== undefined && request.withdraw_to !== zeroAddress)
    withdrawalAddress(request.withdraw_to);
  for (const note of [...request.inputs, ...request.outputs]) amount(note.amount);
  if (typeof request.registration_required !== 'boolean') throw Error('Expected registration_required');
  if ((request.ukx === undefined) !== (request.key_index === undefined))
    throw Error('Messaging requires a fresh key_index and ukx');
  if (request.ukx !== undefined && word(request.ukx) === zeroHash) throw Error('ukx must be nonzero');
  if (
    request.key_index !== undefined &&
    (!Number.isInteger(request.key_index) || request.key_index < 0 || request.key_index > 255)
  )
    throw Error('key_index must be a byte');
  const disclose = request.registration_required && request.ukx === undefined;
  if ((request.public_spend === undefined ? false : request.public_spend) !== disclose)
    throw Error('Set public_spend to true only for required registration without a key');
  if (disclose && request.inputs.some((note) => note.amount !== '0' && word(note.blinding) !== zeroHash))
    throw Error('Public spends require zero blinding on each real input');
  return request;
}
function wire(logs: Log[]) {
  return logs.map(({ address, topics, data, blockNumber, logIndex, transactionHash }) => ({
    address,
    topics,
    data,
    blockNumber: typeof blockNumber === 'bigint' ? toHex(blockNumber) : blockNumber,
    logIndex,
    transactionHash,
  }));
}

export async function loadStarkProver(opts: Options = {}) {
  if ('profile' in opts) throw Error('Unsupported STARK profile option');
  const profile = starkDefaultProfile;
  const start = performance.now();
  const { send, terminate } = await transport(opts);
  let config: Reply;
  const call = async <T>(op: string, params: object = {}) => (await send({ ...params, op })).result as T;
  try {
    config = await send({ op: 'config', profile });
    if (config.result !== starkConfigIds[profile]) throw Error('WASM configId mismatch');
  } catch (e) {
    terminate();
    throw e;
  }
  return {
    profile,
    setup: { ms: performance.now() - start, keyMs: config.timing?.phases?.key },
    terminate: () => terminate(),
    backend: () => call<Backend>('backend'),
    identity: () => call<OwnerKey>('identity'),
    chamberId: (chainId: bigint, chamber: Address) =>
      call<Hex>('chamber', { chain_id: chainId.toString(), chamber }),
    userLeaf: (owner: Hex, ukx: Hex) => call<Hex>('user', { owner: word(owner), ukx: word(ukx) }),
    note: (spec: NoteSpec) => {
      amount(spec.amount);
      word(spec.chamber_id);
      word(spec.owner);
      if (spec.blinding) word(spec.blinding);
      return call<Note>('note', { ...spec });
    },
    trees: (chamber: Address, reserve: Address, logs: Log[]) =>
      call<Trees>('trees', { chamber, reserve, logs: wire(logs) }),
    audit: (chamber: Address, custody: Hex, members: { owner: Hex; ukx: Hex }[], logs: Log[]) =>
      call<AuditReport>('audit', { chamber, custody, members, logs: wire(logs) }),
    preview: (request: SpendRequest) => call<SpendInputs>('preview', { request: checked(request) }),
    verify: (proof: SpendProof) => call<{ valid: boolean; error?: string }>('verify', { proof, profile }),
    async prove(request: SpendRequest) {
      const { result, timing } = await send({ op: 'prove', request: checked(request), profile });
      const proof = result as SpendProof;
      proof.prove_seconds = timing.ms / 1000;
      const data = encodeStarkSpend(proof);
      return { proof, data, timing };
    },
  };
}
export type StarkProver = Awaited<ReturnType<typeof loadStarkProver>>;

/** `MistSpendVerifier.profile()`. */
type VerifierProfile = {
  airId: Hex;
  preprocessedRoot: Hex;
  interactionPowBits: number;
  compositionPowBits: number;
  pcs: {
    powBits: number;
    fri: { logBlowupFactor: number; logLastLayerDegreeBound: number; nQueries: number; foldStep: number };
    minLiftingLogSize: number;
  };
};
function sameProfile(a: VerifierProfile, b: VerifierProfile) {
  const flat = (p: VerifierProfile) =>
    [
      p.airId.toLowerCase(),
      p.preprocessedRoot.toLowerCase(),
      p.interactionPowBits,
      p.compositionPowBits,
      p.pcs.powBits,
      p.pcs.fri.logBlowupFactor,
      p.pcs.fri.logLastLayerDegreeBound,
      p.pcs.fri.nQueries,
      p.pcs.fri.foldStep,
      p.pcs.minLiftingLogSize,
    ].join();
  return flat(a) === flat(b);
}

/** Reconstruct every tree at one block and compare it to the deployed system. */
export async function readStarkState(
  client: PublicClient,
  prover: StarkProver,
  chamber: Address,
  reserve: Address,
  fromBlock = 0n,
) {
  if (prover.profile !== starkDefaultProfile) throw Error('Unsupported STARK profile');
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const base = { address: chamber, abi: chamberCalls, blockNumber };
  const pool = { address: reserve, abi: reserveCalls, blockNumber };
  const [chain, verifier, id, txRoot, stateRoot, userRoot, registrationRequired, events] = await Promise.all([
    client.getChainId(),
    client.readContract({ ...base, functionName: 'verifier' }),
    client.readContract({ ...base, functionName: 'chamberId' }),
    client.readContract({ ...base, functionName: 'merkleRoot' }),
    client.readContract({ ...base, functionName: 'zkStateRoot' }),
    client.readContract({ ...pool, functionName: 'registeredUsersRoot' }),
    client.readContract({ ...pool, functionName: 'registrationRequired' }),
    client.getLogs({ address: [chamber, reserve], fromBlock, toBlock: blockNumber }),
  ]);
  const at = { address: verifier, abi: mistSpendVerifierCalls, blockNumber } as const;
  // The config ID leaves out the preprocessed root and the round proof-of-work bits.
  const [config, profile] = await Promise.all([
    client.readContract({ ...at, functionName: 'configId' }),
    client.readContract({ ...at, functionName: 'profile' }),
  ]);
  if (config !== starkConfigIds[starkDefaultProfile] || !sameProfile(profile, starkProfiles[starkDefaultProfile]))
    throw Error('Wrong verifier profile');
  const chamberId = await prover.chamberId(BigInt(chain), chamber);
  if (BigInt(chamberId) !== id) throw Error('Wrong Chamber or chain');
  const logs = events.filter((l) => !l.removed);
  const trees = await prover.trees(chamber, reserve, logs);
  const entry = trees.state.reserves?.find((r) => r.reserve.toLowerCase() === reserve.toLowerCase());
  if (
    !entry ||
    typeof registrationRequired !== 'boolean' ||
    entry.registration_required !== registrationRequired ||
    BigInt(entry.users_root) !== userRoot ||
    BigInt(trees.notes.root) !== txRoot ||
    BigInt(trees.state.root) !== stateRoot ||
    BigInt(trees.users.root) !== userRoot
  )
    throw Error('Incomplete or inconsistent event history');
  return {
    blockNumber,
    verifier,
    chamberId,
    trees,
    logs,
    request: {
      tx_leaves: trees.notes.leaves,
      users_leaves: trees.users.leaves,
      zkstate_leaves: trees.state.leaves,
      reserve_config: entry.reserve_config,
      registration_required: registrationRequired,
    },
  };
}
