import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const config: NextConfig = {
  // Server code loads the SDK from node_modules as-is: route handlers get the
  // Node prover, which reads mist.wasm next to itself. Turbopack notes that
  // the client's mist.wasm asset cannot be external on the server, which is
  // expected: only the browser fetches it.
  serverExternalPackages: ['@mistcash/sdk'],
  turbopack: { root: fileURLToPath(new URL('.', import.meta.url)) },
};

export default config;
