import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Pre-bundling would move the SDK's prover worker away from the files it
  // resolves next to it.
  optimizeDeps: { exclude: ['@mistcash/sdk'] },
  worker: { format: 'es' },
});
