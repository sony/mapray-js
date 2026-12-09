/**
 * 3D Tiles のタイルの描画パイプラインのディスクリプタ
 *
 * WebGL2 の GLSL は `Tiles3DMaterial` が組むものと同じ文字列にする ({@link glsl} を共有する)。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "../StageBlocks";
import * as AtmosphereLighting from "../AtmosphereLighting";
import { AtmosphereLightingMode } from "../AtmosphereLighting";
import { punctualShaderDefines } from "../PunctualGrid";
import ReceiverLighting from "../ReceiverLighting";
import type MaterialHook from "../MaterialHook";
import { STAGE_FRAGMENT, STAGE_VERTEX, hookBindingEntries } from "../MaterialHook";
import Device from "../gpu/Device";
import { FEATURE_ID_FS_PREAMBLE } from "../PickFeatureId";
import BindGroupLayout from "../gpu/BindGroupLayout";
import RenderPass from "../gpu/RenderPass";
import RenderPipeline from "../gpu/RenderPipeline";
import RenderState from "../gpu/RenderState";
import VariantTable from "../VariantTable";
import { cfa_assert } from "../util/assertion";
import UniformBufferFormat, { UniformFormat } from "../gpu/UniformBufferFormat";
import { PbrShaderBit } from "./primitiveMaterial";
import type Tiles3DScene from "./Tiles3DScene";

import vs_code from "../shader/tiles3d_basic.vert";
import fs_code from "../shader/tiles3d_basic.frag";
import atmosphere_ground_glsl from "../shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "../shader/LdrOutputGlsl";
import csm_shadow_glsl from "../shader/common/csm_shadow.glsl";
import pbr_brdf_glsl from "../shader/common/pbr_brdf.glsl";
import punctual_glsl from "../shader/common/punctual.glsl";
import vs_wgsl from "../shader/wgsl/tiles3d_basic.vert.wgsl";
import fs_wgsl from "../shader/wgsl/tiles3d_basic.frag.wgsl";
import rid_fs_wgsl from "../shader/wgsl/tiles3d_rid.frag.wgsl";
import depth_vs_wgsl from "../shader/wgsl/tiles3d_depth.vert.wgsl";
import depth_fs_wgsl from "../shader/wgsl/tiles3d_depth.frag.wgsl";


namespace Tiles3DPipeline {


/** glTF PBR のマップ 1 種類 (metallicRoughness / normal / occlusion / emissive) の名前 */
export interface PbrMap {
    bit: number;

    /** マップが TEXCOORD_1 を参照するときのビット。プリアンブルの `#define` は `<define から _MAP を除いたもの>_UV1` */
    uv1_bit: number;

    /** シェーダープリアンブルの `#define` */
    define: string;

    /** uniform 名の接頭辞 (`<uniform>_map`、`<uniform>_uv_xform` など) */
    uniform: string;

    /** `PrimitiveMaterialMaps` のキー */
    map: "metallic_roughness" | "normal" | "occlusion" | "emissive";

    /** `PrimitiveMaterialProps` のテクスチャのキー */
    texture: "metallic_roughness_texture" | "normal_texture" | "occlusion_texture" | "emissive_texture";

    /** `MeshBinary` の画像のキー */
    image: "metallic_roughness_image" | "normal_image" | "occlusion_image" | "emissive_image";

    /** マップに掛ける係数 (既定 1) */
    factor?: { uniform: string, prop: "normal_scale" | "occlusion_strength" };
}


/** プリアンブルの `#define`・マップの生成・テクスチャのレイアウトはこの順に並ぶ */
export const PBR_MAPS: readonly PbrMap[] = Object.freeze( [
    { bit: PbrShaderBit.METALLIC_ROUGHNESS_MAP, uv1_bit: PbrShaderBit.METALLIC_ROUGHNESS_UV1, define: "METALLIC_ROUGHNESS_MAP", uniform: "u_metallic_roughness",
      map: "metallic_roughness", texture: "metallic_roughness_texture", image: "metallic_roughness_image" },
    { bit: PbrShaderBit.NORMAL_MAP, uv1_bit: PbrShaderBit.NORMAL_UV1, define: "NORMAL_MAP", uniform: "u_normal",
      map: "normal", texture: "normal_texture", image: "normal_image",
      factor: { uniform: "u_normal_scale", prop: "normal_scale" } },
    { bit: PbrShaderBit.OCCLUSION_MAP, uv1_bit: PbrShaderBit.OCCLUSION_UV1, define: "OCCLUSION_MAP", uniform: "u_occlusion",
      map: "occlusion", texture: "occlusion_texture", image: "occlusion_image",
      factor: { uniform: "u_occlusion_strength", prop: "occlusion_strength" } },
    { bit: PbrShaderBit.EMISSIVE_MAP, uv1_bit: PbrShaderBit.EMISSIVE_UV1, define: "EMISSIVE_MAP", uniform: "u_emissive",
      map: "emissive", texture: "emissive_texture", image: "emissive_image" },
] as PbrMap[] );


/** UV 変換を持つテクスチャの uniform の接頭辞。基本色と {@link PBR_MAPS} の順 */
const UV_PREFIXES: readonly string[] = [ "u_base_color", ...PBR_MAPS.map( pbr_map => pbr_map.uniform ) ];


/** 描画ごとの uniform。GLSL が宣言していて、タイルごとに送るもの全部 */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_gocs", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_base_color",  UniformBufferFormat.UniformType.VEC4 ),
    // RID のバリアントだけが読む
    new UniformFormat( "u_rid",         UniformBufferFormat.UniformType.VEC4 ),
    ...UV_PREFIXES.flatMap( prefix => [
        new UniformFormat( `${prefix}_uv_xform`,  UniformBufferFormat.UniformType.VEC4 ),
        new UniformFormat( `${prefix}_uv_offset`, UniformBufferFormat.UniformType.VEC2 ),
    ] ),
    new UniformFormat( "u_alpha_cutoff",         UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_ignore_texture_alpha", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_metallic",             UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_roughness",            UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_normal_scale",         UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_occlusion_strength",   UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_style_alpha_pass",     UniformBufferFormat.UniformType.INT ),
    // シーンごとの値で、マテリアルはシーン間で共有するのでフレームの値にできない
    new UniformFormat( "u_style_blend_amount",   UniformBufferFormat.UniformType.FLOAT ),
    // 受光チャンネルの補数。3D Tiles は送らないので 0 (全チャンネル) のまま。同じ名前の値は全マテリアルで同じブロックに置く
    new UniformFormat( "u_punctual_light_exclude", UniformBufferFormat.UniformType.INT ),
    // materialVertexWorld を持つ頂点フックだけが読む
    new UniformFormat( "u_gocs_to_obj_linear",   UniformBufferFormat.UniformType.MAT3 ),
    // materialVertexMesh か materialVertex を持つ頂点フックだけが読む
    new UniformFormat( "u_obj_to_tile",          UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_tile_to_obj_linear",   UniformBufferFormat.UniformType.MAT3 ),
    // vec3 の後ろの 4 バイトに次の値が詰まらないよう最後に置く
    new UniformFormat( "u_emissive",             UniformBufferFormat.UniformType.VEC3 ),
] );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.atmosphere,
    SHARED_BLOCK_ENTRIES.ldr_output,
    SHARED_BLOCK_ENTRIES.shadow,
    SHARED_BLOCK_ENTRIES.punctual,
] );


/**
 * タイルのテクスチャ。描画ごとに変わる
 *
 * バリアントが読まないエントリも並びに置き、ユニット番号をバリアントによらず同じにする。スタイルは `texelFetch` で読むのでサンプラを持たない。
 */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_teximage", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    { name: "u_feature_style", binding: 2, kind: BindGroupLayout.Kind.TEXTURE,
      texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D, visibility: BindGroupLayout.Visibility.FRAGMENT,
      fallback: BindGroupLayout.Fallback.WHITE },
    ...PBR_MAPS.flatMap( ( pbr_map, i ) => BindGroupLayout.texturePair( `${pbr_map.uniform}_map`, 3 + 2 * i,
                                                                        { visibility: BindGroupLayout.Visibility.FRAGMENT,
                                                                          fallback: BindGroupLayout.Fallback.WHITE } ) ),
] );


/** RID と影のキャスタのバリアントのバインディング。大気を読まないので `u_draw` だけ */
export const RID_DRAW_BINDINGS = new BindGroupLayout( 0, [ DRAW_BINDINGS.entries[0] ] );


/** RID と影のキャスタのバリアントのテクスチャ。スタイルで隠した feature を描かないためと、影の alphaMode MASK の切り抜きの α に読む */
export const STYLE_BINDINGS = new BindGroupLayout( 1, IMAGE_BINDINGS.entries.slice( 0, 3 ) );


const BINDINGS = ReceiverLighting.frameVariantBindings( [ RID_DRAW_BINDINGS, STYLE_BINDINGS ], DRAW_BINDINGS, IMAGE_BINDINGS );

const _hooked_bindings = new WeakMap<Variant, ReceiverLighting.Bindings>();


/**
 * マテリアルフックのエントリはテクスチャのバインドグループの末尾に追加する。
 * レイアウトの生成はフック付きのバリアントごとに一度だけ行う。
 */
function bindingsOf( variant: Variant ): ReceiverLighting.Bindings
{
    const base = BINDINGS( !variant.rid && !variant.depth_only, variant.punctual );
    const stages = hookStagesOf( variant );
    if ( !variant.hook || stages === 0 ) return base;
    let bindings = _hooked_bindings.get( variant );
    if ( bindings === undefined ) {
        const group = base.layouts[1];
        const first = Math.max( ...group.entries.map( entry => entry.binding ) ) + 1;
        const layouts = base.layouts.slice();
        layouts[1] = new BindGroupLayout( group.group, [ ...group.entries, ...hookBindingEntries( variant.hook, stages, first ) ] );
        bindings = ReceiverLighting.makeBindings( layouts );
        _hooked_bindings.set( variant, bindings );
    }
    return bindings;
}


/**
 * バリアントでフックを走らせるステージ (`STAGE_FRAGMENT` / `STAGE_VERTEX` のビット和)
 *
 * fragment フックは色のバリアントだけ、頂点フックは色と RID (頂点変位を pick に追従させる)。影の深度では走らせない。
 *
 * @param variant - バリアント
 */
export function hookStagesOf( variant: Variant ): number
{
    const hook = variant.hook;
    if ( !hook || variant.depth_only ) return 0;
    return ( hook.has_fragment && !variant.rid ? STAGE_FRAGMENT : 0 ) | ( hook.has_vertex ? STAGE_VERTEX : 0 );
}


/**
 * バリアントのテクスチャの名前からユニット番号
 *
 * タイルのテクスチャ ({@link IMAGE_BINDINGS}) が 0 から、フレームのテクスチャがその後に続く。RID と影のキャスタは基本色の画像とスタイル ({@link STYLE_BINDINGS}) だけ。
 *
 * @param variant - バリアント
 */
export function textureUnitsOf( variant: Variant ): RenderPipeline.TextureUnits
{
    return bindingsOf( variant ).units;
}


/** 頂点属性の位置 */
const ATTRIBUTE_LOCATIONS = Object.freeze( {
    a_position: 0, a_normal: 1, a_texcoord: 2, a_texcoord1: 3, a_vertex_color: 4, a_feature_id: 5,
} );

type AttributeName = keyof typeof ATTRIBUTE_LOCATIONS;

/** 持たないとバリアントが替わる属性。位置は全メッシュが持つ */
type OptionalAttributeName = Exclude<AttributeName, "a_position">;


/**
 * {@link option} に渡すバリアント
 *
 * マテリアルの生成オプションと描くメッシュから {@link variantOf} で取得する。
 */
export interface Variant {

    /** ピック ID と地物 ID を出力するパスかどうか。 */
    rid: boolean;

    /** シャドウマップへ深度を出力するパスかどうか。 */
    depth_only: boolean;

    /** ピック用または深度用のパスで、スタイルのアルファ値が 0 の地物を除外するか。 */
    style_discard: boolean;

    /**
     * 深度パスでもカラーパスと同じアルファ値でマスク処理を行うか (`DEPTH_ALPHA_CUTOFF`)。
     * アルファ値に掛ける入力は `texture` と `vertex_color` で指定する。
     */
    alpha_cutoff: boolean;

    /** 基本色のテクスチャ (`TEXTURE`) */
    texture: boolean;

    /** 頂点色 (`VERTEX_COLOR`) */
    vertex_color: boolean;

    /** feature のスタイル (`FEATURE_STYLE`) */
    feature_style: boolean;

    /** スタイルの色と元の色の合成 (`feature_style` のときだけ意味を持つ) */
    style_color_blend: Tiles3DScene.StyleColorBlendMode;

    /** 法線で陰影を付ける (`HAS_NORMAL`) */
    has_normal: boolean;

    /** 点光源を受ける (`HAS_PUNCTUAL`) */
    punctual: boolean;

    /** 解いた後の大気ライティングのモード */
    lighting: AtmosphereLightingMode;

    /** 影を受けない (`SHADOW_STUB`) */
    shadow_stub: boolean;

    /** glTF PBR のビット (`PbrShaderBit` の OR) */
    pbr_bits: number;

    /**
     * メッシュが `a_feature_id` を持つか
     *
     * 持たないメッシュは `TILES3D_NO_FEATURE_ID` で feature 0 を使う。汎用頂点属性の既定値には頼らない。
     */
    has_feature_id: boolean;

    /**
     * バリアントが読む属性のうち、メッシュが持たないもの
     *
     * GLSL は持っていない属性を (0,0,0,1) で読むので、`a_feature_id` ({@link has_feature_id}) 以外ではプリアンブルを分けない。WebGPU は宣言した属性が配置に全部要るので分ける。
     */
    missing_attributes: readonly OptionalAttributeName[];

    /** シーンのマテリアルフック。フック付きのバリアントは、マテリアルがビットの組み合わせごとに保持する。 */
    hook?: MaterialHook;

}


/**
 * `Tiles3DMaterial.Option` からバリアントのビットを導く。{@link meshBitsOf} と合わせて {@link variantOf} に渡す
 *
 * @param option - マテリアルの生成オプション
 */
export function materialBitsOf( option: {
    rid_material?: boolean,
    depth_only?: boolean,
    rid_feature_style?: boolean,
    depth_feature_style?: boolean,
    depth_alpha_cutoff?: boolean,
    use_texture?: boolean,
    use_vertex_color?: boolean,
    use_feature_style?: boolean,
    style_color_blend?: Tiles3DScene.StyleColorBlendMode,
    has_normal?: boolean,
    use_punctual_grid?: boolean,
    atmosphere_lighting_mode?: AtmosphereLightingMode,
    shadow_stub?: boolean,
    pbr_bits?: number,
} ): number
{
    if ( option.depth_only ) {
        const bits = DEPTH_ONLY | ( option.depth_feature_style ? STYLE_DISCARD : 0 );
        if ( !option.depth_alpha_cutoff ) return bits;
        // UV の選び方 (pbr_bits) はテクスチャを読むときだけ意味を持つ
        return bits | ALPHA_CUTOFF | ( option.use_vertex_color ? VERTEX_COLOR : 0 ) |
               ( option.use_texture ? TEXTURE | ( ( option.pbr_bits ?? 0 ) << PBR_SHIFT ) : 0 );
    }
    if ( option.rid_material ) return RID | ( option.rid_feature_style ? STYLE_DISCARD : 0 );

    const has_normal = !!option.has_normal;
    // GLSL のプリアンブルは解いた後の値しか読まないので、解いた後の値でバリアントを分ける
    const lighting = AtmosphereLighting.resolveEffectiveMode( option.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT, has_normal );
    const lighting_index = LIGHTING_MODES.indexOf( lighting );
    cfa_assert( lighting_index >= 0 );
    const blend_index = option.use_feature_style ? BLEND_MODES.indexOf( option.style_color_blend ?? "replace" ) : 0;
    cfa_assert( blend_index >= 0 );
    return ( option.use_texture ? TEXTURE : 0 ) |
           ( option.use_vertex_color ? VERTEX_COLOR : 0 ) |
           ( option.use_feature_style ? FEATURE_STYLE : 0 ) |
           ( blend_index << BLEND_SHIFT ) |
           ( has_normal ? HAS_NORMAL : 0 ) |
           ( option.use_punctual_grid ? PUNCTUAL : 0 ) |
           ( lighting_index << LIGHTING_SHIFT ) |
           ( option.shadow_stub ? SHADOW_STUB : 0 ) |
           ( ( option.pbr_bits ?? 0 ) << PBR_SHIFT );
}


/**
 * 描くメッシュが持つ属性からバリアントのビットを導く
 *
 * @param variant - マテリアルのバリアント ({@link materialBitsOf} のビットのバリアント。フック付きのマテリアルはフックを持つコピー)
 * @param mesh    - 描くメッシュ
 */
export function meshBitsOf( variant: Variant,
                            mesh:    { hasAttribute( name: string ): boolean } ): number
{
    let bits = 0;
    for ( const name of attributesOf( variant ) ) {
        if ( name !== "a_position" && !mesh.hasAttribute( name ) ) bits |= MISSING_BITS[name];
    }
    return bits;
}


/**
 * ビットの組のバリアント。中身が同じなら同じオブジェクトなので、ディスクリプタの表のキーになる
 *
 * @param bits - {@link materialBitsOf} と {@link meshBitsOf} の論理和
 */
export function variantOf( bits: number ): Readonly<Variant>
{
    return VARIANTS.of( bits );
}


/** {@link VARIANTS} のビット。大気のモードとスタイルの合成は表のインデックスを 2 ビットずつで持つ */
const RID              = 1 << 0;
const DEPTH_ONLY       = 1 << 1;
const STYLE_DISCARD    = 1 << 2;
const TEXTURE          = 1 << 3;
const VERTEX_COLOR     = 1 << 4;
const FEATURE_STYLE    = 1 << 5;
const BLEND_SHIFT      = 6;
const HAS_NORMAL       = 1 << 8;
const PUNCTUAL         = 1 << 9;
const LIGHTING_SHIFT   = 10;
const MISSING_SHIFT    = 12;
const SHADOW_STUB      = 1 << 17;
const ALPHA_CUTOFF     = 1 << 18;
const PBR_SHIFT        = 19;

/** `resolveEffectiveMode` が返すモード */
const LIGHTING_MODES: readonly AtmosphereLightingMode[] = [
    AtmosphereLightingMode.PHYSICAL, AtmosphereLightingMode.SIMPLE, AtmosphereLightingMode.OFF,
];

const BLEND_MODES: readonly Tiles3DScene.StyleColorBlendMode[] = [ "replace", "highlight", "mix" ];

const OPTIONAL_ATTRIBUTES: readonly OptionalAttributeName[] = [ "a_feature_id", "a_normal", "a_texcoord", "a_texcoord1", "a_vertex_color" ];

const MISSING_BITS = Object.fromEntries( OPTIONAL_ATTRIBUTES.map( ( name, i ) => [ name, 1 << ( MISSING_SHIFT + i ) ] ) ) as Record<OptionalAttributeName, number>;

/** 持たない属性の `#define`。シェーダはこれで属性の宣言を外し、GL が補う値と同じものを使う */
const MISSING_DEFINES: Record<OptionalAttributeName, string> = {
    a_feature_id: "TILES3D_NO_FEATURE_ID", a_normal: "TILES3D_NO_NORMAL", a_texcoord: "TILES3D_NO_TEXCOORD",
    a_texcoord1: "TILES3D_NO_TEXCOORD1", a_vertex_color: "TILES3D_NO_VERTEX_COLOR",
};

const VARIANTS = new VariantTable<Variant>( bits => {
    const pbr_bits = bits >>> PBR_SHIFT;
    return {
        rid:               ( bits & RID ) !== 0,
        depth_only:        ( bits & DEPTH_ONLY ) !== 0,
        style_discard:     ( bits & STYLE_DISCARD ) !== 0,
        alpha_cutoff:      ( bits & ALPHA_CUTOFF ) !== 0,
        texture:           ( bits & TEXTURE ) !== 0,
        vertex_color:      ( bits & VERTEX_COLOR ) !== 0,
        feature_style:     ( bits & FEATURE_STYLE ) !== 0,
        style_color_blend: BLEND_MODES[( bits >> BLEND_SHIFT ) & 3],
        has_normal:        ( bits & HAS_NORMAL ) !== 0,
        punctual:          ( bits & PUNCTUAL ) !== 0,
        lighting:          LIGHTING_MODES[( bits >> LIGHTING_SHIFT ) & 3],
        shadow_stub:       ( bits & SHADOW_STUB ) !== 0,
        pbr_bits,
        has_feature_id:    ( bits & MISSING_BITS.a_feature_id ) === 0,
        missing_attributes: Object.freeze( OPTIONAL_ATTRIBUTES.filter( name => ( bits & MISSING_BITS[name] ) !== 0 ) ),
    };
} );


/** バリアントの GLSL が読む属性。`tiles3d_basic.vert` の条件と同じにする */
function attributesOf( variant: Variant ): AttributeName[]
{
    if ( variant.depth_only ) {
        const names: AttributeName[] = [ "a_position" ];
        if ( variant.style_discard ) names.push( "a_feature_id" );
        if ( variant.alpha_cutoff && variant.texture ) names.push( ( variant.pbr_bits & PbrShaderBit.BASE_COLOR_UV1 ) ? "a_texcoord1" : "a_texcoord" );
        if ( variant.alpha_cutoff && variant.vertex_color ) names.push( "a_vertex_color" );
        return names;
    }
    const stages = hookStagesOf( variant );
    // 頂点フックは法線と UV を入力に読む
    const hook_vertex = ( stages & STAGE_VERTEX ) !== 0;
    if ( variant.rid ) {
        return hook_vertex ? [ "a_position", "a_normal", "a_texcoord", "a_feature_id" ] : [ "a_position", "a_feature_id" ];
    }
    const names: AttributeName[] = [ "a_position" ];
    if ( variant.has_normal || hook_vertex ) names.push( "a_normal" );
    const pbr_bits = variant.pbr_bits;
    if ( variant.texture || ( pbr_bits & PBR_MAP_BITS ) !== 0 || stages !== 0 ) names.push( "a_texcoord" );
    if ( ( pbr_bits & UV1_BITS ) !== 0 ) names.push( "a_texcoord1" );
    if ( variant.vertex_color ) names.push( "a_vertex_color" );
    if ( variant.feature_style ) names.push( "a_feature_id" );
    return names;
}

const PBR_MAP_BITS = PBR_MAPS.reduce( ( acc, pbr_map ) => acc | pbr_map.bit, 0 );
const UV1_BITS     = PBR_MAPS.reduce( ( acc, pbr_map ) => acc | pbr_map.uv1_bit, PbrShaderBit.BASE_COLOR_UV1 );


// 通常描画 (tiles3d_basic.frag) が描かない alpha 0 の feature だけを捨てる。texel の求め方も同じにする。
// RID と影の深度で共有し、スタイルで隠した feature がピックにも影にも出ないようにする。
const DISCARD_HIDDEN_FEATURE = `
    int   fs_fid = int( v_feature_id + 0.5 );
    int   fs_w   = textureSize( u_feature_style, 0 ).x;   // 折り返し幅
    ivec2 fs_uv  = ivec2( fs_fid % fs_w, fs_fid / fs_w );
    vec4 feature_style = texelFetch( u_feature_style, fs_uv, 0 );
    if ( feature_style.a <= 0.0 ) {
        discard;
    }
`;


// rid.frag は ES 1.0 と共有なので流用できない。MRT の符号化は PickFeatureId.ts。
const RID_FS_ES3 = FEATURE_ID_FS_PREAMBLE + `
uniform vec4 u_rid;
layout(location = 0) out vec4 frag_rid;
layout(location = 1) out vec4 frag_feature;
#ifdef RID_FEATURE_ID
flat in float v_feature_id;
#endif
#ifdef RID_FEATURE_STYLE
uniform sampler2D u_feature_style;
#endif
void main() {
#ifdef RID_FEATURE_STYLE
` + DISCARD_HIDDEN_FEATURE + `
#endif
    frag_rid = u_rid;
#ifdef RID_FEATURE_ID
    frag_feature = mapray_encodeFeatureId( v_feature_id );
#else
    frag_feature = vec4( 0.0 );
#endif
}
`;

// CSM 影キャスタ深度パス用の最小シェーダ (ES 3.0)。
// 深度のみ書き込むので color 出力なし。u_obj_to_clip = lightViewProj * obj_to_gocs を渡す。
// DEPTH_ALPHA_CUTOFF は alphaMode MASK のタイル用。主描画 (tiles3d_basic.frag) と同じ α
// (base color × baseColorTexture × COLOR_0 の a) が alphaCutoff 未満のピクセルを捨てる。
const DEPTH_VS_ES3 = `in vec4 a_position;
uniform mat4 u_obj_to_clip;
#ifdef DEPTH_FEATURE_STYLE
#ifndef TILES3D_NO_FEATURE_ID
in float a_feature_id;
#endif
flat out float v_feature_id;
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(TEXTURE)
#ifdef BASE_COLOR_UV1
in vec2 a_texcoord1;
#define TILES3D_DEPTH_BASE_TEXCOORD a_texcoord1
#else
in vec2 a_texcoord;
#define TILES3D_DEPTH_BASE_TEXCOORD a_texcoord
#endif
out vec2 v_base_texcoord;
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(VERTEX_COLOR)
in vec4 a_vertex_color;
out float v_vertex_alpha;
#endif
void main() {
#ifdef DEPTH_FEATURE_STYLE
#ifdef TILES3D_NO_FEATURE_ID
    v_feature_id = 0.0;
#else
    v_feature_id = a_feature_id;
#endif
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(TEXTURE)
    v_base_texcoord = TILES3D_DEPTH_BASE_TEXCOORD;
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(VERTEX_COLOR)
    v_vertex_alpha = a_vertex_color.a;
#endif
    gl_Position = u_obj_to_clip * a_position;
    // 近面より光源側にあるキャスタを近面に潰す (WebGL2 には depth clamp が無く、クリップされると影が消える)
    gl_Position.z = max( gl_Position.z, -gl_Position.w );
}
`;

const DEPTH_FS_ES3 = `precision highp float;
#ifdef DEPTH_FEATURE_STYLE
precision highp int;
flat in float v_feature_id;
uniform sampler2D u_feature_style;
#endif
#ifdef DEPTH_ALPHA_CUTOFF
uniform vec4  u_base_color;
uniform float u_alpha_cutoff;
#ifdef TEXTURE
in vec2 v_base_texcoord;
uniform sampler2D u_teximage;
#ifdef TEXTURE_TRANSFORM
uniform vec4 u_base_color_uv_xform;
uniform vec2 u_base_color_uv_offset;
#endif
#endif
#ifdef VERTEX_COLOR
in float v_vertex_alpha;
#endif
#endif
void main() {
#ifdef DEPTH_ALPHA_CUTOFF
    float alpha = u_base_color.a;
#ifdef TEXTURE
    vec2 uv = v_base_texcoord;
#ifdef TEXTURE_TRANSFORM
    uv = vec2( dot( u_base_color_uv_xform.xy, uv ), dot( u_base_color_uv_xform.zw, uv ) ) + u_base_color_uv_offset;
#endif
    alpha *= texture( u_teximage, uv ).a;
#endif
#ifdef VERTEX_COLOR
    alpha *= v_vertex_alpha;
#endif
    if ( alpha < u_alpha_cutoff ) {
        discard;
    }
#endif
#ifdef DEPTH_FEATURE_STYLE
` + DISCARD_HIDDEN_FEATURE + `
#endif
}
`;


/**
 * バリアントの `#define`
 *
 * GLSL のプリアンブルと WGSL の前処理に同じものを渡す (値の無い定義は `""`)。
 *
 * @param variant - バリアント
 */
export function definesOf( variant: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    // feature を持たないタイルは feature 0 だけのスタイルテクスチャで描く
    if ( !variant.has_feature_id ) defines.TILES3D_NO_FEATURE_ID = "";
    const stages = hookStagesOf( variant );
    if ( stages & STAGE_FRAGMENT ) defines.HAS_MATERIAL_HOOK = "";
    if ( stages & STAGE_VERTEX )   defines.HAS_MATERIAL_HOOK_VERTEX = "";

    if ( variant.depth_only ) {
        if ( variant.style_discard ) defines.DEPTH_FEATURE_STYLE = "";
        if ( variant.alpha_cutoff ) {
            defines.DEPTH_ALPHA_CUTOFF = "";
            Object.assign( defines, baseColorDefinesOf( variant ) );
        }
        return defines;
    }
    if ( variant.rid ) {
        // RID パスでも feature_id を書き込む (pick で GPU から feature を取るため)
        defines.RID_FEATURE_ID = "";
        if ( variant.style_discard ) defines.RID_FEATURE_STYLE = "";
        return defines;
    }

    // CSM 影サンプリングは色の全 variant で有効。ON/OFF は uniform (u_shadow_enabled) 側で切り替えるので
    // variant 数は増えない。この define は vert/frag を共有する RID variant から影の varying と uniform を外すためにある
    defines.MAPRAY_CSM_SHADOW_ENABLED = "";
    if ( variant.shadow_stub ) defines.SHADOW_STUB = "";

    Object.assign( defines, baseColorDefinesOf( variant ) );
    const bits = variant.pbr_bits;
    if ( variant.feature_style ) {
        defines.FEATURE_STYLE = "";
        if ( variant.style_color_blend === "highlight" ) defines.FEATURE_STYLE_HIGHLIGHT = "";
        else if ( variant.style_color_blend === "mix" ) defines.FEATURE_STYLE_MIX = "";
    }

    // PBR 拡張。ビットが 0 のタイル (base color だけのマテリアル) ではここで 1 つも足さないので、
    // シェーダーは PBR 拡張なしの形になる
    for ( const pbr_map of PBR_MAPS ) {
        if ( bits & pbr_map.bit )     defines[pbr_map.define] = "";
        if ( bits & pbr_map.uv1_bit ) defines[`${pbr_map.define.replace( /_MAP$/, "" )}_UV1`] = "";
    }
    if ( bits & PbrShaderBit.FACTORS )           defines.PBR_FACTORS = "";

    if ( variant.punctual ) Object.assign( defines, punctualShaderDefines() );

    // 法線の無いタイルは PHYSICAL を SIMPLE へ下げる
    return Object.assign( defines, AtmosphereLighting.atmosphereDefines( variant.lighting, variant.has_normal ) );
}


/** 基本色の α に掛けるもの (テクスチャとその UV・頂点色) の `#define`。主描画と影の切り抜きで同じにする */
function baseColorDefinesOf( variant: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    if ( variant.texture ) defines.TEXTURE = "";
    if ( variant.pbr_bits & PbrShaderBit.BASE_COLOR_UV1 ) defines.BASE_COLOR_UV1 = "";
    if ( variant.pbr_bits & PbrShaderBit.TEXTURE_TRANSFORM ) defines.TEXTURE_TRANSFORM = "";
    if ( variant.vertex_color ) defines.VERTEX_COLOR = "";
    return defines;
}


/**
 * バリアントの GLSL
 *
 * 共通定数のプリアンブル (`MAPRAY_*`) は入れていない。`Tiles3DMaterial` の構築子へ渡すと `Shader` が入れる。
 *
 * @param variant - バリアント
 */
export function glsl( variant: Variant ): { vertex: string, fragment: string }
{
    return RenderPipeline.composeGlsl( sourceOf( variant ) );
}


/**
 * フックの uniform とテクスチャの名前が、バリアントのマクロと衝突していないことを確かめる
 *
 * バリアントを作るときに呼ぶ。作る側が例外を受けて、フック無しへ戻せる ({@link MaterialHook.checkShaderNameCollisions})。
 *
 * @param variant - バリアント
 *
 * @internal
 */
export function checkHook( variant: Variant ): void
{
    if ( variant.hook ) sourceOf( variant );
}


/**
 * {@link option} と {@link glsl} が共有する GLSL とマクロ
 *
 * WebGPU は宣言した属性が配置に全部要るので、メッシュが持たない属性の宣言を WGSL だけのマクロで外す (GL は既定値を補う)。
 * `TILES3D_NO_FEATURE_ID` だけは {@link definesOf} が GLSL にも渡す。
 */
function sourceOf( variant: Variant ): Pick<RenderPipeline.Description, "defines" | "wgsl_defines"> & { glsl: RenderPipeline.GlslSource }
{
    const defines = definesOf( variant );
    const wgsl_defines = Object.fromEntries( variant.missing_attributes.map( name => [ MISSING_DEFINES[name], "" ] ) );
    // atmosphere_ground.glsl は ldr_output.glsl の関数を使うので、ldr_output.glsl を先に置かないとコンパイルできない。
    // CSM 影サンプリングチャンクは ldr_output.glsl の前に連結する (precision highp の leak 回避。B3D と同じ順序)。
    // punctual.glsl は fs_code が定義する mapray_punctual_brdf をプロトタイプで参照する。
    const fragment_head = ( variant.depth_only || variant.rid ) ? [] :
        [ csm_shadow_glsl, pbr_brdf_glsl, ldr_output_glsl, atmosphere_ground_glsl, variant.punctual ? punctual_glsl : "" ];
    variant.hook?.checkShaderNameCollisions( { defines, wgsl_defines }, fragment_head, hookStagesOf( variant ) );
    if ( variant.depth_only ) {
        return { glsl: { vertex: DEPTH_VS_ES3, fragment: DEPTH_FS_ES3 }, defines, wgsl_defines };
    }

    const hook = hookBlocksOf( variant, Device.ShaderLanguage.GLSL );
    if ( variant.rid ) {
        return { glsl: { vertex: hook.vertex + vs_code, fragment: RID_FS_ES3 }, defines, wgsl_defines };
    }

    const fragment_includes = [ ...fragment_head, hook.fragment ];
    return { glsl: { vertex: hook.vertex + vs_code, fragment: fs_code, fragment_includes }, defines, wgsl_defines };
}


/** 本文の前に置くフックのブロック ({@link hookStagesOf} のステージだけ) */
function hookBlocksOf( variant: Variant, language: Device.ShaderLanguage ): { vertex: string, fragment: string }
{
    const hook   = variant.hook;
    const stages = hookStagesOf( variant );
    return {
        vertex:   hook && ( stages & STAGE_VERTEX ) ? hook.vertexShaderBlock( language ) : "",
        fragment: hook && ( stages & STAGE_FRAGMENT ) ? hook.fragmentShaderBlock( language ) : "",
    };
}


/**
 * パイプラインの生成オプションを作る
 *
 * 呼ぶたびに新しいディスクリプタを作る。描画ごとに参照する側は `Material.pipelineOption` を通す。
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param variant      - バリアント
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        variant:      Variant ): RenderPipeline.Option
{
    const missing = variant.missing_attributes;
    const vertex_buffers: RenderPipeline.VertexBuffer[] = attributesOf( variant )
        .filter( name => !( missing as readonly AttributeName[] ).includes( name ) )
        .map( name => ( { attributes: [ { name, location: ATTRIBUTE_LOCATIONS[name] } ] } ) );

    // RID は色のバリアントと同じ頂点シェーダで描く (GLSL と同じ組)。頂点フックが RID にも効く
    const hook = hookBlocksOf( variant, Device.ShaderLanguage.WGSL );
    const vertex_wgsl = variant.depth_only ? depth_vs_wgsl : vs_wgsl;
    const fragment_wgsl = variant.depth_only ? depth_fs_wgsl : variant.rid ? rid_fs_wgsl : fs_wgsl;

    const descriptor = RenderPipeline.describe( {
        label: variant.depth_only ? "tiles3d_depth" : variant.rid ? "tiles3d_rid" : "tiles3d_basic",
        ...sourceOf( variant ),
        wgsl:  { vertex: hook.vertex + vertex_wgsl, fragment: hook.fragment + fragment_wgsl },
        vertex_buffers,
        bind_group_layouts: bindingsOf( variant ).layouts,
        render_state,
        pass,
    } );

    if ( !variant.rid && !variant.depth_only && variant.has_normal && !variant.punctual ) {
        descriptor.punctual_variant = {
            check: hookStagesOf( variant ) !== 0,
            describe: () => option( pass, render_state, { ...variant, punctual: true } ),
        };
    }
    return descriptor;
}


} // namespace Tiles3DPipeline


export default Tiles3DPipeline;
