import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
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
  {
    entry: {
      stark: 'src/stark/index.ts',
      prover: 'src/prover.ts',
      'prover.node': 'src/prover.node.ts',
      'prover.webgpu': 'src/prover.webgpu.ts',
      'prover-worker': 'src/prover-worker.ts',
    },
    format: ['esm'],
    dts: true,
    splitting: false,
  },
]);