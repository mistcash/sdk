import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: { stark: 'src/stark/index.ts' },
    format: ['esm'],
    dts: true,
    clean: true,
  },
  {
    entry: { 'stark-worker': 'src/stark/worker.ts' },
    format: ['esm'],
    noExternal: [/.*/],
    splitting: false,
    platform: 'browser',
  },
]);
