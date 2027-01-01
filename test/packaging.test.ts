import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');

it('exports the documented STwo entry points only', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  expect(pkg.exports['.']).toEqual(pkg.exports['./stark']);
  expect(Object.keys(pkg.exports).sort()).toEqual([
    '.', './abi', './mist-stark.wasm', './package.json', './stark', './stark-gpu.js', './stark-worker.js', './stark.json',
  ]);
  const docs = readFileSync(join(root, 'README.md'), 'utf8');
  const imports = [...docs.matchAll(/@mistcash\/sdk(\/[\w./-]+?)(?:\?\w+)?['"`]/g)];
  expect(imports.length).toBeGreaterThan(0);
  for (const [, subpath] of imports) expect(pkg.exports).toHaveProperty([`.${subpath}`]);
});

it('installs the published files and loads the packaged STwo prover in Node', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mist-sdk-'));
  try {
    const packed = execFileSync('npm', ['pack', '--json', '--pack-destination', dir], {
      cwd: root, encoding: 'utf8',
    });
    const [{ filename, files }] = JSON.parse(packed);
    const paths = files.map((file: { path: string }) => file.path);
    expect(paths.filter((p: string) => p.startsWith('wasm/')).sort()).toEqual([
      'wasm/mist-stark.wasm', 'wasm/stark.json',
    ]);
    expect(paths.filter((p: string) => !/^(dist|wasm)\//.test(p)).sort()).toEqual([
      'LICENSE', 'README.md', 'THIRD-PARTY-LICENSES.txt', 'devnet/cli.mjs', 'devnet/devnet.json', 'package.json',
    ]);
    expect(paths.filter((p: string) => p.startsWith('dist/')).sort()).toEqual([
      'dist/abi.d.ts', 'dist/abi.js', 'dist/stark-gpu.js', 'dist/stark-runtime.js', 'dist/stark-worker.js',
      'dist/stark.d.ts', 'dist/stark.js',
    ]);
    execFileSync('npm', [
      'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts',
      join(root, 'node_modules/viem'), join(dir, filename),
    ], { cwd: dir });
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      import * as sdk from '@mistcash/sdk';
      import * as stark from '@mistcash/sdk/stark';
      import * as abi from '@mistcash/sdk/abi';
      assert.equal(sdk, stark);
      for (const name of Object.keys(abi)) assert.equal(name in sdk, false, name);
      const functions = abi => abi.filter(item => item.type === 'function').map(item => item.name);
      const reserve = functions(abi.starkReserveAbi);
      assert.ok(reserve.includes('addUser') && reserve.includes('registrationRequired') && reserve.includes('setRegistrationRequired') && reserve.includes('setFee') && reserve.includes('setScreener'));
      assert.ok(reserve.includes('grantPermission') && reserve.includes('hasPermission'));
      const chamber = functions(abi.starkChamberAbi);
      for (const name of ['enableTimelocks', 'proposeUpgrade', 'proposeVerifier', 'getTxArray',
        'transactionsExist', 'nullifiersSpent', 'assetsFromNote', 'approveDeposits'])
        assert.ok(chamber.includes(name), name);
      assert.ok(!chamber.includes('publicExit') && !reserve.includes('withdrawExit'));
      assert.ok(functions(abi.starkFeeVaultAbi).includes('setFeeWithdrawer'));
      assert.ok(abi.starkMistSpendVerifierAbi.some(item => item.type === 'error' && item.name === 'OodsNotMatching'));
      const asset = name => readFileSync(new URL(import.meta.resolve('@mistcash/sdk/' + name)));
      assert(asset('stark-worker.js').length > 0);
      assert(asset('stark-gpu.js').length > 0);
      assert.equal(sdk.starkDefaultProfile, 'P100');
      const manifest = JSON.parse(asset('stark.json'));
      assert.equal(manifest.defaultProfile, sdk.starkDefaultProfile);
      assert.deepEqual(
        Object.fromEntries(Object.entries(manifest.profiles).map(([name, p]) => [name, p.configId])),
        sdk.starkConfigIds,
      );
      assert.equal(typeof sdk.DEPLOYMENTS, 'object');
      const prover = await sdk.loadStarkProver({ wasm: asset('mist-stark.wasm') });
      try {
        assert.equal(prover.profile, 'P100');
        assert.match((await prover.identity()).owner, /^0x[0-9a-f]{64}$/i);
      } finally {
        prover.terminate();
      }
    `], { cwd: dir });

    // The devnet command finds viem in the project and says what it needs.
    const devnet = spawnSync(process.execPath, ['node_modules/.bin/mist-devnet'], {
      cwd: dir, env: { ...process.env, PATH: '' }, encoding: 'utf8',
    });
    expect(devnet.status).toBe(1);
    expect(devnet.stderr).toContain('Install Foundry');

    // A page can host the prover from its own worker file, which imports ours for its message handler.
    writeFileSync(join(dir, 'host-worker.js'), "import '@mistcash/sdk/stark-worker.js';\n");
    writeFileSync(join(dir, 'tsup.config.js'),
      "module.exports = { entry: ['host-worker.js'], format: ['esm'], noExternal: [/.*/], outExtension: () => ({ js: '.mjs' }) };\n");
    execFileSync(process.execPath, [join(root, 'node_modules/tsup/dist/cli-default.js')], { cwd: dir, stdio: 'pipe' });
    expect(readFileSync(join(dir, 'dist/host-worker.mjs'), 'utf8')).toContain('self.onmessage');

    // A fresh WASM manifest can be paired with a stale main bundle or worker.
    const installed = join(dir, 'node_modules/@mistcash/sdk');
    mkdirSync(join(installed, 'scripts'));
    for (const file of ['scripts/prepack.mjs', 'scripts/licenses.mjs', 'package-lock.json'])
      copyFileSync(join(root, file), join(installed, file));
    symlinkSync(join(root, 'node_modules'), join(installed, 'node_modules'));
    const prepack = () => execFileSync(process.execPath, ['scripts/prepack.mjs'], {
      cwd: installed, env: { ...process.env, npm_lifecycle_event: 'prepack' }, stdio: 'pipe',
    });
    const devnetFile = join(installed, 'devnet/devnet.json');
    const current = readFileSync(devnetFile, 'utf8');
    writeFileSync(devnetFile, JSON.stringify({ ...JSON.parse(current), core: '0'.repeat(40) }));
    expect(prepack).toThrow('devnet.json is from core');
    writeFileSync(devnetFile, current);
    for (const name of ['stark.js', 'stark-worker.js']) {
      const path = join(installed, 'dist', name);
      const original = readFileSync(path);
      writeFileSync(path, '/* stale */');
      expect(prepack).toThrow(name);
      writeFileSync(path, original);
    }
    // The files loaded on first use must ship too.
    for (const name of ['stark-runtime.js', 'stark-gpu.js']) {
      const path = join(installed, 'dist', name);
      renameSync(path, path + '.moved');
      expect(prepack).toThrow(name);
      renameSync(path + '.moved', path);
    }
    // The licence file must name this WASM's commit and the npm code that dist holds.
    const licenses = join(installed, 'THIRD-PARTY-LICENSES.txt');
    const listed = readFileSync(licenses, 'utf8');
    const { core } = JSON.parse(current);
    for (const [from, to, error] of [
      [core, '0'.repeat(40), 'is not the one for core'],
      ['StarkWare Industries Ltd.', 'nobody', 'is not the one for core'],
      ['@noble/hashes 1.8.0 (MIT)', '@noble/hashes 1.7.0 (MIT)', 'is stale for dist'],
      ['weth, LLC', 'nobody', 'is stale for dist'],
    ] as const) {
      expect(listed).toContain(from);
      writeFileSync(licenses, listed.replace(from, to));
      expect(prepack).toThrow(error);
    }
    writeFileSync(licenses, listed);
    const gpu = join(installed, 'dist/stark-gpu.js');
    const bundle = readFileSync(gpu, 'utf8');
    writeFileSync(gpu, '// node_modules/abitype/dist/esm/index.js\n' + bundle);
    expect(prepack).toThrow('is stale for dist');
    writeFileSync(gpu, bundle.replace(/^\/\/ node_modules.*$/gm, ''));
    expect(prepack).toThrow('dist names no npm code');
    writeFileSync(gpu, bundle);
    prepack();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
