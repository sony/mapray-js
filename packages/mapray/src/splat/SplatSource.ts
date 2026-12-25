// 先頭の doc コメントで内部扱いにすると、続く import ごと型定義から消えるので、export ごとに内部扱いにする

import type { AtmosphereLightingMode } from "../AtmosphereLighting";
import type { Matrix, Vector3 } from "../GeoMath";
import type Device from "../gpu/Device";
import GpuBuffer from "../gpu/GpuBuffer";
import { SPLAT_WORDS, shWordsPerSplat, type SplatData } from "./SplatData";
import { LodSelection, SegmentTable, splitSegments } from "./SplatLod";


/**
 * 描く splat のデータ 1 つ。{@link GaussianSplat} と、3D Tiles のタイルの splat がある
 *
 * @internal
 */
export interface SplatSource {

    readonly count: number;

    /** splat の位置の座標系から GOCS への変換行列 */
    getObjectToGocsMatrix( dst: Matrix ): Matrix;

    /** GOCS の位置を splat の位置の座標系へ */
    gocsToObject( position: Vector3, dst: Vector3 ): Vector3;

    /** 描画に使う GPU のバッファ。まだ描けなければ `null` */
    gpuResources( device: Device ): SplatGpuResources | null;

    readonly render_parameters: SplatRenderParameters;

}


/** @internal */
export interface SplatGpuResources {
    /** storage バッファの上限に収まるよう、チャンクの並びを分けた区間 */
    segments: SplatGpuSegment[];
    sh_words: number;
    chunk_starts: Uint32Array;
    chunk_bounds: Float32Array;
    /** 直前のシーンの描画で選んだチャンク */
    lod:      LodSelection;
    /** GPU のバッファの合計のバイト数 */
    bytes:    number;
}


/**
 * GPU のバッファ 1 組に収めたチャンクの範囲
 *
 * @internal
 */
export interface SplatGpuSegment {
    splats: GpuBuffer;
    /** SH を持たないデータでは中身の無い小さなバッファ */
    sh:     GpuBuffer;
    /** 描くチャンクの表 */
    chunks: GpuBuffer;
    table:  SegmentTable;
}


/** @internal */
export interface SplatRenderParameters {
    opacity_scale:    number;
    sh_degree:        number;
    antialiased:      boolean;
    linear_color:     boolean;
    clip_box:         { min: number[], max: number[] } | null;
    point_size:       number;
    atmosphere_lighting_mode: AtmosphereLightingMode;
    min_contribution: number;
    /** 画面上の 1 画素あたりに描く splat の数の目安。`Infinity` で全部描く */
    lod_density:      number;
}


/**
 * データを GPU のバッファへ送る
 *
 * `data` の splat と SH の配列は使い終わるので、呼び出し側で手放してよい。
 *
 * @internal
 */
export function createSplatGpuResources( device: Device, data: SplatData ): SplatGpuResources
{
    const starts   = data.chunk_starts;
    const sh_words = data.sh !== null ? shWordsPerSplat( data.sh_degree ) : 0;
    const bounds   = splitSegments( starts, 4 * Math.max( SPLAT_WORDS, sh_words ),
                                    device.limits.max_storage_buffer_size );
    const segments: SplatGpuSegment[] = [];
    let bytes = 0;
    for ( let i = 0; i + 1 < bounds.length; ++i ) {
        const table = new SegmentTable( bounds[i], bounds[i + 1] );
        const first = starts[table.first_chunk];
        const end   = starts[table.end_chunk];
        const splats = device.createBuffer( Math.max( 16, ( end - first ) * SPLAT_WORDS * 4 ), GpuBuffer.Usage.STORAGE );
        splats.write( data.splats.subarray( first * SPLAT_WORDS, end * SPLAT_WORDS ) );
        const sh = device.createBuffer( Math.max( 16, ( end - first ) * sh_words * 4 ), GpuBuffer.Usage.STORAGE );
        if ( data.sh !== null ) sh.write( data.sh.subarray( first * sh_words, end * sh_words ) );
        const chunks = device.createBuffer( Math.max( 16, table.table.byteLength ), GpuBuffer.Usage.STORAGE );
        segments.push( { splats, sh, chunks, table } );
        bytes += splats.byte_size + sh.byte_size + chunks.byte_size;
    }
    return { segments, sh_words, chunk_starts: starts, chunk_bounds: data.chunk_bounds,
             lod: new LodSelection( starts.length - 1 ), bytes };
}


/**
 * {@link createSplatGpuResources} のバッファを破棄する
 *
 * @internal
 */
export function destroySplatGpuResources( gpu: SplatGpuResources ): void
{
    for ( const segment of gpu.segments ) {
        segment.splats.destroy();
        segment.sh.destroy();
        segment.chunks.destroy();
    }
}
