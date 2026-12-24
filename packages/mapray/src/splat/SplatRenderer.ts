/**
 * Gaussian splat を 1 フレーム分描く (WebGPU 専用)
 *
 * 全部のデータ ({@link GaussianSplat} と 3D Tiles のタイルの splat) の splat を前処理で 1 つの列に集め、まとめて遠い順に並べてから描く。
 * データごとに並べると、重なったデータの境目で前後関係が崩れるため。
 *
 * シーンの描画では、splat をシーンの描画先へ直接描かず、シーンの深度を写した splat の描画先へ描いてから、シーンへ重ねる。
 * splat の描画先は 1 サンプルにする。splat は縁がぼけているので絵はほぼ変わらず、重ね塗りの多い splat の塗りの費用がシーンのサンプル数に比例しない。
 *
 * @internal
 */

import type BindGroup from "../gpu/BindGroup";
import type ComputePassEncoder from "../gpu/ComputePassEncoder";
import type Device from "../gpu/Device";
import GpuBuffer from "../gpu/GpuBuffer";
import type GpuTexture from "../gpu/GpuTexture";
import PipelineOptionCache from "../gpu/PipelineOptionCache";
import RenderPass from "../gpu/RenderPass";
import type RenderState from "../gpu/RenderState";
import TextureFormat from "../gpu/TextureFormat";
import type RenderPassEncoder from "../gpu/RenderPassEncoder";
import type UniformBufferFormat from "../gpu/UniformBufferFormat";
import * as AtmosphereLighting from "../AtmosphereLighting";
import { AtmosphereLightingMode } from "../AtmosphereLighting";
import DrawPass from "../DrawPass";
import DrawRecorder, { type DirectDrawSource } from "../DrawRecorder";
import FrameBuffer from "../FrameBuffer";
import GeoMath, { type Matrix, type Vector3 } from "../GeoMath";
import type PerformanceMonitor from "../PerformanceMonitor";
import type RenderStage from "../RenderStage";
import type Viewer from "../Viewer";
import type GaussianSplatCollection from "./GaussianSplatCollection";
import { selectChunks, buildTable } from "./SplatLod";
import SplatPipeline from "./SplatPipeline";
import type { SplatGpuResources, SplatGpuSegment, SplatSource } from "./SplatSource";


class SplatRenderer {

    /**
     * @param device - GPU デバイス。compute を持つこと
     */
    constructor( device: Device )
    {
        this._device   = device;
        this._capacity = 0;
        this._projected = null;
        this._keys     = [ null, null ];
        this._values   = [ null, null ];
        this._levels   = [];
        this._counter  = device.createBuffer( 16, GpuBuffer.Usage.STORAGE );
        this._args     = device.createBuffer( 32, GpuBuffer.Usage.INDIRECT_STORAGE );
        this._gated    = device.createBuffer( 32, GpuBuffer.Usage.INDIRECT_STORAGE );
        this._changed  = device.createBuffer( 16, GpuBuffer.Usage.STORAGE );
        this._last_depth = null;
        this._last_depth_size = 0;
        this._pass     = null;
        this._offscreen = null;
        this._offscreen_format = null;
        this._depth_accum = null;
        // 前処理が書く描画用の値は 1 つの storage バッファに置くので、描く数はその上限にも収める
        this._max_draw_count = Math.min( SplatPipeline.MAX_DRAW_COUNT,
            Math.floor( device.limits.max_storage_buffer_size / ( SplatPipeline.PROJECTED_WORDS * 4 ) ) );
    }


    /**
     * 描く
     *
     * compute パスを積んでから、シーンの描画先の内容を残したまま (loadOp: load) 開くパスで描く。レンダーパスが開いていない時点で呼ぶこと。
     *
     * @param stage   - 描画ステージ
     * @param splats  - 描くデータ (読み込み済みで表示するもの)
     * @param width   - 描画先の幅 [px]
     * @param height  - 描画先の高さ [px]
     * @param screen  - 画面の大きさ [px]。splat の画面上の大きさの上限に使う。ピックの描画先はピックする点の周りだけを画面と同じ画素の密度で
     *                  写すので、描画先の大きさではなく元の画面の大きさを渡す
     * @param pass    - シーンの描画先
     * @param targets - シーンの描画先の実体
     * @param rid_of  - ピックのとき、データの RID を返す関数。ピックでなければ `null`
     * @param timer   - GPU 時間の計測区間の開始と終了
     * @param collection - 描く数の予算と自動調整の持ち主。ピックでは使わない
     */
    encode( stage:   RenderStage,
            splats:  readonly SplatSource[],
            width:   number,
            height:  number,
            screen:  readonly [ number, number ],
            pass:    RenderPass,
            targets: RenderPass.Targets,
            rid_of:  ( ( splat: SplatSource ) => number ) | null,
            timer:   SplatRenderer.Timer,
            collection: GaussianSplatCollection ): void
    {
        const device = this._device;
        const entries: Entry[] = [];
        for ( const splat of splats ) {
            const gpu = splat.gpuResources( device );
            if ( gpu === null || splat.count === 0 ) continue;
            entries.push( { splat, gpu } );
        }
        if ( entries.length === 0 ) return;

        // ピックは視野が狭いカメラで描くので選び直さず、直前のシーンの描画が選んだチャンクを使う (見えている絵と合わせる)
        if ( rid_of === null ) this._selectChunks( stage, entries, width, height, collection );
        let total = 0;
        for ( const entry of entries ) total += entry.gpu.lod.total;
        if ( total === 0 ) return;

        const draw_pass = ( this._pass ??= new DrawPass( stage.glenv ) );
        draw_pass.setStageUniforms( stage.stage_uniforms );

        // 前処理の入力が前のフレームと同じなら、前処理と並べ替えを飛ばし、残っている結果から描く
        let reuse = false;
        if ( rid_of === null ) {
            const same = this._updateSignature( stage, entries, width, height, screen, pass, targets );
            const settled = !( collection.target_frame_rate > 0 ) || collection.budget_controller.settled;
            reuse = same && settled && this._sorted;
            this._last_reused = reuse;
        }
        if ( !reuse ) this._preprocessAndSort( stage, entries, total, width, height, screen, rid_of, timer, draw_pass );

        const m = stage._view_to_clip;
        this._draw_source.draw_values = {
            u_projection: [ m[10], m[14], m[11], m[15] ],
            u_to_ndc:     [ 2 / width, 2 / height ],
        };
        timed( timer, "scene.gaussianSplat.draw", () => {
            if ( rid_of !== null ) {
                draw_pass.run( pass, targets, encoder => this._draw( encoder, draw_pass, pass, SplatPipeline.PICK_STATE,
                                                                     SplatPipeline.PICK_VARIANT ) );
                return;
            }
            // 前処理を飛ばしたフレームで splat の描画先へ描くときは、前の絵を残しておき、写したシーンの深度が前のフレームと
            // 変わったときだけ描き直す。深度は地表の表示やエンティティなど CPU で比べきれないもので変わるので GPU で比べ、
            // 描くかを間接描画の数で決める。カメラが動いている間は毎フレーム描くので比べない。
            // 前の深度は 1 つの storage バッファに置くので、その上限を超える大きさでも比べない
            const keep = reuse && width * height * 4 <= this._device.limits.max_storage_buffer_size;
            const offscreen = this._prepareOffscreen( stage, pass, width, height, !keep );
            const gated   = offscreen !== null && keep;
            const draw_to = offscreen ?? { render_pass: pass, targets };
            const state   = offscreen !== null ? SplatPipeline.OFFSCREEN_DRAW_STATE : SplatPipeline.DRAW_STATE;
            const accum   = this._prepareDepthAccum( stage, draw_to, width, height, gated );
            if ( gated ) this._dispatchGate( draw_pass, offscreen, width, height, !this._kept );
            this._kept = gated;
            const run_to  = accum ?? draw_to;
            const variant = accum !== null ? SplatPipeline.SCENE_DEPTH_VARIANT : SplatPipeline.SCENE_VARIANT;
            draw_pass.run( run_to.render_pass, run_to.targets, encoder => {
                if ( gated ) this._clearOffscreen( encoder, run_to.render_pass );
                this._draw( encoder, draw_pass, run_to.render_pass, state, variant, gated );
            } );
            // splat の描画先へ描いたときは必ず accum がある
            if ( accum === null ) return;
            draw_pass.run( pass, targets, encoder => {
                this._resolve_source.draw_values = { u_projection: this._draw_source.draw_values.u_projection,
                                                     u_threshold:  DEPTH_THRESHOLD };
                if ( offscreen !== null ) this._composite( encoder, draw_pass, pass, offscreen, accum.texture );
                this._resolveDepth( encoder, draw_pass, pass, accum.texture );
            } );
        } );
    }


    /** 前処理で splat を 1 つの列に集め、シーンの描画なら遠い順に並べる */
    private _preprocessAndSort( stage:     RenderStage,
                                entries:   readonly Entry[],
                                total:     number,
                                width:     number,
                                height:    number,
                                screen:    readonly [ number, number ],
                                rid_of:    ( ( splat: SplatSource ) => number ) | null,
                                timer:     SplatRenderer.Timer,
                                draw_pass: DrawPass ): void
    {
        const capacity = Math.min( total, this._max_draw_count );
        this._ensureCapacity( capacity );

        this._device.clearBuffer( this._counter );

        timed( timer, "scene.gaussianSplat.preprocess", () => {
            draw_pass.runCompute( "splat.preprocess", compute => {
                for ( const entry of entries ) {
                    const rid = rid_of !== null ? rid_of( entry.splat ) : 0;
                    for ( const segment of entry.gpu.segments ) {
                        this._dispatchPreprocess( compute, draw_pass, stage, entry, segment, width, height, screen, rid );
                    }
                }
                this._dispatchArgs( compute, draw_pass );
            } );
        } );

        // ピックは深度テストで手前が残るので並べない
        if ( rid_of === null ) {
            timed( timer, "scene.gaussianSplat.sort", () => {
                draw_pass.runCompute( "splat.sort", compute => {
                    for ( let p = 0; p < SplatPipeline.RADIX_PASSES; ++p ) {
                        this._dispatchRadixPass( compute, draw_pass, p );
                    }
                } );
            } );
        }

        // ピックの前処理は、描く値と数 (`_projected`・`_keys[0]`・`_counter`・`_args`) を上書きする
        this._sorted = rid_of === null;
    }


    /**
     * 前処理と並べ替えの結果を決める値を {@link _signature} に並べ、前のフレームと同じだったかを返す
     *
     * カメラ・描画先・配置・表示のパラメータ・選んだチャンクのほか、splat の色に入る大気の光と露出と、前処理が読む大気の LUT の世代も比べる。
     */
    private _updateSignature( stage:      RenderStage,
                              entries:    readonly Entry[],
                              width:      number,
                              height:     number,
                              screen:     readonly [ number, number ],
                              pass:       RenderPass,
                              targets:    RenderPass.Targets ): boolean
    {
        const values: unknown[] = [ width, height, screen[0], screen[1], pass, targets.color?.[0], targets.depth_stencil ];
        pushValue( values, stage.gocs_to_clip );
        for ( const entry of entries ) {
            const params = entry.splat.render_parameters;
            values.push( entry.splat, entry.gpu, params.opacity_scale, params.sh_degree, params.antialiased, params.linear_color,
                         params.point_size, lightingCode( params.atmosphere_lighting_mode, stage.viewer ), params.min_contribution );
            pushValue( values, params.clip_box?.min ?? null );
            pushValue( values, params.clip_box?.max ?? null );
            pushValue( values, entry.splat.getObjectToGocsMatrix( OBJECT_TO_GOCS ) );
            // 予算で絞ると、描く数の合計とチャンクの数が同じでも、密度の変更でチャンクごとの配分が変わる
            for ( const segment of entry.gpu.segments ) {
                const table = segment.table;
                values.push( table.total, table.visible_chunks );
                pushValue( values, table.table.subarray( 0, table.visible_chunks * 2 ) );
            }
        }
        values.push( stage.viewer.atmosphere?.getLUT()?.receiver_generation ?? -1 );
        for ( const value of Object.values( AtmosphereLighting.atmosphereValues( stage ) ) ) pushValue( values, value );
        for ( const value of Object.values( AtmosphereLighting.ldrOutputValues( stage, stage.ldr_output ) ) ) pushValue( values, value );

        const last = this._signature;
        let same = last.length === values.length;
        for ( let i = 0; same && i < values.length; ++i ) same = Object.is( last[i], values[i] );
        this._signature = values;
        return same;
    }


    /** GPU のバッファを破棄する */
    dispose(): void
    {
        this._destroySortBuffers();
        this._counter.destroy();
        this._args.destroy();
        this._gated.destroy();
        this._changed.destroy();
        this._last_depth?.destroy();
        this._last_depth = null;
        this._offscreen?.dispose();
        this._offscreen = null;
        this._depth_accum?.dispose();
        this._depth_accum = null;
    }


    private _dispatchPreprocess( compute:   ComputePassEncoder,
                                 draw_pass: DrawPass,
                                 stage:     RenderStage,
                                 entry:     Entry,
                                 segment:   SplatGpuSegment,
                                 width:     number,
                                 height:    number,
                                 screen:    readonly [ number, number ],
                                 rid:       number ): void
    {
        const splat  = entry.splat;
        const params = splat.render_parameters;
        const table  = segment.table;
        if ( table.total === 0 ) return;

        // splat の位置の座標系 → クリップを f64 で合成する。地球規模の並進がここで打ち消され、f32 へ落としても精度が残る
        const object_to_gocs  = splat.getObjectToGocsMatrix( OBJECT_TO_GOCS );
        const object_to_clip  = GeoMath.mul_GA( stage.gocs_to_clip, object_to_gocs, OBJECT_TO_CLIP );
        const view_to_gocs    = stage.view_to_gocs;
        CAMERA_GOCS[0] = view_to_gocs[12];
        CAMERA_GOCS[1] = view_to_gocs[13];
        CAMERA_GOCS[2] = view_to_gocs[14];
        const camera_local = splat.gocsToObject( CAMERA_GOCS, CAMERA_LOCAL );
        const key = keyRange( stage._view_to_clip );

        const source = this._direct;
        source.draw_format = SplatPipeline.PREPROCESS_UNIFORMS;
        source.draw_values = {
            u_object_to_clip: object_to_clip,
            u_object_to_gocs: object_to_gocs,
            u_camera_local:   camera_local,
            u_viewport:       [ width, height ],
            u_splat_count:    table.total,
            u_chunk_count:    table.visible_chunks,
            u_capacity:       this._capacity,
            u_sh_degree:      entry.gpu.sh_words > 0 ? params.sh_degree : 0,
            u_sh_words:       entry.gpu.sh_words,
            u_antialiased:    params.antialiased ? 1 : 0,
            u_linear_color:   params.linear_color ? 1 : 0,
            u_opacity_scale:  params.opacity_scale,
            u_point_size_px:  params.point_size,
            u_max_radius_px:  MAX_SCREEN_RATIO * Math.max( screen[0], screen[1] ),
            u_min_contribution: params.min_contribution,
            u_clip_min:       params.clip_box?.min ?? NO_CLIP_MIN,
            u_clip_max:       params.clip_box?.max ?? NO_CLIP_MAX,
            u_rid:            rid,
            u_lighting:       lightingCode( params.atmosphere_lighting_mode, stage.viewer ),
            u_key_log_far:    key.log_far,
            u_key_scale:      key.scale,
            u_key_max:        KEY_MAX,
        };
        source.resources = {
            u_splats:    segment.splats,
            u_sh:        segment.sh,
            u_projected: this._projected as GpuBuffer,
            u_keys:      this._keys[0] as GpuBuffer,
            u_counter:   this._counter,
            u_chunks:    segment.chunks,
        };
        const recorded = this._recorded;
        draw_pass.recorder.recordDirect( PREPROCESS_LAYOUTS, source, recorded );

        compute.setPipeline( this._device.getComputePipeline( SplatPipeline.PREPROCESS_OPTION ) );
        DrawRecorder.bindRecorded( compute, recorded );
        // マテリアルを通さない記録はフレーム共有のグループを組まないので、ここで取ってバインドする
        compute.setBindGroup( 2, stage.glenv.frame_textures.groupFor( this._device, SplatPipeline.PREPROCESS_FRAME_BINDINGS ) );
        const blocks = Math.ceil( table.total / SplatPipeline.WORKGROUP_SIZE );
        compute.dispatchWorkgroups( Math.min( blocks, MAX_WORKGROUPS ), Math.ceil( blocks / MAX_WORKGROUPS ) );
    }


    private _selectChunks( stage: RenderStage, entries: readonly Entry[], width: number, height: number,
                           collection: GaussianSplatCollection ): void
    {
        let wanted = 0;
        for ( const entry of entries ) {
            const object_to_gocs = entry.splat.getObjectToGocsMatrix( OBJECT_TO_GOCS );
            const object_to_clip = GeoMath.mul_GA( stage.gocs_to_clip, object_to_gocs, OBJECT_TO_CLIP );
            const gpu = entry.gpu;
            selectChunks( object_to_clip, gpu.chunk_starts, gpu.chunk_bounds,
                          { density: entry.splat.render_parameters.lod_density, width, height }, gpu.lod );
            for ( let c = 0; c < gpu.lod.counts.length; ++c ) wanted += gpu.lod.counts[c];
        }
        const budget = collection.splatBudgetForDraw();
        const fps    = collection.targetFrameRateForDraw();
        const cap    = Math.min( budget > 0 ? budget : Infinity, this._max_draw_count );
        // 使い回したフレームは軽いので、その間隔で予算を広げると、動き始めに広げた数を全部描いて重くなる
        const limit  = this._last_reused && fps > 0
                     ? collection.budget_controller.hold( performance.now(), cap )
                     : collection.budget_controller.update( performance.now(), wanted, cap, fps > 0 ? 1000 / fps : 0 );
        const drawn = Math.min( wanted, limit );
        let before = 0;
        for ( const entry of entries ) {
            const gpu = entry.gpu;
            let total = 0;
            for ( const segment of gpu.segments ) {
                const table = segment.table;
                before = buildTable( gpu.chunk_starts, drawn, wanted, gpu.lod.counts, table, before );
                if ( table.visible_chunks > 0 ) segment.chunks.write( table.table.subarray( 0, table.visible_chunks * 2 ) );
                total += table.total;
            }
            gpu.lod.total = total;
        }
    }


    private _dispatchArgs( compute: ComputePassEncoder, draw_pass: DrawPass ): void
    {
        const source = this._direct;
        source.draw_format = SplatPipeline.ARGS_UNIFORMS;
        source.draw_values = { u_capacity: this._capacity };
        source.resources   = { u_counter: this._counter, u_args: this._args };
        draw_pass.recorder.recordDirect( ARGS_LAYOUTS, source, this._recorded );

        compute.setPipeline( this._device.getComputePipeline( SplatPipeline.ARGS_OPTION ) );
        DrawRecorder.bindRecorded( compute, this._recorded );
        compute.dispatchWorkgroups( 1 );
    }


    /** 鍵と値は回ごとに 2 組の間を行き来する。並べ終えた値の組は {@link SplatPipeline.SORTED_SET} */
    private _dispatchRadixPass( compute: ComputePassEncoder, draw_pass: DrawPass, p: number ): void
    {
        const device = this._device;
        const from = p % 2;
        const to   = 1 - from;
        const hist = this._levels[0];
        const sort_values = { u_shift: p * SplatPipeline.RADIX_BITS,
                              u_first: p === 0 ? 1 : 0,
                              u_last:  p === SplatPipeline.RADIX_PASSES - 1 ? 1 : 0 };
        const source = this._direct;

        source.draw_format = SplatPipeline.SORT_UNIFORMS;
        source.draw_values = sort_values;
        source.resources   = { u_keys_in: this._keys[from] as GpuBuffer, u_counter: this._counter, u_hist: hist };
        draw_pass.recorder.recordDirect( HISTOGRAM_LAYOUTS, source, this._recorded );
        compute.setPipeline( device.getComputePipeline( SplatPipeline.HISTOGRAM_OPTION ) );
        DrawRecorder.bindRecorded( compute, this._recorded );
        compute.dispatchWorkgroupsIndirect( this._args, 0 );

        const lengths = this._level_lengths;
        const top = lengths.length - 1;
        for ( let level = 0; level <= top; ++level ) {
            this._dispatchScan( compute, draw_pass, SplatPipeline.SCAN_LOCAL_OPTION, level );
        }
        for ( let level = top - 1; level >= 0; --level ) {
            this._dispatchScan( compute, draw_pass, SplatPipeline.SCAN_ADD_OPTION, level );
        }

        source.draw_format = SplatPipeline.SORT_UNIFORMS;
        source.draw_values = sort_values;
        source.resources   = {
            u_keys_in:    this._keys[from] as GpuBuffer,
            u_values_in:  this._values[from] as GpuBuffer,
            u_keys_out:   this._keys[to] as GpuBuffer,
            u_values_out: this._values[to] as GpuBuffer,
            u_hist:       hist,
            u_counter:    this._counter,
        };
        draw_pass.recorder.recordDirect( SCATTER_LAYOUTS, source, this._recorded );
        compute.setPipeline( device.getComputePipeline( SplatPipeline.SCATTER_OPTION ) );
        DrawRecorder.bindRecorded( compute, this._recorded );
        compute.dispatchWorkgroupsIndirect( this._args, 0 );
    }


    private _dispatchScan( compute:   ComputePassEncoder,
                           draw_pass: DrawPass,
                           option:    typeof SplatPipeline.SCAN_LOCAL_OPTION,
                           level:     number ): void
    {
        const source = this._direct;
        source.draw_format = SplatPipeline.SCAN_UNIFORMS;
        source.draw_values = { u_level: level };
        source.resources   = { u_counter: this._counter, u_data: this._levels[level], u_sums: this._levels[level + 1] };
        draw_pass.recorder.recordDirect( SCAN_LAYOUTS, source, this._recorded );
        compute.setPipeline( this._device.getComputePipeline( option ) );
        DrawRecorder.bindRecorded( compute, this._recorded );
        compute.dispatchWorkgroups( Math.ceil( this._level_lengths[level] / SplatPipeline.WORKGROUP_SIZE ) );
    }


    /** ピックでも u_order はバインドを満たすために渡す */
    private _draw( encoder:   RenderPassEncoder,
                   draw_pass: DrawPass,
                   pass:      RenderPass,
                   state:     RenderState,
                   variant:   SplatPipeline.DrawVariant,
                   gated:     boolean = false ): void
    {
        const source = this._draw_source;
        const order = this._values[SplatPipeline.SORTED_SET] as GpuBuffer;
        source.resources = { u_projected: this._projected as GpuBuffer, u_order: order };
        source.args      = gated ? this._gated : this._args;
        source.offset    = gated ? 0 : 16;
        const option  = PipelineOptionCache.get( variant, pass, state, SplatPipeline.drawOption );
        draw_pass.recorder.encodeDirect( encoder, option, source );
    }


    /**
     * 写したシーンの深度を前のフレームと比べ、splat を描き直すかで {@link _gated} を書く
     *
     * @param force - 深度が同じでも描き直すか。比べる前のフレームの深度が残っていないとき
     */
    private _dispatchGate( draw_pass: DrawPass, offscreen: FrameBuffer, width: number, height: number, force: boolean ): void
    {
        const device = this._device;
        const size = width * height;
        if ( this._last_depth === null || this._last_depth_size < size ) {
            this._last_depth?.destroy();
            this._last_depth = device.createBuffer( size * 4, GpuBuffer.Usage.STORAGE );
            this._last_depth_size = size;
            force = true;
        }
        const depth = offscreen.depthAttachment() as GpuTexture;
        const tile = SplatPipeline.DEPTH_CHANGE_TILE;
        draw_pass.runCompute( "splat.gate", compute => {
            const change = SplatPipeline.DEPTH_CHANGE_BINDINGS;
            compute.setPipeline( device.getComputePipeline( SplatPipeline.DEPTH_CHANGE_OPTION ) );
            compute.setBindGroup( change.group, device.getBindGroup( change, {
                u_depth: depth, u_last_depth: this._last_depth as GpuBuffer, u_changed: this._changed } ) );
            compute.dispatchWorkgroups( Math.ceil( width / tile ), Math.ceil( height / tile ) );

            const gate = SplatPipeline.GATE_BINDINGS;
            compute.setPipeline( device.getComputePipeline( force ? SplatPipeline.FORCE_OPTION : SplatPipeline.GATE_OPTION ) );
            compute.setBindGroup( gate.group, device.getBindGroup( gate, {
                u_changed: this._changed, u_args: this._args, u_gated: this._gated } ) );
            compute.dispatchWorkgroups( 1 );
        } );
    }


    /** 描き直すときだけ、splat の描画先を透明で消す */
    private _clearOffscreen( encoder: RenderPassEncoder, pass: RenderPass ): void
    {
        const option = PipelineOptionCache.get( SplatPipeline.CLEAR_VARIANT, pass, SplatPipeline.CLEAR_STATE, SplatPipeline.clearOption );
        encoder.setPipeline( this._device.getPipeline( option ) );
        encoder.drawIndirect( this._gated, 16 );
    }


    /**
     * splat の描画先を用意し、シーンの深度を写す
     *
     * @return 描画先。シーンの深度を写せなければ `null` (シーンへ直接描く)
     */
    private _prepareOffscreen( stage: RenderStage, pass: RenderPass, width: number, height: number, clear: boolean ): FrameBuffer | null
    {
        const format = pass.color_formats[0];
        if ( this._offscreen === null || this._offscreen_format !== format ) {
            this._offscreen?.dispose();
            this._offscreen = new FrameBuffer( stage.glenv, width, height, {
                color_containers: [ { type: FrameBuffer.ContainerType.TEXTURE, option: { format } } ],
                depth_container:  { type: FrameBuffer.ContainerType.TEXTURE, option: { format: OFFSCREEN_DEPTH_FORMAT } },
            } );
            this._offscreen_format = format;
            this._kept = false;
        }
        const offscreen = this._offscreen;
        offscreen.setSize( width, height );

        const depth = offscreen.depthAttachment();
        if ( depth === null ) return null;
        if ( !stage.copySceneDepth( { render_pass: DEPTH_COPY_PASS, targets: { depth_stencil: depth }, width, height } ) ) {
            return null;
        }
        if ( clear ) this._device.clearTargets( offscreen.render_pass, offscreen.targets, [ 0, 0, 0, 0 ] );
        return offscreen;
    }


    /**
     * splat を描く描画先に、深度を書くための距離を重ねる 2 枚目を足したパスを用意する
     *
     * @param keep - 2 枚目を前のフレームのまま残すか
     *
     * @return パス。シーンへ直接描き、深度を書けないときは `null`。マルチサンプルの描画先では 2 枚目もマルチサンプルにして
     *         解決が要るので扱わない。キャンバスでは 1 枚目のテクスチャを指せない
     */
    private _prepareDepthAccum( stage:   RenderStage,
                                draw_to: { render_pass: RenderPass, targets: RenderPass.Targets },
                                width:   number,
                                height:  number,
                                keep:    boolean ): DepthAccum | null
    {
        const base = draw_to.render_pass;
        const color = draw_to.targets.color;
        if ( base.sample_count !== 1 || color === undefined || base.depth_stencil === null ) return null;

        if ( this._depth_accum === null ) {
            this._kept = false;
            this._depth_accum = new FrameBuffer( stage.glenv, width, height, {
                color_containers: [ { type: FrameBuffer.ContainerType.TEXTURE, option: { format: SplatPipeline.DEPTH_ACCUM_FORMAT } } ],
            } );
        }
        const frame = this._depth_accum;
        frame.setSize( width, height );
        const texture = frame.colorAttachment();
        if ( texture === null ) return null;

        const passes = keep ? this._depth_accum_keep_passes : this._depth_accum_passes;
        let render_pass = passes.get( base );
        if ( render_pass === undefined ) {
            render_pass = new RenderPass( {
                color: [ { ...base.color[0] },
                         keep ? { format: SplatPipeline.DEPTH_ACCUM_FORMAT, load_op: RenderPass.LoadOp.LOAD }
                              : { format: SplatPipeline.DEPTH_ACCUM_FORMAT, load_op: RenderPass.LoadOp.CLEAR, clear_value: [ 0, 0, 0, 0 ] } ],
                depth_stencil: { ...base.depth_stencil },
            } );
            passes.set( base, render_pass );
        }
        return { render_pass, targets: { color: [ color[0], texture ], depth_stencil: draw_to.targets.depth_stencil }, texture };
    }


    private _resolveDepth( encoder:   RenderPassEncoder,
                           draw_pass: DrawPass,
                           pass:      RenderPass,
                           texture:   GpuTexture ): void
    {
        const source = this._resolve_source;
        source.resources = { u_splat_depth: texture };
        const option = PipelineOptionCache.get( SplatPipeline.DEPTH_RESOLVE_VARIANT, pass, SplatPipeline.DEPTH_RESOLVE_STATE,
                                                SplatPipeline.depthResolveOption );
        draw_pass.recorder.encodeDirect( encoder, option, source );
    }


    private _composite( encoder:   RenderPassEncoder,
                        draw_pass: DrawPass,
                        pass:      RenderPass,
                        offscreen: FrameBuffer,
                        texture:   GpuTexture ): void
    {
        const source = this._resolve_source;
        source.resources = { u_splat_color: offscreen.colorAttachment()!, u_splat_depth: texture,
                             u_scene_depth: offscreen.depthAttachment()! };
        const option = PipelineOptionCache.get( SplatPipeline.COMPOSITE_VARIANT, pass, SplatPipeline.COMPOSITE_STATE,
                                                SplatPipeline.compositeOption );
        draw_pass.recorder.encodeDirect( encoder, option, source );
    }


    /** 描く数の増減のたびに作り直さないよう、2 倍ずつ広げる */
    private _ensureCapacity( count: number ): void
    {
        if ( count <= this._capacity ) return;

        let capacity = Math.max( this._capacity, 1 << 16 );
        while ( capacity < count ) capacity *= 2;
        capacity = Math.min( capacity, this._max_draw_count );

        this._destroySortBuffers();
        const device = this._device;
        const usage  = GpuBuffer.Usage.STORAGE;
        this._projected = device.createBuffer( capacity * SplatPipeline.PROJECTED_WORDS * 4, usage );
        for ( let i = 0; i < 2; ++i ) {
            this._keys[i]   = device.createBuffer( capacity * 4, usage );
            this._values[i] = device.createBuffer( capacity * 4, usage );
        }
        this._level_lengths = SplatPipeline.scanLevels( capacity );
        this._levels = this._level_lengths.map( length => device.createBuffer( Math.max( 16, length * 4 ), usage ) );
        this._levels.push( device.createBuffer( 16, usage ) );
        this._capacity = capacity;
    }


    private _destroySortBuffers(): void
    {
        this._projected?.destroy();
        this._projected = null;
        for ( let i = 0; i < 2; ++i ) {
            this._keys[i]?.destroy();
            this._values[i]?.destroy();
            this._keys[i]   = null;
            this._values[i] = null;
        }
        for ( const buffer of this._levels ) buffer.destroy();
        this._levels = [];
        this._level_lengths = [];
        this._capacity = 0;
    }


    private readonly _device: Device;

    private readonly _max_draw_count: number;

    /** ソートのバッファが持てる splat の数 */
    private _capacity: number;

    /** 前処理が書く画面上の楕円と色 */
    private _projected: GpuBuffer | null;

    private readonly _keys:   [ GpuBuffer | null, GpuBuffer | null ];
    private readonly _values: [ GpuBuffer | null, GpuBuffer | null ];

    /** 累積和の段 (0 が桁の値ごとの数)。最後の 1 つは最上段の合計の格納先 */
    private _levels: GpuBuffer[];
    private _level_lengths: number[] = [];

    /** 前処理が数えた splat の数 */
    private readonly _counter: GpuBuffer;

    /** ソートのディスパッチと描画の引数 */
    private readonly _args: GpuBuffer;
    /** 描き直すかで書き分けた描画とクリアの引数 */
    private readonly _gated: GpuBuffer;
    /** シーンの深度が前のフレームと変わったか */
    private readonly _changed: GpuBuffer;
    /** 前のフレームに写したシーンの深度 */
    private _last_depth: GpuBuffer | null;
    private _last_depth_size: number;
    /** 直前のシーンの描画が {@link _dispatchGate} を通り、splat の描画先と {@link _last_depth} にその絵と深度が残っているか */
    private _kept = false;
    /** 前のフレームの前処理と並べ替えの結果を決めた値 ({@link _updateSignature}) */
    private _signature: unknown[] = [];
    /** 前のシーンの描画で前処理と並べ替えを飛ばしたか */
    private _last_reused = false;
    /** 前処理の結果と並べた順が、直前のシーンの描画のまま残っているか */
    private _sorted = false;

    private _pass: DrawPass | null;

    /** splat の描画先 */
    private _offscreen: FrameBuffer | null;
    private _offscreen_format: TextureFormat.Format | null;

    /** 深度を書くための距離を重ねる描画先と、splat を描くパスごとに、それを足したパス */
    private _depth_accum: FrameBuffer | null;
    private readonly _depth_accum_passes = new Map<RenderPass, RenderPass>();
    private readonly _depth_accum_keep_passes = new Map<RenderPass, RenderPass>();

    private readonly _direct = new UniformsSource();
    private readonly _recorded = DrawRecorder.createRecorded();
    private readonly _draw_source = new DrawSource();
    /** 重ね合わせと深度の書き込みの描画 */
    private readonly _resolve_source = new FullscreenSource( SplatPipeline.DEPTH_RESOLVE_UNIFORMS );

}


const OFFSCREEN_DEPTH_FORMAT = TextureFormat.Format.DEPTH24_STENCIL8;

const DEPTH_COPY_PASS = new RenderPass( { depth_stencil: { format: OFFSCREEN_DEPTH_FORMAT } } );


function timed( timer: SplatRenderer.Timer, label: PerformanceMonitor.GpuLabel, body: () => void ): void
{
    timer.begin( label );
    try {
        body();
    }
    finally {
        timer.end( label );
    }
}


namespace SplatRenderer {

/** GPU 時間の計測区間 */
export interface Timer {
    begin( label: PerformanceMonitor.GpuLabel ): void;
    end( label: PerformanceMonitor.GpuLabel ): void;
}

}


interface Entry {
    splat: SplatSource;
    gpu:   SplatGpuResources;
}


/** マテリアルを持たない compute の 1 回の記録 */
class UniformsSource {
    draw_format: UniformBufferFormat | null = null;
    draw_values: UniformBufferFormat.Values = {};
    resources:   BindGroup.Resources = {};
}


class DrawSource implements DirectDrawSource {
    readonly draw_format = SplatPipeline.DRAW_UNIFORMS;
    draw_values: UniformBufferFormat.Values = {};
    resources: BindGroup.Resources = {};
    args!: GpuBuffer;
    offset = 16;

    emit( encoder: RenderPassEncoder ): void { encoder.drawIndirect( this.args, this.offset ); }
}


/** 画面を覆う三角形 1 つ */
class FullscreenSource implements DirectDrawSource {
    draw_values: UniformBufferFormat.Values = {};
    resources: BindGroup.Resources = {};

    constructor( readonly draw_format: UniformBufferFormat ) {}

    emit( encoder: RenderPassEncoder ): void { encoder.draw( 3 ); }
}


interface DepthAccum {
    render_pass: RenderPass;
    targets:     RenderPass.Targets;
    /** 重ねた距離と不透明度 */
    texture:     GpuTexture;
}


/** 深度を書く、splat の重なりの不透明度の下限 */
const DEPTH_THRESHOLD = 0.5;


const PREPROCESS_LAYOUTS = [ SplatPipeline.PREPROCESS_UNIFORM_BINDINGS, SplatPipeline.PREPROCESS_BINDINGS ];
const ARGS_LAYOUTS       = [ SplatPipeline.ARGS_UNIFORM_BINDINGS, SplatPipeline.ARGS_BINDINGS ];
const HISTOGRAM_LAYOUTS  = [ SplatPipeline.SORT_UNIFORM_BINDINGS, SplatPipeline.HISTOGRAM_BINDINGS ];
const SCATTER_LAYOUTS    = [ SplatPipeline.SORT_UNIFORM_BINDINGS, SplatPipeline.SCATTER_BINDINGS ];
const SCAN_LAYOUTS       = [ SplatPipeline.SCAN_UNIFORM_BINDINGS, SplatPipeline.SCAN_BINDINGS ];

/** 1 次元のディスパッチのワークグループ数の上限 (`maxComputeWorkgroupsPerDimension` の既定値) */
const MAX_WORKGROUPS = 65535;

/** 描く splat の画面上の大きさの上限 (画面の幅と高さの大きい方に対する割合)。画面を大きく覆う splat は絵の邪魔になりやすい */
const MAX_SCREEN_RATIO = 0.5;

const NO_CLIP_MIN = [ -3.4e38, -3.4e38, -3.4e38 ];
const NO_CLIP_MAX = [  3.4e38,  3.4e38,  3.4e38 ];

const KEY_MAX = 2 ** SplatPipeline.KEY_BITS - 1;

/** {@link keyRange} が返す値の格納先 */
const KEY_RANGE = { log_far: 0, scale: 0 };


/**
 * ソートの鍵を作る値を、射影の near/far から求める
 *
 * 前処理は NDC の z が [-1, 1] の外の splat を捨てるので、残る splat のクリップの w は near から far の間にある。
 *
 * @param view_to_clip - GL 流の透視投影 (z' = m10·z + m14、w = −z)
 */
export function keyRange( view_to_clip: Matrix ): typeof KEY_RANGE
{
    const m10 = view_to_clip[10];
    const m14 = view_to_clip[14];
    let near = m14 / ( m10 - 1 );
    let far  = m14 / ( m10 + 1 );
    // 透視投影でない行列 (描画を始める前の単位行列など) でも、鍵が NaN にならないようにする
    if ( !( near > 0 && far > near && Number.isFinite( far ) ) ) {
        near = 1;
        far  = 2;
    }
    const log_far = Math.log2( far );
    KEY_RANGE.log_far = log_far;
    KEY_RANGE.scale   = KEY_MAX / ( log_far - Math.log2( near ) );
    return KEY_RANGE;
}


const OBJECT_TO_GOCS: Matrix = GeoMath.createMatrix();
const OBJECT_TO_CLIP: Matrix = GeoMath.createMatrix();
const CAMERA_GOCS:   Vector3 = GeoMath.createVector3();
const CAMERA_LOCAL:  Vector3 = GeoMath.createVector3();


/** 比べるために値を並べる。配列は要素を、それ以外はそのまま並べる */
function pushValue( out: unknown[], value: unknown ): void
{
    if ( Array.isArray( value ) || ArrayBuffer.isView( value ) ) {
        const array = value as ArrayLike<unknown>;
        for ( let i = 0; i < array.length; ++i ) out.push( array[i] );
    }
    else {
        out.push( value );
    }
}


/**
 * 前処理の u_lighting の値
 *
 * @param mode   - データに指定されたモード
 * @param viewer - INHERIT のときに既定のモードを持つ viewer
 */
export function lightingCode( mode: AtmosphereLightingMode, viewer?: Viewer ): number
{
    // splat は法線を持たないが、天頂を法線とみなして照らせる。かすみも splat ごとに 1 回で安いので、法線を持つものとして AUTO を PHYSICAL にする
    switch ( AtmosphereLighting.resolveEffectiveMode( mode, true, viewer ) ) {
    case AtmosphereLightingMode.PHYSICAL: return 2;
    case AtmosphereLightingMode.SIMPLE:   return 1;
    default:                              return 0;
    }
}


export default SplatRenderer;
