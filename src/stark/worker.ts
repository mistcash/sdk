import { sha256 as wasmSha256 } from '../../wasm/stark.json';
import { cpuGrinder, nonceWorker, nonceWorkerName } from './pow.js';
import { runtime } from './runtime.js';
let engine: Awaited<ReturnType<typeof runtime>> | undefined;
// A suspended proof still owns the instance's linear memory.
let queue = Promise.resolve();
self.onmessage = self.name === nonceWorkerName ? nonceWorker() : run;
function run({ data: { id, request } }: MessageEvent) {
  queue = queue.then(async () => {
    try {
      if (request.op === 'init') {
        if (engine) throw Error('Already initialized');
        const response = await fetch(request.url);
        if (!response.ok) throw Error('WASM download failed ' + response.status);
        const bytes = new Uint8Array(await response.arrayBuffer());
        // The page passes the WebGPU module's URL only when it requests WebGPU.
        const gpu = request.gpuUrl ? () => import(/* @vite-ignore */ request.gpuUrl) : undefined;
        engine = await runtime(bytes, wasmSha256, { gpu, parallel: cpuGrinder });
        self.postMessage({ id, result: engine.backend(), wasmSha256 });
        return;
      }
      if (!engine) throw Error('STARK prover is not initialized');
      const reply = request.op === 'backend' ? { result: engine.backend() } : await engine.call(request);
      self.postMessage({ id, ...reply });
    } catch (e) {
      self.postMessage({ id, error: String(e) });
    }
  });
}
