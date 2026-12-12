import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { phaseTimer, transfers } from '../src/stark/timing.js';
import { loadStarkProver, starkConfigIds } from '../src/stark/index.js';
import { runtime, wasmSha256 } from '../src/stark/runtime.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('accounts for nested STwo stages, retries and individual CPU nonce searches', () => {
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const searches: number[] = [];
  const timer = phaseTimer((ms) => searches.push(ms));
  timer.mark(3);
  timer.mark(13);
  timer.mark(14);
  time += 12;
  timer.mark(-14);
  time += 2;
  timer.mark(-13);
  timer.mark(14);
  time += 42;
  timer.mark(-14);
  time += 1;
  timer.mark(-3);
  expect(searches).toEqual([12, 42]);
  expect(timer.finish()).toEqual({ prove: 57, stark: 14, grind: 54 });
  expect(() => timer.mark(15)).toThrow(/phase/);
  expect(() => timer.mark(-1)).toThrow(/phase/);
  timer.mark(2);
  expect(() => timer.finish()).toThrow(/phase/);
  expect(() => timer.mark(-3)).toThrow(/phase/);
});

it('counts bytes from subarrays and keeps queue wait separate from host copies', async () => {
  vi.stubGlobal('GPUMapMode', { READ: 1 });
  let time = 1;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const queue = {
    writeBuffer: () => {
      time += 2;
    },
    submit: () => {
      time += 1;
    },
  } as unknown as GPUQueue;
  const buffer = {
    mapAsync: async () => {
      time += 4;
    },
    getMappedRange: () => new ArrayBuffer(4),
    unmap: vi.fn(),
  } as unknown as GPUBuffer;
  const commands = {} as GPUCommandBuffer;
  const io = transfers();
  io.write(queue, buffer, new Uint32Array(15).subarray(5));
  io.write(queue, buffer, new Uint8Array(4));
  const result = await io.read(queue, commands, buffer, 4, (bytes) => {
    time += 3;
    return bytes.byteLength;
  });
  expect(result).toBe(4);
  expect(buffer.unmap).toHaveBeenCalledOnce();
  expect(io.timing).toEqual({
    uploadBytes: 44,
    downloadBytes: 4,
    dispatches: 1,
    writeMs: 4,
    waitMs: 5,
    readMs: 3,
  });
  await expect(
    io.read(queue, commands, buffer, 4, () => {
      throw Error('copy failed');
    }),
  ).rejects.toThrow('copy failed');
  expect(buffer.unmap).toHaveBeenCalledTimes(2);
  buffer.mapAsync = async () => {
    throw Error('device lost');
  };
  await expect(io.read(queue, commands, buffer, 4, () => 0)).rejects.toThrow('device lost');
  expect(io.timing.dispatches).toBe(3);
  expect(io.timing.downloadBytes).toBe(8);
  expect(buffer.unmap).toHaveBeenCalledTimes(2);
});

it('resets local counters for each WASM call and accepts modules without markers', async () => {
  const wasm = new Uint8Array(readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url)));
  const markers = WebAssembly.Module.imports(new WebAssembly.Module(wasm)).some(
    (i) => i.module === 'mist' && i.name === 'phase',
  );
  const engine = await runtime(wasm, false);
  try {
    const config = await engine.call({ op: 'config', profile: 'P128C' });
    expect(typeof config.timing.phases.key === 'number').toBe(markers);
    config.timing.gpu.merkle.uploadBytes = 42;
    const identity = await engine.call({ op: 'identity' });
    expect(identity.timing.phases.key).toBeUndefined();
    expect(identity.timing.rounds).toEqual([]);
    expect(identity.timing.gpu.merkle.uploadBytes).toBe(0);
    expect(identity.timing.gpu.grind.dispatches).toBe(0);
  } finally {
    engine.destroy();
  }
}, 30_000);

it('retains the profile check when exposing cold worker setup time', async () => {
  const closed = vi.fn();
  let config = starkConfigIds.P128J as string;
  vi.stubGlobal(
    'Worker',
    class {
      onmessage!: (event: unknown) => void;
      terminate = closed;
      postMessage({ id, request }: { id: number; request: { op: string } }) {
        const result = request.op === 'config' ? config : {};
        this.onmessage({ data: { id, result, wasmSha256, timing: { phases: { key: 42 } } } });
      }
    },
  );
  await expect(loadStarkProver()).rejects.toThrow('WASM configId mismatch');
  expect(closed).toHaveBeenCalledOnce();
  config = starkConfigIds.P128C;
  const prover = await loadStarkProver();
  try {
    expect(prover.setup.ms).toBeGreaterThanOrEqual(0);
    expect(prover.setup.keyMs).toBe(42);
  } finally {
    prover.terminate();
  }
  expect(closed).toHaveBeenCalledTimes(2);
});
