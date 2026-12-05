// Published deployments: src/deployments.generated.ts, generated from
// `mistcash/core` deployments/<chainId>.json by `npm run deployments`.
// Drift against core is caught by `npm run deployments:check`, which needs a
// core checkout; these tests check the committed books are well formed.

import { describe, expect, it } from 'vitest';
import { getAddress, isAddress } from 'viem';
import { DEPLOYMENTS, getDeployment } from '../src/contracts.js';

const CONTRACTS = ['chamber', 'verifier', 'registrar', 'reserve', 'token', 'defaultReserve', 'feeVault', 'usdc', 'usdt', 'weth'] as const;
const LIBRARIES = ['Poseidon2', 'ReserveDeployer'] as const;

describe('deployments', () => {
  it('publishes Hedera Testnet', () => {
    expect(getDeployment(296)?.chamber).toBe('0x5046774f0AD98C376077E8E364A1d693EF52EF5d');
  });

  it('publishes Humanode Testnet 5', () => {
    expect(getDeployment(14853)?.chamber).toBe('0xF22365C5af3aED3e4754ca9b049E8b28CbAe8709');
  });

  it('returns undefined for a chain without a deployment', () => {
    expect(getDeployment(1)).toBeUndefined();
  });

  it('holds checksummed addresses for every contract and library', () => {
    for (const [chainId, book] of Object.entries(DEPLOYMENTS)) {
      const addresses = [...CONTRACTS.map((k) => book[k]), ...LIBRARIES.map((k) => book.libraries[k])];
      for (const address of addresses) {
        expect(isAddress(address, { strict: false }), `${chainId}: ${address}`).toBe(true);
        expect(address, `${chainId}: not checksummed`).toBe(getAddress(address));
      }
    }
  });
});
