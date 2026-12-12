export const nonceWorkerName = 'mist-stark-nonce';
const count = 131072;
const chunk = BigInt(count);
const searchMs = 5 * 60_000;

type Words = readonly [bigint, bigint, bigint, bigint];
type Job = { module: WebAssembly.Module; words: Words; bits: number };
type Request = { start: bigint } | (Job & { start: bigint });
type Grind = (...args: [...Words, number, bigint, number]) => bigint;

// This child instantiates only the parent's verified code. No prover memory or host services.
export function nonceWorker() {
  let scan: ((start: bigint) => bigint) | undefined;
  return ({ data: { request } }: MessageEvent<{ request: Request }>) => {
    if ('module' in request) {
      const { module, words, bits } = request;
      const imports: WebAssembly.Imports = Object.create(null);
      for (const entry of WebAssembly.Module.imports(module)) {
        (imports[entry.module] ??= {})[entry.name] = () => {
          throw Error('Unexpected nonce worker import');
        };
      }
      const { grind_range } = new WebAssembly.Instance(module, imports).exports;
      scan = (start) => (grind_range as Grind)(...words, bits, start, count);
    }
    if (!scan) throw Error('Missing nonce job');
    self.postMessage(scan(request.start));
  };
}

function search(child: Worker, start: bigint, job?: Job) {
  return new Promise<bigint>((resolve, reject) => {
    child.onerror = (e) => {
      e.preventDefault();
      reject(Error('Nonce worker failed'));
    };
    child.onmessageerror = reject;
    child.onmessage = ({ data }) => {
      if (data === -1n) return resolve(data);
      if (typeof data !== 'bigint' || BigInt.asIntN(64, data) !== data) return reject(Error('Invalid nonce'));
      const nonce = BigInt.asUintN(64, data);
      if (nonce < start || nonce >= start + chunk) return reject(Error('Nonce outside range'));
      resolve(nonce);
    };
    child.postMessage({ request: { ...job, start } });
  });
}

export function cpuGrinder(module: WebAssembly.Module) {
  const width = Math.min(6, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 0) / 2));
  if (!(width >= 2) || typeof Worker !== 'function' || !self.location) return;
  const url = new URL(self.location.href);
  if (url.origin !== self.origin || !['https:', 'http:'].includes(url.protocol)) return;
  if (!WebAssembly.Module.exports(module).some((e) => e.name === 'grind_range' && e.kind === 'function')) return;
  return async (prefix: DataView, bits: number) => {
    if (bits < 20) return -1n;
    // Bound responsive misses too. The current searches get 32 times their expected work.
    const limit = 1n << BigInt(Math.min(bits + 5, 31));
    const deadline = performance.now() + searchMs;
    const children: Worker[] = [];
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const words: Words = [
        prefix.getBigUint64(0), prefix.getBigUint64(8), prefix.getBigUint64(16), prefix.getBigUint64(24),
      ];
      for (let i = 0; i < width; i++) {
        children.push(new Worker(url.href, { name: nonceWorkerName, type: 'module' }));
      }
      const stride = BigInt(width) * chunk;
      for (let base = 0n; base < limit; base += stride) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return -1n;
        const job = base === 0n ? { module, words, bits } : undefined;
        // Wait for every lower range even if a later range returns a hit first.
        const active = children.slice(0, Number((limit - base) / chunk));
        const wave = active.map((child, i) => search(child, base + BigInt(i) * chunk, job));
        const results = await Promise.race([
          Promise.all(wave),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(Error('Nonce worker timeout')), Math.min(10_000, remaining));
          }),
        ]);
        clearTimeout(timeout);
        if (performance.now() >= deadline) return -1n;
        const hit = results.find((n) => n !== -1n);
        if (hit !== undefined) return hit;
      }
    } catch {
      // Worker policy, cloning, timeouts and invalid answers all defer to Rust.
    } finally {
      clearTimeout(timeout);
      for (const child of children) child.terminate();
    }
    return -1n;
  };
}
