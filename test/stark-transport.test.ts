// How calls reach the prover: through a worker in a browser, or in turn on the caller's thread.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadStarkProver, starkConfigIds } from '../src/stark/index.js';
import type { SpendProof } from '../src/stark/index.js';
import { sha256 as wasmSha256 } from '../wasm/stark.json';
import vectors from './stark-vectors.json';

type Message = { id: number; request: { op: string } };

/** Answers the two loading calls. A test answers, or withholds, every later one. */
class FakeWorker {
  static last: FakeWorker;
  sent: Message[] = [];
  terminate = vi.fn();
  onmessage!: (event: { data: unknown }) => void;
  onerror!: (event: { message?: string }) => void;
  onmessageerror!: () => void;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(message: Message) {
    structuredClone(message);
    this.sent.push(message);
    const { op } = message.request;
    if (op === 'init') this.reply(message, { kind: 'wasm' });
    if (op === 'config') this.reply(message, starkConfigIds.P100);
  }
  reply({ id }: Message, result: unknown) {
    this.onmessage({ data: { id, result, wasmSha256, timing: { ms: 1, phases: {} } } });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('worker', () => {
  async function load() {
    vi.stubGlobal('Worker', FakeWorker);
    const prover = await loadStarkProver();
    const worker = FakeWorker.last;
    worker.sent = [];
    return { prover, worker };
  }

  it('matches replies to calls by ID and passes on errors', async () => {
    const { prover, worker } = await load();
    const calls = [prover.identity(), prover.backend(), prover.identity()];
    const [first, second, third] = worker.sent;
    worker.onmessage({ data: { id: 999, result: 'stray' } });
    worker.reply(third, 'third');
    worker.onmessage({ data: { id: first.id, error: 'Error: refused' } });
    worker.reply(second, 'second');
    expect(await Promise.allSettled(calls)).toEqual([
      { status: 'rejected', reason: Error('Error: refused') },
      { status: 'fulfilled', value: 'second' },
      { status: 'fulfilled', value: 'third' },
    ]);
    expect(worker.terminate).not.toHaveBeenCalled();
  });

  it.each([
    ['crashes', (w: FakeWorker) => w.onerror({ message: 'boom' }), 'boom'],
    ['crashes without a message', (w: FakeWorker) => w.onerror({}), 'Worker failed to start'],
    ['sends an unreadable reply', (w: FakeWorker) => w.onmessageerror(), 'Invalid worker response'],
  ])('rejects every pending call and stops when the worker %s', async (_, fail, message) => {
    const { prover, worker } = await load();
    const calls = [prover.identity(), prover.backend()];
    fail(worker);
    for (const call of calls) await expect(call).rejects.toThrow(message);
    expect(worker.terminate).toHaveBeenCalledOnce();
    await expect(prover.identity()).rejects.toThrow('Prover terminated');
    expect(worker.sent).toHaveLength(2);
  });

  it('rejects pending and later calls when the caller terminates it', async () => {
    const { prover, worker } = await load();
    const call = prover.identity();
    prover.terminate();
    await expect(call).rejects.toThrow('Prover terminated');
    await expect(prover.identity()).rejects.toThrow('Prover terminated');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('rejects only the call whose request cannot be sent', async () => {
    const { prover, worker } = await load();
    const proof = { proof: () => {} } as unknown as SpendProof;
    await expect(prover.verify(proof)).rejects.toThrow(/could not be cloned/);
    const call = prover.identity();
    worker.reply(worker.sent[0], 'identity');
    expect(await call).toBe('identity');
  });
});

describe('caller thread', () => {
  const wasm = readFileSync(new URL('../wasm/mist-stark.wasm', import.meta.url));

  it('runs calls in order, continues after a failure and rejects the ones queued at termination', async () => {
    const prover = await loadStarkProver({ wasm });
    const settled: string[] = [];
    const note = (name: string, call: Promise<unknown>) =>
      call.then(
        () => settled.push(name),
        (e: Error) => settled.push(name + ': ' + e.message),
      );
    await Promise.all([
      note('identity', prover.identity()),
      note('verify', prover.verify({ profile: 'P128C' } as unknown as SpendProof)),
      note('backend', prover.backend()),
    ]);
    expect(settled).toEqual(['identity', expect.stringMatching(/^verify: /), 'backend']);
    const queued = prover.identity();
    prover.terminate();
    await expect(queued).rejects.toThrow('Prover terminated');
  }, 30_000);

  it('takes the request as it was when called, as the worker does', async () => {
    const [{ pi_bytes, ...public_inputs }] = vectors;
    const file = { profile: 'P100', codec: 'mist-evm', proof: '0xdead', pi_bytes, public_inputs, prove_seconds: 0 };
    const prover = await loadStarkProver({ wasm });
    try {
      const call = prover.verify(file as SpendProof);
      file.profile = 'P128C';
      expect((await call).valid).toBe(false);
      await expect(prover.verify(file as SpendProof)).rejects.toThrow(/wrong proof profile/);
    } finally {
      prover.terminate();
    }
  }, 30_000);
});
