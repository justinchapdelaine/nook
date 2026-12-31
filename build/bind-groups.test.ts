import { describe, expect, it, vi } from "vitest";
import { reuseBindGroup } from "./bind-groups";

const layout = () => ({}) as GPUBindGroupLayout;
const buffer = () => ({}) as GPUBuffer;
const descriptor = (layout: GPUBindGroupLayout, ...buffers: GPUBuffer[]) => ({
  layout,
  entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
});

function fakeDevice() {
  const createBindGroup = vi.fn(() => ({}) as GPUBindGroup);
  return { device: { createBindGroup } as unknown as GPUDevice, createBindGroup };
}

describe("reuseBindGroup", () => {
  it("creates one bind group for the same layout and buffers", () => {
    const { device, createBindGroup } = fakeDevice();
    const [l, a, b] = [layout(), buffer(), buffer()];
    const first = reuseBindGroup(device, descriptor(l, a, b));
    expect(reuseBindGroup(device, descriptor(l, a, b))).toBe(first);
    expect(createBindGroup).toHaveBeenCalledExactlyOnceWith(descriptor(l, a, b));
  });

  it("tells apart other layouts, other buffers, another order and fewer buffers", () => {
    const { device } = fakeDevice();
    const [l, a, b, c] = [layout(), buffer(), buffer(), buffer()];
    const groups = [
      descriptor(l, a, b),
      descriptor(layout(), a, b),
      descriptor(l, a, c),
      descriptor(l, b, a),
      descriptor(l, a),
    ].map((d) => reuseBindGroup(device, d));
    expect(new Set(groups).size).toBe(groups.length);
  });
});
