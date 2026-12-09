/**
 * レンダーパスへの描画コマンドを WebGL2 で実行する
 *
 * WebGPU と同じく、パスの開始から終わりまでのコマンドを記録し、{@link end} でまとめて実行する。
 * 呼び出し側は `DynamicBuffers.flush()` を `end()` より前に呼ぶので、描画はその時点の uniform を読む。
 *
 * @internal
 */

import type BindGroup from "../BindGroup";
import type GpuBuffer from "../GpuBuffer";
import RenderPass from "../RenderPass";
import RenderPassEncoder from "../RenderPassEncoder";
import type RenderPipeline from "../RenderPipeline";
import WebGL2BindGroup from "./WebGL2BindGroup";
import WebGL2Buffer from "./WebGL2Buffer";
import WebGL2RenderPass from "./WebGL2RenderPass";
import WebGL2RenderPipeline from "./WebGL2RenderPipeline";
import type WebGL2SamplerCache from "./WebGL2SamplerCache";
import type WebGL2RenderState from "./WebGL2RenderState";
import type WebGL2VertexAttribs from "./WebGL2VertexAttribs";


const enum Op {
    SET_PIPELINE,
    SET_BIND_GROUP,
    SET_VERTEX_BUFFER,
    RESTORE_VERTEX_BUFFERS,
    SET_INDEX_BUFFER,
    DRAW,
    DRAW_POINTS,
    DRAW_INDEXED,
    SET_SCISSOR_RECT,
    SET_VIEWPORT,
}


class WebGL2RenderPassEncoder extends RenderPassEncoder {

    /**
     * @param gl             - WebGL2 コンテキスト
     * @param render_pass    - パスの開始と終了
     * @param render_state   - レンダーステートを適用するオブジェクト
     * @param vertex_attribs - 有効な頂点属性配列のトラッカー
     * @param pass           - パスの内容
     * @param framebuffer    - 描画先。`null` は既定のフレームバッファ
     * @param sampler_cache  - サンプラの共有キャッシュ。渡すとパスの終わりに外す
     * @param viewport       - パスの開始で当てるビューポート
     * @param scope          - 開いているパスの数と、実行中かどうか。デバイスが持つ
     */
    constructor( gl:             WebGL2RenderingContext,
                 render_pass:    WebGL2RenderPass,
                 render_state:   WebGL2RenderState,
                 vertex_attribs: WebGL2VertexAttribs,
                 pass:           RenderPass,
                 framebuffer:    WebGLFramebuffer | null,
                 resolve:        readonly WebGL2RenderPass.Resolve[] = [],
                 sampler_cache:  WebGL2SamplerCache | null = null,
                 viewport?:      { width: number, height: number },
                 scope?:         WebGL2RenderPassEncoder.Scope )
    {
        super();

        this._gl             = gl;
        this._render_pass    = render_pass;
        this._render_state   = render_state;
        this._vertex_attribs = vertex_attribs;
        this._pass           = pass;
        this._framebuffer    = framebuffer;
        this._resolve        = resolve;
        this._sampler_cache  = sampler_cache;
        this._viewport       = viewport;
        this._scope          = scope;
        this._ops            = [];
        this._args           = [];
        this._recorded_pipeline = null;
        this._scissor        = false;
        this._pipeline       = null;
        this._index_type     = gl.UNSIGNED_SHORT;
        this._slot_mask      = 0;
        this._divisors       = [];
        this._slot_buffers   = [];
        this._slot_offsets   = [];
        this._multiple_colors = framebuffer !== null && pass.color.length > 1;
        this._num_draw_buffers = -1;
    }


    override setPipeline( pipeline: RenderPipeline ): void
    {
        // uniform とテクスチャユニットはプログラムごとなので、プログラムの切り替え時にバインドし直す
        if ( pipeline === this._recorded_pipeline ) return;
        ++this._pipeline_generation;
        this._recorded_pipeline = pipeline as WebGL2RenderPipeline;
        this._recorded_slots = 0;
        this._pending_bind_groups = this._retained_groups.length !== 0;
        this._record( Op.SET_PIPELINE, pipeline );
    }


    override setBindGroup( index:                 number,
                           group:                 BindGroup,
                           dynamic_byte_offsets:  readonly number[] = [] ): void
    {
        this._requireRecordedPipeline( "setBindGroup" );
        this.requireBindable( this._recorded_pipeline, index, group );
        const layout = this._recorded_pipeline!.bind_group_layouts[index]!;
        if ( group.layout !== layout && group.layout.key !== layout.key ) {
            throw new Error( `mapray: the bind group at index ${index} does not match the pipeline's layout` );
        }
        let retained = this._retained_groups[index];
        if ( retained !== undefined && retained.group === group &&
             sameOffsetsAt( this._recorded_offsets, retained.offset_start, retained.offset_count, dynamic_byte_offsets ) ) {
            if ( retained.generation === this._pipeline_generation ) return;
        }
        else {
            // Copy offsets into the flat buffer to avoid mutating recorded commands and per-call slice allocations.
            const offset_start = this._recorded_offsets.length;
            const offset_count = dynamic_byte_offsets.length;
            for ( let i = 0; i < offset_count; ++i ) {
                this._recorded_offsets.push( dynamic_byte_offsets[i] );
            }
            if ( retained === undefined ) {
                retained = this._retained_groups[index] = { group, offset_start, offset_count, generation: 0 };
            }
            else {
                retained.group = group;
                retained.offset_start = offset_start;
                retained.offset_count = offset_count;
            }
        }
        retained.generation = this._pipeline_generation;
        this._record( Op.SET_BIND_GROUP, index, group, retained.offset_start, retained.offset_count );
    }


    override setVertexBuffer( slot: number, buffer: GpuBuffer, byte_offset: number = 0 ): void
    {
        this._requireRecordedPipeline( "setVertexBuffer" );
        // ディスクリプタに無いスロットは、呼び出した場所で止める
        this._recorded_pipeline!.vertexAttribs( slot );
        this._recorded_slots |= 1 << slot;
        this._bound_slots |= 1 << slot;
        this._record( Op.SET_VERTEX_BUFFER, slot, buffer, byte_offset );
    }


    override setIndexBuffer( buffer: GpuBuffer,
                             format: RenderPassEncoder.IndexFormat ): void
    {
        this._record( Op.SET_INDEX_BUFFER, buffer, format );
        this._index_buffer_recorded = true;
    }


    override draw( vertex_count: number, instance_count: number = 1 ): void
    {
        this._prepareDraw( "draw" );
        this._record( Op.DRAW, vertex_count, instance_count );
    }


    override drawPoints( point_count: number, first_point: number = 0 ): void
    {
        this._prepareDraw( "drawPoints" );
        this._record( Op.DRAW_POINTS, point_count, first_point );
    }


    override drawIndexed( index_count: number, instance_count: number = 1, first_index: number = 0 ): void
    {
        if ( !this._index_buffer_recorded ) {
            this._requireRecordedPipeline( "drawIndexed" );
            throw new Error( "mapray: setIndexBuffer must come before drawIndexed" );
        }
        this._prepareDraw( "drawIndexed" );
        this._record( Op.DRAW_INDEXED, index_count, instance_count, first_index );
    }


    override setScissorRect( x: number, y: number, width: number, height: number ): void
    {
        this._record( Op.SET_SCISSOR_RECT, x, y, width, height );
    }


    override setViewport( x: number, y: number, width: number, height: number ): void
    {
        if ( this._viewport === undefined ) {
            throw new Error( "mapray: setViewport needs a pass opened with its viewport" );
        }
        this._record( Op.SET_VIEWPORT, x, y, width, height );
    }


    /** 記録したコマンドでパスを実行し、有効にした `SCISSOR_TEST` ・属性・サンプラを戻す */
    override end(): void
    {
        const scope = this._scope;
        if ( scope ) scope.executing = true;
        try {
            this._render_pass.begin( this._pass, this._framebuffer, this._render_state, this._viewport );
            let completed = false;
            try {
                try {
                    this._execute();
                }
                finally {
                    this._restorePassState();
                }
                completed = true;
            }
            finally {
                if ( completed ) this._render_pass.end( this._pass, this._framebuffer, this._resolve );
                else {
                    this._render_state.invalidate( true );
                    this._render_pass.abort();
                }
            }
        }
        finally {
            this._ops.length = 0;
            this._args.length = 0;
            this._recorded_offsets.length = 0;
            this._recorded_pipeline = null;
            this._index_buffer_recorded = false;
            this._pipeline = null;
            this._bound_slots = 0;
            this._retained_groups.length = 0;
            if ( scope ) {
                scope.executing = false;
                --scope.open;
            }
        }
    }


    private _record( op: Op, a?: unknown, b?: unknown, c?: unknown, d?: unknown ): void
    {
        this._ops.push( op );
        this._args.push( a, b, c, d );
    }


    private _execute(): void
    {
        const ops  = this._ops;
        const args = this._args;
        for ( let i = 0, k = 0; i < ops.length; ++i, k += 4 ) {
            switch ( ops[i] ) {
            case Op.SET_PIPELINE:      this._setPipeline( args[k] as WebGL2RenderPipeline ); break;
            case Op.SET_BIND_GROUP:    this._setBindGroup( args[k] as number, args[k + 1] as WebGL2BindGroup, args[k + 2] as number, args[k + 3] as number ); break;
            case Op.SET_VERTEX_BUFFER: this._setVertexBuffer( args[k] as number, args[k + 1] as GpuBuffer, args[k + 2] as number ); break;
            case Op.RESTORE_VERTEX_BUFFERS: this._restoreVertexBuffers( args[k] as number ); break;
            case Op.SET_INDEX_BUFFER:  this._setIndexBuffer( args[k] as GpuBuffer, args[k + 1] as RenderPassEncoder.IndexFormat ); break;
            case Op.DRAW:              this._draw( args[k] as number, args[k + 1] as number ); break;
            case Op.DRAW_POINTS:       this._drawPoints( args[k] as number, args[k + 1] as number ); break;
            case Op.DRAW_INDEXED:      this._drawIndexed( args[k] as number, args[k + 1] as number, args[k + 2] as number ); break;
            case Op.SET_SCISSOR_RECT:  this._setScissorRect( args[k] as number, args[k + 1] as number, args[k + 2] as number, args[k + 3] as number ); break;
            case Op.SET_VIEWPORT:      this._setViewport( args[k] as number, args[k + 1] as number, args[k + 2] as number, args[k + 3] as number ); break;
            }
        }
    }


    private _prepareDraw( what: string ): void
    {
        this._requireRecordedPipeline( what );
        const pipeline = this._recorded_pipeline!;
        const missing = pipeline.attributed_slots & ~this._recorded_slots;

        if ( missing !== 0 ) {
            if ( ( missing & ~this._bound_slots ) !== 0 ) {
                throw new Error( `mapray: ${what} needs every vertex buffer of the pipeline set before drawing` );
            }
            this._record( Op.RESTORE_VERTEX_BUFFERS, missing );
            this._recorded_slots |= missing;
        }

        if ( this._pending_bind_groups ) this._restoreBindGroups( pipeline );
    }


    /** 切り替え後に明示的に設定されたグループを除き、新しいプログラムのユニットへ移す。 */
    private _restoreBindGroups( pipeline: WebGL2RenderPipeline ): void
    {
        const layouts = pipeline.bind_group_layouts;
        for ( let i = 0; i < layouts.length; ++i ) {
            if ( layouts[i].entries.length === 0 ) continue;
            const retained = this._retained_groups[i];
            if ( retained === undefined || retained.generation === this._pipeline_generation ) continue;
            if ( retained.group.layout.key !== layouts[i].key ) {
                throw new Error( `mapray: setBindGroup must replace the incompatible bind group at index ${i}` );
            }
            retained.generation = this._pipeline_generation;
            this._record( Op.SET_BIND_GROUP, i, retained.group, retained.offset_start, retained.offset_count );
        }
        this._pending_bind_groups = false;
    }


    private _restoreVertexBuffers( missing: number ): void
    {
        while ( missing !== 0 ) {
            const bit = missing & -missing;
            const slot = 31 - Math.clz32( bit );
            this._setVertexBuffer( slot, this._slot_buffers[slot]!, this._slot_offsets[slot] );
            missing ^= bit;
        }
    }


    /** `useProgram` とレンダーステートを当て、色のアタッチメントが複数あれば `drawBuffers` をパイプラインの出力の数に合わせる */
    private _setPipeline( pipeline: WebGL2RenderPipeline ): void
    {
        pipeline.bind( this._render_state );
        this._pipeline = pipeline;
        // 別のスロットが同じ属性 location を書き換えるため、前のパイプラインで設定したポインタを再利用できない。
        this._slot_mask = 0;
        if ( this._multiple_colors ) this._setDrawBuffers( pipeline.color_outputs );
    }


    /**
     * 先頭から `count` 枚の色のアタッチメントへ書くようにする。前と同じなら何もしない
     *
     * 出力の無いアタッチメントを `drawBuffers` に残すと、そこへ未定義の値が書かれる。
     */
    private _setDrawBuffers( count: number ): void
    {
        if ( count === this._num_draw_buffers ) return;
        const gl = this._gl;
        const buffers: GLenum[] = [];
        for ( let i = 0; i < count; ++i ) buffers.push( gl.COLOR_ATTACHMENT0 + i );
        gl.drawBuffers( buffers );
        this._num_draw_buffers = count;
    }


    /** バインドの手順を実行し、uniform はテクスチャユニットの基準を足して送る */
    private _setBindGroup( index: number, group: WebGL2BindGroup, offset_start: number, offset_count: number ): void
    {
        const pipeline = this._pipeline!;
        group.bind( pipeline.handle, this._recorded_offsets, pipeline.textureUnitBase( index ), offset_start, offset_count );
    }


    /** 位置の指定だけ済ませる。属性を有効にするのは描画の直前 */
    private _setVertexBuffer( slot: number, buffer: GpuBuffer, byte_offset: number ): void
    {
        const gl = this._gl;
        const pipeline = this._pipeline!;
        const attribs  = pipeline.vertexAttribs( slot );
        const bit = 1 << slot;

        // パスの中では VAO も属性の指定も他から変わらないので、同じバッファを同じ並びで渡し直すときは省く
        // (点群は 1 つの箱のバッファをタイルごとに何度も描く)。divisor の復元が必要なため、インスタンス属性は毎回記録する
        if ( attribs.divisor === 0 && ( this._slot_mask & bit ) !== 0 &&
             this._slot_buffers[slot] === buffer && this._slot_offsets[slot] === byte_offset ) return;
        this._slot_buffers[slot] = buffer;
        this._slot_offsets[slot] = byte_offset;

        gl.bindBuffer( gl.ARRAY_BUFFER, ( buffer as WebGL2Buffer ).handle );

        const divisor = attribs.divisor;
        for ( const attribute of attribs.attributes ) {
            if ( attribute.integer ) {
                gl.vertexAttribIPointer( attribute.location, attribute.count, attribute.type,
                                         attribute.byte_stride, attribute.byte_offset + byte_offset );
            }
            else {
                gl.vertexAttribPointer( attribute.location, attribute.count, attribute.type,
                                        attribute.normalized, attribute.byte_stride,
                                        attribute.byte_offset + byte_offset );
            }
            this._vertex_attribs.setDivisor( attribute.location, divisor );
            if ( divisor !== 0 ) this._divisors.push( attribute.location );
        }

        this._slot_mask |= bit;
    }


    /** 属性を有効にするのは描画の直前。位置の指定は済んでいればよい */
    private _applyAttribs( pipeline: WebGL2RenderPipeline ): void
    {
        this._vertex_attribs.set( pipeline.attribLocations( this._slot_mask ) );
    }


    /** `ELEMENT_ARRAY_BUFFER` へバインド、インデックスの GL 型を覚える */
    private _setIndexBuffer( buffer: GpuBuffer,
                             format: RenderPassEncoder.IndexFormat ): void
    {
        const gl = this._gl;
        gl.bindBuffer( gl.ELEMENT_ARRAY_BUFFER, ( buffer as WebGL2Buffer ).handle );
        this._index_type = format === RenderPassEncoder.IndexFormat.UINT32
            ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    }


    /** `drawArrays` / `drawArraysInstanced` で描く */
    private _draw( vertex_count: number, instance_count: number ): void
    {
        const gl = this._gl;
        const pipeline = this._pipeline!;
        const mode = pipeline.gl_draw_mode;
        this._applyAttribs( pipeline );
        if ( instance_count === 1 ) {
            gl.drawArrays( mode, 0, vertex_count );
        }
        else {
            gl.drawArraysInstanced( mode, 0, vertex_count, instance_count );
        }
    }


    /** `gl.POINTS` を 1 点 1 頂点で描く */
    private _drawPoints( point_count: number, first_point: number ): void
    {
        const gl = this._gl;
        // 1 点 1 頂点。大きさは頂点シェーダの `gl_PointSize` が決める
        this._applyAttribs( this._pipeline! );
        gl.drawArrays( gl.POINTS, first_point, point_count );
    }


    /** `drawElements` / `drawElementsInstanced` で描く */
    private _drawIndexed( index_count: number, instance_count: number, first_index: number ): void
    {
        const gl = this._gl;
        const pipeline = this._pipeline!;
        const mode = pipeline.gl_draw_mode;
        this._applyAttribs( pipeline );
        const byte_offset = first_index * ( this._index_type === gl.UNSIGNED_INT ? 4 : 2 );
        if ( instance_count === 1 ) {
            gl.drawElements( mode, index_count, this._index_type, byte_offset );
        }
        else {
            gl.drawElementsInstanced( mode, index_count, this._index_type, byte_offset, instance_count );
        }
    }


    /** WebGL2 に indirect は無い */
    override drawIndirect( buffer: GpuBuffer, byte_offset?: number ): void
    {
        throw new Error( "mapray: drawIndirect is not available on WebGL2."
                       + " Branch on Device.features." );
    }


    /** WebGL2 に indirect は無い */
    override drawIndexedIndirect( buffer: GpuBuffer, byte_offset?: number ): void
    {
        throw new Error( "mapray: drawIndexedIndirect is not available on WebGL2."
                       + " Branch on Device.features." );
    }


    private _setScissorRect( x: number, y: number, width: number, height: number ): void
    {
        const gl = this._gl;
        gl.enable( gl.SCISSOR_TEST );
        gl.scissor( x, y, width, height );
        this._scissor = true;
    }


    private _setViewport( x: number, y: number, width: number, height: number ): void
    {
        this._gl.viewport( x, y, width, height );
        this._viewport_changed = true;
    }


    private _restorePassState(): void
    {
        const gl = this._gl;

        if ( this._viewport_changed ) {
            gl.viewport( 0, 0, this._viewport!.width, this._viewport!.height );
            this._viewport_changed = false;
        }

        if ( this._scissor ) {
            gl.disable( gl.SCISSOR_TEST );
            this._scissor = false;
        }

        // バインドしたサンプラの設定はテクスチャのパラメータより優先される。パスの外の GL を直接呼ぶ描画が
        // 前のマテリアルのフィルタでサンプリングしないよう、ここで外す
        this._sampler_cache?.unbindAll();

        // パスの外へ既定の状態を渡す。トラッカーが持っているので既に 0 なら出ない
        for ( const location of this._divisors ) {
            this._vertex_attribs.setDivisor( location, 0 );
        }
        this._divisors.length = 0;
        this._slot_mask = 0;

        // パスの外の GL を直接呼ぶ描画は先頭のアタッチメントだけへ書く。描画先のフレームバッファがバインドされている間に戻す
        if ( this._num_draw_buffers !== -1 ) this._setDrawBuffers( 1 );
        this._num_draw_buffers = -1;
    }


    private _requireRecordedPipeline( what: string ): void
    {
        if ( this._recorded_pipeline === null ) {
            throw new Error( `mapray: setPipeline must come before ${what}` );
        }
    }


    private readonly _gl:           WebGL2RenderingContext;
    private readonly _render_pass:  WebGL2RenderPass;
    private readonly _render_state: WebGL2RenderState;
    private readonly _vertex_attribs: WebGL2VertexAttribs;
    private readonly _pass:         RenderPass;
    private readonly _framebuffer:  WebGLFramebuffer | null;

    /** パスの終わりにサンプラを外す。単体テストは渡さないことがある */
    private readonly _sampler_cache: WebGL2SamplerCache | null;

    private _scissor: boolean;

    /** 描画先が色のアタッチメントを複数持つフレームバッファか。そのときだけ `drawBuffers` を合わせる */
    private readonly _multiple_colors: boolean;

    /** このパスで `drawBuffers` に設定した数。`-1` はまだ設定していない */
    private _num_draw_buffers: number;

    private _viewport_changed = false;

    private readonly _resolve:      readonly WebGL2RenderPass.Resolve[];
    private readonly _divisors:     number[];

    /** 実行中のパイプライン。記録の時点で {@link _requireRecordedPipeline} が確かめるので、描画の実行では `null` でない */
    private _pipeline:   WebGL2RenderPipeline | null;
    private _index_type: GLenum;

    /** この描画で頂点バッファを渡したスロットのビット */
    private _slot_mask:  number;

    /** 現在のパイプラインで指定したバッファとオフセット。`_slot_mask` にあるスロットだけ有効。 */
    private readonly _slot_buffers: ( GpuBuffer | undefined )[];
    private readonly _slot_offsets: number[];

    private readonly _viewport?: { width: number, height: number };
    private readonly _scope?:    WebGL2RenderPassEncoder.Scope;

    /** 記録したコマンド。引数はコマンドごとに 4 つ分のスロットを {@link _args} に持つ */
    private readonly _ops:  Op[];
    private readonly _args: unknown[];

    /** 記録の時点で最後に設定したパイプライン。実行の時点の {@link _pipeline} とは別 */
    private _recorded_pipeline: WebGL2RenderPipeline | null;

    private _index_buffer_recorded = false;

    /** 記録しているパイプラインに切り替えた後で、頂点バッファを設定したスロットのビット */
    private _recorded_slots = 0;

    /** パス内で一度でも明示的に指定されたスロット。 */
    private _bound_slots = 0;
    private readonly _recorded_offsets: number[] = [];
    private readonly _retained_groups: ( { group: BindGroup, offset_start: number, offset_count: number, generation: number } | undefined )[] = [];
    private _pipeline_generation = 0;
    private _pending_bind_groups = false;

}


function sameOffsetsAt( recorded: readonly number[], start: number, count: number, offsets: readonly number[] ): boolean
{
    if ( count !== offsets.length ) return false;
    for ( let i = 0; i < count; ++i ) {
        if ( recorded[start + i] !== offsets[i] ) return false;
    }
    return true;
}


namespace WebGL2RenderPassEncoder {

/** 開いているパスの数と、記録したコマンドを実行している最中か */
export interface Scope {
    open: number;
    executing: boolean;
}

}


export default WebGL2RenderPassEncoder;
