// Reuses WebLLM's bind groups (the WebGPU objects that tell one GPU step which
// buffers to work on). webllm-patches.ts makes WebLLM call this in place of
// device.createBindGroup() for every step of a reply.

/** Where a layout or a buffer leads: to the step's next buffer, or to its bind group after the last one. */
class Branch {
  readonly next = new WeakMap<GPUBindGroupLayout | GPUBuffer, Branch>();
  bindGroup?: GPUBindGroup;
}

const root = new Branch();
const newBranch = () => new Branch();

/** A descriptor as WebLLM writes it: buffers only, bound in order from 0. A buffer's size is always the same for one layout. */
interface Descriptor {
  layout: GPUBindGroupLayout;
  entries: { binding: number; resource: GPUBufferBinding }[];
}

/**
 * The bind group for a layout and its buffers, created the first time they come together.
 * Everything is held weakly, so WebLLM can drop a buffer as before: the bind groups made with it
 * can then never be asked for again, and are collected along with it.
 */
export function reuseBindGroup(device: GPUDevice, descriptor: Descriptor): GPUBindGroup {
  let branch = root.next.getOrInsertComputed(descriptor.layout, newBranch);
  for (const { resource } of descriptor.entries) branch = branch.next.getOrInsertComputed(resource.buffer, newBranch);
  branch.bindGroup ??= device.createBindGroup(descriptor);
  return branch.bindGroup;
}
