import type { NextConfig } from 'next';

const config: NextConfig = {
  turbopack: { root: process.cwd() },
  transpilePackages: ['@mistcash/example-wallet'],
};

export default config;
