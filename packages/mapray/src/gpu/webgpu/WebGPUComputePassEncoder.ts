/**
 * コンピュートパスに WebGPU のディスパッチを記録する
 *
 * @internal
 */

import type BindGroup from "../BindGroup";
import ComputePassEncoder from "../ComputePassEncoder";
import type ComputePipeline from "../ComputePipeline";
import type GpuBuffer from "../GpuBuffer";
import WebGPUBindGroup from "./WebGPUBindGroup";
import WebGPUBuffer from "./WebGPUBuffer";
import WebGPUComputePipeline from "./WebGPUComputePipeline";


class WebGPUComputePassEncoder extends ComputePassEncoder {

    /**
     * @param pass   - `beginComputePass()` が返したエンコーダ
     * @param on_end - {@link end} の後に呼ぶ。デバイスが開いているパスを数える
     */
    constructor( pass: GPUComputePassEncoder, on_end: () => void = () => {} )
    {
        super();
        this._pass   = pass;
        this._on_end = on_end;
    }


    /** `GPUComputePassEncoder.setPipeline` へ渡す */
    override setPipeline( pipeline: ComputePipeline ): void
    {
        this._pass.setPipeline( ( pipeline as WebGPUComputePipeline ).handle );
    }


    /** `GPUComputePassEncoder.setBindGroup` へ渡す */
    override setBindGroup( index:                 number,
                           group:                 BindGroup,
                           dynamic_byte_offsets:  readonly number[] = [] ): void
    {
        if ( group.layout.group !== index ) {
            throw new Error(
                `mapray: the group is declared at ${group.layout.group} but was set at ${index}` );
        }
        // WebIDL のシーケンス引数には `undefined` を渡せない。
        this._pass.setBindGroup( index, ( group as WebGPUBindGroup ).handle,
                                 dynamic_byte_offsets );
    }


    /** `GPUComputePassEncoder.dispatchWorkgroups` へ渡す */
    override dispatchWorkgroups( x: number, y: number = 1, z: number = 1 ): void
    {
        this._pass.dispatchWorkgroups( x, y, z );
    }


    /** `GPUComputePassEncoder.dispatchWorkgroupsIndirect` へ渡す */
    override dispatchWorkgroupsIndirect( buffer: GpuBuffer, byte_offset: number = 0 ): void
    {
        this._pass.dispatchWorkgroupsIndirect( ( buffer as WebGPUBuffer ).handle, byte_offset );
    }


    /** `GPUComputePassEncoder.end` を呼ぶ */
    override end(): void
    {
        this._pass.end();
        this._on_end();
    }


    /**
     * `GpuLayer` に渡す WebGPU のコンピュートパスエンコーダ
     *
     * @internal
     */
    get handle(): GPUComputePassEncoder { return this._pass; }

    private readonly _on_end: () => void;
    private readonly _pass: GPUComputePassEncoder;

}


export default WebGPUComputePassEncoder;
