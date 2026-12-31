declare const GPUBufferUsage: { MAP_READ: number; STORAGE: number; COPY_DST: number; COPY_SRC: number };
declare const GPUMapMode: { READ: number };
// Keccak-f[1600] for nonce search and the binary commitment trees. Each GPU invocation
// owns a complete permutation. Static lane indices let the compiler use registers.
import { keccak256 } from 'viem';
import { noTransfers } from './timing.js';

const rho = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const rc = [
  '0000000000000001',
  '0000000000008082',
  '800000000000808a',
  '8000000080008000',
  '000000000000808b',
  '0000000080000001',
  '8000000080008081',
  '8000000000008009',
  '000000000000008a',
  '0000000000000088',
  '0000000080008009',
  '000000008000000a',
  '000000008000808b',
  '800000000000008b',
  '8000000000008089',
  '8000000000008003',
  '8000000000008002',
  '8000000000000080',
  '000000000000800a',
  '800000008000000a',
  '8000000080008081',
  '8000000000008080',
  '0000000080000001',
  '8000000080008008',
];

function rot(name: string, n: number) {
  const v = n >= 32 ? name + '.yx' : name;
  n %= 32;
  return n ? `((${v} << vec2u(${n}u)) | (${v}.yx >> vec2u(${32 - n}u)))` : v;
}

export function shader(pairs = false) {
  const code = [
    `
  @group(0) @binding(0) var<storage,read> job: array<u32>;
  @group(0) @binding(1) var<storage,read_write> ${pairs ? 'parents: array<u32>' : 'best: atomic<u32>'};
  const rc = array<vec2u,24>(${rc.map((v) => `vec2u(0x${v.slice(8)}u,0x${v.slice(0, 8)}u)`).join(',')});
  fn swap(x:u32) -> u32 {
    return (x << 24u) | ((x << 8u) & 0xff0000u) | ((x >> 8u) & 0xff00u) | (x >> 24u);
  }
  @compute @workgroup_size(64)
  fn main(@builtin(global_invocation_id) gid:vec3u) {
    ${pairs ? 'let offset = gid.x * 16u;' : 'let nonce = job[8] + gid.x;'}
  `,
  ];
  for (let i = 0; i < 25; i++) {
    const v =
      pairs && i < 8
        ? `job[offset + ${i * 2}u], job[offset + ${i * 2 + 1}u]`
        : !pairs && i < 4
          ? `job[${i * 2}], job[${i * 2 + 1}]`
          : !pairs && i === 4
            ? '0u,swap(nonce)'
            : i === (pairs ? 8 : 5)
              ? '1u,0u'
              : i === 16
                ? '0u,0x80000000u'
                : '0u';
    code.push(`var a${i}=vec2u(${v});`);
  }
  code.push('for(var r=0u;r<24u;r++){');
  for (let x = 0; x < 5; x++) {
    code.push(`let c${x}=a${x}^a${5 + x}^a${10 + x}^a${15 + x}^a${20 + x};`);
  }
  for (let x = 0; x < 5; x++) {
    code.push(`let d${x}=c${(x + 4) % 5} ^ ${rot('c' + ((x + 1) % 5), 1)};`);
  }
  for (let i = 0; i < 25; i++) {
    const x = i % 5,
      y = Math.floor(i / 5),
      j = y + 5 * ((2 * x + 3 * y) % 5);
    code.push(`let t${i}=a${i}^d${x}; let b${j}=${rot('t' + i, rho[i])};`);
  }
  for (let i = 0; i < 25; i++) {
    const row = i - (i % 5);
    code.push(`a${i}=b${i} ^ ((~b${row + ((i + 1) % 5)}) & b${row + ((i + 2) % 5)});`);
  }
  code.push('a0=a0^rc[r]; }');
  if (pairs) {
    for (let i = 0; i < 4; i++) {
      code.push(`parents[gid.x*8u+${2 * i}u]=a${i}.x; parents[gid.x*8u+${2 * i + 1}u]=a${i}.y;`);
    }
  } else code.push('if(swap(a0.x) < job[9]) { atomicMin(&best,nonce); }');
  code.push('}');
  return code.join('\n');
}

export async function createGrinder() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error('Hardware WebGPU unavailable');
  const device = await adapter.requestDevice();
  try {
    return await checkedGrinder(adapter, device);
  } catch (e) {
    device.destroy();
    throw e;
  }
}

/** Build the pipelines on `device` and check both against the CPU. */
async function checkedGrinder(adapter: GPUAdapter, device: GPUDevice) {
  let lost = false;
  void device.lost.then(() => {
    lost = true;
  });
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: shader() }), entryPoint: 'main' },
  });
  const treePipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: shader(true) }), entryPoint: 'main' },
  });
  // The largest commitment has 2^19 leaves and therefore 2^18 first-level parents.
  const maxParents = 1 << 18;
  const source = device.createBuffer({
    size: maxParents * 64,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const target = device.createBuffer({
    size: maxParents * 32,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const staging = device.createBuffer({
    size: maxParents * 32,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const treeGroup = device.createBindGroup({
    layout: treePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: source } },
      { binding: 1, resource: { buffer: target } },
    ],
  });
  async function hashPairs(children: Uint8Array, parents: Uint8Array, io = transfers()) {
    const n = parents.length / 32;
    if (lost || n <= 0 || n > maxParents || n % 64 || children.length !== n * 64)
      throw Error('Invalid Merkle layer or device lost');
    io.write(device.queue, source, children);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(treePipeline);
    pass.setBindGroup(0, treeGroup);
    pass.dispatchWorkgroups(n / 64);
    pass.end();
    encoder.copyBufferToBuffer(target, 0, staging, 0, parents.length);
    await io.read(device.queue, encoder.finish(), staging, parents.length, (bytes) => {
      parents.set(new Uint8Array(bytes));
      if (lost) throw Error('WebGPU device lost');
    });
  }
  const job = device.createBuffer({ size: 40, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const best = device.createBuffer({
    size: 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const read = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: job } },
      { binding: 1, resource: { buffer: best } },
    ],
  });
  const grind = async (prefix: Uint8Array, bits: number, io = transfers()) => {
    if (prefix.length !== 32 || bits < 1 || bits > 31) throw Error('Unsupported grinding job');
    const size = 2 ** Math.min(19, Math.max(bits, 10));
    const data = new Uint32Array(10);
    new Uint8Array(data.buffer).set(prefix);
    data[9] = 2 ** (32 - bits);
    io.write(device.queue, best, new Uint32Array([0xffffffff]));
    for (let start = 0; start < 2 ** 32; start += size) {
      if (lost) throw Error('WebGPU device lost');
      data[8] = start;
      io.write(device.queue, job, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(size / 64);
      pass.end();
      encoder.copyBufferToBuffer(best, 0, read, 0, 4);
      const found = await io.read(device.queue, encoder.finish(), read, 4, (bytes) =>
        new Uint32Array(bytes)[0],
      );
      if (found !== 0xffffffff) {
        const input = new Uint8Array(40);
        input.set(prefix);
        new DataView(input.buffer).setUint32(36, found);
        if (found < start || found >= start + size || parseInt(keccak256(input).slice(2, 10), 16) >= data[9])
          throw Error('Invalid WebGPU nonce');
        return BigInt(found);
      }
    }
    throw Error('WebGPU nonce range exhausted');
  };
  // Check the shader before using it on a spend. WASM rechecks every result independently.
  const prefix = new Uint8Array(32);
  const found = await grind(prefix, 8);
  for (let i = 0n; i < found; i++) {
    const input = new Uint8Array(40);
    new DataView(input.buffer).setBigUint64(32, i);
    if (keccak256(input).startsWith('0x00')) throw Error('WebGPU self-test failed');
  }
  // Verify every parent in a small, nonuniform layer with an independent CPU hash.
  const example = Uint8Array.from({ length: 64 * 64 }, (_, i) => (i * 37 + (i >> 6)) & 255);
  const parents = new Uint8Array(64 * 32);
  await hashPairs(example, parents);
  for (let i = 0; i < 64; i++) {
    const expected = keccak256(example.subarray(i * 64, i * 64 + 64), 'bytes');
    if (expected.some((byte, j) => byte !== parents[i * 32 + j]))
      throw Error('WebGPU Merkle self-test failed');
  }
  return {
    grind,
    hashPairs,
    name:
      [adapter.info.vendor, adapter.info.architecture, adapter.info.description].filter(Boolean).join(' ') ||
      'WebGPU',
    destroy: () => device.destroy(),
  };
}

export function transfers() {
  const timing = noTransfers();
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
