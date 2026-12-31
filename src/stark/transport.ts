// Carries requests to the prover runtime: in a worker, or on the caller's thread when given a `wasm` buffer.
import { sha256 as wasmSha256 } from '../../wasm/stark.json';
import type { Options } from './index.js';
import type { Timing } from './runtime.js';

type Request = { op: string; [key: string]: unknown };
export type Reply = { result: unknown; timing: Timing; wasmSha256?: string };
export type Transport = {
  /** Runs one request at a time, in order. Rejects with the prover's error, or once terminated. */
  send(request: Request): Promise<Reply>;
  terminate(): void;
};

/** Load the prover and check that it runs the WASM this package ships. */
export function openTransport(opts: Options): Promise<Transport> {
  return opts.wasm ? callerThread(opts.wasm, opts.webgpu) : browserWorker(opts);
}

async function callerThread(wasm: Uint8Array, webgpu?: boolean): Promise<Transport> {
  // Snapshot the caller's bytes before the first await. The runtime loads on first use.
  const source = Uint8Array.from(wasm);
  const { runtime } = await import('./runtime.js');
  const local = await runtime(source, wasmSha256, { gpu: webgpu ? () => import('./gpu.js') : undefined });
  let stopped = false;
  let queue = Promise.resolve();
  return {
    async send(request) {
      // Copy the request before it waits its turn, as postMessage does. The caller may change its own.
      const copy = JSON.parse(JSON.stringify(request)) as Request;
      const next = queue.then(async () => {
        if (stopped) throw Error('Prover terminated');
        if (copy.op === 'backend') return { result: local.backend() } as Reply;
        return local.call(copy);
      });
      queue = next.then(
        () => {},
        () => {},
      );
      return next;
    },
    terminate() {
      stopped = true;
      local.destroy();
    },
  };
}

async function browserWorker(opts: Options): Promise<Transport> {
  const url = opts.wasmUrl
    ? new URL(opts.wasmUrl, location.href)
    : new URL('../wasm/mist-stark.wasm', import.meta.url);
  // Bundlers copy the worker as is, so it imports the WebGPU module from a URL this module resolves.
  const gpuUrl = !opts.webgpu
    ? undefined
    : opts.gpuUrl
      ? new URL(opts.gpuUrl, location.href)
      : new URL('./stark-gpu.js', import.meta.url);
  const worker = new Worker(opts.workerUrl ?? new URL('./stark-worker.js', import.meta.url), {
    type: 'module',
  });
  const pending = new Map<number, { resolve: (x: Reply) => void; reject: (e: Error) => void }>();
  let seq = 0,
    stopped = false;
  function terminate(error = Error('Prover terminated')) {
    stopped = true;
    worker.terminate();
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }
  worker.onmessage = ({ data }) => {
    const entry = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) entry?.reject(Error(data.error));
    else entry?.resolve(data);
  };
  worker.onerror = (e) => terminate(Error(e.message || 'Worker failed to start'));
  worker.onmessageerror = () => terminate(Error('Invalid worker response'));
  const send = (request: Request) =>
    new Promise<Reply>((resolve, reject) => {
      if (stopped) return reject(Error('Prover terminated'));
      const id = ++seq;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, request });
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  try {
    const init = await send({ op: 'init', url: url.href, gpuUrl: gpuUrl?.href });
    if (init.wasmSha256 !== wasmSha256) throw Error('STARK worker WASM digest mismatch');
  } catch (e) {
    terminate();
    throw e;
  }
  return { send, terminate };
}
