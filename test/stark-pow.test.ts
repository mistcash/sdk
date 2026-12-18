import { readFileSync } from 'node:fs';
import { sha256 as wasmSha256 } from '../wasm/stark.json';
import { runtime } from '../src/stark/runtime.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cpuGrinder, nonceWorker } from '../src/stark/pow.js';

const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
const location = { href: 'https://example.test/assets/stark-worker.js' };
const scope = { location, origin: 'https://example.test', postMessage: vi.fn() };
const bytes = Uint8Array.from({ length: 64 }, (_, i) => i);
const prefix = new DataView(bytes.buffer, 16, 32);
const words = [0x1011121314151617n, 0x18191a1b1c1d1e1fn, 0x2021222324252627n, 0x28292a2b2c2d2e2fn] as const;
const chunk = 131072n;
const workers: Child[] = [];

class Child {
  constructor(readonly url: string, readonly opts: WorkerOptions) {
    workers.push(this);
  }
  postMessage = vi.fn();
  terminate = vi.fn();
  onerror!: (event: Event) => void;
  onmessageerror!: (event: Event) => void;
  onmessage!: (event: { data: unknown }) => void;
  reply(data: unknown) { this.onmessage({ data }); }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('self', scope);
  vi.stubGlobal('navigator', { hardwareConcurrency: 5 });
  vi.stubGlobal('Worker', Child);
  vi.spyOn(WebAssembly.Module, 'exports').mockReturnValue([{ name: 'grind_range', kind: 'function' }]);
});

afterEach(() => {
  for (const child of workers) expect(child.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  workers.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('uses complete ordered waves and sends only the module and the public job', async () => {
  const found = cpuGrinder(module)!(prefix, 26);
  expect(workers).toHaveLength(2);
  for (const [i, child] of workers.entries()) {
    expect(child.url).toBe(location.href);
    expect(child.opts.type).toBe('module');
    expect(child.postMessage.mock.calls).toEqual([
      [{ request: { module, words, bits: 26, start: BigInt(i) * chunk } }],
    ]);
    child.reply(-1n);
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0].postMessage).toHaveBeenLastCalledWith({ request: { start: 2n * chunk } });
  expect(workers[1].postMessage).toHaveBeenLastCalledWith({ request: { start: 3n * chunk } });
  workers[1].reply(3n * chunk + 1n);
  await vi.advanceTimersByTimeAsync(0);
  workers[0].reply(2n * chunk + 8n);
  expect(await found).toBe(2n * chunk + 8n);
});

it('caps the pool at six and accepts nonce zero', async () => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 64 });
  const found = cpuGrinder(module)!(prefix, 24);
  expect(workers).toHaveLength(6);
  workers.forEach((child, i) => child.reply(i ? -1n : 0n));
  expect(await found).toBe(0n);
});

it.each([24, 26])('caps responsive misses at 32 times the expected %i-bit work', async (bits) => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 6 }); // The final wave has just one range.
  const limit = 1n << BigInt(bits + 5);
  let next = 0n;
  let contiguous = true;
  vi.stubGlobal('Worker', class extends Child {
    postMessage = vi.fn(({ request: { start } }: { request: { start: bigint } }) => {
      contiguous &&= start === next;
      next += chunk;
      this.reply(start < limit ? -1n : start);
    });
  });
  expect(await cpuGrinder(module)!(prefix, bits)).toBe(-1n);
  expect(contiguous).toBe(true);
  expect(next).toBe(limit);
});

it('stops at the whole-search deadline even when each wave makes progress', async () => {
  const found = cpuGrinder(module)!(prefix, 26);
  for (let wave = 0; wave < 33; wave++) {
    await vi.advanceTimersByTimeAsync(9_000);
    for (const child of workers) child.reply(-1n);
  }
  await vi.advanceTimersByTimeAsync(3_000);
  const expired = workers[0].terminate.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(workers[0].postMessage).toHaveBeenCalledTimes(34);
  expect(expired).toBe(1);
  expect(await found).toBe(-1n);
});

it('declines small searches, old modules, unsupported hosts and foreign or blob scripts', async () => {
  expect(await cpuGrinder(module)!(prefix, 12)).toBe(-1n);
  for (const href of ['https://foreign.test/x.js', 'blob:https://example.test/x']) {
    vi.stubGlobal('self', { ...scope, location: { href } });
    expect(cpuGrinder(module)).toBeUndefined();
  }
  vi.stubGlobal('self', scope);
  vi.stubGlobal('navigator', { hardwareConcurrency: 3 });
  expect(cpuGrinder(module)).toBeUndefined();
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
  vi.mocked(WebAssembly.Module.exports).mockReturnValueOnce([]);
  expect(cpuGrinder(module)).toBeUndefined();
  vi.stubGlobal('Worker', undefined);
  expect(cpuGrinder(module)).toBeUndefined();
  expect(workers).toHaveLength(0);
});

it.each(['constructor', 'clone', 'timeout', 'error', 'messageerror', 'bounds', 'type', 'negative'])(
  'returns the Rust fallback sentinel on %s and stops all children',
  async (failure) => {
    if (failure === 'constructor') {
      vi.stubGlobal('Worker', class extends Child {
        constructor(url: string, opts: WorkerOptions) {
          if (workers.length) throw Error('denied');
          super(url, opts);
        }
      });
    }
    if (failure === 'clone') {
      vi.stubGlobal('Worker', class extends Child {
        postMessage = vi.fn(() => { throw Error('DataCloneError'); });
      });
    }
    const found = cpuGrinder(module)!(prefix, 26);
    const child = workers[0];
    if (failure === 'timeout') await vi.advanceTimersByTimeAsync(30_000);
    if (failure === 'error') {
      const event = new Event('error', { cancelable: true });
      child.onerror(event);
      expect(event.defaultPrevented).toBe(true);
    }
    if (failure === 'messageerror') child.onmessageerror(new Event('messageerror'));
    if (failure === 'bounds') child.reply(chunk);
    if (failure === 'type') child.reply('0');
    if (failure === 'negative') child.reply(-2n);
    expect(await found).toBe(-1n);
  },
);

it('instantiates once per child with no shared memory or host callbacks', () => {
  const grind = vi.fn(() => -1n);
  const instantiate = vi.spyOn(WebAssembly, 'Instance').mockImplementation(class {
    exports = { grind_range: grind };
  });
  const run = nonceWorker();
  run(new MessageEvent('message', { data: { request: { module, words, bits: 24, start: 0n } } }));
  run(new MessageEvent('message', { data: { request: { start: chunk } } }));
  expect(instantiate).toHaveBeenCalledOnce();
  expect(instantiate).toHaveBeenCalledWith(module, {});
  expect(grind.mock.calls).toEqual([[...words, 24, 0n, 131072], [...words, 24, chunk, 131072]]);
  expect(scope.postMessage).toHaveBeenLastCalledWith(-1n);
});

it.each([
  { worker: false, jspi: true, parallel: false },
  { worker: true, jspi: false, parallel: false },
  { worker: true, jspi: true, parallel: true },
])('suspends only the browser worker with JSPI ($worker/$jspi)', async ({ worker, jspi, parallel }) => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const answer = vi.fn();
  const wa = Object.create(WebAssembly);
  wa.Suspending = jspi ? class { constructor(f: Function) { return f; } } : undefined;
  wa.promising = jspi ? (f: Function) => f : undefined;
  wa.compile = () => module;
  wa.instantiate = (_module: WebAssembly.Module, { mist }: { mist: { grind_nonce: Function } }) => ({
    exports: {
      memory, input: () => 0, output: () => 0,
      execute: async () => {
        answer(await mist.grind_nonce(32, 26));
        const json = new TextEncoder().encode('{"result":true}');
        new Uint8Array(memory.buffer).set(json);
        return json.length;
      },
    },
  });
  vi.stubGlobal('WebAssembly', wa);
  const search = worker ? cpuGrinder : undefined;
  const engine = await runtime(readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url)), wasmSha256, { parallel: search });
  const pending = engine.call({ op: 'prove' });
  expect(workers).toHaveLength(parallel ? 2 : 0);
  workers.forEach((child, i) => child.reply(i ? -1n : 5n));
  expect((await pending).timing.rounds).toEqual([{ bits: 26, backend: 'wasm' }]);
  expect(answer).toHaveBeenCalledWith(parallel ? 5n : -1n);
  engine.destroy();
});
