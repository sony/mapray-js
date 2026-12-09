// PBR モデル用 vertex shader (model.vert の WGSL 実装)。式と #ifdef の並びは model.vert と 1 対 1 で対応付ける。
//
// uniform 構造体 (`u_draw`) とジョイント行列・モーフのテクスチャの宣言は ModelPipeline がプリアンブルに置く。
// 前処理の定義は model.vert の preamble マクロと同じ名前 (ModelPipeline が GLSL のプリアンブルから取る)。
// フックの構造体・差し込み点の #define・ユーザー関数は MaterialHook.vertexShaderBlock が前置する。
// 頂点属性の @location は ModelPipeline.ATTRIBUTE_LOCATIONS と同じ番号にする。

#include "common/shadow_caster.wgsl"
#include "model_position.wgsl"

struct ModelAttributes {
    @builtin(vertex_index) vertex_index : u32,
    @location(0)  a_position : vec3<f32>,
    // メッシュに無い属性 (平らな法線の a_normal・TEXCOORD_0 の無い a_texcoord) は宣言せず、private の 0 で読む (GL の無効な属性と同じ値)
#if defined( HAS_NORMAL ) && !defined( FLAT_NORMAL )
    @location(1)  a_normal : vec3<f32>,
#endif
#ifdef HAS_TANGENT
    @location(2)  a_tangent : vec4<f32>,
#endif
#ifdef HAS_SKIN
    // JOINTS_0 は整数の成分 (glTF は unsigned byte / short)。WebGPU の uint8x4 / uint16x4 は u32 で受ける
    @location(6)  a_joint : vec4<u32>,
    @location(7)  a_weight : vec4<f32>,
#endif
#ifndef NO_TEXCOORD_0
    @location(3)  a_texcoord : vec2<f32>,
#endif
#ifdef HAS_TEXCOORD_1
    @location(4)  a_texcoord1 : vec2<f32>,
#endif
#ifdef VERTEX_COLOR
    @location(5)  a_color : vec3<f32>,
#endif
#ifdef HAS_INSTANCING
    @location(8)  a_instance_row0 : vec4<f32>,
    @location(9)  a_instance_row1 : vec4<f32>,
    @location(10) a_instance_row2 : vec4<f32>,
    @location(11) a_instance_color : vec4<f32>,
#ifdef HAS_INSTANCE_SLOT0
    @location(12) a_instance_slot0 : vec4<f32>,
#endif
#ifdef HAS_INSTANCE_SLOT1
    @location(13) a_instance_slot1 : vec4<f32>,
#endif
#endif
#if defined( MAPRAY_HOOK_READS_LOD ) && defined( HAS_INSTANCING )
    // screen_error・lod_blend・4 · level + 2 + fade (InstanceBuffer の encodeLevelFade)。インスタンスでない描画は u_draw の値
    @location(14) a_instance_lod : vec3<f32>,
#endif
};


// GLSL のグローバルの入力と同じ名前で読む (関数の形を model.vert と揃える)
var<private> a_position : vec3<f32>;
#ifdef HAS_NORMAL
var<private> a_normal : vec3<f32>;
#endif
#ifdef HAS_TANGENT
var<private> a_tangent : vec4<f32>;
#endif
#ifdef HAS_SKIN
var<private> a_joint : vec4<u32>;
var<private> a_weight : vec4<f32>;
#endif
var<private> a_texcoord : vec2<f32>;
#ifdef HAS_TEXCOORD_1
var<private> a_texcoord1 : vec2<f32>;
#endif
#ifdef VERTEX_COLOR
var<private> a_color : vec3<f32>;
#endif
#ifdef HAS_INSTANCING
var<private> a_instance_row0 : vec4<f32>;
var<private> a_instance_row1 : vec4<f32>;
var<private> a_instance_row2 : vec4<f32>;
var<private> a_instance_color : vec4<f32>;
#ifdef HAS_INSTANCE_SLOT0
var<private> a_instance_slot0 : vec4<f32>;
#endif
#ifdef HAS_INSTANCE_SLOT1
var<private> a_instance_slot1 : vec4<f32>;
#endif
#endif
#if defined( MAPRAY_HOOK_READS_LOD ) && defined( HAS_INSTANCING )
var<private> a_instance_lod : vec3<f32>;
#endif
var<private> gl_VertexID : i32;


// GLSL の mat3( m4 ) (左上 3×3)
fn mapray_mat3( m : mat4x4<f32> ) -> mat3x3<f32>
{
    return mat3x3<f32>( m[0].xyz, m[1].xyz, m[2].xyz );
}


#ifdef HAS_MORPH
// モーフターゲットの差分。1 頂点 MORPH_STRIDE テクセル (位置, 法線, 接線)、ターゲットごとに u_morph_rows 行
fn mapray_morph_delta( target_index : i32, slot : i32 ) -> vec3<f32>
{
    let texel = gl_VertexID * MORPH_STRIDE + slot;
    let width = i32( u_draw.u_morph_width );
    return textureLoad( u_morph_targets, vec2<i32>( texel % width, target_index * i32( u_draw.u_morph_rows ) + texel / width ), 0 ).xyz;
}
#endif
#ifdef MORPH_NORMAL
// Space before "(" keeps this object-like. Parentheses bind the sum if a use multiplies it.
#define MAPRAY_BASE_NORMAL ( a_normal + morph_normal )
#else
#define MAPRAY_BASE_NORMAL a_normal
#endif
#ifdef MORPH_TANGENT
#define MAPRAY_BASE_TANGENT ( a_tangent.xyz + morph_tangent )
#else
#define MAPRAY_BASE_TANGENT a_tangent.xyz
#endif

#include "model_vertex.wgsl"


#ifdef HAS_INSTANCING
// u_instance_pre とインスタンス行列の 3×3 部で方向を変換する (剛体回転 + 一様スケール想定、法線行列と同じ前提)
fn mapray_instance_dir( v_in : vec3<f32> ) -> vec3<f32>
{
    let v = mapray_mat3( u_draw.u_instance_pre ) * v_in;
    return vec3<f32>( dot( a_instance_row0.xyz, v ), dot( a_instance_row1.xyz, v ), dot( a_instance_row2.xyz, v ) );
}
#endif


@vertex
fn main( in : ModelAttributes ) -> ModelVertex
{
    a_position = in.a_position;
#if defined( HAS_NORMAL ) && !defined( FLAT_NORMAL )
    a_normal = in.a_normal;
#endif
#ifdef HAS_TANGENT
    a_tangent = in.a_tangent;
#endif
#ifdef HAS_SKIN
    a_joint = in.a_joint;
    a_weight = in.a_weight;
#endif
#ifndef NO_TEXCOORD_0
    a_texcoord = in.a_texcoord;
#endif
#ifdef HAS_TEXCOORD_1
    a_texcoord1 = in.a_texcoord1;
#endif
#ifdef VERTEX_COLOR
    a_color = in.a_color;
#endif
#ifdef HAS_INSTANCING
    a_instance_row0 = in.a_instance_row0;
    a_instance_row1 = in.a_instance_row1;
    a_instance_row2 = in.a_instance_row2;
    a_instance_color = in.a_instance_color;
#ifdef HAS_INSTANCE_SLOT0
    a_instance_slot0 = in.a_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
    a_instance_slot1 = in.a_instance_slot1;
#endif
#endif
#if defined( MAPRAY_HOOK_READS_LOD ) && defined( HAS_INSTANCING )
    a_instance_lod = in.a_instance_lod;
#endif
    // GL の gl_VertexID は drawElements ではインデックスの値そのもの。WebGPU の vertex_index は baseVertex を足すが、描画は 0 で積む
    gl_VertexID = i32( in.vertex_index );

    var out : ModelVertex;

    var obj_pos = vec4<f32>( a_position, 1.0 );
#ifdef HAS_MORPH
    // glTF: モーフはスキニングより先に、重み付きの差分を足す
    var morph_normal = vec3<f32>( 0.0 );
    var morph_tangent = vec3<f32>( 0.0 );
    for ( var t = 0; t < MORPH_TARGETS; t++ ) {
        let w = u_draw.u_morph_weights[t / 4][t % 4];
        if ( w == 0.0 ) { continue; }
        obj_pos = vec4<f32>( obj_pos.xyz + w * mapray_morph_delta( t, 0 ), obj_pos.w );
#ifdef MORPH_NORMAL
        morph_normal += w * mapray_morph_delta( t, 1 );
#endif
#ifdef MORPH_TANGENT
        morph_tangent += w * mapray_morph_delta( t, MORPH_TANGENT_SLOT );
#endif
    }
#endif
#ifdef HAS_SKIN
    let skin_matrix = mapray_skin_matrix( a_joint, a_weight );
    obj_pos = skin_matrix * obj_pos;
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX
    // 頂点フック (WPO 相当)。RID (ピック) と影の深度の variant も同じ差し込み点で描くため、変位が pick と影に追従する。
    // position と normal は差し込み点ごとの空間 (MaterialHook の「vertex: 3 つの差し込み点」) へ移して渡す
    var mapray_hook_vertex : VertexInputs;
    mapray_hook_vertex.position = obj_pos.xyz;
#ifdef HAS_NORMAL
    mapray_hook_vertex.normal = MAPRAY_BASE_NORMAL;
#ifdef HAS_SKIN
    mapray_hook_vertex.normal = mapray_mat3( skin_matrix ) * mapray_hook_vertex.normal;
#endif
#else
    mapray_hook_vertex.normal = vec3<f32>( 0.0, 0.0, 1.0 );
#endif
    mapray_hook_vertex.texcoord = a_texcoord;
    MAPRAY_HOOK_FILL_VERTEX_INPUTS( mapray_hook_vertex );
#ifdef HAS_MATERIAL_HOOK_VERTEX_MESH
    materialVertexMesh( &mapray_hook_vertex );
    obj_pos = vec4<f32>( mapray_hook_vertex.position, 1.0 );
#endif
#endif

#ifdef HAS_INSTANCING
    obj_pos = mapray_instance_position( obj_pos, a_instance_row0, a_instance_row1, a_instance_row2 );
#endif

#ifdef HAS_MATERIAL_HOOK_VERTEX
#ifdef HAS_INSTANCING
    mapray_hook_vertex.position = obj_pos.xyz;
#ifdef HAS_NORMAL
    mapray_hook_vertex.normal = mapray_instance_dir( mapray_hook_vertex.normal );
#endif
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_NODE
    materialVertex( &mapray_hook_vertex );
    obj_pos = vec4<f32>( mapray_hook_vertex.position, 1.0 );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
    let mapray_hook_gocs = ( u_draw.u_obj_to_gocs * obj_pos ).xyz;
    mapray_hook_vertex.position = mapray_hook_gocs;
    mapray_hook_vertex.normal   = normalize( transpose( u_draw.u_gocs_to_obj_linear ) * mapray_hook_vertex.normal );
    materialVertexWorld( &mapray_hook_vertex );
    // 書き換えの差だけをノード空間へ戻す (GOCS の絶対座標から戻すと、変位が無くても float32 の丸めが形に乗りうる)
    obj_pos = vec4<f32>( obj_pos.xyz + u_draw.u_gocs_to_obj_linear * ( mapray_hook_vertex.position - mapray_hook_gocs ), obj_pos.w );
#endif
#endif

    let gl_Position = u_draw.u_obj_to_clip * obj_pos;
#ifdef MAPRAY_SHADOW_CASTER
    out.position = mapray_shadow_caster_clip( gl_Position );
#else
    out.position = mapray_clip_space( gl_Position );
#endif
    out.v_gocs_position = ( u_draw.u_obj_to_gocs * obj_pos ).xyz;


    // translation 抜きの相対 GOCS 座標 (法線マップ dFdx 精度向上用)
    out.v_local_gocs    = mapray_mat3( u_draw.u_obj_to_gocs ) * obj_pos.xyz;
    out.v_view_position = ( u_draw.u_obj_to_view * obj_pos ).xyz;
#ifdef HAS_MATERIAL_HOOK_VERTEX
    out.v_texcoord      = mapray_hook_vertex.texcoord;
#else
    out.v_texcoord      = a_texcoord;
#endif
#ifdef HAS_TEXCOORD_1
    out.v_texcoord1     = a_texcoord1;
#endif

#ifdef HAS_NORMAL
    var obj_normal = MAPRAY_BASE_NORMAL;
#ifdef HAS_SKIN
    // 法線もジョイント回転 + 一様スケール想定で skin する (u_obj_to_gocs と同じ前提)
    obj_normal = mapray_mat3( skin_matrix ) * obj_normal;
#endif
#ifdef HAS_INSTANCING
    obj_normal = mapray_instance_dir( obj_normal );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX
    obj_normal = mapray_hook_vertex.normal;
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
    out.v_gocs_normal = normalize( obj_normal );
#else
    // u_obj_to_gocs は剛体回転 + 一様スケール想定 (gltf エンティティ標準パイプライン)。
    // non-uniform scale を導入する場合は ここで法線行列の逆転置に切替えること。
    out.v_gocs_normal = normalize( ( u_draw.u_obj_to_gocs * vec4<f32>( obj_normal, 0.0 ) ).xyz );
#endif
#endif

#ifdef HAS_TANGENT
    var obj_tangent = MAPRAY_BASE_TANGENT;
#ifdef HAS_SKIN
    obj_tangent = mapray_mat3( skin_matrix ) * obj_tangent;
#endif
#ifdef HAS_INSTANCING
    obj_tangent = mapray_instance_dir( obj_tangent );
#endif
    out.v_gocs_tangent   = normalize( ( u_draw.u_obj_to_gocs * vec4<f32>( obj_tangent, 0.0 ) ).xyz );
    // glTF: a_tangent.w は bitangent 方向の符号 (±1)。鏡像の変換では外積の向きが逆になるので u_winding_sign で戻す
    out.v_gocs_bitangent = normalize( cross( out.v_gocs_normal, out.v_gocs_tangent ) * ( a_tangent.w * u_draw.u_winding_sign ) );
#endif

#ifdef VERTEX_COLOR
    out.v_vertex_color = a_color;
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    out.v_hook_custom0 = mapray_hook_vertex.custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    out.v_hook_custom1 = mapray_hook_vertex.custom1;
#endif

#ifdef HAS_INSTANCING
    out.v_instance_color = a_instance_color;
#ifdef HAS_MATERIAL_HOOK
#ifdef HAS_INSTANCE_SLOT0
    out.v_instance_slot0 = a_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
    out.v_instance_slot1 = a_instance_slot1;
#endif
#ifdef MAPRAY_HOOK_READS_LOD
    out.v_instance_lod = a_instance_lod;
#endif
#endif
#endif
    return out;
}
