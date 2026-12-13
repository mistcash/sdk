// Contract surface. The ABIs are generated from `mistcash/core` by
// `npm run abis` (scripts/sync-abis.mjs, `forge inspect <contract> abi`) into
// abis.generated.ts; nothing here is hand-written. `npm run abis:check` fails
// when they drift from core. The SDK imports viem for encoding and keccak
// (identity, pq, client), but the ChainAdapter keeps it independent of any
// one client library for transport.

import { keccak256, toHex } from 'viem';
import type { Hex } from './types.js';
import { abisHumanReadable, coreAbiHumanReadable, screeningAbiHumanReadable } from './abis.generated.js';
import { DEPLOYMENTS, STARK_DEPLOYMENTS } from './deployments.generated.js';

/**
 * Deposit screening (core#157): a reserve's screener approves queued
 * deposits into the tx tree; depositors reclaim pending or rejected ones.
 */
export const SCREENING_ABI = screeningAbiHumanReadable;

/**
 * The reads and writes a host's ChainAdapter needs for MistClient and the
 * playground, across Chamber, Reserve, the registrar and the token.
 */
export const CORE_ABI = [...coreAbiHumanReadable, ...SCREENING_ABI] as const;

/** Full per-contract decoding surface, as human-readable signatures. */
export const ABIS = abisHumanReadable;

/**
 * A Reserve permission. The reserve's admin holds every one and grants or
 * revokes them; each can be held by any number of accounts.
 * - `ASSETS`: list assets and set their minimum deposit (`setAssetMinDeposit`)
 * - `USERS`: add and remove users; registrar signers and the registrar need it
 * - `METADATA`: rotate the auditor key (`updateAuditorKey`)
 * - `SCREENING`: set the deposit screener (`setReserveScreener`)
 */
export type ReserveRole = 'ASSETS' | 'USERS' | 'METADATA' | 'SCREENING';

/** Each role's `bytes32` id: `keccak256(name)`, as `Reserve` declares it. */
export const RESERVE_ROLES: Readonly<Record<ReserveRole, Hex>> = {
  ASSETS: keccak256(toHex('ASSETS')),
  USERS: keccak256(toHex('USERS')),
  METADATA: keccak256(toHex('METADATA')),
  SCREENING: keccak256(toHex('SCREENING')),
};

/** Deployment address book (`core-deploy/dist/deployments/*.json`). */
export interface AddressBook {
  chamber: Hex;
  registrar: Hex;
  reserve: Hex;
  token: Hex;
  verifier: Hex;
}

/** A published deployment: its address book plus the linked libraries. */
export interface Deployment extends AddressBook {
  libraries: { Poseidon2: Hex; ReserveDeployer: Hex };
}

/**
 * Published deployments by chain id, generated from `mistcash/core`
 * deployments/<chainId>.json by `npm run deployments`.
 */
export { DEPLOYMENTS };

/** The published deployment on `chainId`, or undefined. */
export function getDeployment(chainId: number): Deployment | undefined {
  return (DEPLOYMENTS as Readonly<Record<number, Deployment>>)[chainId];
}

/** A published STwo deployment: the P128C verifier, its modules and the blocks it spans. */
export interface StarkDeployment extends AddressBook {
  chamberImplementation: Hex;
  defaultReserve: Hex;
  feeVault: Hex;
  usdc: Hex;
  usdt: Hex;
  weth: Hex;
  verifierModules: { StwoFriModule: Hex; StwoPcsModule: Hex; SpendAirModule: Hex };
  libraries: { ReserveDeployer: Hex };
  /** The block of the first deployment transaction, where event readers start. */
  deployBlock: number;
  /** The block of the last deployment transaction. */
  readyBlock: number;
}

/**
 * Published STwo deployments by chain id, generated from `mistcash/core`
 * deployments/stark/<chainId>.json by `npm run deployments`.
 */
export { STARK_DEPLOYMENTS };

/** The published STwo deployment on `chainId`, or undefined. */
export function getStarkDeployment(chainId: number): StarkDeployment | undefined {
  return (STARK_DEPLOYMENTS as Readonly<Record<number, StarkDeployment>>)[chainId];
}

/** The 14 public inputs of `handleZkp`, in order (`explorer.js` PUBLIC_INPUTS). */
export const PUBLIC_INPUTS = [
  ['nullifier1', 'burns an input note, without naming it'],
  ['nullifier2', 'burns the second input, or a dummy'],
  ['newNote1', 'a new note hash'],
  ['newNote2', 'a new note hash, often the change'],
  ['transactionsRoot', 'a note tree root the proof was made against'],
  ['stateRoot', 'the zkState root: reserve membership'],
  ['withdrawAmount', 'public, 0 unless withdrawing'],
  ['withdrawAsset', 'the token withdrawn'],
  ['withdrawReserve', 'the reserve paying out'],
  ['withdrawTo', 'the public recipient'],
  ['txPayload', 'free metadata the prover may bind; the playground leaves it 0'],
  ['owner', "the notes' owner: the same on every spend by one identity"],
  ['authDone', '1: the proof authorizes the spend; 0: the owner submits it'],
  ['auditorCommitments', "fold of the outputs encrypted for the reserve's manager, 0 at a reserve without members"],
] as const;
