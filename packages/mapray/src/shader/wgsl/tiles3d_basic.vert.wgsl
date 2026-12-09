// 3D Tiles (頂点シェーダ)。tiles3d_basic.vert の WGSL 実装。フック付きの RID バリアントもこの頂点シェーダで描く。
// フックの構造体・差し込み点の #define・ユーザー関数は MaterialHook.vertexShaderBlock が前置する。
// WebGPU は宣言した属性が配置に全部要るので、バリアントが読みメッシュが持つ属性だけを宣言し、
// 持たない分は GL が補う値と同じ 0 (feature ID は feature 0) を入れる

#include "common/clip_space.wgsl"

// PBR マップも UV を参照するので、base color テクスチャが無いタイルでも varying が要る。tiles3d_basic.frag.wgsl と同じ条件に保つ
#if defined(TEXTURE) || defined(METALLIC_ROUGHNESS_MAP) || defined(NORMAL_MAP) || defined(OCCLUSION_MAP) || defined(EMISSIVE_MAP) || defined(HAS_MATERIAL_HOOK)
#define TILES3D_TEXCOORD
#endif
#if defined(BASE_COLOR_UV1) || defined(METALLIC_ROUGHNESS_UV1) || defined(NORMAL_UV1) || defined(OCCLUSION_UV1) || defined(EMISSIVE_UV1)
#define TILES3D_TEXCOORD1
#endif

struct Tiles3DVertex {
    @builtin(position) position      : vec4<f32>,
    @location(0)       gocs_position : vec3<f32>,   // 空気遠近 LUT と、法線の無いメッシュで天頂を法線の代わりにする計算用
    @location(1)       view_position : vec3<f32>,   // ライトグリッドと CSM 影のサンプル位置 (GOCS の fp32 精度破綻の回避)
#ifdef TILES3D_TEXCOORD
    @location(2)       texcoord      : vec2<f32>,
#endif
#ifdef TILES3D_TEXCOORD1
    @location(3)       texcoord1     : vec2<f32>,
#endif
#ifdef HAS_NORMAL
    @location(4)       gocs_normal   : vec3<f32>,   // worker が GOCS へ回した法線
#endif
#ifdef VERTEX_COLOR
    @location(5)       vertex_color  : vec4<f32>,
#endif
#if defined(FEATURE_STYLE) || defined(RID_FEATURE_ID)
    // feature は三角形の頂点ごとに違い得る。flat の値は GL が最後・WebGPU が最初の頂点なので、レイのピックは Device.provoking_vertex で頂点を選ぶ。
    // 番号は tiles3d_rid.frag.wgsl と同じ
    @location(6) @interpolate(flat) feature_id : f32,
#endif
#ifdef NORMAL_MAP
    // 接空間を画面微分で作るための位置。gocs_position は地心からの値で float の刻みが 0.5 m 前後あり、
    // 隣のピクセルとの差が丸め誤差に埋もれる。平行移動を除いた GOCS 向きのオフセットは値が小さく、微分は同じになる
    @location(7)       gocs_offset   : vec3<f32>,
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    @location(8)       hook_custom0  : vec4<f32>,
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    @location(9)       hook_custom1  : vec4<f32>,
#endif
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
#if ( defined(HAS_NORMAL) || defined(HAS_MATERIAL_HOOK_VERTEX) ) && !defined(TILES3D_NO_NORMAL)
         @location(1) a_normal : vec3<f32>,
#endif
#if ( defined(TILES3D_TEXCOORD) || defined(HAS_MATERIAL_HOOK_VERTEX) ) && !defined(TILES3D_NO_TEXCOORD)
         @location(2) a_texcoord : vec2<f32>,
#endif
#if defined(TILES3D_TEXCOORD1) && !defined(TILES3D_NO_TEXCOORD1)
         @location(3) a_texcoord1 : vec2<f32>,
#endif
#if defined(VERTEX_COLOR) && !defined(TILES3D_NO_VERTEX_COLOR)
         @location(4) a_vertex_color : vec4<f32>,
#endif
#if ( defined(FEATURE_STYLE) || defined(RID_FEATURE_ID) ) && !defined(TILES3D_NO_FEATURE_ID)
         @location(5) a_feature_id : f32,
#endif
       ) -> Tiles3DVertex
{
    var out : Tiles3DVertex;

#ifdef TILES3D_NO_NORMAL
    let base_normal = vec3<f32>( 0.0 );
#elif defined(HAS_NORMAL) || defined(HAS_MATERIAL_HOOK_VERTEX)
    let base_normal = a_normal;
#endif
#ifdef TILES3D_NO_TEXCOORD
    let base_texcoord = vec2<f32>( 0.0 );
#elif defined(TILES3D_TEXCOORD) || defined(HAS_MATERIAL_HOOK_VERTEX)
    let base_texcoord = a_texcoord;
#endif

#ifdef HAS_MATERIAL_HOOK_VERTEX
    // 頂点フック (WPO 相当)。RID (ピック) variant も同じ差し込み点で描くため、変位が pick に追従する。
    // メッシュとノードの差し込み点はどちらもタイルの箱の空間 (m)、materialVertexWorld は GOCS (m)、法線は全ての差し込み点で GOCS
    var mapray_hook_vertex : VertexInputs;
#if defined(HAS_MATERIAL_HOOK_VERTEX_MESH) || defined(HAS_MATERIAL_HOOK_VERTEX_NODE)
    let mapray_hook_tile = ( u_draw.u_obj_to_tile * a_position ).xyz;
    mapray_hook_vertex.position = mapray_hook_tile;
#else
    mapray_hook_vertex.position = a_position.xyz;
#endif
    mapray_hook_vertex.normal   = base_normal;
    mapray_hook_vertex.texcoord = base_texcoord;
    MAPRAY_HOOK_FILL_VERTEX_INPUTS( mapray_hook_vertex );
#ifdef HAS_MATERIAL_HOOK_VERTEX_MESH
    materialVertexMesh( &mapray_hook_vertex );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_NODE
    materialVertex( &mapray_hook_vertex );
#endif
    var position = a_position;
#if defined(HAS_MATERIAL_HOOK_VERTEX_MESH) || defined(HAS_MATERIAL_HOOK_VERTEX_NODE)
    // materialVertexWorld と同じく、書き換えの差だけを正規化した空間へ戻す
    position = vec4<f32>( position.xyz + u_draw.u_tile_to_obj_linear * ( mapray_hook_vertex.position - mapray_hook_tile ), position.w );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
    let mapray_hook_gocs = ( u_draw.u_obj_to_gocs * position ).xyz;
    mapray_hook_vertex.position = mapray_hook_gocs;
    materialVertexWorld( &mapray_hook_vertex );
    // 書き換えの差だけをタイル空間へ戻す (GOCS の絶対座標から戻すと、変位が無くても float32 の丸めが形に乗りうる)
    position = vec4<f32>( position.xyz + u_draw.u_gocs_to_obj_linear * ( mapray_hook_vertex.position - mapray_hook_gocs ), position.w );
#endif
    let normal   = mapray_hook_vertex.normal;
    let texcoord = mapray_hook_vertex.texcoord;
#else
    let position = a_position;
#if defined(HAS_NORMAL)
    let normal   = base_normal;
#endif
#ifdef TILES3D_TEXCOORD
    let texcoord = base_texcoord;
#endif
#endif

    out.position      = mapray_clip_space( u_draw.u_obj_to_clip * position );
    out.gocs_position = ( u_draw.u_obj_to_gocs * position ).xyz;
    out.view_position = ( u_draw.u_obj_to_view * position ).xyz;

#ifdef TILES3D_TEXCOORD
    out.texcoord = texcoord;
#endif

#ifdef TILES3D_TEXCOORD1
#ifndef TILES3D_NO_TEXCOORD1
    out.texcoord1 = a_texcoord1;
#else
    out.texcoord1 = vec2<f32>( 0.0 );
#endif
#endif

#ifdef HAS_NORMAL
#if !defined(TILES3D_NO_NORMAL) || defined(HAS_MATERIAL_HOOK_VERTEX)
    out.gocs_normal = normalize( normal );
#else
    out.gocs_normal = vec3<f32>( 0.0 );
#endif
#endif

#ifdef VERTEX_COLOR
#ifndef TILES3D_NO_VERTEX_COLOR
    out.vertex_color = a_vertex_color;
#else
    out.vertex_color = vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
#endif
#endif

#if defined(FEATURE_STYLE) || defined(RID_FEATURE_ID)
#ifndef TILES3D_NO_FEATURE_ID
    out.feature_id = a_feature_id;
#else
    out.feature_id = 0.0;
#endif
#endif

#ifdef NORMAL_MAP
    out.gocs_offset = mat3x3<f32>( u_draw.u_obj_to_gocs[0].xyz, u_draw.u_obj_to_gocs[1].xyz, u_draw.u_obj_to_gocs[2].xyz ) * position.xyz;
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    out.hook_custom0 = mapray_hook_vertex.custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    out.hook_custom1 = mapray_hook_vertex.custom1;
#endif
    return out;
}
