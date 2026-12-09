// GLSL ES 3.0。`#version` は RenderPipeline.composeGlsl が先頭に付与。

in vec4 a_position;
in vec3 a_normal;
in vec2 a_texcoord;
in vec4 a_vertex_color;

uniform mat4 u_obj_to_clip;
uniform mat4 u_obj_to_gocs;
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
// u_obj_to_gocs の逆の線形部 (描画ごとに CPU が求める)
uniform mat3 u_gocs_to_obj_linear;
#endif
#if defined(HAS_MATERIAL_HOOK_VERTEX_MESH) || defined(HAS_MATERIAL_HOOK_VERTEX_NODE)
// 正規化した頂点から、タイルの箱の空間 (原点は箱の中心、軸は箱の 3 軸、m) への行列と、その逆の線形部
uniform mat4 u_obj_to_tile;
uniform mat3 u_tile_to_obj_linear;
#endif
#if defined(HAS_PUNCTUAL) || defined(HAS_MATERIAL_HOOK) || defined(MAPRAY_CSM_SHADOW_ENABLED)
uniform highp mat4 u_obj_to_view;
#endif


// PBR マップも UV を引くので、base color テクスチャが無いタイル (法線マップだけ等) でも varying が要る。
// *_UV1 のテクスチャは TEXCOORD_1 を引く。tiles3d_basic.frag と同じ条件に保つこと。
// MaterialHook の fragment フックは MaterialInputs.texcoord に常に使う。
#if defined(TEXTURE) || defined(METALLIC_ROUGHNESS_MAP) || defined(NORMAL_MAP) || defined(OCCLUSION_MAP) || defined(EMISSIVE_MAP) || defined(HAS_MATERIAL_HOOK)
#define TILES3D_TEXCOORD
#endif
#if defined(BASE_COLOR_UV1) || defined(METALLIC_ROUGHNESS_UV1) || defined(NORMAL_UV1) || defined(OCCLUSION_UV1) || defined(EMISSIVE_UV1)
#define TILES3D_TEXCOORD1
#endif

#ifdef TILES3D_TEXCOORD
out vec2 v_texcoord;
#endif

#ifdef TILES3D_TEXCOORD1
in vec2 a_texcoord1;
out vec2 v_texcoord1;
#endif

#ifdef HAS_NORMAL
out vec3 v_gocs_normal;     // GOCS 空間の法線 (worker 側で事前変換済)。OFF mode でも簡易 Lambert に使う
#endif

#ifdef VERTEX_COLOR
out vec4 v_vertex_color;
#endif

// 頂点フックが fragment フックへ渡す値 (MaterialHook.vertexShaderBlock が define する)
#ifdef MAPRAY_HOOK_CUSTOM0
out vec4 v_hook_custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
out vec4 v_hook_custom1;
#endif

#if defined(FEATURE_STYLE) || defined(RID_FEATURE_ID)
// feature id は整数バッファでも float 属性として読む (worker の packVertexAttribute が float にリパックする)。
// uint 属性は ANGLE Metal (macOS Chrome) で glDrawElements の描画が壊れるため。
#ifndef TILES3D_NO_FEATURE_ID
in float a_feature_id;
#endif
flat out float v_feature_id;
#endif

out vec3 v_gocs_position;   // Aerial Perspective LUT と、法線の無いメッシュで天頂を法線の代わりにする計算用

#if defined(HAS_PUNCTUAL) || defined(HAS_MATERIAL_HOOK) || defined(MAPRAY_CSM_SHADOW_ENABLED)
// ライトグリッド・CSM 影は view 空間で計算する (GOCS の fp32 精度破綻の回避)。
// MaterialInputs.position も同じ view 空間の値を使う。
out vec3 v_view_position;
#endif

#ifdef NORMAL_MAP
// 法線マップの接空間を画面微分で作るための位置。v_gocs_position は地心からの値で float の刻みが 0.5 m 前後あり、
// 隣の画素との差が丸め誤差に埋もれる。平行移動を除いた GOCS 向きのオフセットは値が小さく、微分は同じになる。
out vec3 v_gocs_offset;
#endif

void
main()
{
#ifdef HAS_MATERIAL_HOOK_VERTEX
    // 頂点フック (WPO 相当)。RID (ピック) variant も同じ差し込み点で描くため、変位が pick に追従する。
    // メッシュとノードの差し込み点はどちらもタイルの箱の空間 (m)、materialVertexWorld は GOCS (m)、法線は全ての差し込み点で GOCS
    VertexInputs mapray_hook_vertex;
#if defined(HAS_MATERIAL_HOOK_VERTEX_MESH) || defined(HAS_MATERIAL_HOOK_VERTEX_NODE)
    vec3 mapray_hook_tile = ( u_obj_to_tile * a_position ).xyz;
    mapray_hook_vertex.position = mapray_hook_tile;
#else
    mapray_hook_vertex.position = a_position.xyz;
#endif
    mapray_hook_vertex.normal   = a_normal;
    mapray_hook_vertex.texcoord = a_texcoord;
    MAPRAY_HOOK_FILL_VERTEX_INPUTS( mapray_hook_vertex );
#ifdef HAS_MATERIAL_HOOK_VERTEX_MESH
    materialVertexMesh( mapray_hook_vertex );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_NODE
    materialVertex( mapray_hook_vertex );
#endif
    vec4 mapray_hook_position = a_position;
#if defined(HAS_MATERIAL_HOOK_VERTEX_MESH) || defined(HAS_MATERIAL_HOOK_VERTEX_NODE)
    // materialVertexWorld と同じく、書き換えの差だけを正規化した空間へ戻す
    mapray_hook_position.xyz += u_tile_to_obj_linear * ( mapray_hook_vertex.position - mapray_hook_tile );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
    vec3 mapray_hook_gocs = ( u_obj_to_gocs * mapray_hook_position ).xyz;
    mapray_hook_vertex.position = mapray_hook_gocs;
    materialVertexWorld( mapray_hook_vertex );
    // 書き換えの差だけをタイル空間へ戻す (GOCS の絶対座標から戻すと、変位が無くても float32 の丸めが形に乗りうる)
    mapray_hook_position.xyz += u_gocs_to_obj_linear * ( mapray_hook_vertex.position - mapray_hook_gocs );
#endif
#define TILES3D_HOOK_POSITION mapray_hook_position
#define TILES3D_HOOK_NORMAL   mapray_hook_vertex.normal
#define TILES3D_HOOK_TEXCOORD mapray_hook_vertex.texcoord
#else
#define TILES3D_HOOK_POSITION a_position
#define TILES3D_HOOK_NORMAL   a_normal
#define TILES3D_HOOK_TEXCOORD a_texcoord
#endif

    gl_Position = u_obj_to_clip * TILES3D_HOOK_POSITION;

#ifdef TILES3D_TEXCOORD
    v_texcoord = TILES3D_HOOK_TEXCOORD;
#endif

#ifdef TILES3D_TEXCOORD1
    v_texcoord1 = a_texcoord1;
#endif

#ifdef HAS_NORMAL
    // worker (packages/mapray/src/worker/3dtiles/MeshLoader.ts) で
    // a_normal は world_matrix によって GOCS 空間に事前回転済み。
    v_gocs_normal = normalize( TILES3D_HOOK_NORMAL );
#endif

#ifdef VERTEX_COLOR
    v_vertex_color = a_vertex_color;
#endif

#ifdef MAPRAY_HOOK_CUSTOM0
    v_hook_custom0 = mapray_hook_vertex.custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    v_hook_custom1 = mapray_hook_vertex.custom1;
#endif

#if defined(FEATURE_STYLE) || defined(RID_FEATURE_ID)
#ifdef TILES3D_NO_FEATURE_ID
    // feature を持たないタイルは feature 0 だけのスタイルテクスチャで描く
    v_feature_id = 0.0;
#else
    v_feature_id = a_feature_id;
#endif
#endif

    v_gocs_position = ( u_obj_to_gocs * TILES3D_HOOK_POSITION ).xyz;

#if defined(HAS_PUNCTUAL) || defined(HAS_MATERIAL_HOOK) || defined(MAPRAY_CSM_SHADOW_ENABLED)
    v_view_position = ( u_obj_to_view * TILES3D_HOOK_POSITION ).xyz;
#endif

#ifdef NORMAL_MAP
    v_gocs_offset = mat3( u_obj_to_gocs ) * TILES3D_HOOK_POSITION.xyz;
#endif
}
