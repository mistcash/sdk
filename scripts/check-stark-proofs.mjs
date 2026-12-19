// Verify the Solidity P100 corpus with the same published WASM entry point that Node clients use.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeStarkPublic, encodeStarkSpend, isProofExit, loadStarkProver } from '@mistcash/sdk/stark';

import { decodeFunctionData } from 'viem';
import { starkChamberAbi } from '@mistcash/sdk/abi';

const corpus = resolve(import.meta.dirname, process.env.MIST_CORE ?? '../../core', 'testdata/stwo');
// The most calldata one P100 spend may take.
const limit = 100000;
const wasm = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')));
const prover = await loadStarkProver({ wasm });
const totals = { valid: 0, exits: 0, mutations: 0, changedStatements: 0, rejectedAmounts: 0 };
try {
  assert.equal(prover.profile, 'P100');
  // The full exit still uses the current users tree, but needs no messaging credentials.
  const { scenarios } = JSON.parse(readFileSync(resolve(corpus, 'protocol_vectors.json')));
  const v = scenarios.find((s) => s.name === 'wallet_full_withdraw');
  assert.ok(v.users.length);
  const request = {
    inputs: v.inputs.map(({ amount, blinding, owner }) => ({
      amount, blinding, owner, chamber_id: v.chamber_id, reserve: v.reserve, asset: v.token,
    })),
    outputs: v.outputs.map(({ amount, owner_commitment }) => ({ amount, owner_commitment })),
    auth_done: false,
    withdraw_to: v.public_inputs.withdraw_to,
    tx_leaves: v.inputs.map((i) => i.note),
    zkstate_leaves: [v.zkstate_leaf],
    reserve_config: v.reserve_config,
    users_leaves: v.users.map((u) => u.leaf),
  };
  const preview = await prover.preview(request);
  assert.ok(isProofExit(preview));
  assert.equal(preview.withdraw_amount, v.public_inputs.withdraw_amount);
  const change = { ...request, outputs: [{ ...request.outputs[0], amount: '1' }, request.outputs[1]] };
  assert.throws(() => prover.preview(change), /key_index/);

  const { fixtures } = JSON.parse(readFileSync(resolve(corpus, 'spend_fixtures.json')));
  for (const f of fixtures) {
    assert.equal(f.profile, 'P100');
    assert.ok(['ok', 'LogupSum'].includes(f.rust), f.name);
    const data = readFileSync(resolve(corpus, f.proof_file));
    assert.equal(data.length, f.proof_length);
    const file = {
      profile: 'P100',
      codec: 'mist-evm',
      proof: '0x' + data.toString('hex'),
      public_inputs: decodeStarkPublic(f.public_inputs),
      pi_bytes: f.public_inputs,
    };
    const verdict = await prover.verify(file);
    if (f.rust === 'LogupSum') {
      assert.equal(f.name, 'spend_p100_forged_amount');
      assert.equal(verdict.valid, false);
      assert.equal(verdict.error, f.rust);
      totals.rejectedAmounts++;
      continue;
    }
    assert.equal(verdict.valid, true, f.name + ' ' + verdict.error);
    totals.valid++;
    const calldata = encodeStarkSpend(file);
    const exit = f.name === 'spend_p100_exit';
    assert.equal(isProofExit(file.public_inputs), exit);
    const call = decodeFunctionData({ abi: starkChamberAbi, data: calldata });
    assert.equal(call.functionName, exit ? 'proofExit' : 'handleZkp');
    if (exit) {
      assert.equal(call.args[1].newNote1, 0n);
      assert.equal(call.args[1].newNote2, 0n);
      assert.ok(call.args[1].withdrawAmount > 0n);
      totals.exits++;
    }
    assert.ok((calldata.length - 2) / 2 < limit, f.name + ' calldata');
    for (const region of f.regions) {
      const bad = Buffer.from(data);
      bad[region.end - 1] ^= 1;
      const result = await prover.verify({ ...file, proof: '0x' + bad.toString('hex') });
      assert.equal(result.valid, false, f.name + ' / ' + region.name);
      totals.mutations++;
    }
    // The same proof under a statement with another first nullifier.
    const pi = Buffer.from(f.public_inputs.slice(2), 'hex');
    pi[31] ^= 1;
    const pi_bytes = '0x' + pi.toString('hex');
    const forged = await prover.verify({ ...file, pi_bytes, public_inputs: decodeStarkPublic(pi_bytes) });
    assert.equal(forged.valid, false, f.name + ' forged statement');
    totals.changedStatements++;
    assert.equal((await prover.verify(file)).valid, true);
  }
} finally {
  prover.terminate();
}
assert.equal(totals.valid, 6);
assert.equal(totals.exits, 1);
assert.equal(totals.rejectedAmounts, 1);
assert.equal(totals.changedStatements, 6);
assert.ok(totals.mutations >= 85);
console.log('STARK P100 proof corpus checked', totals);
