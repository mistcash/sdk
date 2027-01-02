import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { getAddress, zeroAddress } from 'viem';

it('syncs only STwo deployment books, rejects invalid fields and catches drift', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'mist-books-'));
  const script = resolve(import.meta.dirname, '../scripts/sync-deployments.mjs');
  const sync = (...args: string[]) => execFileSync(process.execPath, [script, ...args], {
    cwd, env: { ...process.env, MIST_CORE: cwd }, stdio: 'pipe',
  });
  const generated = () => readFileSync(join(cwd, 'src/stark/deployments.generated.ts'), 'utf8');
  const file = join(cwd, 'deployments/stark/11155111.json');
  const readme = join(cwd, 'README.md');
  const marks = ['<!-- Written by scripts/sync-deployments.mjs -->\n', '<!-- End of the written part -->\n'];
  const address = '0x' + 'ab'.repeat(20);
  const module = '0x' + 'cd'.repeat(20);
  const configId = '0x' + '3c'.repeat(32);
  const book = {
    chamber: address, chamberImplementation: address, verifier: address, feeVault: address,
    registrar: address, reserve: zeroAddress, token: zeroAddress, defaultReserve: address,
    usdc: address, usdt: address, weth: address,
    verifierModules: { SpendAirModule: module, StwoFriModule: module, StwoPcsModule: module },
    libraries: { ReserveDeployer: module },
    profile: { name: 'P100', configId },
    deployBlock: 10, readyBlock: 12,
  };
  try {
    mkdirSync(join(cwd, 'src/stark'), { recursive: true });
    mkdirSync(join(cwd, 'contracts/src/verifier'), { recursive: true });
    writeFileSync(join(cwd, 'contracts/src/verifier/MistSpendVerifier.sol'), '');
    mkdirSync(join(cwd, 'deployments'));
    writeFileSync(join(cwd, 'deployments/1.json'), '{"registrar":"unused"}');
    sync();
    expect(generated()).not.toContain('unused');
    mkdirSync(join(cwd, 'deployments/stark'));
    writeFileSync(file, JSON.stringify(book));
    for (const text of ['no marks', marks.join('') + marks.join('') + 'below']) {
      writeFileSync(readme, text);
      expect(() => sync()).toThrow(/one pair of marks/);
      expect(readFileSync(readme, 'utf8')).toBe(text);
    }
    expect(generated()).not.toContain('11155111');
    writeFileSync(readme, 'above\n' + marks.join('old table\n') + 'below\n');
    expect(() => sync('--check')).toThrow(/stale/);
    sync();
    sync('--check');
    const table = readFileSync(readme, 'utf8');
    expect(table).toMatch(/^above\n[^]*below\n$/);
    expect(table).not.toContain('old table');
    expect(table).toContain('| Chamber proxy | `' + getAddress(address) + '` |');
    expect(table).toContain('`deployBlock` (10)');
    writeFileSync(readme, table.replace('(10)', '(11)'));
    expect(() => sync('--check')).toThrow(/README\.md is stale/);
    sync();
    const text = generated();
    expect(text).toContain('11155111');
    expect(text).toContain(getAddress(address));
    expect(text).toContain(getAddress(module));
    expect(text).toContain(configId);
    expect(text).toContain('"deployBlock": 10');
    expect(text).toContain('"readyBlock": 12');
    const invalid = [
      { extra: address },
      { chamber: 'bogus' },
      { verifier: zeroAddress },
      { registrar: undefined },
      { verifierModules: { ...book.verifierModules, StwoPcsModule: zeroAddress } },
      { verifierModules: { SpendAirModule: module, StwoFriModule: module } },
      { verifierModules: { ...book.verifierModules, ExtraModule: module } },
      { libraries: { ReserveDeployer: module, Other: module } },
      { libraries: { ReserveDeployer: 'bogus' } },
      { profile: { name: 'P100', configId: '0x1234' } },
      { profile: { name: '', configId } },
      { deployBlock: -1 },
      { readyBlock: 9 },
    ];
    for (const change of invalid) {
      writeFileSync(file, JSON.stringify({ ...book, ...change }));
      expect(() => sync(), JSON.stringify(change)).toThrow(/11155111/);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 60_000);
