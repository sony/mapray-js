/**
 * WebGPU と WebGL2 で共有する GPU インターフェース
 *
 * WebGPU のリソースとコマンドの扱いに合わせ、WebGL2 でも同じインターフェースを実装する。
 *
 * @internal
 */

export { default as UniformBufferFormat, UniformFormat } from "./UniformBufferFormat";
export { default as DynamicBuffers } from "./DynamicBuffers";
export type { default as GpuTimings } from "./GpuTimings";
export { default as VertexLayout } from "./VertexLayout";
export { default as RenderState } from "./RenderState";
export { default as SamplerState } from "./SamplerState";
export { default as TextureFormat } from "./TextureFormat";
export type { default as TextureCompression } from "./TextureCompression";
export { default as RenderPass } from "./RenderPass";
export { default as GpuBuffer } from "./GpuBuffer";
export { default as UniformBuffer } from "./UniformBuffer";
export { default as GpuTexture } from "./GpuTexture";
export { default as GpuTextureView } from "./GpuTextureView";
export { default as BindGroupLayout } from "./BindGroupLayout";
export { default as ShaderPreprocessor } from "./ShaderPreprocessor";

export * as webgl2 from "./webgl2/";
export * as webgpu from "./webgpu/";
export { default as Device } from "./Device";
export { default as createDevice } from "./createDevice";
export { default as RenderPipeline } from "./RenderPipeline";
export { default as BindGroup } from "./BindGroup";
export { default as RenderPassEncoder } from "./RenderPassEncoder";
export { default as ComputePipeline } from "./ComputePipeline";
export { default as ComputePassEncoder } from "./ComputePassEncoder";
