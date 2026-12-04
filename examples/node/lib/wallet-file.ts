// Persists what a MistClient knows only locally: its notes (amount and
// blinding are the only way to spend them), its reserve key exchanges, and
// the key indices it has used. Lose these and the funds are unspendable.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MistClient, StorageAdapter } from '@mistcash/sdk';

// JSON with bigints, which Note.amount is.
const replacer = (_: string, v: unknown) => (typeof v === 'bigint' ? { $bigint: v.toString() } : v);
const reviver = (_: string, v: unknown) =>
  v && typeof v === 'object' && '$bigint' in v ? BigInt((v as { $bigint: string }).$bigint) : v;

function readJson(path: string): Record<string, unknown> {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8'), reviver) : {};
}

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, replacer, 2));
}

/** A StorageAdapter over one JSON file, for `new MistClient({ store })`. */
export function fileStore(path: string): StorageAdapter {
  return {
    get: (key) => (readJson(path)[key] as string | undefined) ?? null,
    set: (key, value) => writeJson(path, { ...readJson(path), [key]: value }),
  };
}

/** Load saved notes and key exchanges into a client, and its used key indices. */
export async function loadWallet(client: MistClient, path: string) {
  const saved = readJson(path);
  client.notes = (saved.notes as MistClient['notes']) ?? [];
  client.ukx = (saved.ukx as MistClient['ukx']) ?? {};
  await client.restoreKeyIndices();
}

/** Save the client's notes and key exchanges. Call after every deposit, spend and join. */
export function saveWallet(client: MistClient, path: string) {
  writeJson(path, { ...readJson(path), notes: client.notes, ukx: client.ukx });
}
