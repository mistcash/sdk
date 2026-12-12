import { runtime } from './runtime.js';
let engine: Awaited<ReturnType<typeof runtime>> | undefined;
// A suspended proof still owns the instance's linear memory.
let queue = Promise.resolve();
self.onmessage = ({ data: { id, request } }: MessageEvent) => {
  queue = queue.then(async () => {
    try {
      if (request.op === 'init') {
        if (engine) throw Error('Already initialized');
        const response = await fetch(request.url);
        if (!response.ok) throw Error('WASM download failed ' + response.status);
        engine = await runtime(await response.arrayBuffer(), request.webgpu);
      }
      if (!engine) throw Error('STARK prover is not initialized');
      const reply =
        request.op === 'init' || request.op === 'backend'
          ? { result: engine.backend() }
          : await engine.call(request);
      self.postMessage({ id, ...reply });
    } catch (e) {
      self.postMessage({ id, error: String(e) });
    }
  });
};
