// Write THIRD-PARTY-LICENSES.txt: the licences of the third-party code inside the package.
// sync-stark.mjs writes the part that comes from core. Run directly, this writes the npm part.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const target = 'wasm32-unknown-unknown';
export const licenseFile = 'THIRD-PARTY-LICENSES.txt';

// The licences this package may carry, in order of preference, and how to recognise each text.
// A crate that offers none of them stops the script.
const texts = {
  'Apache-2.0': /Apache License\s+Version 2\.0/,
  MIT: /Permission is hereby granted, free of charge[\s\S]*above copyright notice/,
  'BSD-3-Clause': /Redistributions in binary form[\s\S]*Neither the name/,
  Zlib: /provided 'as-is'/,
  'Unicode-3.0': /UNICODE LICENSE V3/,
};

/** The licences to use for an SPDX expression: one for each part that applies. */
export function choose(name, expression) {
  return (expression ?? '').split(/\s+AND\s+/).map((part, _, { length }) => {
    const offered = part.replace(/^\(([^()]*)\)$/, '$1').split(/\s*\/\s*|\s+OR\s+/);
    // AND binds tighter than OR, so a choice next to an AND needs its brackets.
    const clear = length === 1 || offered.length === 1 || part.startsWith('(');
    const used = clear && Object.keys(texts).find((id) => offered.includes(id));
    if (!used) throw Error(name + ' has the licence ' + JSON.stringify(expression) + ', which needs a review');
    return used;
  });
}

/** One component with the texts of the licences it is used under, and its NOTICE if it has one. */
export function component(name, version, expression, files) {
  const used = choose(name, expression).map((id) => {
    const text = Object.values(files).find((t) => texts[id].test(t) && !t.includes('LLVM Exceptions'));
    // The Apache-2.0 terms are the same for everyone. The others name their copyright holder.
    if (!text && id !== 'Apache-2.0') throw Error(name + ' has no ' + id + ' text');
    return { id, text };
  });
  const copyright = used
    .filter(({ id, text }) => id === 'Apache-2.0' && text)
    .flatMap(({ text }) => text.match(/^[ \t]*Copyright .*\d{4}.*$/gm) ?? []);
  const notices = Object.entries(files).filter(([file]) => /^notice/i.test(file)).map(([, text]) => text);
  return { name, version, used, copyright, notices };
}

const end = 'END OF TERMS AND CONDITIONS';
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const tidy = (text) => text.replace(/\r/g, '').replace(/[ \t]+$/gm, '').replace(/^\n+|\s+$/g, '');
const rule = '-'.repeat(80);

/** A list of components, then each different text once. */
function section(title, components) {
  const list = components.map(({ name, version, used, copyright }) =>
    [
      '  ' + name + ' ' + version + ' (' + used.map(({ id }) => id).join(' and ') + ')',
      ...copyright.map((line) => '    ' + line.trim()),
    ].join('\n'),
  );
  const groups = new Map();
  const add = (key, heading, text, name) => {
    const group = groups.get(key) ?? { heading, text, names: [] };
    groups.set(key, { ...group, names: [...group.names, name] });
  };
  for (const { name, version, used, notices } of components) {
    for (const { id, text } of used) if (id !== 'Apache-2.0') add(squash(text), id, text, name + ' ' + version);
    for (const text of notices) add(squash(text), 'NOTICE', text, name + ' ' + version);
  }
  return [
    title,
    list.join('\n'),
    ...[...groups.values()].map(({ heading, text, names }) =>
      [rule, heading + ': ' + names.join(', '), rule, '', tidy(text)].join('\n'),
    ),
  ].join('\n\n');
}

/** The licence and notice files of a folder, or of the nearest parent that has any, up to `top`. */
function licenseTexts(dir, top = dir) {
  const files = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|notice)/i.test(f.name));
  if (!files.length && dir !== top) return licenseTexts(dirname(dir), top);
  return Object.fromEntries(files.map(({ name }) => [name, readFileSync(join(dir, name), 'utf8')]).sort());
}

/** The crates linked into the WASM. Build-time macros stay out. */
function crates(rust, toolchain) {
  const cargo = (...args) =>
    execFileSync('cargo', ['+' + toolchain, ...args], { cwd: rust, encoding: 'utf8', maxBuffer: 1 << 28 });
  const tree = cargo(
    'tree', '--locked', '-p', 'mist-wasm', '--target', target, '-e', 'normal,no-proc-macro', '--prefix', 'none', '-f', '{p}',
  );
  const { packages } = JSON.parse(cargo('metadata', '--locked', '--format-version', '1', '--filter-platform', target));
  return [...new Set(tree.trim().split('\n').map((line) => line.split(' ').slice(0, 2).join(' ')))].sort().flatMap((id) => {
    const found = packages.filter((p) => p.name + ' v' + p.version === id);
    if (found.length !== 1) throw Error(found.length + ' crates match ' + id);
    const [{ name, version, license, source, manifest_path }] = found;
    if (!source) return [];
    const dir = dirname(manifest_path);
    // A Git dependency keeps its licence at the top of its checkout: git/checkouts/<repo>/<commit>.
    const top = source.startsWith('git+') ? dir.match(/^.*[\\/]checkouts[\\/][^\\/]+[\\/][^\\/]+/)[0] : dir;
    return [component(name, version, license, licenseTexts(dir, top))];
  });
}

// Parts of the standard library itself, which its own notice covers.
const own = [
  'alloc', 'compiler_builtins', 'core', 'panic_abort', 'panic_unwind', 'proc_macro', 'rustc_std_workspace_alloc',
  'rustc_std_workspace_core', 'rustc_std_workspace_std', 'std', 'std_detect', 'sysroot', 'test', 'unwind',
];
// Rust's notices leave these out. They only print backtraces, and the WASM holds none of them.
const backtrace = ['addr2line', 'adler2', 'memchr', 'miniz_oxide', 'object'];

/** The Rust standard library, from the notices in its toolchain. */
function standardLibrary(toolchain) {
  const rustc = (...args) => execFileSync('rustc', ['+' + toolchain, ...args], { encoding: 'utf8' }).trim();
  const sysroot = rustc('--print', 'sysroot');
  const doc = join(sysroot, 'share/doc/rust');
  const builtins = join(sysroot, 'lib/rustlib/src/rust/library/compiler-builtins');
  if (!existsSync(builtins)) throw Error('Run rustup component add rust-src --toolchain ' + toolchain);
  const version = rustc('--version').replace(/^rustc /, '');
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"' };
  const plain = (html) =>
    html.replace(/<[^>]+>/g, '').replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) =>
      code ? String.fromCodePoint(code) : (entities[name] ?? all),
    );
  const html = readFileSync(join(doc, 'COPYRIGHT-library.html'), 'utf8');
  if (!/unicode_data\.rs[\s\S]{0,200}Unicode-3\.0/.test(html)) throw Error('The Rust notices changed their form');
  const linked = readdirSync(join(sysroot, 'lib/rustlib', target, 'lib'))
    .flatMap((file) => file.match(/^lib(\w+)-[0-9a-f]+\.rlib$/)?.[1] ?? [])
    .filter((name) => !own.includes(name) && !backtrace.includes(name));
  const dependencies = html.split(/<h3>/).slice(1).flatMap((entry) => {
    const [, name, number] = entry.match(/^\S+ ([\w-]+?)-(\d[^<]*)<\/h3>/) ?? [];
    if (!name || !linked.includes(name.replaceAll('-', '_'))) return [];
    const files = [...entry.matchAll(/<summary><code>([^<]+)<\/code><\/summary>\s*<pre>([\s\S]*?)<\/pre>/g)];
    const license = plain(entry.match(/<b>License:<\/b>([^\n]*)/)[1]).trim();
    return [component(name, number, license, Object.fromEntries(files.map(([, file, text]) => [file, plain(text)])))];
  });
  const missing = linked.filter((name) => !dependencies.some((d) => d.name.replaceAll('-', '_') === name));
  if (!linked.length || missing.length) throw Error('The Rust notices lack ' + (missing.join(', ') || 'every crate'));
  // These two files hold several licences and say which code each one covers.
  const mixed = (name, path) => {
    const used = [{ id: 'several licences', text: readFileSync(join(builtins, path), 'utf8') }];
    return { name, version, used, copyright: [], notices: [] };
  };
  const unicode = { id: 'Unicode-3.0', text: readFileSync(join(doc, 'licenses/Unicode-3.0.txt'), 'utf8') };
  const copyright = ['Copyright The Rust Project Developers (see https://thanks.rust-lang.org)'];
  return [
    { name: 'std, alloc and core', version, used: [{ id: 'Apache-2.0' }, unicode], copyright, notices: [] },
    mixed('compiler-builtins', 'LICENSE.txt'),
    mixed('libm', 'libm/LICENSE.txt'),
    ...dependencies,
  ];
}

/** The libraries compiled into the devnet contracts. */
function solidity(contracts) {
  const lock = JSON.parse(readFileSync(join(contracts, 'foundry.lock'), 'utf8'));
  // The lock file also names some libraries by an old lib/ path. forge-std only runs scripts and tests.
  const names = new Set(Object.keys(lock).map((path) => basename(path)).filter((name) => name !== 'forge-std'));
  return [...names].sort().map((name) => {
    const path = join('deps', name);
    const { version, license } = JSON.parse(readFileSync(join(contracts, path, 'package.json'), 'utf8'));
    return component(name, version, license, licenseTexts(join(contracts, path)));
  });
}

const npmTitle = 'npm packages in dist/';
const header = (commit) => `Third-party software in @mistcash/sdk

@mistcash/sdk is under the MIT licence in LICENSE. It contains the software listed here, each under
the licence named next to it. Software offered under Apache-2.0 or another licence is used under
Apache-2.0.

The Rust and Solidity lists are for commit ${commit}
of the contracts and circuits.
`;

/** Everything that comes from core: the WASM and the devnet contracts. */
export function coreLicenses(core, commit) {
  const rust = resolve(core, 'stwo-circuits');
  const toolchain = readFileSync(join(rust, 'rust-toolchain.toml'), 'utf8').match(/^channel = "([^"]+)"/m)[1];
  const linked = crates(rust, toolchain);
  const std = standardLibrary(toolchain);
  // The Apache-2.0 terms appear once, so every copy must hold the same ones. Copies differ in
  // spacing, in their last lines after the terms, and in the address of the licence.
  const copies = [...linked, ...std].flatMap(({ name, used }) =>
    used.filter(({ id, text }) => id === 'Apache-2.0' && text).map(({ text }) => ({ name, terms: text.split(end)[0] })),
  );
  const plain = (text) => squash(text.replace(/https?:\/\/www\.apache\.org\/licenses\/?/, ''));
  for (const { name, terms } of copies)
    if (plain(terms) !== plain(copies[0].terms)) throw Error(name + ' has other Apache-2.0 terms');
  return (
    [
      header(commit),
      [rule, 'Apache-2.0', rule, '', tidy(copies[0].terms + end)].join('\n'),
      section('Rust crates in wasm/mist-stark.wasm', linked),
      section('Rust standard library in wasm/mist-stark.wasm', std),
      section('Solidity libraries in devnet/devnet.json', solidity(resolve(core, 'contracts'))),
    ].join('\n\n') + '\n\n'
  );
}

/** The npm packages bundled into dist. esbuild names the file each part comes from. */
export function npmLicenses() {
  const dist = join(root, 'dist');
  const paths = readdirSync(dist)
    .filter((file) => file.endsWith('.js'))
    .flatMap((file) => [...readFileSync(join(dist, file), 'utf8').matchAll(/^\/\/ (node_modules\/\S+)$/gm)])
    .map(([, path]) => path.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)[0]);
  if (!paths.length) throw Error('dist names no npm code. Check how esbuild marks it');
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages;
  const bundled = [...new Set(paths)].sort().map((path) => {
    const { name, version, license } = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
    if (lock[path]?.version !== version) throw Error(path + ' is not the version in package-lock.json. Run npm ci');
    return component(name, version, license, licenseTexts(join(root, path)));
  });
  return section(npmTitle, bundled) + '\n';
}

/** The two parts of a licence file. */
export function split(file) {
  const at = file.indexOf('\n' + npmTitle + '\n') + 1;
  return at ? { core: file.slice(0, at), npm: file.slice(at) } : { core: file, npm: '' };
}

/** The digest of the core part, which wasm/stark.json records. */
export const digest = (core) => createHash('sha256').update(core).digest('hex');

/** Fail unless the licence file was written for this WASM, devnet and dist. */
export function checkLicenses({ builtFrom: { commit }, licenses }, withDist) {
  const { core, npm } = split(readFileSync(join(root, licenseFile), 'utf8'));
  if (!core.startsWith(header(commit)) || digest(core) !== licenses)
    throw Error(licenseFile + ' is not the one for core ' + commit + '. Run npm run sync:stark');
  if (withDist && npm !== npmLicenses()) throw Error(licenseFile + ' is stale for dist. Run npm run build && npm run licenses');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const path = join(root, licenseFile);
  writeFileSync(path, split(readFileSync(path, 'utf8')).core + npmLicenses());
}
