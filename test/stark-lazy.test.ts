// Optional code loads only when a caller uses it.
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { sha256 as wasmSha256 } from '../wasm/stark.json';

const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));
const dist = (name: string) => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');

afterEach(() => {
  vi.doUnmock('../src/stark/gpu.js');
  vi.resetModules();
  vi.unstubAllGlobals();
});

async function load(gpu: object | undefined) {
  const loaded = vi.fn();
  vi.doMock('../src/stark/gpu.js', () => {
    loaded();
    return {
      createGrinder: async () => {
        throw Error('No adapter');
      },
      transfers: vi.fn(),
    };
  });
  // JSPI is present, so only the host's WebGPU decides whether the module loads.
  const jspi = Object.create(WebAssembly);
  jspi.Suspending = class {};
  jspi.promising = (f: Function) => f;
  vi.stubGlobal('WebAssembly', jspi);
  vi.stubGlobal('navigator', { gpu });
  const { runtime } = await import('../src/stark/runtime.js');
  const engine = await runtime(wasm, wasmSha256, { webgpu: true });
  engine.destroy();
  return { loaded, backend: engine.backend() };
}

it('loads WebGPU code only on a host with WebGPU', async () => {
  const absent = await load(undefined);
  expect(absent.loaded).not.toHaveBeenCalled();
  expect(absent.backend).toEqual({ kind: 'wasm', reason: 'Error: Hardware WebGPU unavailable' });
  vi.resetModules();
  const present = await load({});
  expect(present.loaded).toHaveBeenCalledOnce();
  expect(present.backend).toEqual({ kind: 'wasm', reason: 'Error: No adapter' });
}, 30_000);

it('builds the runtime and WebGPU code as files that load on first use', () => {
  const main = dist('stark.js');
  const worker = dist('stark-worker.js');
  const runtime = dist('stark-runtime.js');
  expect(main).toContain('import("./stark-runtime.js")');
  expect(worker).toContain('import("./stark-gpu.js")');
  expect(runtime).toContain('import("./stark-gpu.js")');
  const defines = (name: string) => 'function ' + name + '(';
  for (const name of ['phaseTimer', 'createGrinder', 'cpuGrinder', 'transfers'])
    expect(main).not.toContain(defines(name));
  for (const name of ['createGrinder', 'transfers', 'keccak256']) expect(worker).not.toContain(defines(name));
  for (const name of ['createGrinder', 'cpuGrinder', 'nonceWorker']) expect(runtime).not.toContain(defines(name));
  expect(worker).toContain(defines('cpuGrinder'));
  expect(dist('stark-gpu.js')).toContain(defines('createGrinder'));
  expect(dist('stark-gpu.js')).toContain(defines('keccak256'));
});
