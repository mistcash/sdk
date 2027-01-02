// The one STwo profile the package proves under, P100, and the verifier it accepts.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeErrorResult,
  decodeFunctionData,
  encodeErrorResult,
  slice,
  toFunctionSelector,
  toHex,
} from 'viem';
import {
  encodeStarkSpend,
  loadStarkProver,
  readStarkState,
  starkConfigIds,
  starkDefaultProfile,
  DEPLOYMENTS,
  starkProfiles,
} from '../src/stark/index.js';
import * as sdk from '../src/stark/index.js';
import * as abi from '../src/stark/abi.generated.js';
import { starkChamberAbi, starkMistSpendVerifierAbi } from '../src/stark/abi.generated.js';
import { chamberCalls, mistSpendVerifierCalls, reserveCalls } from '../src/stark/bindings.generated.js';
import type { Address, Hex, PublicClient } from 'viem';
import type { Profile, SpendInputs, SpendProof, SpendRequest, StarkProver } from '../src/stark/index.js';
import { sha256 as wasmSha256 } from '../wasm/stark.json';
import { runtime } from '../src/stark/runtime.js';

const vectors = JSON.parse(
  readFileSync(new URL('./stark-vectors.json', import.meta.url), 'utf8'),
) as (SpendInputs & Pick<SpendProof, 'pi_bytes'>)[];
const manifest = JSON.parse(readFileSync(new URL('../wasm/stark.json', import.meta.url), 'utf8'));

function spend(profile: Profile): SpendProof {
  const { pi_bytes, ...public_inputs } = vectors[1];
  return { profile, codec: 'mist-evm', proof: toHex(7, { size: 80 }), pi_bytes, public_inputs, prove_seconds: 0 };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('profiles', () => {
  it('names P100 only and proves under it by default', () => {
    expect(starkDefaultProfile).toBe('P100');
    expect(Object.keys(starkConfigIds)).toEqual(['P100']);
    expect(Object.keys(starkProfiles)).toEqual(['P100']);
    expect(starkProfiles.P100.pcs.fri.nQueries).toBe(19);
    expect(starkProfiles.P100.interactionPowBits).toBe(0);
    expect(starkProfiles.P100.compositionPowBits).toBe(0);
  });

  it('pins the WASM manifest to the same profile', () => {
    expect(manifest.defaultProfile).toBe(starkDefaultProfile);
    for (const [name, id] of Object.entries(starkConfigIds)) {
      expect(manifest.profiles[name].configId).toBe(id);
      expect(manifest.profiles[name].airId).toBe(starkProfiles[name as Profile].airId);
      expect(manifest.profiles[name].preprocessedRoot).toBe(starkProfiles[name as Profile].preprocessedRoot);
    }
    expect(Object.keys(manifest.profiles)).toEqual(Object.keys(starkConfigIds));
  });

  it('runs a WASM keyed to the same config ID', async () => {
    const engine = await runtime(new Uint8Array(readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url))), wasmSha256);
    try {
      for (const [profile, id] of Object.entries(starkConfigIds))
        expect((await engine.call({ op: 'config', profile })).result).toBe(id);
      await expect(engine.call({ op: 'config', profile: 'P128J' })).rejects.toThrow(/unknown profile/);
    } finally {
      engine.destroy();
    }
  }, 30_000);

  it('encodes a P100 spend for handleZkp', () => {
    const data = encodeStarkSpend(spend('P100'));
    const handleZkp = starkChamberAbi.find((x) => x.type === 'function' && x.name === 'handleZkp')!;
    expect(slice(data, 0, 4)).toBe(toFunctionSelector(handleZkp));
    const { functionName, args } = decodeFunctionData({ abi: starkChamberAbi, data });
    expect(functionName).toBe('handleZkp');
    expect(args[0]).toBe(spend('P100').proof);
  });

  it('refuses another proof profile and removed encoder options', () => {
    expect(() => encodeStarkSpend(spend('P128C' as Profile))).toThrow(/profile/);
    // @ts-expect-error Encoding takes a proof only, even for P100.
    expect(() => encodeStarkSpend(spend('P100'), 'P100')).toThrow(/profile/);
    // @ts-expect-error An extra argument cannot override the proof profile.
    expect(() => encodeStarkSpend(spend('P128C' as Profile), 'P128C')).toThrow(/profile/);
    expect(() => encodeStarkSpend({ ...spend('P100'), profile: 'P128J' as Profile })).toThrow(/profile/);
  });

  it.each(['P100', 'P128C', 'P128J', 'p100', '', 'toString'])('refuses a profile option (%j) before starting a worker', async (profile) => {
    const start = vi.fn();
    vi.stubGlobal('Worker', class {
      constructor() {
        start();
      }
    });
    // @ts-expect-error The prover has no selectable profile.
    await expect(loadStarkProver({ profile })).rejects.toThrow(/Unsupported STARK profile/);
    expect(start).not.toHaveBeenCalled();
  });

  it('calls only fragments identical to the full contract ABIs', () => {
    for (const [calls, full] of [
      [chamberCalls, abi.starkChamberAbi],
      [reserveCalls, abi.starkReserveAbi],
      [mistSpendVerifierCalls, abi.starkMistSpendVerifierAbi],
    ] as const) {
      expect(calls.length).toBeGreaterThan(0);
      for (const item of calls)
        expect(full.filter((x) => x.type === 'function' && x.name === item.name)).toEqual([item]);
    }
    expect(chamberCalls.map((x) => x.name)).toContain('handleZkp');
  });

  it('keeps the full contract ABIs out of the main entry', () => {
    for (const name of Object.keys(abi)) expect(sdk).not.toHaveProperty(name);
  });

  it('decodes the verifier and module errors', () => {
    for (const errorName of [
      'OodsNotMatching',
      'InteractionProofOfWork',
      'MerkleInvalidLength',
      'FriInvalidLength',
      'PcsInvalidLength',
      'CircleInvalidQueries',
      'StarkProofTooShort',
      'ProofTooShort',
      'ModuleMismatch',
    ] as const) {
      const data = encodeErrorResult({ abi: starkMistSpendVerifierAbi, errorName });
      expect(decodeErrorResult({ abi: starkMistSpendVerifierAbi, data }).errorName).toBe(errorName);
    }
  });

  it('loads a P100 prover by default and encodes its proof', async () => {
    const profile = 'P100';
    vi.stubGlobal(
      'Worker',
      class {
        onmessage!: (event: unknown) => void;
        terminate() {}
        postMessage({ id, request }: { id: number; request: { op: string; profile?: string } }) {
          const result =
            request.op === 'config' ? starkConfigIds[request.profile as Profile] : request.op === 'prove' ? spend(profile) : {};
          this.onmessage({ data: { id, result, wasmSha256, timing: { ms: 1, phases: {} } } });
        }
      },
    );
    const prover = await loadStarkProver();
    try {
      expect(prover.profile).toBe('P100');
      const note = { amount: '1' } as SpendRequest['inputs'][0];
      const request = {
        inputs: [note, note],
        outputs: [note, note],
        auth_done: false,
        tx_leaves: [],
        zkstate_leaves: [],
        reserve_config: toHex(1, { size: 32 }),
      } as SpendRequest;
      const { data } = await prover.prove(request);
      expect(decodeFunctionData({ abi: starkChamberAbi, data }).functionName).toBe('handleZkp');
    } finally {
      prover.terminate();
    }
  });
});

describe('readStarkState', () => {
  const chamber = '0x00000000000000000000000000000000000000c1' as Address;
  const reserve = '0x00000000000000000000000000000000000000e1' as Address;
  const verifier = '0x00000000000000000000000000000000000000f1' as Address;
  const root = toHex(5n, { size: 32 });

  function chain(config: Hex, profile: object, extra: Record<string, unknown> = {}) {
    const reads: Record<string, unknown> = {
      verifier,
      chamberId: 9n,
      merkleRoot: 5n,
      zkStateRoot: 5n,
      registeredUsersRoot: 5n,
      registrationRequired: true,
      configId: config,
      profile,
      ...extra,
    };
    return {
      getBlockNumber: async () => 100n,
      getChainId: async () => 11155111,
      getLogs: async () => [],
      readContract: async ({ functionName }: { functionName: string }) => reads[functionName],
    } as unknown as PublicClient;
  }
  // The tree's users_root is the effective root the zkState leaf commits to.
  const proverWith = (usersRoot: bigint, tree = 5n) =>
    ({
      profile: 'P100',
      chamberId: async () => toHex(9n, { size: 32 }),
      trees: async () => ({
        notes: { leaves: [], root },
        users: { leaves: [], root: toHex(tree, { size: 32 }) },
        state: {
          leaves: [],
          root,
          reserves: [{ reserve, reserve_config: root, users_root: toHex(usersRoot, { size: 32 }), leaf: root, index: 0 }],
        },
      }),
    }) as unknown as StarkProver;
  const prover = proverWith(5n);
  const read = (extra: Record<string, unknown>, p: StarkProver) =>
    readStarkState(chain(starkConfigIds.P100, starkProfiles.P100, extra), p, chamber, reserve);

  it('accepts the P100 verifier', async () => {
    const state = await readStarkState(chain(starkConfigIds.P100, starkProfiles.P100), prover, chamber, reserve);
    expect(state.verifier).toBe(verifier);
    expect(state.registration_required).toBe(true);
    expect(state.reserves).toEqual([{ reserve, registration_required: true }]);
  });

  it('checks the effective users root: 0 when registration is off', async () => {
    const off = { registrationRequired: false };
    expect((await read(off, proverWith(0n))).registration_required).toBe(false);
    await expect(read(off, proverWith(5n))).rejects.toThrow(/inconsistent/);
    await expect(read(off, proverWith(1n))).rejects.toThrow(/inconsistent/);
  });

  it('checks the effective users root: 1 when registration is on with no users', async () => {
    const empty = { registrationRequired: true, registeredUsersRoot: 0n };
    expect((await read(empty, proverWith(1n, 0n))).registration_required).toBe(true);
    await expect(read(empty, proverWith(0n, 0n))).rejects.toThrow(/inconsistent/);
  });

  it('checks the effective users root: the real root when registration is on with users', async () => {
    expect((await read({}, proverWith(5n))).registration_required).toBe(true);
    await expect(read({}, proverWith(1n))).rejects.toThrow(/inconsistent/);
    await expect(read({}, proverWith(0n))).rejects.toThrow(/inconsistent/);
    await expect(read({}, proverWith(6n))).rejects.toThrow(/inconsistent/);
  });

  it('still compares the users tree with the registered users root', async () => {
    await expect(read({}, proverWith(5n, 6n))).rejects.toThrow(/inconsistent/);
  });

  it('refuses a prover of another profile before reading the chain', async () => {
    const client = chain(starkConfigIds.P100, starkProfiles.P100);
    const read = vi.spyOn(client, 'getBlockNumber');
    for (const profile of ['P128C', 'toString'])
      await expect(
        readStarkState(client, { ...prover, profile } as unknown as StarkProver, chamber, reserve),
      ).rejects.toThrow(/Unsupported STARK profile/);
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses another config ID with the P100 profile', async () => {
    await expect(
      readStarkState(chain(toHex(1n, { size: 32 }), starkProfiles.P100), prover, chamber, reserve),
    ).rejects.toThrow(/Wrong verifier profile/);
  });

  const { pcs } = starkProfiles.P100;
  it.each([
    ['AIR ID', { airId: toHex(1n, { size: 32 }) }],
    ['preprocessed root', { preprocessedRoot: toHex(1n, { size: 32 }) }],
    ['interaction proof of work', { interactionPowBits: 26 }],
    ['composition proof of work', { compositionPowBits: 12 }],
    ['query proof of work', { pcs: { ...pcs, powBits: 20 } }],
    ['blowup', { pcs: { ...pcs, fri: { ...pcs.fri, logBlowupFactor: 2 } } }],
    ['last layer bound', { pcs: { ...pcs, fri: { ...pcs.fri, logLastLayerDegreeBound: 3 } } }],
    ['query count', { pcs: { ...pcs, fri: { ...pcs.fri, nQueries: 26 } } }],
    ['fold step', { pcs: { ...pcs, fri: { ...pcs.fri, foldStep: 1 } } }],
    ['lifting floor', { pcs: { ...pcs, minLiftingLogSize: 1 } }],
  ])('refuses the P100 config ID with another %s', async (_, change) => {
    const profile = { ...starkProfiles.P100, ...change };
    await expect(readStarkState(chain(starkConfigIds.P100, profile), prover, chamber, reserve)).rejects.toThrow(
      /Wrong verifier profile/,
    );
  });
});

describe('published books', () => {
  it('ship the Sepolia P100 deployment', () => {
    const book = DEPLOYMENTS[11155111]!;
    expect(book.profile).toEqual({ name: 'P100', configId: starkConfigIds.P100 });
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    for (const address of [book.verifier, book.chamber, book.defaultReserve, book.reserve])
      expect(readme).toContain('| `' + address + '` |');
    expect(readme).toContain('`deployBlock` (' + book.deployBlock + ')');
  });

  it('name P100 with its config ID', () => {
    for (const book of Object.values(DEPLOYMENTS))
      expect(book!.profile).toEqual({ name: 'P100', configId: starkConfigIds.P100 });
  });
});
