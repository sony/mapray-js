/**
 * フルスクリーンクアッドのパスが共有する部品
 *
 * `PostProcessPipeline` のパスと大気 LUT のパス ({@link AtmosphereLutQuad}) は、どれも同じフルスクリーンクアッドを通り
 * シェーダと uniform だけが違うので、共通部分をここに置き、各パスの `*Pipeline.ts` は
 * 固有の並びだけを持つ。
 *
 * @internal
 */

import type AtmosphereLutQuad from "./AtmosphereLutQuad";
import type { DrawSource } from "./DrawRecorder";
import Material, { registerBuiltinMaterial } from "./Material";
import BindGroupLayout from "./gpu/BindGroupLayout";
import type Device from "./gpu/Device";
import GpuBuffer from "./gpu/GpuBuffer";
import RenderPass from "./gpu/RenderPass";
import RenderPassEncoder from "./gpu/RenderPassEncoder";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";


namespace PostProcessQuad {


/** どのパスか。名前はフラグメントシェーダのファイル名 */
export type Variant = "tonemap_composite"
                    | "ldr_present"
                    | "bloom_extract"
                    | "bloom_blur"
                    | "bloom_downsample"
                    | "bloom_upsample"
                    | "sun_shafts"
                    | "ae_downsample"
                    | "ae_adapt"
                    | "fxaa";


/**
 * ポストプロセス以外で同じフルスクリーンクアッドを使うパス
 *
 * `Variant` はポストプロセスのパスを指す型で、`PostProcessPipeline` の
 * インデックス表のキーにもなっているので広げない。矩形だけを借りる相手はこちらへ足す。
 */
export type QuadUser = "depth-readback" | "rid-readback" | "feature-id-readback" | AtmosphereLutQuad.Variant;


/** テクスチャはフラグメントステージからしか読まない */
export const FRAGMENT = { visibility: BindGroupLayout.Visibility.FRAGMENT };


/**
 * 頂点属性
 *
 * 位置と UV を別のバッファに持つ ({@link QuadGeometry})。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [
    {
        byte_stride: 8,
        attributes: [ { name: "a_position", location: 0, format: "float32x2", byte_offset: 0 } ],
    },
    {
        byte_stride: 8,
        attributes: [ { name: "a_texcoord", location: 1, format: "float32x2", byte_offset: 0 } ],
    },
];


/** {@link option} に渡すパス固有の部分 */
export interface Parts {

    /** 描画ごとの uniform のバインディング。WGSL の構造体はエントリの `format` から作る。uniform を持たないパスでは省略 */
    draw?: BindGroupLayout;

    /** 読むテクスチャのバインディング */
    textures: BindGroupLayout;

    /** 頂点シェーダ */
    vertex: { glsl: string, wgsl: string, wgsl_origin?: string };

    /** フラグメントシェーダ */
    fragment: { glsl: string, wgsl: string };

    /**
     * GLSL に付ける `#version`
     *
     * @defaultValue 頂点もフラグメントも `null` (ソースが自前の `#version` を持つ)
     */
    glsl_versions?: Pick<RenderPipeline.GlslSource, "vertex_version" | "fragment_version">;

}


const OWN_VERSIONS = Object.freeze( { vertex_version: null, fragment_version: null } );


const layout_lists = new WeakMap<BindGroupLayout, Map<BindGroupLayout | undefined, readonly BindGroupLayout[]>>();


/**
 * パスのバインドグループレイアウトの並び
 *
 * uniform とテクスチャのレイアウトの組ごとに 1 つ作る。{@link option} と、`RenderPipeline.textureUnits` で番号を取得する側が同じ配列を使う。
 *
 * @param draw     - 描画ごとの uniform のバインディング。持たないパスは `undefined`
 * @param textures - 読むテクスチャのバインディング
 */
export function layoutsOf( draw: BindGroupLayout | undefined, textures: BindGroupLayout ): readonly BindGroupLayout[]
{
    let by_draw = layout_lists.get( textures );
    if ( by_draw === undefined ) {
        by_draw = new Map();
        layout_lists.set( textures, by_draw );
    }
    let layouts = by_draw.get( draw );
    if ( layouts === undefined ) {
        layouts = Object.freeze( draw !== undefined ? [ draw, textures ] : [ textures ] );
        by_draw.set( draw, layouts );
    }
    return layouts;
}


/**
 * パイプラインの生成オプションを作る
 *
 * WGSL の uniform 構造体とテクスチャ・サンプラの宣言は {@link RenderPipeline.describe} が前置きする。
 * `*.frag.wgsl` は宣言を持たず、名前だけを参照している。
 *
 * @param variant      - どのパスか。`label` に使う
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param parts        - パス固有の部分
 */
export function option( variant:      Variant | QuadUser,
                        pass:         RenderPass,
                        render_state: RenderState,
                        parts:        Parts ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: variant,
        glsl: { vertex: parts.vertex.glsl, fragment: parts.fragment.glsl, ...( parts.glsl_versions ?? OWN_VERSIONS ) },
        wgsl: { vertex: parts.vertex.wgsl, fragment: parts.fragment.wgsl, vertex_origin: parts.vertex.wgsl_origin },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: layoutsOf( parts.draw, parts.textures ),
        render_state,
        pass,
    } );
}


/**
 * フルスクリーンクアッドのマテリアル
 *
 * テクスチャユニット番号は、パイプラインのレイアウトの並び ({@link layoutsOf}) の `RenderPipeline.textureUnits`。
 */
export class QuadMaterial extends Material {
}


registerBuiltinMaterial( QuadMaterial );


/**
 * フルスクリーンクアッドの頂点とインデックス
 *
 * 使う側ごとに 1 つ作り、使う側が捨てる。
 */
export class QuadGeometry {

    /**
     * @param device - 頂点とインデックスを置くデバイス
     */
    constructor( device: Device )
    {
        this._position = upload( device, QUAD_POSITIONS, GpuBuffer.Usage.VERTEX );
        this._texcoord = upload( device, QUAD_TEXCOORDS, GpuBuffer.Usage.VERTEX );
        this._index    = upload( device, QUAD_INDICES, GpuBuffer.Usage.INDEX );
    }

    /** 頂点を出す */
    emit( encoder: RenderPassEncoder ): void
    {
        encoder.setVertexBuffer( 0, this._position );
        encoder.setVertexBuffer( 1, this._texcoord );
        encoder.setIndexBuffer( this._index, RenderPassEncoder.IndexFormat.UINT16 );
        encoder.drawIndexed( QUAD_INDICES.length );
    }

    /** 頂点とインデックスを捨てる */
    destroy(): void
    {
        this._position.destroy();
        this._texcoord.destroy();
        this._index.destroy();
    }

    private readonly _position: GpuBuffer;
    private readonly _texcoord: GpuBuffer;
    private readonly _index:    GpuBuffer;

}


/**
 * マテリアルを持つフルスクリーンクアッドの 1 描画
 *
 * {@link send} で値をマテリアルへ送り、{@link QuadGeometry} で頂点を出す。
 */
export class QuadDrawSource implements DrawSource {

    /**
     * @param geometry - 頂点を出す矩形
     */
    constructor( geometry: QuadGeometry )
    {
        this._geometry = geometry;
    }

    /** マテリアルへパラメータを送る。記録の前に入れる */
    send: ( () => void ) | null = null;

    readonly bind_groups = null;

    record(): void { this.send?.(); }

    emit( encoder: RenderPassEncoder ): void { this._geometry.emit( encoder ); }

    private readonly _geometry: QuadGeometry;

}


const QUAD_POSITIONS = new Float32Array( [ -1.0, 1.0, -1.0, -1.0, 1.0, -1.0, 1.0, 1.0 ] );
const QUAD_TEXCOORDS = new Float32Array( [ 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0 ] );
const QUAD_INDICES   = new Uint16Array( [ 0, 1, 2, 0, 2, 3 ] );


function upload( device: Device, data: ArrayBufferView, usage: GpuBuffer.Usage ): GpuBuffer
{
    const buffer = device.createBuffer( GpuBuffer.alignedByteSize( data.byteLength ), usage );
    buffer.write( data );
    return buffer;
}


} // namespace PostProcessQuad


export default PostProcessQuad;
