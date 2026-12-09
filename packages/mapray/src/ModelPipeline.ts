/**
 * glTF の PBR (`ModelMaterial`) の描画パイプラインのディスクリプタ
 *
 * WebGL2 の GLSL は `ModelMaterial` が組むものと同じ文字列にする ({@link glsl} とディスクリプタが同じ入力を使う)。
 * WGSL は GLSL と同じマクロで組む ({@link wgsl})。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import * as AtmosphereLighting from "./AtmosphereLighting";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import { punctualShaderDefines } from "./PunctualGrid";
import FrameTextures from "./FrameTextures";
import PMREMGenerator from "./PMREMGenerator";
import { PMREM_ROUGHNESS_MIP_KNOTS } from "./ShaderConstants";
import { MAX_MORPH_TARGETS } from "./MorphTargetTexture";
import InstanceBuffer from "./InstanceBuffer";
import type MaterialHook from "./MaterialHook";
import { STAGE_FRAGMENT as FRAGMENT, STAGE_VERTEX as VERTEX, hookBindingEntries, stageVisibility } from "./MaterialHook";
import type ModelMaterial from "./ModelMaterial";
import BindGroupLayout from "./gpu/BindGroupLayout";
import Device from "./gpu/Device";
import type RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import model_vs_code from "./shader/model.vert";
import model_fs_code from "./shader/model.frag";
import ldr_output_glsl from "./shader/LdrOutputGlsl";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import csm_shadow_glsl from "./shader/common/csm_shadow.glsl";
import pbr_brdf_glsl from "./shader/common/pbr_brdf.glsl";
import punctual_glsl from "./shader/common/punctual.glsl";
import util_cubemap from "./shader/util_cubemap.glsl";
import util_reflection from "./shader/util_reflection.glsl";

import model_vs_wgsl from "./shader/wgsl/model.vert.wgsl";
import model_fs_wgsl from "./shader/wgsl/model.frag.wgsl";
import model_depth_vs_wgsl from "./shader/wgsl/model_depth.vert.wgsl";
import model_depth_cutout_fs_wgsl from "./shader/wgsl/model_depth_cutout.frag.wgsl";
import model_position_wgsl from "./shader/wgsl/model_position.wgsl";
import model_vertex_wgsl from "./shader/wgsl/model_vertex.wgsl";
import model_depth_vertex_wgsl from "./shader/wgsl/model_depth_vertex.wgsl";
import depth_only_fs_wgsl from "./shader/wgsl/common/depth_only.frag.wgsl";
import rid_fs_wgsl from "./shader/wgsl/rid.frag.wgsl";
import util_cubemap_wgsl from "./shader/wgsl/util_cubemap.wgsl";
import util_reflection_wgsl from "./shader/wgsl/util_reflection.wgsl";


/** 共通の表 (`shader/wgsl/common`) に無い WGSL の `#include` の対応表 */
const WGSL_INCLUDES = {
    "model_position.wgsl":            model_position_wgsl,
    "model_vertex.wgsl":              model_vertex_wgsl,
    "model_depth_vertex.wgsl":        model_depth_vertex_wgsl,
    "util_cubemap.wgsl":              util_cubemap_wgsl,
    "util_reflection.wgsl":           util_reflection_wgsl,
};


// RID pass 用最小 ES 3.0 frag (rid.frag は ES 1.0 のため流用不可)
const RID_FS_ES3 = `precision highp float;
uniform vec4 u_rid;
out vec4 frag_color;
void main() { frag_color = u_rid; }
`;

// CSM シャドウキャスタ深度パス用の最小シェーダ (ES 3.0)。
// 深度のみ書き込むので color 出力なし。u_obj_to_clip = lightViewProj * obj_to_gocs を渡す。
// alphaMode MASK のマテリアル (cutout) のときだけ UV (とインスタンスカラー) をフラグメントシェーダへ渡し、α が alphaCutoff 未満のフラグメントを discard する。
function depthCutoutInputs( cutout: boolean, instanced: boolean ): string
{
    if ( !cutout ) return "";
    return `in vec2 a_texcoord;
out vec2 v_texcoord;
#ifdef HAS_TEXCOORD_1
in vec2 a_texcoord1;
out vec2 v_texcoord1;
#endif
` + ( instanced ? `in vec4 a_instance_color;
out vec4 v_instance_color;
` : "" );
}

function depthCutoutOutputs( cutout: boolean, instanced: boolean ): string
{
    if ( !cutout ) return "";
    return `    v_texcoord = a_texcoord;
#ifdef HAS_TEXCOORD_1
    v_texcoord1 = a_texcoord1;
#endif
` + ( instanced ? `    v_instance_color = a_instance_color;
` : "" );
}

function depthVertexSource( cutout: boolean ): string
{
    return `in vec4 a_position;
uniform mat4 u_obj_to_clip;
` + depthCutoutInputs( cutout, false ) + `void main() {
    gl_Position = u_obj_to_clip * a_position;
    // 近面より光源側にあるキャスタを近面に潰す (WebGL2 には depth clamp が無く、クリップされると影が消える)
    gl_Position.z = max( gl_Position.z, -gl_Position.w );
` + depthCutoutOutputs( cutout, false ) + `}
`;
}

const DEPTH_FS_ES3 = `precision highp float;
void main() {}
`;

// alphaMode MASK のキャスタの深度パス。α の合成は model.frag の base color と同じ
// (base_color.a × baseColorTexture.a × インスタンスカラーの a。頂点カラーは α に乗算しない)。
const DEPTH_CUTOUT_FS_ES3 = `precision highp float;
in vec2 v_texcoord;
#ifdef HAS_TEXCOORD_1
in vec2 v_texcoord1;
#endif
#ifdef HAS_INSTANCING
in vec4 v_instance_color;
#endif
uniform vec4  u_base_color;
uniform float u_alpha_cutoff;
#ifdef TEXTURE
uniform sampler2D u_base_image;
uniform int       u_base_uv_set;
uniform mat3      u_base_uv_xform;
#endif
void main() {
    float alpha = u_base_color.a;
#ifdef TEXTURE
#ifdef HAS_TEXCOORD_1
    vec2 uv = u_base_uv_set == 1 ? v_texcoord1 : v_texcoord;
#else
    vec2 uv = v_texcoord;
#endif
    alpha *= texture( u_base_image, ( u_base_uv_xform * vec3( uv, 1.0 ) ).xy ).a;
#endif
#ifdef HAS_INSTANCING
    alpha *= v_instance_color.a;
#endif
    if ( alpha < u_alpha_cutoff ) discard;
}
`;

// depth_only + has_skin: skinned キャスタの深度パス用。skin_matrix の合成式と
// ジョイント行列テクスチャの読み方は model.vert の HAS_SKIN と同一
// (主パスと同じ JointMatrixTexture をそのまま受ける)。
function depthSkinVertexSource( cutout: boolean ): string
{
    return `in vec4 a_position;
in vec4 a_joint;
in vec4 a_weight;
uniform mat4 u_obj_to_clip;
// sampler の既定精度は lowp なので highp を明示する (fp32 の行列が丸められる)
uniform highp sampler2D u_joint_matrices;
` + depthCutoutInputs( cutout, false ) + `mat4 mapray_joint_matrix( int i ) {
    return mat4( texelFetch( u_joint_matrices, ivec2( 0, i ), 0 ),
                 texelFetch( u_joint_matrices, ivec2( 1, i ), 0 ),
                 texelFetch( u_joint_matrices, ivec2( 2, i ), 0 ),
                 texelFetch( u_joint_matrices, ivec2( 3, i ), 0 ) );
}
void main() {
    mat4 skin_matrix = a_weight.x * mapray_joint_matrix( int( a_joint.x ) )
                     + a_weight.y * mapray_joint_matrix( int( a_joint.y ) )
                     + a_weight.z * mapray_joint_matrix( int( a_joint.z ) )
                     + a_weight.w * mapray_joint_matrix( int( a_joint.w ) );
    gl_Position = u_obj_to_clip * ( skin_matrix * a_position );
    // 近面より光源側にあるキャスタを近面に潰す (WebGL2 には depth clamp が無く、クリップされると影が消える)
    gl_Position.z = max( gl_Position.z, -gl_Position.w );
` + depthCutoutOutputs( cutout, false ) + `}
`;
}

// depth_only + has_instancing: instanced キャスタの深度パス用。位置の合成順は
// model.vert の HAS_INSTANCING と同一 (自己影の位置ずれを避けるため式の順序を揃える)。
function depthInstancedVertexSource( cutout: boolean ): string
{
    return `in vec4 a_position;
in vec4 a_instance_row0;
in vec4 a_instance_row1;
in vec4 a_instance_row2;
uniform mat4 u_obj_to_clip;
uniform mat4 u_instance_pre;
` + depthCutoutInputs( cutout, true ) + `void main() {
    vec4 obj_pos = u_instance_pre * a_position;
    obj_pos = vec4( dot( a_instance_row0, obj_pos ), dot( a_instance_row1, obj_pos ), dot( a_instance_row2, obj_pos ), 1.0 );
    gl_Position = u_obj_to_clip * obj_pos;
    // 近面より光源側にあるキャスタを近面に潰す (WebGL2 には depth clamp が無く、クリップされると影が消える)
    gl_Position.z = max( gl_Position.z, -gl_Position.w );
` + depthCutoutOutputs( cutout, true ) + `}
`;
}

// 影を受けないバリアントで `csm_shadow.glsl` の代わりに使うスタブ。
// 未設定のテクスチャユニット 0 で `u_base_image` とサンプラの型が競合しないよう、`sampler2DArrayShadow` を宣言しない。
const CSM_SHADOW_STUB = `
float csmSampleVisibility( vec3 viewPos, vec3 normal ) { return 1.0; }
float csmSampleVisibility( vec3 viewPos ) { return 1.0; }
`;

function entry( name: string, stages: number ): ModelPipeline.SamplerEntry
{
    return { name, stages };
}


namespace ModelPipeline {


/** バリアント。`ModelMaterial` の生成オプションそのもの */
export type Variant = Readonly<ModelMaterial.Option>;


/** sampler の名前と、それを読むステージ ({@link STAGE_FRAGMENT} / {@link STAGE_VERTEX} のビット和) */
export interface SamplerEntry {
    name: string;
    stages: number;
}


/** sampler をフラグメントステージが読むビット */
export const STAGE_FRAGMENT = FRAGMENT;

/** sampler を頂点ステージが読むビット */
export const STAGE_VERTEX = VERTEX;


/** テクスチャを読む 18 種の、UV の組と UV 変換の名前の頭 (`u_<頭>_uv_set` と `u_<頭>_uv_xform`) */
const UV_PREFIXES = [
    "base", "mr", "normal", "emissive", "occlusion", "specular", "specular_color", "diffuse_roughness",
    "clearcoat", "clearcoat_roughness", "clearcoat_normal", "sheen_color", "sheen_roughness",
    "iridescence", "iridescence_thickness", "anisotropy", "transmission", "thickness",
];


/**
 * 描画ごとの uniform
 *
 * 変換・巻き順の符号・ライトリンク・モーフの重み・インスタンスの事前変換・フックの LOD の入力と、
 * `PbrMaterial` の係数・UV の組・UV 変換。エンコーダは描画ごとに 0 で埋めた領域を取るので、マテリアルが続いても毎回書く。
 */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip",         UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view",         UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_gocs",         UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_instance_pre",        UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_gocs_to_obj_linear",  UniformBufferFormat.UniformType.MAT3 ),
    ...UV_PREFIXES.map( p => new UniformFormat( `u_${p}_uv_xform`, UniformBufferFormat.UniformType.MAT3 ) ),
    // RID のバリアントだけが読む
    new UniformFormat( "u_rid",                 UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_base_color",          UniformBufferFormat.UniformType.VEC4 ),
    // float の配列は std140 と WGSL で要素の間隔が違うので、重みを 4 個ずつ vec4 に詰める
    new UniformFormat( "u_morph_weights",       UniformBufferFormat.UniformType.VEC4, MAX_MORPH_TARGETS / 4 ),
    new UniformFormat( "u_emissive_factor",     UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_dielectric_f0_color", UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_attenuation_color",   UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_anisotropy",          UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_sheen_color_factor",  UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_normal_scale",        UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_clearcoat_normal_scale", UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_winding_sign",        UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_morph_width",         UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_morph_rows",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_screen_error",        UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_lod_blend",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_fade",                UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_level",               UniformBufferFormat.UniformType.INT ),
    // 描くメッシュの受光チャンネル。モデルは描画ごとに違う
    new UniformFormat( "u_punctual_light_exclude", UniformBufferFormat.UniformType.INT ),
    ...UV_PREFIXES.map( p => new UniformFormat( `u_${p}_uv_set`, UniformBufferFormat.UniformType.INT ) ),
    new UniformFormat( "u_ignore_texture_alpha", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_metallic",            UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_roughness",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_emissive_exposure_weight", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_specular_weight",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_diffuse_roughness",   UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_occlusion_strength",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_transmission",        UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_ior",                 UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_thickness",           UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_attenuation_distance", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_dispersion",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_iridescence_factor",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_iridescence_ior",     UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_iridescence_thickness_min", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_iridescence_thickness_max", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_sheen_roughness_factor", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_clearcoat_factor",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_clearcoat_roughness_factor", UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_alpha_cutoff",        UniformBufferFormat.UniformType.FLOAT ),
    // 不透明シーンのコピーがリストの間で入る (透過のリストの前にコピーする) ので、ステージの値でも描画ごとに置く
    new UniformFormat( "u_transmission_enabled", UniformBufferFormat.UniformType.BOOL ),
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
    SHARED_BLOCK_ENTRIES.sky_view,
] );


/** RID と影の深度のバリアントのバインディング。大気・ライティングを読まないので描画ごとの値だけ */
export const DRAW_ONLY_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


/** マテリアルのテクスチャのグループ番号。フックのテクスチャと uniform ブロック (`u_hook`) もここに入る */
export const MATERIAL_GROUP = 1;

/** フレームのリソース (`FrameTextures`) のグループ番号。点光源の値のブロックもここに入る */
export const FRAME_GROUP = 2;

/** 頂点ステージが `texelFetch` で読むテクスチャ (ジョイント行列・モーフの差分) のグループ番号 */
export const VERTEX_GROUP = 3;


/** 頂点ステージが `texelFetch` だけで読むテクスチャ。WGSL では `textureLoad` で読むのでサンプラを持たない */
const FETCH_ONLY = new Set( [ "u_joint_matrices", "u_morph_targets" ] );


/**
 * WGSL のレイアウトが指定名のテクスチャに対応するサンプラを宣言するかを返す。
 * WebGPU のサンプラ上限を確認する際に使う。
 *
 * @param variant - バリアント
 * @param name    - sampler の名前
 */
export function needsSampler( variant: Variant, name: string ): boolean
{
    for ( const layout of bindGroupLayouts( variant ) ) {
        const found = layout.get( name );
        if ( found !== undefined ) return layout.pairedSampler( found ) !== undefined;
    }
    return false;
}


/**
 * sampler の宣言の並びから 4 つのグループのレイアウトを作る
 *
 * グループの中は宣言の順に並び、グループは宣言の順 (マテリアル・フック → 共有 → 頂点ステージ) に並ぶ。そのため `RenderPipeline.textureUnits` の
 * 番号は宣言のインデックスと同じになる。空のグループも置く。`bind_group_layouts` のインデックスが `@group` の番号になる。
 */
function _buildLayouts( variant: Variant ): BindGroupLayout[]
{
    const material: BindGroupLayout.Entry[] = [];
    const frame:    BindGroupLayout.Entry[] = [];
    const vertex:   BindGroupLayout.Entry[] = [];

    const hook = _linkedHook( variant );
    const hook_textures = hook ? hook.texture_names : [];
    for ( const { name, stages } of samplerEntries( variant ) ) {
        // フックのテクスチャはマテリアルのテクスチャの後ろに hookBindingEntries が u_hook と一緒に置く
        if ( hook_textures.includes( name ) ) continue;
        const visibility = stageVisibility( stages );
        if ( FETCH_ONLY.has( name ) ) {
            vertex.push( { name, binding: vertex.length, kind: BindGroupLayout.Kind.TEXTURE, visibility,
                           texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D, fallback: BindGroupLayout.Fallback.BLACK } );
        }
        else if ( name in FrameTextures.NAMES ) {
            frame.push( ...FrameTextures.entriesOf( name as FrameTextures.Name, frame.length ) );
        }
        else {
            material.push( ...BindGroupLayout.texturePair( name, material.length,
                { visibility, fallback: BindGroupLayout.Fallback.WHITE } ) );
        }
    }
    if ( hook ) {
        material.push( ...hookBindingEntries( hook, hookStagesOf( variant ), material.length ) );
    }
    if ( variant.has_punctual && !variant.rid_material && !variant.depth_only ) {
        frame.push( ...FrameTextures.entriesOf( "MaprayPunctualLights", frame.length ) );
    }

    const layouts = [
        ( variant.rid_material || variant.depth_only ) ? DRAW_ONLY_BINDINGS : DRAW_BINDINGS,
        new BindGroupLayout( MATERIAL_GROUP, material ),
        new BindGroupLayout( FRAME_GROUP, frame ),
        new BindGroupLayout( VERTEX_GROUP, vertex ),
    ];
    while ( layouts.length > 1 && layouts[layouts.length - 1].entries.length === 0 ) layouts.pop();
    return layouts;
}


const _layouts = new WeakMap<Variant, BindGroupLayout[]>();


/**
 * バリアントのバインドグループレイアウト
 *
 * バリアントのオブジェクトごとに 1 度だけ作る。マテリアルは生成オプションを持ち続けるので、同じマテリアルには同じものが返る。
 *
 * @param variant - バリアント
 */
export function bindGroupLayouts( variant: Variant ): readonly BindGroupLayout[]
{
    let layouts = _layouts.get( variant );
    if ( layouts === undefined ) {
        layouts = _buildLayouts( variant );
        _layouts.set( variant, layouts );
    }
    return layouts;
}


/**
 * 頂点属性の `@location`
 *
 * インスタンスの属性 (`a_instance_*`) は `InstanceBuffer` の並びから足すので、ここには番号だけを置く。
 */
export const ATTRIBUTE_LOCATIONS: Readonly<Record<string, number>> = Object.freeze( {
    a_position:  0,
    a_normal:    1,
    a_tangent:   2,
    a_texcoord:  3,
    a_texcoord1: 4,
    a_color:     5,
    a_joint:     6,
    a_weight:    7,
    a_instance_row0:  8,
    a_instance_row1:  9,
    a_instance_row2:  10,
    a_instance_color: 11,
    a_instance_slot0: 12,
    a_instance_slot1: 13,
    a_instance_lod:   14,
} );


/**
 * バリアントの頂点シェーダが読むメッシュの属性 (インスタンスの属性を除く)
 *
 * 宣言の条件は `model.vert` と深度の最小シェーダの `#ifdef` と同じ。ただしメッシュに無い属性は除く
 * (平らな法線のバリアントの `a_normal`、TEXCOORD_0 の無いメッシュの `a_texcoord`)。GLSL は宣言したまま無効な属性 (0) を読み、
 * WGSL は宣言せずに 0 を入れる。
 *
 * @param variant - バリアント
 */
export function meshAttributesOf( variant: Variant ): string[]
{
    const depth   = variant.depth_only === true;
    const reduced = depth || variant.rid_material === true;
    // 深度のバリアントは頂点フックがあるときだけ model.vert で描く
    const model_vertex = !depth || variant.hook?.has_vertex === true;
    const cutout = depth && variant.alpha_mode === "MASK";

    const names = [ "a_position" ];
    if ( model_vertex ) {
        const normal = ( reduced ? variant.has_normal === true : variant.has_normal !== false ) && variant.flat_normal !== true;
        if ( normal ) names.push( "a_normal" );
        if ( !reduced && variant.has_tangent ) names.push( "a_tangent" );
    }
    if ( variant.has_skin ) names.push( "a_joint", "a_weight" );
    if ( ( model_vertex || cutout ) && variant.no_texcoord !== true ) {
        names.push( "a_texcoord" );
    }
    if ( model_vertex || cutout ) {
        if ( reduced ? cutout && variant.has_texcoord_1 : variant.has_texcoord_1 ) names.push( "a_texcoord1" );
    }
    if ( model_vertex && !reduced && variant.has_vertex_color ) names.push( "a_color" );
    return names;
}


/**
 * 頂点バッファのレイアウト
 *
 * glTF は属性ごとに別の bufferView に置けるので 1 属性 1 スロットにする。フォーマット・ストライド・オフセットは
 * `Mesh.resolveOption` がメッシュの実値で埋める。
 */
function _vertexBuffers( variant: Variant ): RenderPipeline.VertexBuffer[]
{
    const buffers: RenderPipeline.VertexBuffer[] = meshAttributesOf( variant ).map( name => ( {
        // JOINTS_0 は整数だが GLSL は vec4 で受ける
        attributes: [ { name, location: ATTRIBUTE_LOCATIONS[name], gl_float: name === "a_joint" } ],
    } ) );
    if ( variant.has_instancing ) {
        // ストライドは描くバッファが埋める (InstanceBuffer.resolveOption)。レイアウトを持たないバリアントはスロットを読まない
        // スロットはフックが読むもの (HAS_INSTANCE_SLOT<k>) だけを宣言する。キーはフックが読む置き場所しか持たないので、読まない
        // スロットまで宣言すると、スロット構成の違うノードが variant を共有したとき、スロットの無いバッファのストライドを越える
        const slots = _instanceBinding( variant ).slots;
        const records = InstanceBuffer.vertexAttributes( variant.instance_layout ?? NO_INSTANCE_SLOTS )
            .filter( record => !record.name.startsWith( "a_instance_slot" ) || slots[Number( record.name.slice( -1 ) )] );
        buffers.push( { instanced: true, attributes: records.map( record => ( {
            name: record.name, location: ATTRIBUTE_LOCATIONS[record.name], format: record.format, byte_offset: record.byte_offset,
        } ) ) } );
    }
    return buffers;
}


const NO_INSTANCE_SLOTS: InstanceBuffer.Layout = Object.freeze( { slot_types: [], attributes: new Map() } );


/**
 * パイプラインの生成オプションを作る
 *
 * 結果は `Material.pipelineOption` が描画先とレンダーステートごとに覚える。
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param variant      - バリアント
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        variant:      Variant ): RenderPipeline.Option
{
    const label  = variant.rid_material ? "model_rid" : variant.depth_only ? "model_depth" : "model";
    // ピックの描画先は feature ID も持つが、モデルは RID だけを書く (WebGL2 の drawBuffers の既定と同じ)
    const color_outputs = variant.rid_material ? 1 : undefined;

    return RenderPipeline.describe( {
        label,
        ...sourceOf( variant ),
        wgsl:               wgsl( variant ),
        includes:           WGSL_INCLUDES,
        vertex_buffers:     _vertexBuffers( variant ),
        bind_group_layouts: bindGroupLayouts( variant ),
        render_state,
        color_outputs,
        pass,
    } );
}


/**
 * バリアントの WGSL の本文
 *
 * 前処理の定義は GLSL と同じもの ({@link definesOf}) を使い、uniform の構造体とテクスチャの宣言は
 * {@link bindGroupLayouts} から `RenderPipeline.describe` が作る。フックを使うバリアントは頂点シェーダを `model.vert.wgsl` にする
 * (影の深度のバリアントも、頂点フックをメインカラーパスと同じ頂点シェーダで走らせる)。
 *
 * @param variant - バリアント
 */
export function wgsl( variant: Variant ): RenderPipeline.Description["wgsl"]
{
    const base = variant.depth_only ? ( variant.alpha_mode === "MASK" ? DEPTH_CUTOUT_WGSL : DEPTH_WGSL )
               : variant.rid_material === true ? RID_WGSL : MODEL_WGSL;
    if ( hookStagesOf( variant ) === 0 ) return base;
    const hook = _hookBlocks( variant, Device.ShaderLanguage.WGSL );
    return { ...base, vertex: hook.vertex + model_vs_wgsl, vertex_origin: MODEL_WGSL.vertex_origin, fragment: hook.fragment + base.fragment };
}


const MODEL_WGSL = Object.freeze( {
    vertex: model_vs_wgsl, fragment: model_fs_wgsl, vertex_origin: "model.vert.wgsl", fragment_origin: "model.frag.wgsl",
} );

const RID_WGSL = Object.freeze( {
    vertex: model_vs_wgsl, fragment: rid_fs_wgsl, vertex_origin: "model.vert.wgsl", fragment_origin: "rid.frag.wgsl",
} );

const DEPTH_WGSL = Object.freeze( {
    vertex: model_depth_vs_wgsl, fragment: depth_only_fs_wgsl,
    vertex_origin: "model_depth.vert.wgsl", fragment_origin: "common/depth_only.frag.wgsl",
} );

const DEPTH_CUTOUT_WGSL = Object.freeze( {
    vertex: model_depth_vs_wgsl, fragment: model_depth_cutout_fs_wgsl,
    vertex_origin: "model_depth.vert.wgsl", fragment_origin: "model_depth_cutout.frag.wgsl",
} );


/**
 * バリアントのマクロを作る。PMREM の寸法を使うのは色を出力するフラグメントシェーダ。
 * 第 1 UV セットを持たない場合と、影を受けないバリアントの `shadow_stub` は WGSL で使用する。GLSL では影のシェーダを選び分ける。
 *
 * @param variant - バリアント
 */
function definesOf( variant: Variant ): Pick<RenderPipeline.Description, "defines" | "fragment_defines" | "wgsl_defines">
{
    const wgsl_defines: { [name: string]: string } = {};
    if ( variant.no_texcoord ) wgsl_defines.NO_TEXCOORD_0 = "";
    if ( variant.shadow_stub ) wgsl_defines.SHADOW_STUB = "";
    return {
        defines:          _definesOf( variant ),
        fragment_defines: ( variant.rid_material || variant.depth_only ) ? undefined : _cubemapDefines(),
        wgsl_defines,
    };
}


/**
 * バリアントの GLSL
 *
 * 共通定数のプリアンブル (`MAPRAY_*`) は入れていない。`ModelMaterial` の構築子へ渡すと `Shader` が入れる。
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


/** {@link option} と {@link glsl} が共有する GLSL とマクロ */
function sourceOf( options: Variant ): ReturnType<typeof definesOf> & { glsl: RenderPipeline.GlslSource }
{
    const defines = definesOf( options );
    // ldr_output.glsl は atmosphere_ground.glsl より前に置く (規約)。
    // u_ldr_output の値は AtmosphereLighting.ldrOutputValues が作る。
    // csm_shadow.glsl は atmosphere_ground.glsl の *前* に置く (3D Tiles と同じ順序ルール。
    // 影を受ける variant は常に含め、実行時 u_shadow_enabled で ON/OFF する)。
    // punctual.glsl は model.frag が定義する mapray_punctual_brdf をプロトタイプで参照する。
    const fragment_head = ( options.depth_only || options.rid_material ) ? [] :
        [ CUBEMAP_GLSL, ldr_output_glsl, options.shadow_stub ? CSM_SHADOW_STUB : csm_shadow_glsl,
          pbr_brdf_glsl, atmosphere_ground_glsl, options.has_punctual ? punctual_glsl : "" ];
    options.hook?.checkShaderNameCollisions( defines, fragment_head, hookStagesOf( options ) );

    // CSM シャドウキャスタ深度パス用 variant。頂点フックはメインカラーパスと同じ model.vert で実行し、無ければ最小シェーダで深度のみ描画する。
    if ( options.depth_only ) {
        const cutout = options.alpha_mode === "MASK";
        const fragment = cutout ? DEPTH_CUTOUT_FS_ES3 : DEPTH_FS_ES3;
        const vertex = options.hook?.has_vertex
            ? _hookBlocks( options, Device.ShaderLanguage.GLSL ).vertex + model_vs_code
            : options.has_skin
            ? depthSkinVertexSource( cutout )
            : options.has_instancing
            ? depthInstancedVertexSource( cutout )
            : depthVertexSource( cutout );
        return { glsl: { vertex, fragment }, ...defines };
    }

    const hook = _hookBlocks( options, Device.ShaderLanguage.GLSL );
    if ( options.rid_material ) {
        return { glsl: { vertex: hook.vertex + model_vs_code, fragment: RID_FS_ES3 }, ...defines };
    }

    const fragment_includes = [ ...fragment_head, hook.fragment ];
    return { glsl: { vertex: hook.vertex + model_vs_code, fragment: model_fs_code, fragment_includes }, ...defines };
}


/**
 * 本文の前に置くフックのブロック
 *
 * fragment フックはメインカラーパスの variant だけ (unlit は materialFinal を持つときだけ)。vertex フックは RID variant にも入れる
 * (頂点変位を pick に追従させる)。フックの入力の値の式はステージごとに読む変数が違う (頂点属性と、fragment へ渡す varying)。
 */
function _hookBlocks( o: Variant, language: Device.ShaderLanguage ): { vertex: string, fragment: string }
{
    const hook   = o.hook;
    const stages = hookStagesOf( o );
    return {
        vertex:   hook && ( stages & VERTEX ) ? _hookInputValueLines( o, "a_instance_", language ) + hook.vertexShaderBlock( language ) : "",
        fragment: hook && ( stages & FRAGMENT ) ? _hookInputValueLines( o, "v_instance_", language ) + hook.fragmentShaderBlock( language ) : "",
    };
}


/** バリアントでフックを走らせるステージ (`FRAGMENT` / `VERTEX` のビット和)。fragment フックはメインカラーパスだけ、頂点フックは RID と影の深度にも入る */
export function hookStagesOf( o: Variant ): number
{
    const hook = o.hook;
    if ( !hook ) return 0;
    const fragment = !o.rid_material && !o.depth_only && usesFragmentHook( o );
    return ( fragment ? FRAGMENT : 0 ) | ( hook.has_vertex ? VERTEX : 0 );
}


/**
 * バリアントが宣言する sampler の並び。インデックスがそのままテクスチャユニット番号になる
 *
 * 順序はバリアントごとに不変: マテリアル固有 → フック → 共有 (シャドウ・グリッド・環境・大気) → ジョイント行列・モーフ。
 *
 * @param o - バリアント
 */
export function samplerEntries( o: Variant ): SamplerEntry[]
{
    const joint = o.has_skin ? [ entry( "u_joint_matrices", VERTEX ) ] : [];
    const hook = _hookSamplerEntries( o );
    if ( o.depth_only || o.rid_material ) {
        // RID と影の深度のプリアンブルはモーフを定義しない
        const cutout = ( o.depth_only && o.alpha_mode === "MASK" && o.has_texture ) ? [ entry( "u_base_image", FRAGMENT ) ] : [];
        return [ ...cutout, ...hook, ...joint ];
    }
    if ( o.morph_targets ) joint.push( entry( "u_morph_targets", VERTEX ) );
    return [ ..._materialSamplerEntries( o ), ...hook, ..._sharedSamplerEntries( o ), ...joint ];
}


/** PBR のテクスチャ。拡張マップは層のフラグの内側でだけ宣言される (model.frag の #ifdef 入れ子と同じ) */
function _materialSamplerEntries( o: Variant ): SamplerEntry[]
{
    const maps: [ boolean | undefined, string ][] = [
        [ o.has_texture,                                         "u_base_image" ],
        [ o.has_metallic_roughness_map,                          "u_metallic_roughness_texture" ],
        [ o.has_normal_map,                                      "u_normal_texture" ],
        [ o.has_emissive_map,                                    "u_emissive_texture" ],
        [ o.has_occlusion_map && !o.occlusion_from_mr_map,       "u_occlusion_texture" ],
        [ o.has_specular_map,                                    "u_specular_texture" ],
        [ o.has_specular_color_map && !o.specular_color_from_specular_map, "u_specular_color_texture" ],
        [ o.has_diffuse_roughness && o.has_diffuse_roughness_map && !o.diffuse_roughness_from_mr_map, "u_diffuse_roughness_texture" ],
        [ o.has_clearcoat && o.has_clearcoat_map,                "u_clearcoat_texture" ],
        [ o.has_clearcoat && o.has_clearcoat_roughness_map && !o.clearcoat_roughness_from_clearcoat_map, "u_clearcoat_roughness_texture" ],
        [ o.has_clearcoat && o.has_clearcoat_normal_map,         "u_clearcoat_normal_texture" ],
        [ o.has_sheen && o.has_sheen_color_map,                  "u_sheen_color_texture" ],
        [ o.has_sheen && o.has_sheen_roughness_map && !o.sheen_roughness_from_color_map, "u_sheen_roughness_texture" ],
        [ o.has_iridescence && o.has_iridescence_map,            "u_iridescence_texture" ],
        [ o.has_iridescence && o.has_iridescence_thickness_map && !o.iridescence_thickness_from_iridescence_map, "u_iridescence_thickness_texture" ],
        [ o.has_anisotropy && o.has_anisotropy_map,              "u_anisotropy_texture" ],
        [ o.has_transmission && o.has_transmission_map,          "u_transmission_texture" ],
        [ o.has_volume && o.has_volume_map,                      "u_thickness_texture" ],
    ];
    return maps.filter( ( [ on ] ) => on ).map( ( [ , name ] ) => entry( name, FRAGMENT ) );
}


/** フックのユーザーテクスチャ。fragment フックはメインカラーパスの variant だけ、vertex フックは RID にも入る */
function _hookSamplerEntries( o: Variant ): SamplerEntry[]
{
    const stages = hookStagesOf( o );
    return ( o.hook && stages !== 0 ) ? o.hook.texture_names.map( name => entry( name, stages ) ) : [];
}


/** 共有テクスチャ。LUT は atmosphere_ground.glsl が、環境マップは model.frag が常に宣言する */
function _sharedSamplerEntries( o: Variant ): SamplerEntry[]
{
    const list: SamplerEntry[] = [];
    if ( !o.shadow_stub ) {
        list.push( entry( "u_shadowMapArray", FRAGMENT ) );
    }
    if ( o.has_punctual ) {
        list.push( entry( "u_punctual_cells",  FRAGMENT ),
                   entry( "u_punctual_list",   FRAGMENT ) );
    }
    if ( o.has_transmission ) {
        list.push( entry( "u_scene_snapshot", FRAGMENT ) );
    }
    list.push( entry( "u_env_cubemap",            FRAGMENT ),
               entry( "u_transmittance_lut",      FRAGMENT ),
               entry( "u_multi_scattering_lut",   FRAGMENT ),
               entry( "u_aerial_perspective_lut", FRAGMENT ) );
    const mode = AtmosphereLighting.resolveEffectiveMode(
        o.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT, o.has_normal !== false || o.flat_normal === true );
    if ( mode === AtmosphereLightingMode.PHYSICAL ) {
        list.push( entry( "u_sky_view_lut", FRAGMENT ) );
        if ( !o.no_moon_sky_view ) {
            list.push( entry( "u_moon_sky_view_lut", FRAGMENT ) );
        }
    }
    return list;
}


/** fragment フックを連結する variant か (unlit には material の差し込み点が無いので materialFinal を持つときだけ。sampler 予算のために外すこともある) */
export function usesFragmentHook( options: Variant ): boolean
{
    const hook = options.hook;
    return !!hook && hook.has_fragment && ( !options.is_unlit || hook.has_final ) && !options.hook_vertex_only;
}


/**
 * PMREM の cubemap のサンプリングの関数 (util_cubemap / util_reflection)
 *
 * util_cubemap.glsl / util_reflection.glsl は precision 宣言を持たない関数群なので、
 * GLSL ES 3.0 でコンパイルが通るよう先頭で precision を明示する。
 * (atmosphere_ground.glsl は後段で `precision mediump float;` を再宣言するが、
 *  GLSL 仕様上、後の宣言は前と一致または上書きで衝突しない)
 */
const CUBEMAP_GLSL = "precision highp float;\n" + util_cubemap + "\n" + util_reflection + "\n\n";


/**
 * PMREM の atlas の寸法と粗さの折れ点のマクロ
 *
 * PMREMGenerator のターゲットサイズに依存するので、バリアントを組むときに解決する。
 * 値は GLSL の式のまま WGSL の定義にも使う (`vec2( x, y )` は WGSL でも型を推論して通る)。
 */
function _cubemapDefines(): { [name: string]: string }
{
    const { lod_max, width: target_width, height: target_height, irradiance } = PMREMGenerator.ATLAS;

    const defines: { [name: string]: string } = {
        CUBEUV_TEXEL_WIDTH:  ( 1.0 / target_width ).toFixed( 10 ),
        CUBEUV_TEXEL_HEIGHT: ( 1.0 / target_height ).toFixed( 10 ),
        CUBEUV_MAX_MIP:      lod_max.toFixed( 1 ),
        // 拡散の環境光の表 (余白を除いた範囲の左下と大きさ [ピクセル])
        ENV_IRRADIANCE_ORIGIN: `vec2( ${( irradiance.x + 1 ).toFixed( 1 )}, ${( irradiance.y + 1 ).toFixed( 1 )} )`,
        ENV_IRRADIANCE_SIZE:   `vec2( ${( irradiance.width - 2 ).toFixed( 1 )}, ${( irradiance.height - 2 ).toFixed( 1 )} )`,
    };
    // 粗さ → レベル番号の折れ点 (model.frag の model_roughness_to_mip が参照する名前)
    [ "0", "1", "4", "5", "6" ].forEach( ( suffix, i ) => {
        const [ r, mip ] = PMREM_ROUGHNESS_MIP_KNOTS[i];
        defines[`MODEL_CUBE_R${suffix}`] = r.toFixed( 3 );
        defines[`MODEL_CUBE_M${suffix}`] = mip.toFixed( 1 );
    } );
    return defines;
}


/** variant に連結するフック (無ければ undefined)。RID と影の深度は頂点フックだけ */
function _linkedHook( o: Variant ): MaterialHook | undefined
{
    return hookStagesOf( o ) !== 0 ? o.hook : undefined;
}


/**
 * 連結するフックの LOD の入力とインスタンス属性のマクロ
 *
 * - MAPRAY_HOOK_READS_LOD: フックが LOD の入力を読む (model.vert / model.frag が属性か uniform を宣言する)
 * - HAS_INSTANCE_SLOT<k>: インスタンス属性のスロット k を頂点属性 a_instance_slot<k> として読む
 *
 * スロットはインスタンシング variant で、ノードがフックと同じ名前・成分数の属性を持つときだけ使う。
 */
function _hookInputDefines( o: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    const hook = _linkedHook( o );
    if ( !hook ) return defines;
    if ( hook.reads_lod ) {
        defines.MAPRAY_HOOK_READS_LOD = "";
    }
    const binding = _instanceBinding( o );
    for ( let k = 0; k < binding.slots.length; ++k ) {
        if ( binding.slots[k] ) defines["HAS_INSTANCE_SLOT" + k] = "";
    }
    return defines;
}


/**
 * フックの入力の値の式を定義する行
 *
 * - MAPRAY_INSTANCE_ATTR_<name>: フックが宣言した属性 (スロットの変数 prefix + "slot<k>" の swizzle)
 * - MAPRAY_HOOK_LOD_<field>: LOD の入力。インスタンス描画は prefix + "lod" (InstanceBuffer の encodeLevelFade)、それ以外は uniform
 *
 * 定義しない値は MaterialHook の入力構造体のブロックが 0 にする。
 */
function _hookInputValueLines( o: Variant, prefix: string, language: Device.ShaderLanguage ): string
{
    let lines = "";
    for ( const [ name, slot, swizzle ] of _instanceBinding( o ).attributes ) {
        lines += "#define MAPRAY_INSTANCE_ATTR_" + name + " " + prefix + "slot" + slot + "." + swizzle + "\n";
    }
    if ( _linkedHook( o )?.reads_lod ) {
        const wgsl = language === Device.ShaderLanguage.WGSL;
        const [ int, float, uniform ] = wgsl ? [ "i32", "f32", "u_draw.u_" ] : [ "int", "float", "u_" ];
        const lod = prefix + "lod";
        // z は 4 · level + 2 + fade で、z ≥ 1 なので level = int( z ) / 4
        const values = o.has_instancing
            ? [ lod + ".x", lod + ".y", `${int}( ${lod}.z ) / 4`, `${lod}.z - ${float}( 4 * ( ${int}( ${lod}.z ) / 4 ) + 2 )` ]
            : [ uniform + "screen_error", uniform + "lod_blend", uniform + "level", uniform + "fade" ];
        [ "screen_error", "lod_blend", "level", "fade" ].forEach( ( field, i ) => {
            lines += "#define MAPRAY_HOOK_LOD_" + field + " " + values[i] + "\n";
        } );
    }
    return lines;
}


/** フックが読むインスタンス属性の、ノードのスロットでの置き場所 ([名前, スロット, swizzle] と使うスロット) */
function _instanceBinding( o: Variant ): { attributes: [ string, number, string ][]; slots: boolean[] }
{
    const attributes: [ string, number, string ][] = [];
    const slots: boolean[] = [];
    const hook = _linkedHook( o );
    const layout = o.has_instancing ? o.instance_layout : undefined;
    if ( hook && layout ) {
        for ( const [ name, size ] of hook.instance_attributes ) {
            const entry = layout.attributes.get( name );
            if ( entry === undefined || entry.size !== size ) continue;
            attributes.push( [ name, entry.slot, "xyzw".substr( entry.component, size ) ] );
            slots[entry.slot] = true;
        }
    }
    return { attributes, slots };
}


/** variant キーのインスタンス属性の部分 (シェーダーに入る置き場所だけ。無ければ空文字) */
export function instanceBindingKey( o: Variant ): string
{
    const binding = _instanceBinding( o );
    if ( binding.attributes.length === 0 ) return "";
    // 読むスロットの型で頂点フォーマットが変わる。unorm8 のスロットだけを印にし、float32 だけのキーは変えない
    const unorm8 = ( o.instance_layout?.slot_types ?? [] ).map( ( type, k ) => ( binding.slots[k] && type === "unorm8" ) ? `U${k}` : "" ).join( "" );
    return "A" + binding.attributes.map( a => a.join( "" ) ).join( "," ) + unorm8;
}


/** {@link definesOf} の両ステージのマクロ */
function _definesOf( options: Variant ): { [name: string]: string }
{
    if ( options.rid_material || options.depth_only ) {
        // 頂点フック・インスタンシング・スキンだけは RID とシャドウ深度にも入れる (形状をピックとシャドウに追従させる)。
        // RID と深度はフックの法線の有無をメインカラーパスに揃え、スキンも入れる
        const defines: { [name: string]: string } = {};
        if ( options.depth_only ) defines.MAPRAY_SHADOW_CASTER = "";
        if ( options.hook?.has_vertex ) {
            defines.HAS_MATERIAL_HOOK_VERTEX = "";
        }
        if ( options.has_instancing ) {
            defines.HAS_INSTANCING = "";
        }
        if ( options.has_skin ) defines.HAS_SKIN = "";
        if ( options.has_normal ) defines.HAS_NORMAL = "";
        if ( options.flat_normal ) defines.FLAT_NORMAL = "";
        if ( options.depth_only && options.alpha_mode === "MASK" ) {
            defines.ALPHA_CUTOFF = "";
            if ( options.has_texture ) defines.TEXTURE = "";
            if ( options.has_texcoord_1 ) defines.HAS_TEXCOORD_1 = "";
        }
        return Object.assign( defines, _hookInputDefines( options ) );
    }

    const defines: { [name: string]: string } = {};

    if ( options.has_instancing ) {
        defines.HAS_INSTANCING = "";
    }

    if ( options.hook ) {
        if ( usesFragmentHook( options ) ) {
            defines.HAS_MATERIAL_HOOK = "";
        }
        if ( options.hook.has_vertex ) {
            defines.HAS_MATERIAL_HOOK_VERTEX = "";
        }
    }
    Object.assign( defines, _hookInputDefines( options ) );

    if ( options.is_unlit ) {
        defines.UNLIT = "";
    }
    if ( options.has_texture ) {
        defines.TEXTURE = "";
    }
    if ( options.has_normal !== false || options.flat_normal ) {
        // デフォルト true (PBR は法線前提)
        defines.HAS_NORMAL = "";
    }
    if ( options.flat_normal ) {
        defines.FLAT_NORMAL = "";
    }
    if ( options.has_tangent ) {
        defines.HAS_TANGENT = "";
    }
    if ( options.has_normal_map ) {
        defines.HAS_NORMAL_MAP = "";
    }
    if ( options.has_metallic_roughness_map ) {
        defines.HAS_METALLIC_ROUGHNESS_MAP = "";
    }
    if ( options.has_emissive_map ) {
        defines.HAS_EMISSIVE_MAP = "";
    }
    if ( options.has_occlusion_map ) {
        defines.HAS_OCCLUSION_MAP = "";
    }
    if ( options.has_vertex_color ) {
        defines.VERTEX_COLOR = "";
    }
    if ( options.has_texcoord_1 ) {
        defines.HAS_TEXCOORD_1 = "";
    }
    if ( options.has_specular_map ) {
        defines.HAS_SPECULAR_MAP = "";
    }
    if ( options.has_specular_color_map ) {
        defines.HAS_SPECULAR_COLOR_MAP = "";
    }
    if ( options.has_diffuse_roughness ) {
        defines.HAS_DIFFUSE_ROUGHNESS = "";
    }
    if ( options.has_diffuse_roughness_map ) {
        defines.HAS_DIFFUSE_ROUGHNESS_MAP = "";
    }
    if ( options.diffuse_roughness_from_mr_map ) {
        defines.DIFFUSE_ROUGHNESS_FROM_MR_MAP = "";
    }
    if ( options.occlusion_from_mr_map ) {
        defines.OCCLUSION_FROM_MR_MAP = "";
    }
    if ( options.specular_color_from_specular_map ) {
        defines.SPECULAR_COLOR_FROM_SPECULAR_MAP = "";
    }
    if ( options.clearcoat_roughness_from_clearcoat_map ) {
        defines.CLEARCOAT_ROUGHNESS_FROM_CLEARCOAT_MAP = "";
    }
    if ( options.sheen_roughness_from_color_map ) {
        defines.SHEEN_ROUGHNESS_FROM_COLOR_MAP = "";
    }
    if ( options.iridescence_thickness_from_iridescence_map ) {
        defines.IRIDESCENCE_THICKNESS_FROM_IRIDESCENCE_MAP = "";
    }
    if ( options.has_clearcoat ) {
        defines.HAS_CLEARCOAT = "";
    }
    if ( options.has_clearcoat_map ) {
        defines.HAS_CLEARCOAT_MAP = "";
    }
    if ( options.has_clearcoat_roughness_map ) {
        defines.HAS_CLEARCOAT_ROUGHNESS_MAP = "";
    }
    if ( options.has_clearcoat_normal_map ) {
        defines.HAS_CLEARCOAT_NORMAL_MAP = "";
    }
    if ( options.has_sheen ) {
        defines.HAS_SHEEN = "";
    }
    if ( options.has_sheen_color_map ) {
        defines.HAS_SHEEN_COLOR_MAP = "";
    }
    if ( options.has_sheen_roughness_map ) {
        defines.HAS_SHEEN_ROUGHNESS_MAP = "";
    }
    if ( options.has_iridescence ) {
        defines.HAS_IRIDESCENCE = "";
    }
    if ( options.has_iridescence_map ) {
        defines.HAS_IRIDESCENCE_MAP = "";
    }
    if ( options.has_iridescence_thickness_map ) {
        defines.HAS_IRIDESCENCE_THICKNESS_MAP = "";
    }
    if ( options.has_anisotropy ) {
        defines.HAS_ANISOTROPY = "";
    }
    if ( options.has_anisotropy_map ) {
        defines.HAS_ANISOTROPY_MAP = "";
    }
    if ( options.has_transmission ) {
        defines.HAS_TRANSMISSION = "";
    }
    if ( options.has_transmission_map ) {
        defines.HAS_TRANSMISSION_MAP = "";
    }
    if ( options.has_volume ) {
        defines.HAS_VOLUME = "";
    }
    if ( options.has_volume_map ) {
        defines.HAS_VOLUME_MAP = "";
    }
    if ( options.has_dispersion ) {
        defines.HAS_DISPERSION = "";
    }
    if ( options.has_punctual ) {
        Object.assign( defines, punctualShaderDefines() );
    }
    if ( options.has_skin ) {
        defines.HAS_SKIN = "";
    }
    if ( !options.no_moon_sky_view ) {
        defines.HAS_MOON_SKY_VIEW = "";
    }
    if ( options.morph_targets ) {
        defines.HAS_MORPH = "";
        defines.MORPH_TARGETS = String( options.morph_targets );
        defines.MORPH_STRIDE  = String( 1 + ( options.morph_normals ? 1 : 0 ) + ( options.morph_tangents ? 1 : 0 ) );
        if ( options.morph_normals ) defines.MORPH_NORMAL = "";
        if ( options.morph_tangents ) {
            defines.MORPH_TANGENT = "";
            defines.MORPH_TANGENT_SLOT = String( options.morph_normals ? 2 : 1 );
        }
    }
    if ( options.double_sided ) {
        defines.DOUBLE_SIDED = "";
    }
    if ( options.alpha_mode === "MASK" ) {
        defines.ALPHA_CUTOFF = "";
    }

    // ATMOSPHERE_PHYSICAL / SIMPLE / OFF
    const mode = options.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT;
    return Object.assign( defines, AtmosphereLighting.atmosphereDefines( mode, options.has_normal !== false || options.flat_normal === true ) );
}

} // namespace ModelPipeline


export default ModelPipeline;
