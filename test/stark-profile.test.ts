// The STwo profiles the package proves under and the verifier it accepts.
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
  starkChamberAbi,
  starkConfigIds,
  starkDefaultProfile,
  DEPLOYMENTS,
  starkMistSpendVerifierAbi,
  starkProfiles,
} from '../src/stark/index.js';
import type { Address, Hex, PublicClient } from 'viem';
import type { Profile, SpendInputs, SpendProof, SpendRequest, StarkProver } from '../src/stark/index.js';
import { runtime, wasmSha256 } from '../src/stark/runtime.js';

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
  it('proves under P100 by default and names P100 and P128C only', () => {
    expect(starkDefaultProfile).toBe('P100');
    expect(Object.keys(starkConfigIds)).toEqual(['P100', 'P128C']);
    expect(Object.keys(starkProfiles)).toEqual(['P100', 'P128C']);
    expect(starkProfiles.P100.pcs.fri.nQueries).toBe(19);
    expect(starkProfiles.P100.interactionPowBits).toBe(0);
    expect(starkProfiles.P100.compositionPowBits).toBe(0);
    expect(starkProfiles.P128C.interactionPowBits).toBe(26);
  });

  it('pins the WASM manifest to the same profiles', () => {
    expect(manifest.defaultProfile).toBe(starkDefaultProfile);
    for (const [name, id] of Object.entries(starkConfigIds)) {
      expect(manifest.profiles[name].configId).toBe(id);
      expect(manifest.profiles[name].airId).toBe(starkProfiles[name as Profile].airId);
      expect(manifest.profiles[name].preprocessedRoot).toBe(starkProfiles[name as Profile].preprocessedRoot);
    }
    expect(Object.keys(manifest.profiles)).toEqual(Object.keys(starkConfigIds));
  });

  it('runs a WASM keyed to the same config IDs', async () => {
    const engine = await runtime(new Uint8Array(readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url))), false);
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

  it('refuses a proof of another profile', () => {
    expect(() => encodeStarkSpend(spend('P128C'))).toThrow(/profile/);
    expect(() => encodeStarkSpend(spend('P100'), 'P128C')).toThrow(/profile/);
    expect(() => encodeStarkSpend({ ...spend('P100'), profile: 'P128J' as Profile }, 'P128J' as Profile)).toThrow(
      /profile/,
    );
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

  it.each(['P100', 'P128C'] as const)('encodes a %s prover\'s proof under its own profile', async (profile) => {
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
    const prover = await loadStarkProver({ profile });
    try {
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

  function chain(config: Hex, profile: object) {
    const reads: Record<string, unknown> = {
      verifier,
      chamberId: 9n,
      merkleRoot: 5n,
      zkStateRoot: 5n,
      registeredUsersRoot: 5n,
      configId: config,
      profile,
    };
    return {
      getBlockNumber: async () => 100n,
      getChainId: async () => 11155111,
      getLogs: async () => [],
      readContract: async ({ functionName }: { functionName: string }) => reads[functionName],
    } as unknown as PublicClient;
  }
  const prover = {
    profile: 'P100',
    chamberId: async () => toHex(9n, { size: 32 }),
    trees: async () => ({
      notes: { leaves: [], root },
      users: { leaves: [], root },
      state: {
        leaves: [],
        root,
        reserves: [{ reserve, reserve_config: root, users_root: root, leaf: root, index: 0 }],
      },
    }),
  } as unknown as StarkProver;

  it('accepts the verifier of the prover profile', async () => {
    const state = await readStarkState(chain(starkConfigIds.P100, starkProfiles.P100), prover, chamber, reserve);
    expect(state.verifier).toBe(verifier);
  });

  it('refuses a verifier of another profile', async () => {
    await expect(
      readStarkState(chain(starkConfigIds.P128C, starkProfiles.P128C), prover, chamber, reserve),
    ).rejects.toThrow(/Wrong verifier profile/);
  });

  it.each([
    ['preprocessed root', { preprocessedRoot: toHex(1n, { size: 32 }) }],
    ['interaction proof of work', { interactionPowBits: 26 }],
    ['composition proof of work', { compositionPowBits: 12 }],
    ['AIR ID', { airId: starkProfiles.P128C.airId }],
  ])('refuses the P100 config ID with another %s', async (_, change) => {
    const profile = { ...starkProfiles.P100, ...change };
    await expect(readStarkState(chain(starkConfigIds.P100, profile), prover, chamber, reserve)).rejects.toThrow(
      /Wrong verifier profile/,
    );
  });

  it("refuses the P100 profile under another profile's config ID", async () => {
    await expect(
      readStarkState(chain(starkConfigIds.P128C, starkProfiles.P100), prover, chamber, reserve),
    ).rejects.toThrow(/Wrong verifier profile/);
  });

  it('refuses the P100 config ID with another PCS config', async () => {
    const pcs = { ...starkProfiles.P100.pcs, fri: { ...starkProfiles.P100.pcs.fri, nQueries: 26 } };
    await expect(
      readStarkState(chain(starkConfigIds.P100, { ...starkProfiles.P100, pcs }), prover, chamber, reserve),
    ).rejects.toThrow(/Wrong verifier profile/);
  });
});

describe('published books', () => {
  it('ship the Sepolia P100 deployment', () => {
    const book = DEPLOYMENTS[11155111]!;
    expect(book.profile).toEqual({ name: 'P100', configId: starkConfigIds.P100 });
    expect(book.verifier).toBe('0x32F7403A6490F2F15A072495534CD11926D16875');
    expect(book.chamber).toBe('0x7559bBB08ACAE8232823dF9dc6a91c44E5158e5A');
  });

  it('name a profile this package proves under, with its config ID', () => {
    for (const book of Object.values(DEPLOYMENTS)) {
      expect(Object.keys(starkConfigIds)).toContain(book!.profile.name);
      expect(book!.profile.configId).toBe(starkConfigIds[book!.profile.name as Profile]);
    }
  });
});
