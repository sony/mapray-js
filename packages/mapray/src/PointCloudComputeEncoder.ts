/**
 * 点群の compute ラスタを 1 フレーム分積む (WebGPU 専用)
 *
 * 描画ステージのパスの中で {@link PointCloudComputeRaster} に溜めた箱を、深度 → 色の compute パスと
 * resolve の描画パスで場面へ書き戻す。
 *
 * @internal
 */

import type BindGroup from "./gpu/BindGroup";
import type ComputePassEncoder from "./gpu/ComputePassEncoder";
import type Device from "./gpu/Device";
import type GpuBuffer from "./gpu/GpuBuffer";
import type RenderPass from "./gpu/RenderPass";
import type RenderPassEncoder from "./gpu/RenderPassEncoder";
import RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import DrawPass from "./DrawPass";
import DrawRecorder, { type RecordSource, type DirectDrawSource } from "./DrawRecorder";
import GeoMath, { type Matrix, type Vector3 } from "./GeoMath";
import type PointCloud from "./PointCloud";
import PointCloudComputePipeline from "./PointCloudComputePipeline";
import type PointCloudComputeRaster from "./PointCloudComputeRaster";
import type PointCloudMaterial from "./PointCloudMaterial";
import type PerformanceMonitor from "./PerformanceMonitor";
import type RenderStage from "./RenderStage";
import type Viewer from "./Viewer";


class PointCloudComputeEncoder {

    /**
     * @param stage    - 描画ステージ
     * @param gpuBegin - GPU 計測区間の開始
     * @param gpuEnd   - GPU 計測区間の終了
     * @param gpuLabels - 直近の GPU 計測値 [ms]。計測していなければ `undefined`
     */
    constructor( stage:     RenderStage,
                 gpuBegin:  ( label: PerformanceMonitor.GpuLabel ) => void,
                 gpuEnd:    ( label: PerformanceMonitor.GpuLabel ) => void,
                 gpuLabels: () => { [label: string]: number } | undefined )
    {
        this._stage     = stage;
        this._gpuBegin  = gpuBegin;
        this._gpuEnd    = gpuEnd;
        this._gpuLabels = gpuLabels;
        this._pass      = new DrawPass( stage.glenv );
    }


    /**
     * 積んだ箱を compute で描き、resolve で場面へ戻す
     *
     * 深度 → 色 → resolve の順。深度パスの全ディスパッチが終わってから色を書か
     * ないと残る点が決まらないので、深度と色は別のパスにする。
     *
     * @param raster - 1 フレーム分の積み
     */
    encode( raster: PointCloudComputeRaster ): void
    {
        const stage         = this._stage;
        const viewer        = stage.viewer;
        const device        = stage.glenv.device;
        const inv_depth_w   = raster.invDepthBuffer( "write" );
        const color_w       = raster.colorBuffer( "write" );
        const position_w    = raster.positionBuffer( "write" );
        const tile_size     = raster.tile_size_buffer;
        if ( inv_depth_w === null || color_w === null || position_w === null || tile_size === null ) return;

        const num = raster.num_entries;

        // フレーム原点はカメラ位置 (view_to_gocs の並進、f64)
        const view_to_gocs = stage.view_to_gocs;
        const now_origin = ORIGIN_BUF;
        now_origin[0] = view_to_gocs[12];
        now_origin[1] = view_to_gocs[13];
        now_origin[2] = view_to_gocs[14];

        // 複製は compute の箱からしか生まれない。compute を切った状態でリプロジェクションだけ回すと
        // 古い複製が四角形の上に重なるので、両方が有効なときだけ
        const reprojection = viewer.point_cloud_reprojection_enabled
                          && viewer.point_cloud_compute_enabled;
        viewer.point_cloud_reprojection_counts.enabled = reprojection;

        raster.beginFrame();
        for ( let i = 0; i < num; ++i ) {
            const entry = raster.entryAt( i );
            raster.slotOf( entry.box as PointCloud.Box, PointCloudComputeEncoder._cellMask( entry ) );
        }
        raster.uploadSlotAlive();

        // 予算に入らなかった箱は描かない。その点は前フレームの複製が肩代わりする
        const drawn_points = raster.selectWithinBudget( reprojection ? this._budget( raster ) : 0 );
        const compute_counts = viewer.point_cloud_compute_counts;
        compute_counts.drawn_points = drawn_points;
        compute_counts.point_stride = 1;
        for ( let i = 0; i < num; ++i ) {
            compute_counts.point_stride = Math.max( compute_counts.point_stride, raster.entryAt( i ).stride );
        }

        // 箱もリプロジェクションと同じ「フレーム原点基準 → クリップ」の行列で深度を出す (f64 で合成)
        const frame_translate = TRANSLATE_BUF;
        frame_translate[12] = now_origin[0];
        frame_translate[13] = now_origin[1];
        frame_translate[14] = now_origin[2];
        const frame_to_clip = GeoMath.mul_GA( stage.gocs_to_clip, frame_translate, FRAME_TO_CLIP_BUF );

        // 深度とタイルの 0 は空を表す。最初に深度を書いた点が、色の第 2 ワードを初期化する。
        // clearBuffer はコマンドエンコーダを直に触るので、compute パスを開く前に済ませる
        device.clearBuffer( inv_depth_w );
        device.clearBuffer( tile_size );

        const pass = this._pass;

        this._gpuBegin( "scene.pointCloud.computeDepth" );
        try {
            pass.runCompute( "point_cloud.depth", depth_pass => {
                if ( reprojection ) {
                    this._dispatchReproject( depth_pass, raster, now_origin, "main_depth" );
                }
                for ( let i = 0; i < num; ++i ) {
                    const entry = raster.entryAt( i );
                    if ( !entry.selected ) continue;
                    this._record( raster, entry, inv_depth_w, color_w, tile_size, position_w, now_origin, frame_to_clip );
                    this._dispatch( device, depth_pass, entry, false );
                }
            } );
        }
        finally {
            this._gpuEnd( "scene.pointCloud.computeDepth" );
        }

        this._gpuBegin( "scene.pointCloud.computeColor" );
        try {
            pass.runCompute( "point_cloud.color", color_pass => {
                if ( reprojection ) {
                    this._dispatchReproject( color_pass, raster, now_origin, "main_color" );
                }
                for ( let i = 0; i < num; ++i ) {
                    const entry = raster.entryAt( i );
                    if ( !entry.selected ) continue;
                    this._dispatch( device, color_pass, entry, true );
                }
            } );
        }
        finally {
            this._gpuEnd( "scene.pointCloud.computeColor" );
        }

        this._gpuBegin( "scene.pointCloud.resolve" );
        try {
            pass.run( stage.render_pass, stage.render_targets, encoder => {
                this._resolve( encoder, stage.render_pass, raster, inv_depth_w, color_w, tile_size );
            } );
        }
        finally {
            this._gpuEnd( "scene.pointCloud.resolve" );
        }

        // このフレームの書く側が次フレームの読む側になる
        raster.setOrigin( now_origin );
        raster.swap();
    }


    /**
     * 前フレームの画面バッファをリプロジェクションするディスパッチを記録する。
     * 読み出し元のピクセルごとに 1 スレッド起動し、`inv_depth` が 0 でないピクセルを出力先にリプロジェクションする。
     *
     * @param entry_point - 深度パスか色パスか
     */
    private _dispatchReproject( pass:        ComputePassEncoder,
                                raster:      PointCloudComputeRaster,
                                now_origin:  Vector3,
                                entry_point: "main_depth" | "main_color" ): void
    {
        const device  = this._stage.glenv.device;
        const layouts = PointCloudComputePipeline;

        const inv_depth_r = raster.invDepthBuffer( "read" );
        const color_r     = raster.colorBuffer( "read" );
        const position_r  = raster.positionBuffer( "read" );
        const inv_depth_w = raster.invDepthBuffer( "write" );
        const color_w     = raster.colorBuffer( "write" );
        const position_w  = raster.positionBuffer( "write" );
        const tile_size   = raster.tile_size_buffer;
        if ( inv_depth_r === null || color_r === null || position_r === null
          || inv_depth_w === null || color_w === null || position_w === null || tile_size === null ) return;

        // 読み出し元の画面バッファは前フレームの原点を使う。初回は現在の原点を代用する。
        // 初回は `inv_depth` が 0 のため、リプロジェクションされるピクセルはない。
        const prev_origin = raster.prev_origin ?? now_origin;

        const frame_shift = FRAME_SHIFT_BUF;
        frame_shift[0] = prev_origin[0] - now_origin[0];
        frame_shift[1] = prev_origin[1] - now_origin[1];
        frame_shift[2] = prev_origin[2] - now_origin[2];

        // 前フレームの原点を基準とする位置を、現在のフレームのクリップ空間へ変換する。
        // 前フレームの原点への平行移動と現在の `gocs_to_clip` を CPU 上で倍精度で合成する。
        const translate = TRANSLATE_BUF;
        translate[12] = prev_origin[0];
        translate[13] = prev_origin[1];
        translate[14] = prev_origin[2];
        const prev_to_clip = GeoMath.mul_GA( this._stage.gocs_to_clip, translate, PREV_TO_CLIP_BUF );

        const viewport_size = VIEWPORT_SIZE_BUF;
        viewport_size[0] = raster.width;
        viewport_size[1] = raster.height;

        const values = this._reproject_values;
        values.u_prev_to_clip = prev_to_clip;
        values.u_frame        = raster.frame;

        const resources = this._reproject_resources;
        resources.u_inv_depth_read  = inv_depth_r;
        resources.u_color_read      = color_r;
        resources.u_position_read   = position_r;
        resources.u_inv_depth_write = inv_depth_w;
        resources.u_color_write     = color_w;
        resources.u_position_write  = position_w;
        resources.u_tile_size       = tile_size;
        resources.u_slot_alive      = raster.slot_alive_buffer!;

        const source = this._direct_draw;
        source.draw_format = layouts.REPROJECT_UNIFORMS;
        source.draw_values = values;
        source.resources   = resources;
        const recorded = this._direct_recorded;
        try {
            this._pass.recorder.recordDirect( REPROJECT_LAYOUTS, source, recorded );
        }
        finally {
            resources.u_inv_depth_read  = undefined;
            resources.u_color_read      = undefined;
            resources.u_position_read   = undefined;
            resources.u_inv_depth_write = undefined;
            resources.u_color_write     = undefined;
            resources.u_position_write  = undefined;
            resources.u_tile_size       = undefined;
            resources.u_slot_alive      = undefined;
        }

        pass.setPipeline( device.getComputePipeline(
            entry_point === "main_depth" ? layouts.REPROJECT_DEPTH_OPTION : layouts.REPROJECT_COLOR_OPTION ) );
        DrawRecorder.bindRecorded( pass, recorded );
        const [ x, y ] = reprojectWorkgroups( raster.width * raster.height );
        pass.dispatchWorkgroups( x, y );
    }


    /**
     * このフレームの点数の予算
     *
     * 自動調整は深度・色パスの GPU 時間で決める (resolve は予算では減らないので含めると下限まで削る)。
     * 値は 1〜2 フレーム遅れて届くので、動かす頻度を落として振動させない。
     */
    private _budget( raster: PointCloudComputeRaster ): number
    {
        const viewer: Viewer = this._stage.viewer;
        const configured = viewer.point_cloud_point_budget;
        if ( configured <= 0 ) return 0;
        if ( !viewer.point_cloud_budget_adaptive ) return configured;

        let budget = raster.budget_points > 0 ? raster.budget_points : configured;
        if ( raster.frame % BUDGET_PERIOD === 0 ) {
            const labels = this._gpuLabels();
            const ms = labels && labels["scene.pointCloud.computeDepth"] !== undefined
                     ? labels["scene.pointCloud.computeDepth"] + ( labels["scene.pointCloud.computeColor"] ?? 0 )
                     : undefined;
            if ( ms !== undefined ) {
                if ( ms > BUDGET_SLOW_MS )      budget = Math.max( configured / 16, budget / 2 );
                else if ( ms < BUDGET_FAST_MS ) budget = Math.min( configured * 4,  budget * 2 );
            }
        }
        raster.budget_points = budget;
        return budget;
    }


    /** まとまりの点の範囲が重なるセルのマスク (bit 0〜7)。セルの情報が無い箱はセル 0 だけ */
    private static _cellMask( entry: PointCloudComputeRaster.Entry ): number
    {
        const ends = ( entry.box as PointCloud.Box ).cell_ends;
        if ( ends === undefined ) return 1;
        const first = entry.first_point;
        const last  = entry.first_point + entry.point_count;   // 排他
        let mask = 0;
        let begin = 0;
        for ( let c = 0; c < 8; ++c ) {
            const end = ends[c];
            if ( end > first && begin < last ) mask |= 1 << c;
            begin = end;
        }
        return mask;
    }


    private _record( raster:        PointCloudComputeRaster,
                     entry:         PointCloudComputeRaster.Entry,
                     inv_depth:     GpuBuffer,
                     color:         GpuBuffer,
                     tile_size:     GpuBuffer,
                     position:      GpuBuffer,
                     now_origin:    Vector3,
                     frame_to_clip: Matrix ): void
    {
        const device   = this._stage.glenv.device;
        const material = entry.material as PointCloudMaterial;
        const layouts  = PointCloudComputePipeline;

        // バリアントは箱ごとに変わる (点の形・大気ライティング)。描画パスの最後の箱の
        // ままだと別のディスクリプタで投げてしまうので、この箱のバリアントへ選び直す
        material.updatePointCloudMaterial( this._stage, entry.box as PointCloud.Box );
        entry.options = material.computePipelineOptions();

        // 頂点座標の基準点 (raw は箱の gocs_center、量子化フォーマットは箱の最小の角) からフレーム原点を
        // 引いた差 (CPU の f64 で求める)。色パスがフレーム原点基準の位置を書くのに使い、
        // 次フレームのリプロジェクションの元になる
        const box = entry.box as PointCloud.Box;
        const raster_slot = raster.slotOf( box, PointCloudComputeEncoder._cellMask( entry ) );
        const ends = box.cell_ends;
        const cell_ends = CELL_ENDS_BUF;
        for ( let c = 0; c < 8; ++c ) {
            // セルの情報が無い箱は 1 セル。終わりを点数の先に置けば全点がセル 0 になる
            cell_ends[c] = ends !== undefined ? ends[c] : 0x7FFFFFFF;
        }
        const frame_delta = FRAME_DELTA_BUF;
        const origin = box.vertex_origin;
        frame_delta[0] = origin[0] - now_origin[0];
        frame_delta[1] = origin[1] - now_origin[1];
        frame_delta[2] = origin[2] - now_origin[2];

        // コンピュート用のバッファはクアッド描画用の uniform レイアウトを先頭に含むため、同じ領域に重ねて書く。
        const source = this._box_draw;
        source.material = material;
        source.send     = entry.setParameters as () => void;
        const values = source.values;
        values.u_first_point   = entry.first_point;
        values.u_point_count   = entry.point_count;
        values.u_frame_to_clip = frame_to_clip;
        values.u_slot          = raster_slot;
        values.u_point_stride  = entry.stride;
        values.u_point_phase   = entry.phase;
        // パスに持ち主のステージが無いので、大気と LDR 出力のブロックの値の表を記録の前に渡す
        this._pass.setStageUniforms( this._stage.stage_uniforms );
        this._pass.recorder.record( material, BOX_LAYOUTS, layouts.DRAW_UNIFORMS, source, entry.recorded );

        const resources = this._raster_resources;
        resources.u_points    = entry.buffer as GpuBuffer;
        resources.u_inv_depth = inv_depth;
        resources.u_color     = color;
        resources.u_tile_size = tile_size;
        resources.u_position  = position;
        try {
            entry.raster_group = device.getBindGroup( layouts.RASTER_BINDINGS, resources );
        }
        finally {
            resources.u_points    = undefined;
            resources.u_inv_depth = undefined;
            resources.u_color     = undefined;
            resources.u_tile_size = undefined;
            resources.u_position  = undefined;
        }
    }


    /**
     * 記録済みのまとまりを compute パスへ積む
     *
     * @param color - 色パスか (偽なら深度パス)
     */
    private _dispatch( device: Device,
                       pass:   ComputePassEncoder,
                       entry:  PointCloudComputeRaster.Entry,
                       color:  boolean ): void
    {
        const options = entry.options;
        if ( options === null ) return;

        pass.setPipeline( device.getComputePipeline( color ? options.color : options.depth ) );
        DrawRecorder.bindRecorded( pass, entry.recorded );
        pass.setBindGroup( 2, entry.raster_group as BindGroup );
        pass.dispatchWorkgroups(
            Math.ceil( Math.ceil( entry.point_count / entry.stride ) / PointCloudComputePipeline.WORKGROUP_SIZE ) );
    }


    /**
     * コンピュートシェーダの出力をフルスクリーントライアングルで描画先に合成する。
     * クアッド描画と同じ深度ステートを使い、`@builtin(frag_depth)` に点の深度を書き込む。
     */
    private _resolve( encoder:   RenderPassEncoder,
                      pass:      RenderPass,
                      raster:    PointCloudComputeRaster,
                      inv_depth: GpuBuffer,
                      color:     GpuBuffer,
                      tile_size: GpuBuffer ): void
    {
        const layouts = PointCloudComputePipeline;

        const viewport_size = VIEWPORT_SIZE_BUF;
        viewport_size[0] = raster.width;
        viewport_size[1] = raster.height;

        const resources = this._resolve_resources;
        resources.u_inv_depth = inv_depth;
        resources.u_color     = color;
        resources.u_tile_size = tile_size;

        const source = this._direct_draw;
        source.draw_format = layouts.RESOLVE_UNIFORMS;
        source.draw_values = this._resolve_values;
        source.resources   = resources;
        try {
            this._pass.recorder.encodeDirect( encoder, raster.resolveOptionFor( pass, RESOLVE_STATE ), source );
        }
        finally {
            resources.u_inv_depth = undefined;
            resources.u_color     = undefined;
            resources.u_tile_size = undefined;
        }
    }


    private readonly _stage: RenderStage;
    private readonly _gpuBegin: ( label: PerformanceMonitor.GpuLabel ) => void;
    private readonly _gpuEnd: ( label: PerformanceMonitor.GpuLabel ) => void;
    private readonly _gpuLabels: () => { [label: string]: number } | undefined;

    /** 深度・色の compute パスと resolve の描画パス。記録はフレームの compute パスの間で共有する */
    private readonly _pass: DrawPass;

    /** 箱の記録の中身 */
    private readonly _box_draw = new BoxDrawSource();

    /** マテリアルを持たない記録 (リプロジェクション・resolve) の中身と結果 */
    private readonly _direct_draw = new UniformsDrawSource();
    private readonly _direct_recorded = DrawRecorder.createRecorded();

    /** Reused uniform/resource dictionaries for compute and resolve passes. */
    private readonly _reproject_values: UniformBufferFormat.Values = {
        u_prev_to_clip:  PREV_TO_CLIP_BUF,
        u_frame_shift:   FRAME_SHIFT_BUF,
        u_viewport_size: VIEWPORT_SIZE_BUF,
        u_frame:         0,
    };
    private readonly _reproject_resources: BindGroup.Resources = {};
    private readonly _resolve_values: UniformBufferFormat.Values = {
        u_viewport_size: VIEWPORT_SIZE_BUF,
    };
    private readonly _resolve_resources: BindGroup.Resources = {};
    private readonly _raster_resources: BindGroup.Resources = {};

}


/** 点群のボックス一つ分の記録先。クアッド描画用の値の後にコンピュート用の値を追加する。 */
class BoxDrawSource implements RecordSource {
    material!: PointCloudMaterial;
    send!:     () => void;
    readonly values: UniformBufferFormat.Values = {
        u_first_point:   0,
        u_point_count:   0,
        u_frame_delta:   FRAME_DELTA_BUF,
        u_frame_to_clip: FRAME_TO_CLIP_BUF,
        u_slot:          0,
        u_cell_ends_lo:  CELL_ENDS_LO_BUF,
        u_cell_ends_hi:  CELL_ENDS_HI_BUF,
        u_point_stride:  1,
        u_point_phase:   0,
    };

    readonly bind_groups = null;

    record(): void
    {
        this.send();
        this.material.sendUniforms( PointCloudComputePipeline.DRAW_UNIFORMS, this.values );
    }
}


/** マテリアルを持たない 1 回の記録 (リプロジェクションの compute と resolve のフルスクリーントライアングル) */
class UniformsDrawSource implements DirectDrawSource {
    draw_format: UniformBufferFormat | null = null;
    draw_values: UniformBufferFormat.Values = {};
    resources:   BindGroup.Resources = {};

    emit( encoder: RenderPassEncoder ): void { encoder.draw( 3 ); }
}


/** リプロジェクションと箱の compute が記録でバインドするグループ。画面バッファのグループ 2 は記録の外でバインドする */
const REPROJECT_LAYOUTS = [ PointCloudComputePipeline.REPROJECT_BINDINGS, PointCloudComputePipeline.REPROJECT_RASTER_BINDINGS ];
const BOX_LAYOUTS       = [ PointCloudComputePipeline.DRAW_BINDINGS, PointCloudComputePipeline.IMAGE_BINDINGS ];


/**
 * resolve のレンダーステート
 *
 * 深度は四角形で描く点と同じ扱いにする。
 * フルスクリーントライアングルの向きは画面座標で決まるので、カリングすると絵が消える
 */
const RESOLVE_STATE = new RenderState( {
    blend: null,
    depth_test: true,
    depth_write: true,
    depth_func: RenderState.CompareFunc.LESS_EQUAL,
    cull: RenderState.CullMode.NONE,
} );


const ORIGIN_BUF        = GeoMath.createVector3();
const TRANSLATE_BUF     = GeoMath.setIdentity( GeoMath.createMatrix() );
const FRAME_TO_CLIP_BUF = GeoMath.createMatrix();
const PREV_TO_CLIP_BUF  = GeoMath.createMatrix();
const FRAME_SHIFT_BUF   = GeoMath.createVector3();
const FRAME_DELTA_BUF   = GeoMath.createVector3();
const CELL_ENDS_BUF     = new Int32Array( 8 );
const CELL_ENDS_LO_BUF  = CELL_ENDS_BUF.subarray( 0, 4 );
const CELL_ENDS_HI_BUF  = CELL_ENDS_BUF.subarray( 4, 8 );
const VIEWPORT_SIZE_BUF = new Float32Array( 2 );

/** 予算の自動調整: 深度 + 色パスの GPU 時間がこれを超えたら半減、下回ったら倍 [ms] */
const BUDGET_SLOW_MS = 6;
const BUDGET_FAST_MS = 4;

/** 予算を動かすフレームの間隔 */
const BUDGET_PERIOD = 8;


export default PointCloudComputeEncoder;


/**
 * リプロジェクションのワークグループ数 [x, y]。x は既定の上限 `maxComputeWorkgroupsPerDimension` (65535) に収め、
 * あふれた分は y へ折り返す (シェーダは `gid.y * x * WORKGROUP_SIZE + gid.x` をピクセルの番号にする)
 *
 * @internal
 */
export function reprojectWorkgroups( pixel_count: number ): [ number, number ]
{
    const groups = Math.ceil( pixel_count / PointCloudComputePipeline.WORKGROUP_SIZE );
    const x = Math.min( groups, MAX_WORKGROUPS_PER_DIMENSION );
    return [ x, Math.ceil( groups / Math.max( 1, x ) ) ];
}


const MAX_WORKGROUPS_PER_DIMENSION = 65535;
