import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Keep worker and WASM URLs relative to the SDK during development.
  optimizeDeps: { exclude: ['@mistcash/example-wallet', '@mistcash/sdk'] },
});
