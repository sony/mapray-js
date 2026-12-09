/**
 * WebGPU のレンダーパスに描画コマンドを記録する
 *
 * @internal
 */

import type BindGroup from "../BindGroup";
import type GpuBuffer from "../GpuBuffer";
import RenderPassEncoder from "../RenderPassEncoder";
import type RenderPipeline from "../RenderPipeline";
import WebGPUBindGroup from "./WebGPUBindGroup";
import WebGPUBuffer from "./WebGPUBuffer";
import WebGPURenderPipeline from "./WebGPURenderPipeline";


class WebGPURenderPassEncoder extends RenderPassEncoder {

    /**
     * @param pass   - `beginRenderPass()` が返したエンコーダ
     * @param on_end - {@link end} の後に呼ぶ。デバイスが開いているパスを数える
     */
    constructor( pass: GPURenderPassEncoder, on_end: () => void = () => {} )
    {
        super();
        this._pass   = pass;
        this._on_end = on_end;
    }


    /** ステンシルの参照値だけはパイプラインに含まれないので、ここで当てる */
    override setPipeline( pipeline: RenderPipeline ): void
    {
        // setVertexBuffer() でスロットの基準オフセットを取得するために保持する。
        if ( pipeline !== this._pipeline ) this.forgetBound();
        this._pipeline = pipeline;
        this._pass.setPipeline( ( pipeline as WebGPURenderPipeline ).handle );

        // ステンシル参照値はパスの状態なので、パイプラインを切り替えるたびに設定する。
        const stencil = pipeline.render_state.stencil;
        if ( stencil !== null ) {
            this._pass.setStencilReference( stencil.reference );
        }
    }


    /** `GPURenderPassEncoder.setBindGroup` へ渡す */
    override setBindGroup( index:                number,
                           group:                BindGroup,
                           dynamic_byte_offsets: readonly number[] = [] ): void
    {
        this.requireBindable( this._pipeline, index, group );
        if ( this.isBound( index, group, dynamic_byte_offsets ) ) return;
        this._pass.setBindGroup( index, ( group as WebGPUBindGroup ).handle,
                                 dynamic_byte_offsets );
        this.noteBound( index, group, dynamic_byte_offsets );
    }


    /** 属性ごとの連続ブロックの開始をバッファのオフセットとして渡す */
    override setVertexBuffer( slot: number, buffer: GpuBuffer, byte_offset: number = 0 ): void
    {
        // WebGPU の属性オフセットはストライド内に収める必要がある。属性ごとのブロックの開始位置は
        // 頂点バッファのオフセットに含める。
        // 先に呼ぶと byte_base を足せず、ずれた位置から読む。WebGL2 と同じく止める
        const pipeline = this._pipeline;
        if ( pipeline === null ) {
            throw new Error( "mapray: setPipeline must come before setVertexBuffer" );
        }
        const layout = pipeline.vertex_buffers[slot];
        this._pass.setVertexBuffer( slot, ( buffer as WebGPUBuffer ).handle,
                                    ( layout?.byte_base ?? 0 ) + byte_offset );
    }


    /** `GPURenderPassEncoder.setIndexBuffer` へ渡す */
    override setIndexBuffer( buffer: GpuBuffer,
                             format: RenderPassEncoder.IndexFormat ): void
    {
        this._pass.setIndexBuffer( ( buffer as WebGPUBuffer ).handle,
                                   format === RenderPassEncoder.IndexFormat.UINT32
                                       ? "uint32" : "uint16" );
    }


    /** `GPURenderPassEncoder.draw` へ渡す */
    override draw( vertex_count: number, instance_count: number = 1 ): void
    {
        this._pass.draw( vertex_count, instance_count );
    }


    /** `GPURenderPassEncoder.drawIndexed` へ渡す */
    override drawIndexed( index_count: number, instance_count: number = 1, first_index: number = 0 ): void
    {
        this._pass.drawIndexed( index_count, instance_count, first_index );
    }


    /** `GPURenderPassEncoder.drawIndirect` へ渡す */
    override drawIndirect( buffer: GpuBuffer, byte_offset: number = 0 ): void
    {
        this._pass.drawIndirect( ( buffer as WebGPUBuffer ).handle, byte_offset );
    }


    /** `GPURenderPassEncoder.drawIndexedIndirect` へ渡す */
    override drawIndexedIndirect( buffer: GpuBuffer, byte_offset: number = 0 ): void
    {
        this._pass.drawIndexedIndirect( ( buffer as WebGPUBuffer ).handle, byte_offset );
    }


    /** 1 点 = 1 インスタンス・4 頂点の四角形で描く */
    override drawPoints( point_count: number, first_point: number = 0 ): void
    {
        // 1 点 = 1 インスタンス・4 頂点の四角形。頂点シェーダが 4 隅を置く。
        // 点の並びの途中から描くので、頂点ではなくインスタンスの開始位置を渡す
        this._pass.draw( 4, point_count, 0, first_point );
    }


    /** WebGPU の行 0 (上端) が v = 0 の行なのでそのまま渡す。深度の範囲は変えない */
    override setViewport( x: number, y: number, width: number, height: number ): void
    {
        this._pass.setViewport( x, y, width, height, 0, 1 );
    }


    /** WebGPU の行 0 (上端) が v = 0 の行なのでそのまま渡す */
    override setScissorRect( x: number, y: number, width: number, height: number ): void
    {
        this._pass.setScissorRect( x, y, width, height );
    }


    /** `GPURenderPassEncoder.end` を呼ぶ */
    override end(): void
    {
        this._pass.end();
        this._on_end();
    }


    /**
     * WebGPU のレンダーパスエンコーダ
     *
     * `GpuLayer` がアプリケーション自身のパイプラインで描くのに渡す。
     *
     * @internal
     */
    get handle(): GPURenderPassEncoder { return this._pass; }

    private readonly _on_end: () => void;
    private readonly _pass: GPURenderPassEncoder;

    private _pipeline: RenderPipeline | null = null;

}


export default WebGPURenderPassEncoder;
