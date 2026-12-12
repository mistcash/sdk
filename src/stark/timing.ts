declare const GPUMapMode: { READ: number };

// Signed IDs from mist-air's Phase. Nested stages include their children.
const names = [
  'key',
  'witness',
  'prove',
  'encode',
  'verify',
  'serialize',
  'mainTrace',
  'twiddles',
  'preprocessedCommit',
  'mainCommit',
  'interactionTrace',
  'interactionCommit',
  'stark',
  'grind',
] as const;
export type Phases = Partial<Record<(typeof names)[number], number>>;

export function phaseTimer(grind: (ms: number) => void) {
  const phases: Phases = {};
  const stack: { id: number; start: number }[] = [];
  function mark(id: number) {
    const now = performance.now();
    const name = names[Math.abs(id) - 1];
    if (!name) throw Error('Unknown STARK phase');
    if (id > 0) {
      stack.push({ id, start: now });
      return;
    }
    const begin = stack.pop();
    if (begin?.id !== -id) throw Error('Unbalanced STARK phase');
    const ms = now - begin.start;
    phases[name] = (phases[name] ?? 0) + ms;
    if (name === 'grind') grind(ms);
  }
  function finish() {
    if (stack.length) throw Error('Unclosed STARK phase');
    return phases;
  }
  return { mark, finish };
}

export type TransferTiming = {
  uploadBytes: number;
  downloadBytes: number;
  dispatches: number;
  writeMs: number;
  waitMs: number;
  readMs: number;
};

export function transfers() {
  const timing: TransferTiming = {
    uploadBytes: 0,
    downloadBytes: 0,
    dispatches: 0,
    writeMs: 0,
    waitMs: 0,
    readMs: 0,
  };
  function write(queue: GPUQueue, target: GPUBuffer, data: Uint8Array | Uint32Array) {
    const start = performance.now();
    queue.writeBuffer(target, 0, data);
    timing.uploadBytes += data.byteLength;
    timing.writeMs += performance.now() - start;
  }

  // Submit-to-map includes queueing, device work, the staging copy and synchronization.
  async function read<T>(
    queue: GPUQueue,
    commands: GPUCommandBuffer,
    staging: GPUBuffer,
    bytes: number,
    copy: (data: ArrayBuffer) => T,
  ) {
    const start = performance.now();
    queue.submit([commands]);
    timing.dispatches++;
    try {
      await staging.mapAsync(GPUMapMode.READ, 0, bytes);
    } finally {
      timing.waitMs += performance.now() - start;
    }
    const ready = performance.now();
    try {
      const data = staging.getMappedRange(0, bytes);
      timing.downloadBytes += data.byteLength;
      return copy(data);
    } finally {
      staging.unmap();
      timing.readMs += performance.now() - ready;
    }
  }
  return { timing, write, read };
}
