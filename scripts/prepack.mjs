import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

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
if (process.env.npm_lifecycle_event === 'prepack') {
  for (const name of ['stark.js', 'stark.d.ts', 'stark-worker.js']) {
    const file = new URL('../dist/' + name, import.meta.url);
    if (!existsSync(file) || (name.endsWith('.js') && !readFileSync(file).includes(manifest.sha256)))
      throw Error('Missing or stale ' + name + '. Run npm run build');
  }
}
