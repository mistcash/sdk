// Optional code loads only when a caller uses it.
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { sha256 as wasmSha256 } from '../wasm/stark.json';
import { loadStarkProver, starkConfigIds } from '../src/stark/index.js';

const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));
const dist = (name: string) => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
// A stand-in for stark-gpu.js whose grinder reports that it ran.
const fixture = 'data:text/javascript,' + encodeURIComponent(
  'export const transfers = () => ({}); export async function createGrinder() { throw Error("Fixture grinder"); }',
);

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// JSPI is present, so only the host's WebGPU decides whether the module loads.
function host(gpu: object | undefined) {
  const jspi = Object.create(WebAssembly);
  jspi.Suspending = class {};
  jspi.promising = (f: Function) => f;
  vi.stubGlobal('WebAssembly', jspi);
  vi.stubGlobal('navigator', { gpu });
}

it('loads WebGPU code only on a host with WebGPU', async () => {
  const { runtime } = await import('../src/stark/runtime.js');
  const gpu = vi.fn(async () => ({
    createGrinder: async () => {
      throw Error('No adapter');
    },
  }));
  for (const [device, called, reason] of [
    [undefined, 0, 'Error: Hardware WebGPU unavailable'],
    [{}, 1, 'Error: No adapter'],
  ] as const) {
    host(device);
    const engine = await runtime(wasm, wasmSha256, { gpu: gpu as never });
    engine.destroy();
    expect(gpu).toHaveBeenCalledTimes(called);
    expect(engine.backend()).toEqual({ kind: 'wasm', reason });
  }
}, 30_000);

it('loads the WebGPU module beside the main-thread runtime only with webgpu', async () => {
  vi.doMock('../src/stark/gpu.js', () => ({
    createGrinder: async () => {
      throw Error('Mock grinder');
    },
  }));
  try {
    host({});
    const { loadStarkProver: load } = await import('../src/stark/index.js');
    for (const [webgpu, backend] of [
      [false, { kind: 'wasm' }],
      [true, { kind: 'wasm', reason: 'Error: Mock grinder' }],
    ] as const) {
      const prover = await load({ wasm, webgpu });
      try {
        expect(await prover.backend()).toEqual(backend);
      } finally {
        prover.terminate();
      }
    }
  } finally {
    vi.doUnmock('../src/stark/gpu.js');
  }
}, 30_000);

it('sends the worker the WebGPU module URL only with webgpu', async () => {
  vi.stubGlobal('location', { href: 'https://example.invalid/app/' });
  const inits: object[] = [];
  vi.stubGlobal('Worker', class {
    onmessage!: (event: unknown) => void;
    terminate() {}
    postMessage({ id, request }: { id: number; request: { op: string } }) {
      if (request.op === 'init') inits.push(request);
      const result = request.op === 'config' ? starkConfigIds.P100 : { kind: 'wasm' };
      this.onmessage({ data: { id, result, wasmSha256, timing: { phases: {} } } });
    }
  });
  for (const opts of [{}, { webgpu: true }, { webgpu: true, gpuUrl: 'gpu/stark-gpu.js' }, { gpuUrl: '/x.js' }])
    (await loadStarkProver({ wasmUrl: '/proof.wasm', ...opts })).terminate();
  expect(inits).toEqual([
    { op: 'init', url: 'https://example.invalid/proof.wasm' },
    { op: 'init', url: 'https://example.invalid/proof.wasm', gpuUrl: new URL('../src/stark/stark-gpu.js', import.meta.url).href },
    { op: 'init', url: 'https://example.invalid/proof.wasm', gpuUrl: 'https://example.invalid/app/gpu/stark-gpu.js' },
    { op: 'init', url: 'https://example.invalid/proof.wasm' },
  ]);
  await expect(loadStarkProver({ webgpu: true, gpuUrl: 'https://[' })).rejects.toThrow(/Invalid URL/);
  expect(inits).toHaveLength(4);
});

it('imports the WebGPU module in the worker from the URL the page sends', async () => {
  const scope = { onmessage: vi.fn(), postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('location', { href: 'https://example.invalid/' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(wasm)));
  vi.stubGlobal('Worker', class {
    onmessage = vi.fn();
    terminate() {}
    postMessage(data: unknown) {
      scope.postMessage.mockImplementation((reply) => this.onmessage({ data: reply }));
      scope.onmessage({ data });
    }
  });
  host({});
  await import('../src/stark/worker.js');
  const prover = await loadStarkProver({ wasmUrl: '/proof.wasm', webgpu: true, gpuUrl: fixture });
  try {
    expect(await prover.backend()).toEqual({ kind: 'wasm', reason: 'Error: Fixture grinder' });
  } finally {
    prover.terminate();
  }
}, 30_000);

it('builds the runtime and WebGPU code as files that load on first use', () => {
  const main = dist('stark.js');
  const worker = dist('stark-worker.js');
  const runtime = dist('stark-runtime.js');
  expect(main).toContain('import("./stark-runtime.js")');
  expect(main).toContain('import("./stark-gpu.js")');
  expect(main).toContain('new URL("./stark-gpu.js", import.meta.url)');
  expect(worker).toMatch(/import\(\s*\/\* @vite-ignore \*\/\s*request\.gpuUrl\s*\)/);
  expect(runtime).not.toContain('import(');
  const defines = (name: string) => 'function ' + name + '(';
  for (const name of ['phaseTimer', 'createGrinder', 'cpuGrinder', 'transfers'])
    expect(main).not.toContain(defines(name));
  for (const name of ['createGrinder', 'transfers', 'keccak256']) expect(worker).not.toContain(defines(name));
  for (const name of ['createGrinder', 'cpuGrinder', 'nonceWorker']) expect(runtime).not.toContain(defines(name));
  expect(worker).toContain(defines('cpuGrinder'));
  expect(dist('stark-gpu.js')).toContain(defines('createGrinder'));
  expect(dist('stark-gpu.js')).toContain(defines('keccak256'));
});
