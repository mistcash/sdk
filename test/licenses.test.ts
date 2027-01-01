import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
// @ts-expect-error a plain script without types
import { choose, component } from '../scripts/licenses.mjs';

const mit = 'Permission is hereby granted, free of charge ... The above copyright notice ...';
const apache = 'Apache License\nVersion 2.0, January 2004\n   Copyright 2024 Someone\n   Copyright [yyyy] [name]';

it.each([
  ['MIT', ['MIT']],
  ['MIT/Apache-2.0', ['Apache-2.0']],
  ['Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT', ['Apache-2.0']],
  ['MIT OR LGPL-2.1-or-later', ['MIT']],
  ['(MIT OR Apache-2.0) AND Unicode-3.0', ['Apache-2.0', 'Unicode-3.0']],
])('chooses a licence from %s', (expression, used) => {
  expect(choose('crate', expression)).toEqual(used);
});

it.each(['GPL-3.0-only', 'MPL-2.0', 'MIT AND LGPL-2.1-or-later', 'Apache-2.0 AND BSD-3-Clause OR MIT', 'MIT-0', '', undefined])(
  'stops at the licence %s', (expression) => {
    expect(() => choose('crate', expression)).toThrow('crate has the licence');
  },
);

it('takes the text, the copyright and the NOTICE from the files of a package', () => {
  const files = { 'LICENSE-APACHE': apache, 'LICENSE-MIT': mit, NOTICE: 'Made by Someone' };
  expect(component('crate', '1.0.0', 'MIT OR Apache-2.0', files)).toEqual({
    name: 'crate', version: '1.0.0', used: [{ id: 'Apache-2.0', text: apache }],
    copyright: ['   Copyright 2024 Someone'], notices: ['Made by Someone'],
  });
  expect(component('crate', '1.0.0', 'MIT', files).used).toEqual([{ id: 'MIT', text: mit }]);
  expect(() => component('crate', '1.0.0', 'MIT', { LICENSE: apache })).toThrow('crate has no MIT text');
});

it('lists the code in every part of the package', () => {
  const file = readFileSync(resolve(import.meta.dirname, '../THIRD-PARTY-LICENSES.txt'), 'utf8');
  for (const name of ['stwo 2', 'subtle 2', 'std, alloc and core 1', 'openzeppelin-contracts 5', 'viem 2', '@noble/hashes 1'])
    expect(file).toContain('\n  ' + name);
});
