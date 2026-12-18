// The generator ships P100 only and refuses a core registry that lacks it or disagrees with it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { starkConfigIds, starkProfiles } from '../src/stark/index.js';

const core = mkdtempSync(join(tmpdir(), 'mist-core-'));
const script = resolve(import.meta.dirname, '../scripts/sync-stark.mjs');
afterAll(() => rmSync(core, { recursive: true, force: true }));

const fields = [
  'air_id', 'preprocessed_root', 'interaction_pow_bits', 'composition_pow_bits', 'pow_bits',
  'log_blowup_factor', 'log_last_layer_degree_bound', 'n_queries', 'fold_step', 'min_lifting_log_size',
];
const { airId, preprocessedRoot, interactionPowBits, compositionPowBits, pcs } = starkProfiles.P100;
const p100 = {
  name: 'P100',
  config_id: starkConfigIds.P100,
  air_id: airId,
  preprocessed_root: preprocessedRoot,
  interaction_pow_bits: interactionPowBits,
  composition_pow_bits: compositionPowBits,
  pow_bits: pcs.powBits,
  log_blowup_factor: pcs.fri.logBlowupFactor,
  log_last_layer_degree_bound: pcs.fri.logLastLayerDegreeBound,
  n_queries: pcs.fri.nQueries,
  fold_step: pcs.fri.foldStep,
  min_lifting_log_size: pcs.minLiftingLogSize,
};
const other = { ...p100, name: 'P128C', config_id: '0x' + 'b9'.repeat(32), n_queries: 26 };
const registry = { default: 'P100', profiles: [p100, other], spend_profile_fields: fields };
const solidity = (id: string) => `bytes32 internal constant CONFIG_ID_P100 =\n    ${id};\n`;

function sync(reg: object, sol = solidity(p100.config_id)) {
  mkdirSync(join(core, 'testdata/stwo'), { recursive: true });
  mkdirSync(join(core, 'contracts/src/verifier/spend'), { recursive: true });
  writeFileSync(join(core, 'testdata/stwo/spend_profiles.json'), JSON.stringify(reg));
  writeFileSync(join(core, 'contracts/src/verifier/spend/SpendProfiles.sol'), sol);
  try {
    execFileSync(process.execPath, [script, '--check'], {
      env: { ...process.env, MIST_CORE: core, PATH: '' },
      stdio: 'pipe',
    });
  } catch (e) {
    return String((e as { stderr?: Buffer }).stderr ?? e);
  }
  return '';
}

it('takes P100 from a registry that agrees with the Solidity constants', () => {
  // Past the registry, the generator reads the contract ABIs, which this fixture lacks.
  expect(sync(registry)).toMatch(/forge/);
});

it.each([
  ['lacks P100', { ...registry, profiles: [other] }, /lacks P100/],
  ['defaults to another profile', { ...registry, default: 'P128C' }, /defaults to P128C/],
  ['lists other verifier fields', { ...registry, spend_profile_fields: fields.slice(1) }, /profile fields/],
  ['omits a P100 field', { ...registry, profiles: [{ ...p100, fold_step: undefined }, other] }, /lacks a verifier/],
  ['malforms the P100 AIR ID', { ...registry, profiles: [{ ...p100, air_id: '0x12' }, other] }, /lacks a verifier/],
])('refuses a registry that %s', (_, reg, error) => {
  expect(sync(reg)).toMatch(error);
});

it('refuses a P100 config ID that SpendProfiles.sol disagrees with', () => {
  expect(sync(registry, solidity(other.config_id))).toMatch(/P100: SpendProfiles.sol and spend_profiles.json disagree/);
  expect(sync(registry, '')).toMatch(/disagree/);
});
