// PBR モデル用 vertex shader (GLSL ES 3.0)。
// `#version` は ModelMaterial 側で付与する。
//
// PBR は全て GOCS 系で計算する (大気 LUT が GOCS 座標前提のため)。
//
// preamble マクロ:
//   UNLIT          : ライティング無効
//   HAS_NORMAL     : NORMAL 属性あり
//   HAS_TANGENT    : TANGENT 属性あり (なければ frag で dFdx 経由で TBN を導出)
//   VERTEX_COLOR   : COLOR_0 属性あり
//   HAS_SKIN       : JOINTS_0 / WEIGHTS_0 属性あり
//   HAS_INSTANCING : InstanceBuffer の a_instance_* 属性あり (3×4 行列の行・色、divisor=1)
//   HAS_MATERIAL_HOOK_VERTEX : MaterialHook の vertex フック (構造体とユーザー関数は
//                              MaterialHook.vertexShaderBlock が前置する)
//   HAS_MATERIAL_HOOK_VERTEX_MESH/NODE/WORLD : フックが定義する差し込み点 (vertexShaderBlock が定義する)
//   MAPRAY_HOOK_CUSTOM0/1 : フックが fragment へ渡す値 v_hook_custom0/1 (vertexShaderBlock が定義する)
//   MAPRAY_HOOK_READS_LOD : フックが LOD の入力を読む (インスタンス描画は a_instance_lod、それ以外は uniform)
//   HAS_INSTANCE_SLOT0/1 : フックが読むインスタンス属性の区画 a_instance_slot0/1 (ModelPipeline の _hookInputDefines)
//   ATMOSPHERE_PHYSICAL/SIMPLE/OFF : AtmosphereLighting.atmosphereDefines が展開

in vec3 a_position;
#ifdef HAS_NORMAL
in vec3 a_normal;
#endif
#ifdef HAS_TANGENT
in vec4 a_tangent;
#endif
#ifdef HAS_SKIN
in vec4 a_joint;
in vec4 a_weight;
#endif
in vec2 a_texcoord;
#ifdef HAS_TEXCOORD_1
in vec2 a_texcoord1;
#endif
#ifdef VERTEX_COLOR
in vec3 a_color;
#endif
#ifdef HAS_INSTANCING
in vec4 a_instance_row0;
in vec4 a_instance_row1;
in vec4 a_instance_row2;
in vec4 a_instance_color;
#ifdef HAS_INSTANCE_SLOT0
in vec4 a_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
in vec4 a_instance_slot1;
#endif
// インスタンス行列の前に掛ける変換 (glTF 群のプリミティブ配置。単独ノードは単位行列)
uniform mat4 u_instance_pre;
#endif

// フックの LOD の入力 (MaterialHook の「LOD の入力」)
#ifdef MAPRAY_HOOK_READS_LOD
#ifdef HAS_INSTANCING
// screen_error (Pixels、描画バッファの画素)、lod_blend (0–1)、4 · level + 2 + fade (level はレベルの番号、fade は −1–1。
// InstanceBuffer の encodeLevelFade。z ≥ 1 なので level = int( z ) / 4 (= floor( z / 4 ))、fade = z − (4 · level + 2) で戻す)
in vec3 a_instance_lod;
#else
uniform float u_screen_error;
uniform float u_lod_blend;
uniform int   u_level;
uniform float u_fade;
#endif
#endif

uniform mat4 u_obj_to_clip;
uniform mat4 u_obj_to_gocs;
uniform float u_winding_sign;  // 1、鏡像 (行列式が負) の変換なら -1
uniform mat4 u_obj_to_view;
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
// u_obj_to_gocs の逆の線形部 (描画ごとに CPU が求める)。転置は法線を GOCS へ移す (非一様スケールでも垂直を保つ)
uniform mat3 u_gocs_to_obj_linear;
#endif
#ifdef HAS_SKIN
// ジョイント行列 (bind 空間 -> メッシュノード局所空間) の RGBA32F テクスチャ。
// CPU 側 (SkinnedMeshNode) が inv(meshWorld) × jointWorld × inverseBind を f64 で
// 合成し、1 行 = 1 ジョイント・4 テクセル = 列優先の 4 列で渡す。
// sampler の既定精度は lowp なので highp を明示する (fp32 の行列が丸められる)
uniform highp sampler2D u_joint_matrices;


mat4 mapray_joint_matrix( int i )
{
    return mat4( texelFetch( u_joint_matrices, ivec2( 0, i ), 0 ),
                 texelFetch( u_joint_matrices, ivec2( 1, i ), 0 ),
                 texelFetch( u_joint_matrices, ivec2( 2, i ), 0 ),
                 texelFetch( u_joint_matrices, ivec2( 3, i ), 0 ) );
}
#endif

#ifdef HAS_MORPH
// モーフターゲットの差分。1 頂点 MORPH_STRIDE テクセル (位置, 法線, 接線)、ターゲットごとに u_morph_rows 行
uniform highp sampler2D u_morph_targets;
uniform vec4 u_morph_weights[2];  // MORPH_TARGETS 個 (上限 8) の重みを 4 個ずつ詰める (uniform ブロックの float の配列は要素ごとに 16 バイト)
uniform float u_morph_width;
uniform float u_morph_rows;

vec3 mapray_morph_delta( int target, int slot )
{
    int texel = gl_VertexID * MORPH_STRIDE + slot;
    int width = int( u_morph_width );
    return texelFetch( u_morph_targets, ivec2( texel % width, target * int( u_morph_rows ) + texel / width ), 0 ).xyz;
}
#endif
#ifdef MORPH_NORMAL
#define MAPRAY_BASE_NORMAL ( a_normal + morph_normal )
#else
#define MAPRAY_BASE_NORMAL a_normal
#endif
#ifdef MORPH_TANGENT
#define MAPRAY_BASE_TANGENT ( a_tangent.xyz + morph_tangent )
#else
#define MAPRAY_BASE_TANGENT a_tangent.xyz
#endif

out vec2 v_texcoord;
#ifdef HAS_TEXCOORD_1
out vec2 v_texcoord1;
#endif
out vec3 v_gocs_position;
// 法線マップ dFdx TBN 派生用 — translation 抜きの相対座標 (GOCS rotation のみ)。
// v_gocs_position は地球中心起点で magnitude ~6M、float32 で fine derivative が
// 丸めにより失われるため別 varying を持つ。dFdx(v_local_gocs) ≡ dFdx(v_gocs_position)
// (定数 translation 差) なので幾何的に等価、精度のみ改善。
out vec3 v_local_gocs;
// ライトグリッド・CSM 影は view 空間で計算する (GOCS の fp32 精度破綻の回避)。
// MaterialInputs.position も同じ view 空間の値を使う。
out vec3 v_view_position;
#ifdef HAS_NORMAL
out vec3 v_gocs_normal;
#endif
#ifdef HAS_TANGENT
out vec3 v_gocs_tangent;
out vec3 v_gocs_bitangent;
#endif
#ifdef VERTEX_COLOR
out vec3 v_vertex_color;
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
out vec4 v_hook_custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
out vec4 v_hook_custom1;
#endif
#ifdef HAS_INSTANCING
out vec4 v_instance_color;
#ifdef HAS_MATERIAL_HOOK
// fragment フックへ渡すインスタンスの値 (インスタンス内で一定なので補間しない)
#ifdef HAS_INSTANCE_SLOT0
flat out vec4 v_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
flat out vec4 v_instance_slot1;
#endif
#ifdef MAPRAY_HOOK_READS_LOD
flat out vec3 v_instance_lod;
#endif
#endif


// u_instance_pre とインスタンス行列の 3×3 部で方向を変換する (剛体回転 + 一様スケール想定、法線行列と同じ前提)
vec3 mapray_instance_dir( vec3 v )
{
    v = mat3( u_instance_pre ) * v;
    return vec3( dot( a_instance_row0.xyz, v ), dot( a_instance_row1.xyz, v ), dot( a_instance_row2.xyz, v ) );
}
#endif


void
main()
{
    vec4 obj_pos = vec4( a_position, 1.0 );
#ifdef HAS_MORPH
    // glTF: モーフはスキニングより先に、重み付きの差分を足す
    vec3 morph_normal = vec3( 0.0 );
    vec3 morph_tangent = vec3( 0.0 );
    for ( int t = 0; t < MORPH_TARGETS; ++t ) {
        float w = u_morph_weights[t / 4][t % 4];
        if ( w == 0.0 ) continue;
        obj_pos.xyz += w * mapray_morph_delta( t, 0 );
#ifdef MORPH_NORMAL
        morph_normal += w * mapray_morph_delta( t, 1 );
#endif
#ifdef MORPH_TANGENT
        morph_tangent += w * mapray_morph_delta( t, MORPH_TANGENT_SLOT );
#endif
    }
#endif
#ifdef HAS_SKIN
    mat4 skin_matrix = a_weight.x * mapray_joint_matrix( int( a_joint.x ) )
                     + a_weight.y * mapray_joint_matrix( int( a_joint.y ) )
                     + a_weight.z * mapray_joint_matrix( int( a_joint.z ) )
                     + a_weight.w * mapray_joint_matrix( int( a_joint.w ) );
    obj_pos = skin_matrix * obj_pos;
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX
    // 頂点フック (WPO 相当)。RID (ピック) と影の深度の variant も同じ差し込み点で描くため、変位が pick と影に追従する。
    // position と normal は差し込み点ごとの空間 (MaterialHook の「vertex: 3 つの差し込み点」) へ移して渡す
    VertexInputs mapray_hook_vertex;
    mapray_hook_vertex.position = obj_pos.xyz;
#ifdef HAS_NORMAL
    mapray_hook_vertex.normal = MAPRAY_BASE_NORMAL;
#ifdef HAS_SKIN
    mapray_hook_vertex.normal = mat3( skin_matrix ) * mapray_hook_vertex.normal;
#endif
#else
    mapray_hook_vertex.normal = vec3( 0.0, 0.0, 1.0 );
#endif
    mapray_hook_vertex.texcoord = a_texcoord;
    MAPRAY_HOOK_FILL_VERTEX_INPUTS( mapray_hook_vertex );
#ifdef HAS_MATERIAL_HOOK_VERTEX_MESH
    materialVertexMesh( mapray_hook_vertex );
    obj_pos = vec4( mapray_hook_vertex.position, 1.0 );
#endif
#endif

#ifdef HAS_INSTANCING
    // インスタンス行列 (ノードローカル) は u_obj_to_* を掛ける前に適用する
    obj_pos = u_instance_pre * obj_pos;
    obj_pos = vec4( dot( a_instance_row0, obj_pos ), dot( a_instance_row1, obj_pos ), dot( a_instance_row2, obj_pos ), 1.0 );
#endif

#ifdef HAS_MATERIAL_HOOK_VERTEX
#ifdef HAS_INSTANCING
    mapray_hook_vertex.position = obj_pos.xyz;
#ifdef HAS_NORMAL
    mapray_hook_vertex.normal = mapray_instance_dir( mapray_hook_vertex.normal );
#endif
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_NODE
    materialVertex( mapray_hook_vertex );
    obj_pos = vec4( mapray_hook_vertex.position, 1.0 );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
    vec3 mapray_hook_gocs = ( u_obj_to_gocs * obj_pos ).xyz;
    mapray_hook_vertex.position = mapray_hook_gocs;
    mapray_hook_vertex.normal   = normalize( transpose( u_gocs_to_obj_linear ) * mapray_hook_vertex.normal );
    materialVertexWorld( mapray_hook_vertex );
    // 書き換えの差だけをノード空間へ戻す (GOCS の絶対座標から戻すと、変位が無くても float32 の丸めが形に乗りうる)
    obj_pos.xyz += u_gocs_to_obj_linear * ( mapray_hook_vertex.position - mapray_hook_gocs );
#endif
#endif

    gl_Position     = u_obj_to_clip * obj_pos;
    // 点 (ptype "points"・glTF の mode 0) の大きさ。書かないと未定義で (GLSL ES 3.00 7.1 節)、Direct3D の ANGLE では点が出ない
    gl_PointSize    = 1.0;
#ifdef MAPRAY_SHADOW_CASTER
    // 近面より光源側にあるキャスタを近面に潰す (WebGL2 には depth clamp が無く、クリップされると影が消える)
    gl_Position.z = max( gl_Position.z, -gl_Position.w );
#endif
    v_gocs_position = ( u_obj_to_gocs * obj_pos ).xyz;


    // translation 抜きの相対 GOCS 座標 (法線マップ dFdx 精度向上用)
    v_local_gocs    = mat3( u_obj_to_gocs ) * obj_pos.xyz;
    v_view_position = ( u_obj_to_view * obj_pos ).xyz;
#ifdef HAS_MATERIAL_HOOK_VERTEX
    v_texcoord      = mapray_hook_vertex.texcoord;
#else
    v_texcoord      = a_texcoord;
#endif
#ifdef HAS_TEXCOORD_1
    v_texcoord1     = a_texcoord1;
#endif

#ifdef HAS_NORMAL
    vec3 obj_normal = MAPRAY_BASE_NORMAL;
#ifdef HAS_SKIN
    // 法線もジョイント回転 + 一様スケール想定で skin する (u_obj_to_gocs と同じ前提)
    obj_normal = mat3( skin_matrix ) * obj_normal;
#endif
#ifdef HAS_INSTANCING
    obj_normal = mapray_instance_dir( obj_normal );
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX
    obj_normal = mapray_hook_vertex.normal;
#endif
#ifdef HAS_MATERIAL_HOOK_VERTEX_WORLD
    v_gocs_normal = normalize( obj_normal );
#else
    // u_obj_to_gocs は剛体回転 + 一様スケール想定 (gltf エンティティ標準パイプライン)。
    // non-uniform scale を導入する場合は ここで法線行列の逆転置に切替えること。
    v_gocs_normal = normalize( ( u_obj_to_gocs * vec4( obj_normal, 0.0 ) ).xyz );
#endif
#endif

#ifdef HAS_TANGENT
    vec3 obj_tangent = MAPRAY_BASE_TANGENT;
#ifdef HAS_SKIN
    obj_tangent = mat3( skin_matrix ) * obj_tangent;
#endif
#ifdef HAS_INSTANCING
    obj_tangent = mapray_instance_dir( obj_tangent );
#endif
    v_gocs_tangent   = normalize( ( u_obj_to_gocs * vec4( obj_tangent, 0.0 ) ).xyz );
    // glTF: a_tangent.w は bitangent 方向の符号 (±1)。鏡像の変換では外積の向きが逆になるので u_winding_sign で戻す
    v_gocs_bitangent = normalize( cross( v_gocs_normal, v_gocs_tangent ) * ( a_tangent.w * u_winding_sign ) );
#endif

#ifdef VERTEX_COLOR
    v_vertex_color = a_color;
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    v_hook_custom0 = mapray_hook_vertex.custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    v_hook_custom1 = mapray_hook_vertex.custom1;
#endif

#ifdef HAS_INSTANCING
    v_instance_color = a_instance_color;
#ifdef HAS_MATERIAL_HOOK
#ifdef HAS_INSTANCE_SLOT0
    v_instance_slot0 = a_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
    v_instance_slot1 = a_instance_slot1;
#endif
#ifdef MAPRAY_HOOK_READS_LOD
    v_instance_lod = a_instance_lod;
#endif
#endif
#endif
}
