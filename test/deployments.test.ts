import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { getAddress, zeroAddress } from 'viem';

it('syncs only STwo deployment books, rejects invalid addresses and catches drift', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'mist-books-'));
  const script = resolve(import.meta.dirname, '../scripts/sync-deployments.mjs');
  const sync = (...args: string[]) => execFileSync(process.execPath, [script, ...args], {
    cwd, env: { ...process.env, MIST_CORE: cwd }, stdio: 'pipe',
  });
  const generated = () => readFileSync(join(cwd, 'src/stark/deployments.generated.ts'), 'utf8');
  const file = join(cwd, 'deployments/stark/11155111.json');
  const address = '0x' + 'ab'.repeat(20);
  const book = {
    chamber: address, chamberImplementation: address, verifier: address, feeVault: address,
    reserve: zeroAddress, token: zeroAddress, defaultReserve: address,
    usdc: address, usdt: address, weth: address,
  };
  try {
    mkdirSync(join(cwd, 'src/stark'), { recursive: true });
    mkdirSync(join(cwd, 'contracts/src/verifier'), { recursive: true });
    writeFileSync(join(cwd, 'contracts/src/verifier/MistSpendVerifier.sol'), '');
    mkdirSync(join(cwd, 'deployments'));
    writeFileSync(join(cwd, 'deployments/296.json'), '{"registrar":"legacy"}');
    sync();
    expect(generated()).not.toContain('296');
    mkdirSync(join(cwd, 'deployments/stark'));
    writeFileSync(file, JSON.stringify(book));
    expect(() => sync('--check')).toThrow(/stale/);
    sync();
    sync('--check');
    expect(generated()).toContain('11155111');
    expect(generated()).toContain(getAddress(address));
    for (const invalid of [{ registrar: address }, { chamber: 'bogus' }, { verifier: zeroAddress }]) {
      writeFileSync(file, JSON.stringify({ ...book, ...invalid }));
      expect(() => sync()).toThrow(/11155111/);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30_000);
