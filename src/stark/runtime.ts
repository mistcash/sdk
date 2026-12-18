import type { createGrinder, TransferTiming, transfers } from './gpu.js';
import type { cpuGrinder } from './pow.js';
import { phaseTimer } from './timing.js';
import type { Phases } from './timing.js';

type Wasm = {
  memory: WebAssembly.Memory;
  input(length: number): number;
  execute(): number;
  output(): number;
};
type JSPI = {
  Suspending?: new (f: (...args: number[]) => Promise<bigint | number>) => CallableFunction;
  promising?: (f: Wasm['execute']) => () => Promise<number>;
};
export type Backend = { kind: 'wasm' | 'webgpu'; reason?: string; adapter?: string };
export type Round = { bits: number; backend: Backend['kind']; nonce?: number; ms?: number };
export type Timing = {
  ms: number;
  /** Milliseconds, inclusive of nested work. Empty for modules without phase markers. */
  phases: Phases;
  gpu: { merkle: TransferTiming; grind: TransferTiming };
  rounds: Round[];
  merkle: { layers: number; parents: number; ms: number };
  memoryBytes: number;
  backend: Backend;
};

const idle = (): TransferTiming => ({
  uploadBytes: 0,
  downloadBytes: 0,
  dispatches: 0,
  writeMs: 0,
  waitMs: 0,
  readMs: 0,
});

type Options = {
  /** Requests WebGPU. Called only on a host that has WebGPU and JSPI. */
  gpu?: () => Promise<typeof import('./gpu.js')>;
  /** Parallel CPU nonce search. Only the browser worker passes it. */
  parallel?: typeof cpuGrinder;
};

/** Run the WASM whose SHA-256 is `digest`. */
export async function runtime(source: Uint8Array, digest: string, { gpu: loadGpu, parallel: search }: Options = {}) {
  if (!globalThis.crypto?.subtle) throw Error('STARK prover requires Web Crypto in a secure context');
  // Buffer.slice can alias the caller. Hash and compile the same private snapshot.
  const bytes = Uint8Array.from(source);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  if (actual !== digest) throw Error('STARK WASM digest mismatch');
  const module = await WebAssembly.compile(bytes);

  const jspi = WebAssembly as unknown as JSPI;
  let gpu: Awaited<ReturnType<typeof createGrinder>> | undefined;
  let io: typeof transfers | undefined;
  let reason: string | undefined;
  if (loadGpu) {
    try {
      if (!jspi.Suspending || !jspi.promising) throw Error('WebAssembly JSPI unavailable');
      if (!globalThis.navigator?.gpu) throw Error('Hardware WebGPU unavailable');
      const lib = await loadGpu();
      gpu = await lib.createGrinder();
      io = lib.transfers;
    } catch (e) {
      reason = String(e);
    }
  }
  const parallel = search && !gpu && jspi.Suspending && jspi.promising ? search(module) : undefined;
  const backend = (): Backend => (gpu ? { kind: 'webgpu', adapter: gpu.name } : { kind: 'wasm', reason });
  let rounds: Round[];
  let timer: ReturnType<typeof phaseTimer>;
  let hashes: ReturnType<typeof transfers> | undefined;
  let searches: ReturnType<typeof transfers> | undefined;
  let merkle = { layers: 0, parents: 0, ms: 0 };
  let wasm: Wasm;
  function fill(ptr: number, len: number) {
    const view = new Uint8Array(wasm.memory.buffer, ptr, len);
    for (let i = 0; i < len; i += 65536) crypto.getRandomValues(view.subarray(i, i + 65536));
  }
  function cpu(ptr: number, bits: number) {
    rounds.push({ bits, backend: 'wasm' });
    return parallel ? parallel(new DataView(wasm.memory.buffer, ptr, 32), bits) : -1n;
  }
  async function hashPairs(input: number, output: number, n: number) {
    if (!gpu) return 0;
    const start = performance.now();
    try {
      const buffer = wasm.memory.buffer;
      await gpu.hashPairs(
        new Uint8Array(buffer, input, n * 64),
        new Uint8Array(buffer, output, n * 32),
        hashes,
      );
      merkle.layers++;
      merkle.parents += n;
      merkle.ms += performance.now() - start;
      return 1;
    } catch (e) {
      reason = String(e);
      gpu.destroy();
      gpu = undefined;
      return 0;
    }
  }
  async function grind(ptr: number, bits: number) {
    if (!gpu) return cpu(ptr, bits);
    const prefix = new Uint8Array(wasm.memory.buffer, ptr, 32).slice();
    const start = performance.now();
    try {
      const nonce = await gpu.grind(prefix, bits, searches);
      rounds.push({ bits, backend: 'webgpu', nonce: Number(nonce), ms: performance.now() - start });
      return nonce;
    } catch (e) {
      reason = String(e);
      gpu.destroy();
      gpu = undefined;
      return cpu(ptr, bits);
    }
  }
  const imports: WebAssembly.Imports = {
    mist: {
      random_fill: fill,
      phase: (id: number) => timer.mark(id),
      hash_pairs: gpu ? (new jspi.Suspending!(hashPairs) as Function) : () => 0,
      grind_nonce: gpu || parallel ? (new jspi.Suspending!(grind) as Function) : cpu,
    },
  };
  // starknet-ff pulls in unused bindgen table entries. Fail closed if any is called.
  for (const entry of WebAssembly.Module.imports(module)) {
    if (entry.module === '__wbindgen_placeholder__' || entry.module === '__wbindgen_externref_xform__') {
      (imports[entry.module] ??= {})[entry.name] = () => {
        throw Error('Unexpected bindgen call ' + entry.name);
      };
    }
  }
  const instance = await WebAssembly.instantiate(module, imports);
  wasm = instance.exports as unknown as Wasm;
  const execute = gpu || parallel ? jspi.promising!(wasm.execute) : wasm.execute;
  async function call(req: unknown) {
    const start = performance.now();
    rounds = [];
    hashes = io?.();
    searches = io?.();
    timer = phaseTimer((ms) => {
      const round = rounds[rounds.length - 1];
      if (round) round.ms = ms;
    });
    merkle = { layers: 0, parents: 0, ms: 0 };
    const bytes = new TextEncoder().encode(JSON.stringify(req));
    const ptr = wasm.input(bytes.length);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    bytes.fill(0);
    const len = await execute();
    const view = new Uint8Array(wasm.memory.buffer, wasm.output(), len);
    const reply = JSON.parse(new TextDecoder().decode(view));
    view.fill(0);
    if ('error' in reply) throw Error(reply.error);
    const timing: Timing = {
      ms: performance.now() - start,
      rounds,
      phases: timer.finish(),
      gpu: { merkle: hashes?.timing ?? idle(), grind: searches?.timing ?? idle() },
      merkle,
      memoryBytes: wasm.memory.buffer.byteLength,
      backend: backend(),
    };
    return { result: reply.result, timing };
  }
  return { call, backend, destroy: () => gpu?.destroy() };
}
