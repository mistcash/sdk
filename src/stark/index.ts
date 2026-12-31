import { concatHex, encodeFunctionData, isAddress, isHex, padHex, size, toHex, zeroAddress } from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import {
  chamberCalls,
  mistSpendVerifierCalls,
  reserveCalls,
  starkConfigIds,
  starkDefaultProfile,
  starkProfiles,
} from './bindings.generated.js';
import { amount, withdrawalAddress, word } from './fields.js';
import { openTransport } from './transport.js';
import type { Reply } from './transport.js';
import type { Backend } from './runtime.js';
export { starkConfigIds, starkDefaultProfile, starkProfiles } from './bindings.generated.js';
export { quoteStarkWithdrawal } from './withdrawal.js';
export type { StarkWithdrawal } from './withdrawal.js';
export { encodeRelay, relayPayload, withRelayFee } from './relay.js';
export type { RelayFee, RelayTerms } from './relay.js';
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
  users_leaves?: Hex[];
  /** The key that encrypts the message: registered where the reserve requires it, else a fresh random one per spend. */
  ukx?: Hex;
  key_index?: number;
  /** Consent to a spend without `ukx`. It publishes the owner, notes and amounts. */
  public_spend?: boolean;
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
    reserves?: { reserve: Address; reserve_config: Hex; users_root: Hex; leaf: Hex; index: number }[];
  };
};
export type AuditReport = {
  unknown: Hex[];
  messages: Array<{
    tx_key: Hex;
    member: Hex;
    key_index: number;
    /** The notes the spend consumed. */
    in1_note: Hex;
    in2_note: Hex;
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
function addr(v: Address) {
  if (!isAddress(v, { strict: false })) throw Error('Expected an EVM address');
  return padHex(v, { size: 24, dir: 'right' });
}
export function walletOwner(wallet: Address): Hex {
  if (typeof wallet !== 'string' || !isAddress(wallet)) throw Error('Invalid wallet address');
  return padHex(wallet, { size: 32 });
}

/** The exact 568 bytes passed by Chamber to the verifier. */
export function encodeStarkPublic(p: SpendInputs): Hex {
  if (p.auth_done !== 0 && p.auth_done !== 1) throw Error('Invalid auth_done');
  const ad = p.auditor_data;
  if (!isHex(ad, { strict: true }) || (ad !== '0x' && ad.length !== 434))
    throw Error('Expected 0 or 216 auditor bytes');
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
    padHex(ad, { size: 216 }),
  ]);
}

/** Decode the 568-byte statement and reject non-canonical padding or amounts. */
export function decodeStarkPublic(pi: Hex): SpendInputs {
  if (!isHex(pi, { strict: true }) || pi.length !== 1138) throw Error('Expected 568 public bytes');
  const bytes = (i: number, n = 32): Hex => `0x${pi.slice(2 + 2 * i, 2 + 2 * (i + n))}`;
  let value = 0n;
  for (let i = 207; i >= 192; i--) value = (value << 8n) + BigInt(bytes(i, 1));
  const ad = bytes(352, 216);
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

function checked(request: SpendRequest) {
  if (request.withdraw_to !== undefined && request.withdraw_to !== zeroAddress)
    withdrawalAddress(request.withdraw_to);
  for (const note of [...request.inputs, ...request.outputs]) amount(note.amount);
  const { ukx, key_index, public_spend } = request;
  if ((ukx === undefined) !== (key_index === undefined)) throw Error('ukx and key_index come together');
  if (ukx !== undefined && BigInt(word(ukx)) === 0n) throw Error('ukx must be nonzero');
  if (key_index !== undefined && (!Number.isInteger(key_index) || key_index < 0 || key_index > 255))
    throw Error('key_index must be a byte');
  if (public_spend && ukx !== undefined) throw Error('public_spend and ukx are mutually exclusive');
  if (public_spend && request.inputs[0].owner.toLowerCase() !== request.inputs[1].owner.toLowerCase())
    throw Error('A public spend needs both inputs to have one owner');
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
  const { send, terminate } = await openTransport(opts);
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
  const [chain, verifier, id, txRoot, stateRoot, userRoot, events] = await Promise.all([
    client.getChainId(),
    client.readContract({ ...base, functionName: 'verifier' }),
    client.readContract({ ...base, functionName: 'chamberId' }),
    client.readContract({ ...base, functionName: 'merkleRoot' }),
    client.readContract({ ...base, functionName: 'zkStateRoot' }),
    client.readContract({
      address: reserve,
      abi: reserveCalls,
      functionName: 'registeredUsersRoot',
      blockNumber,
    }),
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
  const listed = trees.state.reserves ?? [];
  const entry = listed.find((r) => r.reserve.toLowerCase() === reserve.toLowerCase());
  // A zkState leaf commits to an effective users root: 0 while registration is off, 1 while it is on
  // with no users, else the reserve's users root. Check every reserve at the same block.
  const policy = await Promise.all(
    listed.map(async (r) => {
      const at = { address: r.reserve, abi: reserveCalls, blockNumber } as const;
      const [required, root] = await Promise.all([
        client.readContract({ ...at, functionName: 'registrationRequired' }),
        r === entry
          ? userRoot
          : client.readContract({ ...at, functionName: 'registeredUsersRoot' }),
      ]);
      const effective = required ? root || 1n : 0n;
      return { reserve: r.reserve, registration_required: required, consistent: BigInt(r.users_root) === effective };
    }),
  );
  if (
    !entry ||
    policy.some((r) => !r.consistent) ||
    BigInt(trees.notes.root) !== txRoot ||
    BigInt(trees.state.root) !== stateRoot ||
    BigInt(trees.users.root) !== userRoot
  )
    throw Error('Incomplete or inconsistent event history');
  const registration_required = policy.find((r) => r.reserve.toLowerCase() === reserve.toLowerCase())!.registration_required;
  return {
    blockNumber,
    verifier,
    chamberId,
    trees,
    logs,
    registration_required,
    reserves: policy.map(({ reserve, registration_required }) => ({ reserve, registration_required })),
    request: {
      tx_leaves: trees.notes.leaves,
      users_leaves: trees.users.leaves,
      zkstate_leaves: trees.state.leaves,
      reserve_config: entry.reserve_config,
    },
  };
}
