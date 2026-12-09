/**
 * 大気 LUT のフルスクリーンクアッドが共有する部品
 *
 * {@link AtmosphereLUT} の 4 パスは頂点ステージと `common/atmosphere_math` が共通で、フラグメントステージと uniform だけが違う。
 * フルスクリーンクアッドのディスクリプタは {@link PostProcessQuad} が組み、ここは LUT のバインディングとレンダーステートを決める。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import PostProcessQuad from "./PostProcessQuad";
import type FrameBuffer from "./FrameBuffer";

import vs_code from "./shader/atmosphere_lut.vert";

import vs_wgsl from "./shader/wgsl/atmosphere_lut.vert.wgsl";


namespace AtmosphereLutQuad {


/** どのパスか。名前はフラグメントシェーダのファイル名 */
export type Variant = "atmosphere_transmittance_lut"
                    | "atmosphere_multi_scattering_lut"
                    | "atmosphere_skyview_lut"
                    | "atmosphere_aerial_perspective_lut";


/** 頂点シェーダ。GLSL は自前の `#version` を持つ */
const VERTEX = Object.freeze( { glsl: vs_code, wgsl: vs_wgsl, wgsl_origin: "atmosphere_lut.vert.wgsl" } );


/** 頂点のソースは自前の `#version` を持ち、フラグメントのソースは持たないので既定のバージョンを付ける */
const GLSL_VERSIONS = Object.freeze( { vertex_version: null } );


/** LUT はフラグメントステージからしか読まない */
const FRAGMENT = { visibility: BindGroupLayout.Visibility.FRAGMENT };


/**
 * LUT のバインディング (2 枚とも読むパス)
 *
 * `common/atmosphere_math` が 2 枚とも参照するので、読まないパスも宣言だけは持つ。
 * バインドグループは宣言したリソースを全部要求するので、読まないバインドは `fallback` で埋める。
 * 読むパスに `fallback` は宣言しない — 欠けをエラーを出さずに埋めると穴が見えなくなる。
 */
export const LUT_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_transmittance_lut", 0, FRAGMENT ),
    ...BindGroupLayout.texturePair( "u_multi_scattering_lut", 2, FRAGMENT ),
] );


/** 透過率だけを読むパス。多重散乱は宣言だけなのでレイヤーが黒で埋める */
const LUT_BINDINGS_TRANSMITTANCE_ONLY = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_transmittance_lut", 0, FRAGMENT ),
    ...BindGroupLayout.texturePair( "u_multi_scattering_lut", 2,
                                    { ...FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
] );


/** どちらも読まないパス。2 枚とも宣言だけなのでレイヤーが埋める */
const LUT_BINDINGS_UNREAD = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_transmittance_lut", 0,
                                    { ...FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_multi_scattering_lut", 2,
                                    { ...FRAGMENT, fallback: BindGroupLayout.Fallback.BLACK } ),
] );


/**
 * そのパスが実際に読む LUT のバインディング
 *
 * 読まないバインドにだけ `fallback` が付く。どのパスが何を読むかは `common/atmosphere_math` の
 * `sample_transmittance_to_top` / `sample_multi_scattering` の呼び出しで決まる。
 *
 * @param variant - どのパスか
 */
export function lutBindings( variant: Variant ): BindGroupLayout
{
    switch ( variant ) {
    case "atmosphere_transmittance_lut":    return LUT_BINDINGS_UNREAD;
    case "atmosphere_multi_scattering_lut": return LUT_BINDINGS_TRANSMITTANCE_ONLY;
    default:                                return LUT_BINDINGS;
    }
}


/** LUT をベイクするときのレンダーステート */
export const BAKE_STATE = new RenderState( {
    blend: null,
    depth_write: false,
    depth_test: false,
    cull: RenderState.CullMode.NONE,
} );


const CLEAR_BLACK: [ number, number, number, number ] = [ 0, 0, 0, 1 ];


/**
 * 全面を黒でクリアして始まるパスのディスクリプタ
 *
 * `gl.clearColor(0,0,0,1)` + `gl.clear()` に当たる。WebGPU ではフレーム途中の
 * クリアができないので、パスを切り直して開始時の `loadOp` で表す。
 */
export function clearingPass( fbo: FrameBuffer ): RenderPass
{
    const base = fbo.render_pass;

    // 描画ごとに再生成すると `Device.getPipeline` の同一性キャッシュを外し、
    // シェーダ全文のキーを組み直すことになる
    const known = _clearing_passes.get( base );
    if ( known !== undefined ) return known;

    const pass = base.with( {
        color: base.color_formats.map( format => ( {
            format, load_op: RenderPass.LoadOp.CLEAR, clear_value: CLEAR_BLACK,
        } ) ),
    } );
    _clearing_passes.set( base, pass );
    return pass;
}


const _clearing_passes = new WeakMap<RenderPass, RenderPass>();


/**
 * パスのバインドグループレイアウトの並び
 *
 * {@link option} と、`RenderPipeline.textureUnits` で番号を取得する側が同じ配列を使う。
 *
 * @param variant - どのパスか
 * @param draw    - 描画ごとの uniform のバインディング
 */
export function layoutsOf( variant: Variant, draw: BindGroupLayout ): readonly BindGroupLayout[]
{
    return PostProcessQuad.layoutsOf( draw, lutBindings( variant ) );
}


/** {@link option} に渡すパス固有の部分 */
export interface Parts {

    /** 描画ごとの uniform のバインディング。WGSL の構造体はエントリの `format` から作る */
    draw: BindGroupLayout;

    /** フラグメントシェーダ。GLSL は `common/atmosphere_math.glsl` を前に連結したもの */
    fragment: { glsl: string, wgsl: string };

}


/**
 * パイプラインの生成オプションを作る
 *
 * @param variant - どのパスか。`label` に使う
 * @param pass    - 描画先
 * @param parts   - パス固有の部分
 */
export function option( variant: Variant,
                        pass:    RenderPass,
                        parts:   Parts ): RenderPipeline.Option
{
    return PostProcessQuad.option( variant, pass, BAKE_STATE, {
        draw:          parts.draw,
        textures:      lutBindings( variant ),
        vertex:        VERTEX,
        fragment:      parts.fragment,
        glsl_versions: GLSL_VERSIONS,
    } );
}


} // namespace AtmosphereLutQuad


export default AtmosphereLutQuad;
