import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildSpendRequest, serializeSpendRequest, type SpendResult } from '../src/proving.js';
import { WASM_FILE, WASM_EXEC, hasWasm, missingWasm, SYNC_HINT } from './helpers/artifacts.js';

type SpendFn = (json: string) => SpendResult;
type HashFn = (a: string, b: string) => string;
type Hash3Fn = (a: string, b: string, c: string) => string;
type DecryptFn = (ukx: string, commitments: string[]) => { keyIndex: number; plaintext: string[] } | null;

let spend: SpendFn | undefined;
let hash2: HashFn | undefined;
let hash3: Hash3Fn | undefined;
let decrypt: DecryptFn | undefined;

beforeAll(async () => {
  if (!hasWasm) return;
  createRequire(import.meta.url)(WASM_EXEC);
  const Go = (globalThis as Record<string, unknown>).Go as new () => { importObject: WebAssembly.Imports; run: (i: WebAssembly.Instance) => void };
  const go = new Go();
  const wasmBuffer = readFileSync(WASM_FILE);
  const { instance } = await WebAssembly.instantiate(wasmBuffer, go.importObject);
  go.run(instance);
  const g = globalThis as Record<string, unknown>;
  spend = g.spend as SpendFn;
  hash2 = g.hash2 as HashFn;
  hash3 = g.hash3 as Hash3Fn;
  decrypt = g.decrypt as DecryptFn;
});

describe('wasm integration', () => {
  it.skipIf(!hasWasm)('hash2 returns a decimal string', () => {
    if (!hash2) throw new Error('wasm not loaded');
    const result = hash2('1', '2');
    expect(result).toMatch(/^\d+$/);
  });

  it.skipIf(!hasWasm)('spend reaches the circuit (not a parse error)', () => {
    if (!spend || !hash2) throw new Error('wasm not loaded');
    const req = buildSpendRequest({
      chainId: '31337',
      chamber: '0x1111111111111111111111111111111111111111' as const,
      reserve: '0x3333333333333333333333333333333333333333' as const,
      token: '0x4444444444444444444444444444444444444444' as const,
      reserveConfig: hash2('789', '987'),
      owner: '100',
      ownerSecret: '12345',
      userKeyExchange: '0',
      keyIndex: 0,
      inputs: [{ Blinding: '42', Amount: 1000n }],
      outputs: [
        { id: null, Owner: '0', Blinding: '1', Amount: 500n },
        { id: null, Owner: '0', Blinding: '2', Amount: 500n },
      ],
      withdraw: 0n,
      withdrawTo: '0',
      txLeaves: ['1', '0'],
      stateLeaves: ['1'],
      userLeaves: [],
    });
    const res = spend(serializeSpendRequest(req));
    expect(res.status).toBe('error');
    expect((res as { error?: string }).error).not.toMatch(/Failed to parse|cannot unmarshal/);
  });

  it.skipIf(!hasWasm)('mutation: string amount fails with cannot unmarshal', () => {
    if (!spend || !hash2) throw new Error('wasm not loaded');
    const req = buildSpendRequest({
      chainId: '31337',
      chamber: '0x1111111111111111111111111111111111111111' as const,
      reserve: '0x3333333333333333333333333333333333333333' as const,
      token: '0x4444444444444444444444444444444444444444' as const,
      reserveConfig: hash2('789', '987'),
      owner: '100',
      ownerSecret: '12345',
      userKeyExchange: '0',
      keyIndex: 0,
      inputs: [{ Blinding: '42', Amount: 1000n }],
      outputs: [
        { id: null, Owner: '0', Blinding: '1', Amount: 500n },
        { id: null, Owner: '0', Blinding: '2', Amount: 500n },
      ],
      withdraw: 0n,
      withdrawTo: '0',
      txLeaves: ['1', '0'],
      stateLeaves: ['1'],
      userLeaves: [],
    });
    const mutated = serializeSpendRequest(req).replace('"Amount":1000', '"Amount":"1000"');
    const res = spend(mutated);
    expect(res.status).toBe('error');
    expect((res as { error?: string }).error).toMatch(/cannot unmarshal/);
  });

  it.skipIf(!hasWasm)('spend refuses a TxPayload outside the field', () => {
    if (!spend || !hash2) throw new Error('wasm not loaded');
    const req = buildSpendRequest({
      chainId: '31337',
      chamber: '0x1111111111111111111111111111111111111111' as const,
      reserve: '0x3333333333333333333333333333333333333333' as const,
      token: '0x4444444444444444444444444444444444444444' as const,
      reserveConfig: hash2('789', '987'),
      owner: '100',
      ownerSecret: '12345',
      userKeyExchange: '0',
      keyIndex: 0,
      inputs: [{ Blinding: '42', Amount: 1000n }],
      outputs: [
        { id: null, Owner: '0', Blinding: '1', Amount: 500n },
        { id: null, Owner: '0', Blinding: '2', Amount: 500n },
      ],
      withdraw: 0n,
      withdrawTo: '0',
      txPayload: 2n ** 254n,
      txLeaves: ['1', '0'],
      stateLeaves: ['1'],
      userLeaves: [],
    });
    const res = spend(serializeSpendRequest(req));
    expect(res.status).toBe('error');
    expect((res as { error?: string }).error).toMatch(/TxPayload/);
  });

  it.skipIf(!hasWasm)('decrypt returns null for short commitments without crashing', () => {
    if (!decrypt || !hash2) throw new Error('wasm not loaded');
    expect(decrypt('5', ['1'])).toBeNull();
    expect(decrypt('5', ['1', '2'])).toBeNull();
    expect(decrypt('5', [])).toBeNull();
    expect(hash2('1', '2')).toMatch(/^\d+$/);
  });

  // A missing wasm used to skip silently, so a CI run could go green without
  // ever touching the circuit. Under CI that is now a failure unless the
  // workflow opts in explicitly with MIST_ALLOW_WASM_SKIP; locally it is a
  // loud warning.
  it.skipIf(hasWasm)('wasm artifacts are absent', () => {
    const message = `wasm integration tests cannot run: ${missingWasm}. ${SYNC_HINT}`;
    if (process.env.CI && !process.env.MIST_ALLOW_WASM_SKIP) {
      throw new Error(
        `${message}\nRefusing to skip silently under CI. Provide the wasm, or set MIST_ALLOW_WASM_SKIP=1 to acknowledge the skip.`,
      );
    }
    console.warn(`WARNING: ${message} (the tests above were skipped)`);
  });
});
