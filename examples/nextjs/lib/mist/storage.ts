// Saves what only this browser knows: the notes (their blindings are the
// only way to spend them), the reserve key exchanges, and used key indices.
// Clearing site data loses them, so a production app backs them up, e.g.
// encrypted under the MIST secret.
import type { MistClient, StorageAdapter } from '@mistcash/sdk';

const replacer = (_: string, v: unknown) => (typeof v === 'bigint' ? { $bigint: v.toString() } : v);
const reviver = (_: string, v: unknown) =>
  v && typeof v === 'object' && '$bigint' in v ? BigInt((v as { $bigint: string }).$bigint) : v;

/** localStorage under one prefix per chain and account. */
export function localStore(prefix: string): StorageAdapter {
  return {
    get: (key) => localStorage.getItem(`${prefix}:${key}`),
    set: (key, value) => localStorage.setItem(`${prefix}:${key}`, value),
  };
}

export async function loadWallet(client: MistClient, store: StorageAdapter) {
  const saved = JSON.parse((await store.get('wallet')) ?? '{}', reviver) as Partial<Pick<MistClient, 'notes' | 'ukx'>>;
  client.notes = saved.notes ?? [];
  client.ukx = saved.ukx ?? {};
  await client.restoreKeyIndices();
}

export async function saveWallet(client: MistClient, store: StorageAdapter) {
  await store.set('wallet', JSON.stringify({ notes: client.notes, ukx: client.ukx }, replacer));
}
