// 地表 (頂点シェーダ)。テクスチャ座標 / LOD 補間と、LUT 用の GOCS 位置・smooth normal を出力する。
// 大気ライティング (T_sun / Ψ_ms / AP) は surface.frag 側で Hillaire LUT を引いて行う。


in vec4 a_position;
in vec2 a_uv;

// USE_SMOOTH_NORMAL は物理ライティングへ到達しうるバリアントだけで定義される
// (RID パスと NIGHTIMAGE パスは v_gocs_normal を読まない)。定義されないときは
// 属性フェッチも varying も持たない。頂点バッファのレイアウトは常に同じで、
// 使わない属性は束縛されないだけ (Material.bindVertexAttribs)。
#ifdef USE_SMOOTH_NORMAL
    // 法線 (地表断片座標系の方向 = GOCS 方向、translation キャンセル)。
    // INT_2_10_10_10_REV / normalized で供給されるので w は未使用。
    in vec4 a_normal;
#endif

uniform mat4  u_obj_to_clip;       // 地表断片座標系からクリップ座標系への変換
uniform mat4  u_lut_obj_to_gocs;   // LUT用: 地表断片座標系からGOCS座標系への変換
uniform highp mat4 u_obj_to_view;  // CSM 影用: 地表断片座標系から視点座標系への変換

uniform vec4  u_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
uniform vec4  u_texcoord_rect_lo;  // 低レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
uniform vec4  u_corner_lod;        // uv = (0,0), (1,0), (0,1), (1,1) の LOD

#ifdef NIGHTIMAGE
    uniform mat4  u_obj_to_gocs;       // 地表断片座標系からGOCS座標系への変換
    uniform float u_opacity;           // 不透明度
    uniform vec3  u_sun_direction;     // 太陽方向

    out float v_opacity;               // 不透明度(太陽方向による処理)
#elif defined(OPACITY_BY_DISTANCE)
    uniform mat4  u_obj_to_gocs;       // 地表断片座標系からGOCS座標系への変換
    uniform vec3  u_camera_position;   // The camera's current position
    out float v_camera_distance;       // The camera's current distance
#endif

out vec2  v_texcoord_hi;       // 高レベル画像のテクスチャ座標
out vec2  v_texcoord_lo;       // 低レベル画像のテクスチャ座標
out vec2  v_texcoord_mask;     // ラベル画像のテクスチャ座標
out float v_lod;               // 補間された LOD
out vec3  v_gocs_position;
out highp vec3  v_view_position; // 視点座標 (CSM 影のサンプル位置。GOCS では fp32 精度が足りない)

#ifdef USE_SMOOTH_NORMAL
    out vec3  v_gocs_normal;
#endif

#ifdef NIGHTIMAGE
    float sigmoid( float a, float x )
    {
        return 1.0 / ( 1.0 + exp( -( a * x )) );
    }
#endif

void main()
{
    gl_Position = u_obj_to_clip * a_position;

    // uv 座標をテクスチャ座標に変換
    v_texcoord_hi = u_texcoord_rect_hi.xy + u_texcoord_rect_hi.zw * a_uv;
    v_texcoord_lo = u_texcoord_rect_lo.xy + u_texcoord_rect_lo.zw * a_uv;
    v_texcoord_mask = a_uv;
    v_gocs_position = vec3( u_lut_obj_to_gocs * a_position );
    v_view_position = ( u_obj_to_view * a_position ).xyz;
#ifdef USE_SMOOTH_NORMAL
    // 位置は flake-center 平行移動なので、方向ベクトル (w=0) は GOCS フレームへ純粋回転で写る。
    v_gocs_normal   = normalize( vec3( u_lut_obj_to_gocs * vec4( a_normal.xyz, 0.0 ) ) );
#endif

    // LOD の補間
    float u = a_uv.x;
    float v = a_uv.y;

    float lod_00 = u_corner_lod.x;  // uv = (0,0) の LOD
    float lod_10 = u_corner_lod.y;  // uv = (1,0) の LOD
    float lod_01 = u_corner_lod.z;  // uv = (0,1) の LOD
    float lod_11 = u_corner_lod.w;  // uv = (1,1) の LOD

    float lod_u0 = mix( lod_00, lod_10, u );  // uv = (u, 0) の LOD
    float lod_u1 = mix( lod_01, lod_11, u );  // uv = (u, 1) の LOD
    float lod_uv = mix( lod_u0, lod_u1, v );  // uv = (u, v) の LOD

    v_lod = lod_uv;

#ifdef NIGHTIMAGE
    vec3 ground_vector = normalize( vec3( u_obj_to_gocs * a_position ) );
    float dir = dot( ground_vector, u_sun_direction );
    float sun_opacity = 1.0 - sigmoid( MAPRAY_TERMINATOR_SIGMOID_GAIN, dir );
    v_opacity = sun_opacity * u_opacity;  // 不透明度を適用
#elif defined(OPACITY_BY_DISTANCE)
    vec3  vertex_position = vec3( u_obj_to_gocs * a_position );
    v_camera_distance = length( vertex_position - u_camera_position );
#endif
}
