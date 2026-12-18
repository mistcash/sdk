// Verify the Solidity corpus with the same published WASM entry point that Node clients use.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeStarkPublic, encodeStarkSpend, loadStarkProver } from '@mistcash/sdk/stark';

const corpus = resolve(import.meta.dirname, process.env.MIST_CORE ?? '../../core', 'testdata/stwo');
// Each profile's corpus and the most calldata one of its spends may take.
const corpora = {
  P100: { file: 'spend_fixtures_p100.json', calldata: 100000 },
  P128C: { file: 'spend_fixtures.json', calldata: 120000 },
};
const wasm = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')));
const provers = {};
for (const profile of Object.keys(corpora)) provers[profile] = await loadStarkProver({ wasm, profile });
const totals = { valid: 0, invalid: 0, mutations: 0, crossProfile: 0 };
try {
  for (const [profile, { file: name, calldata: limit }] of Object.entries(corpora)) {
    const prover = provers[profile];
    const { fixtures } = JSON.parse(readFileSync(resolve(corpus, name)));
    const subset = fixtures.filter((f) => f.profile === profile);
    assert.ok(subset.length);
    for (const f of subset) {
      const data = readFileSync(resolve(corpus, f.proof_file));
      assert.equal(data.length, f.proof_length);
      const file = {
        profile,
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
      const calldata = encodeStarkSpend(file, profile);
      assert.ok((calldata.length - 2) / 2 < limit, f.name + ' calldata');
      for (const region of f.regions) {
        const bad = Buffer.from(data);
        bad[region.end - 1] ^= 1;
        const result = await prover.verify({ ...file, proof: '0x' + bad.toString('hex') });
        assert.equal(result.valid, false, f.name + ' / ' + region.name);
        totals.mutations++;
      }
      for (const [other, verifier] of Object.entries(provers)) {
        if (other === profile) continue;
        const result = await verifier.verify({ ...file, profile: other });
        assert.equal(result.valid, false, f.name + ' under ' + other);
        totals.crossProfile++;
      }
      assert.equal((await prover.verify(file)).valid, true);
    }
  }
} finally {
  for (const prover of Object.values(provers)) prover.terminate();
}
assert.equal(totals.valid, 10);
assert.equal(totals.invalid, 1);
assert.equal(totals.crossProfile, 10);
assert.ok(totals.mutations >= 170);
console.log('STARK proof corpus checked', totals);
