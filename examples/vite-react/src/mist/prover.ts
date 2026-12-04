// The prover runs in a Web Worker so proving never blocks the page. The
// `?url` import makes Vite emit mist.wasm as an asset and hand back its URL.
import { createWorkerProver } from '@mistcash/sdk/prover';
import wasmUrl from '@mistcash/sdk/wasm/mist.wasm?url';

let prover: ReturnType<typeof createWorkerProver> | undefined;

/** One prover per page: the wasm installs itself on the worker's globals. */
export const getProver = () => (prover ??= createWorkerProver({ wasmUrl }));
