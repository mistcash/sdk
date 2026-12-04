// The prover runs in a Web Worker so proving never blocks the page. The
// bundler emits mist.wasm as an asset from the `new URL(..., import.meta.url)`.
import { createWorkerProver } from '@mistcash/sdk/prover';

let prover: ReturnType<typeof createWorkerProver> | undefined;

/** One prover per page: the wasm installs itself on the worker's globals. */
export const getProver = () =>
  (prover ??= createWorkerProver({ wasmUrl: new URL('@mistcash/sdk/wasm/mist.wasm', import.meta.url) }));
