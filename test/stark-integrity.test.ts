import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { loadStarkProver, starkConfigIds } from '../src/stark/index.js';

const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));
// An empty custom section changes the digest without changing the module's behaviour or config ID.
const changed = Buffer.concat([wasm, Buffer.from([0, 2, 1, 0x61])]);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('rejects a different valid STARK binary before compiling it', async () => {
  expect(WebAssembly.validate(changed)).toBe(true);
  const compile = vi.spyOn(WebAssembly, 'compile');
  await expect(loadStarkProver({ wasm: changed, webgpu: true })).rejects.toThrow(/WASM digest mismatch/);
  expect(compile).not.toHaveBeenCalled();
}, 30000);

it('snapshots exactly the supplied Buffer view before awaiting its digest', async () => {
  const bytes = Buffer.alloc(wasm.length + 16).subarray(8, -8);
  bytes.set(wasm);
  const loading = loadStarkProver({ wasm: bytes });
  bytes.fill(0);
  const prover = await loading;
  try {
    expect((await prover.backend()).kind).toBe('wasm');
  } finally {
    prover.terminate();
  }
  await expect(prover.identity()).rejects.toThrow(/terminated/);
}, 30000);

it('rejects raw ArrayBuffer inputs that could change after the digest', async () => {
  const compile = vi.spyOn(WebAssembly, 'compile');
  const raw = Uint8Array.from(wasm).buffer;
  // @ts-expect-error JavaScript callers can pass an ArrayBuffer despite the Uint8Array API.
  const loading = loadStarkProver({ wasm: raw });
  new Uint8Array(raw).fill(0);
  await expect(loading).rejects.toThrow(/WASM digest mismatch/);
  expect(compile).not.toHaveBeenCalled();
});

it('fails closed before compilation when Web Crypto hashing is unavailable', async () => {
  const compile = vi.spyOn(WebAssembly, 'compile');
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  await expect(loadStarkProver({ wasm })).rejects.toThrow(/Web Crypto/);
  expect(compile).not.toHaveBeenCalled();
}, 30000);

it('checks downloaded bytes in the worker and terminates it on failed initialisation', async () => {
  // Node 22 compiles its HTTP parser when it first initializes Response.
  const changedResponse = new Response(changed);
  const compile = vi.spyOn(WebAssembly, 'compile');
  const terminate = vi.fn();
  const scope = { onmessage: vi.fn(), postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('Worker', class {
    onmessage = vi.fn();
    terminate = terminate;
    postMessage(data: unknown) {
      scope.postMessage.mockImplementation((reply) => this.onmessage({ data: reply }));
      scope.onmessage({ data });
    }
  });
  vi.stubGlobal('location', { href: 'https://example.invalid/' });
  const fetch = vi.fn(async () => changedResponse);
  vi.stubGlobal('fetch', fetch);
  await import('../src/stark/worker.js');
  await expect(loadStarkProver({ wasmUrl: '/proof.wasm' })).rejects.toThrow(/WASM digest mismatch/);
  expect(fetch).toHaveBeenCalledWith('https://example.invalid/proof.wasm');
  expect(compile).not.toHaveBeenCalled();
  expect(terminate).toHaveBeenCalledOnce();

  fetch.mockResolvedValueOnce(new Response(wasm));
  const prover = await loadStarkProver({ wasmUrl: '/proof.wasm' });
  try {
    expect((await prover.backend()).kind).toBe('wasm');
  } finally {
    prover.terminate();
  }
  expect(terminate).toHaveBeenCalledTimes(2);
}, 30000);

it.each([undefined, '0'.repeat(64)])('rejects a stale worker with digest %s', async (wasmSha256) => {
  const terminate = vi.fn();
  vi.stubGlobal('Worker', class {
    terminate = terminate;
    onmessage = vi.fn();
    postMessage({ id, request }: { id: number; request: { op: string } }) {
      const result = request.op === 'init' ? { kind: 'wasm' } : starkConfigIds.P128C;
      this.onmessage({ data: { id, result, wasmSha256 } });
    }
  });
  await expect(loadStarkProver()).rejects.toThrow(/worker WASM digest mismatch/);
  expect(terminate).toHaveBeenCalledOnce();
});

it('rejects malformed WASM URLs without leaving a worker alive', async () => {
  vi.stubGlobal('location', { href: 'https://example.invalid/' });
  const start = vi.fn();
  vi.stubGlobal('Worker', class {
    constructor() { start(); }
  });
  await expect(loadStarkProver({ wasmUrl: 'https://[' })).rejects.toThrow(/Invalid URL/);
  expect(start).not.toHaveBeenCalled();
});
