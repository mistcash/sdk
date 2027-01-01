import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { checkLicenses } from './licenses.mjs';

const manifest = JSON.parse(readFileSync(new URL('../wasm/stark.json', import.meta.url), 'utf8'));
const binary = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));
if (createHash('sha256').update(binary).digest('hex') !== manifest.sha256 || !WebAssembly.validate(binary)) {
  throw Error('STARK binary missing or stale. Run npm run sync:stark');
}

const profiles = Object.entries(manifest.profiles ?? {});
if (
  !manifest.profiles?.[manifest.defaultProfile] ||
  profiles.some(([, p]) => !['configId', 'airId', 'preprocessedRoot'].every((k) => /^0x[0-9a-f]{64}$/i.test(p[k])))
)
  throw Error('Expected a STARK manifest naming its default profile and each profile ID');
// The devnet must run the contracts this prover was built for.
const devnet = JSON.parse(readFileSync(new URL('../devnet/devnet.json', import.meta.url), 'utf8'));
const { airId, configId } = manifest.profiles[manifest.defaultProfile];
if (devnet.core !== manifest.builtFrom?.commit || devnet.airId !== airId || devnet.configId !== configId)
  throw Error(
    'devnet/devnet.json is from core ' + devnet.core + ', but wasm/stark.json is from ' + manifest.builtFrom?.commit +
      '. Write it with e2e/devnet.sh --out devnet/devnet.json in that core checkout',
  );
const packing = process.env.npm_lifecycle_event === 'prepack';
if (packing) {
  // The entry and the worker each check the WASM digest. The files they load on first use do not.
  const files = ['stark.js', 'stark.d.ts', 'stark-worker.js', 'stark-runtime.js', 'stark-gpu.js', 'abi.js', 'abi.d.ts'];
  for (const name of files) {
    const file = new URL('../dist/' + name, import.meta.url);
    const digest = name === 'stark.js' || name === 'stark-worker.js';
    if (!existsSync(file) || (digest && !readFileSync(file).includes(manifest.sha256)))
      throw Error('Missing or stale ' + name + '. Run npm run build');
  }
}
checkLicenses(manifest.builtFrom.commit, packing);
