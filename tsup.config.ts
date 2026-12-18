import { defineConfig } from 'tsup';
import type { Options } from 'tsup';

type Plugin = NonNullable<Options['esbuildPlugins']>[number];

// Optional code ships as sibling files that load on first use: the main-thread runtime and WebGPU.
const lazy: Plugin = {
  name: 'lazy',
  setup(build) {
    const files: Record<string, string> = { './runtime.js': './stark-runtime.js', './gpu.js': './stark-gpu.js' };
    build.onResolve({ filter: /^\.\/(runtime|gpu)\.js$/ }, ({ path, kind }) =>
      kind === 'dynamic-import' ? { path: files[path], external: true } : undefined,
    );
  },
};

const browser = { format: ['esm'], noExternal: [/.*/], splitting: false, platform: 'browser' } as const;

export default defineConfig([
  {
    entry: {
      stark: 'src/stark/index.ts',
      'stark-runtime': 'src/stark/runtime.ts',
      abi: 'src/stark/abi.generated.ts',
    },
    format: ['esm'],
    dts: { entry: { stark: 'src/stark/index.ts', abi: 'src/stark/abi.generated.ts' } },
    splitting: false,
    clean: true,
    esbuildPlugins: [lazy],
  },
  { ...browser, entry: { 'stark-worker': 'src/stark/worker.ts' }, esbuildPlugins: [lazy] },
  { ...browser, entry: { 'stark-gpu': 'src/stark/gpu.ts' } },
]);
