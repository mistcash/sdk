// Verify the Solidity corpus with the same published WASM entry point that Node clients use.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeStarkPublic, encodeStarkSpend, loadStarkProver } from '@mistcash/sdk/stark';

const corpus = resolve(import.meta.dirname, process.env.MIST_CORE ?? '../../core', 'testdata/stwo');
const { fixtures } = JSON.parse(readFileSync(resolve(corpus, 'spend_fixtures.json')));
const wasm = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')));
const totals = { valid: 0, invalid: 0, mutations: 0 };
const prover = await loadStarkProver({ wasm });
try {
  for (const f of fixtures) {
    assert.equal(f.profile, 'P128C', f.name);
    const data = readFileSync(resolve(corpus, f.proof_file));
    assert.equal(data.length, f.proof_length);
    const file = {
      profile: f.profile,
      codec: 'mist-evm',
      proof: '0x' + data.toString('hex'),
      public_inputs: decodeStarkPublic(f.public_inputs),
      pi_bytes: f.public_inputs,
    };
    const verdict = await prover.verify(file);
    assert.equal(verdict.valid, f.rust === 'ok', f.name + ' ' + verdict.error);
    if (!verdict.valid) {
      assert.match(verdict.error, /LogupSum/);
      totals.invalid++;
      continue;
    }
    totals.valid++;
    const calldata = encodeStarkSpend(file);
    assert.ok((calldata.length - 2) / 2 < 120000);
    for (const region of f.regions) {
      const bad = Buffer.from(data);
      bad[region.end - 1] ^= 1;
      const result = await prover.verify({ ...file, proof: '0x' + bad.toString('hex') });
      assert.equal(result.valid, false, f.name + ' / ' + region.name);
      totals.mutations++;
    }
    assert.equal((await prover.verify(file)).valid, true);
  }
} finally {
  prover.terminate();
}
assert.equal(totals.valid, 5);
assert.equal(totals.invalid, 1);
assert.ok(totals.mutations >= 85);
console.log('STARK proof corpus checked', totals);
