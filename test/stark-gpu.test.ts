import { afterEach, expect, it, vi } from 'vitest';
import { createGrinder } from '../src/stark/gpu.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

// A device whose every readback is `found`, the nonce the search reports.
function gpu(found: number) {
  const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
  const device = {
    lost: new Promise(() => {}),
    destroy: vi.fn(),
    queue: { writeBuffer() {}, submit() {} },
    createShaderModule: () => ({}),
    createComputePipelineAsync: vi.fn(async () => ({ getBindGroupLayout: () => ({}) })),
    createBuffer: () => ({ mapAsync: async () => {}, getMappedRange: () => Uint32Array.of(found).buffer, unmap() {} }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ beginComputePass: () => pass, copyBufferToBuffer() {}, finish: () => ({}) }),
  };
  vi.stubGlobal('GPUBufferUsage', {});
  vi.stubGlobal('GPUMapMode', {});
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info: {}, requestDevice: async () => device }) } });
  return device;
}

it('rejects a device that fails the self-test and releases it', async () => {
  // Nonce 0 does not reach the self-test's 8 bits.
  const device = gpu(0);
  await expect(createGrinder()).rejects.toThrow('Invalid WebGPU nonce');
  expect(device.destroy).toHaveBeenCalledOnce();
});

it('releases a device that cannot build its pipelines', async () => {
  const device = gpu(0);
  device.createComputePipelineAsync.mockRejectedValueOnce(Error('Shader rejected'));
  await expect(createGrinder()).rejects.toThrow('Shader rejected');
  expect(device.destroy).toHaveBeenCalledOnce();
});
