#version 300 es

/**
 * 多角形の頂点シェーダ (水面)
 *
 * 大気の色付け方針:
 * - 視線方向の散乱光 → fragment 側の空気遠近 LUT
 * - 太陽方向の透過率 → fragment 側の透過率 LUT
 * - 天頂方向の半球散乱光 → ここで多重散乱 LUT を引いて v_sky_ambient へ
 *
 * 水深による吸光は水面のピクセルごとに水深が変わるため water.frag で行う。
 */

precision highp float;

in vec4 a_position;   // 位置 (モデル座標系)
in vec3 a_normal;     // 法線 (モデル座標系)

uniform mat4 u_obj_to_clip;        // モデル座標系からクリップ座標系への変換
uniform mat4 u_obj_to_gocs;        // モデル座標系から GOCS への変換 (AP / 物理ライティング用)

// 多重散乱 LUT。water.frag 側の共通ファイルが highp のため、
// VS/FS の precision を揃えてリンクエラーを防ぐ。
uniform highp sampler2D u_multi_scattering_lut;
uniform highp vec3      u_sun_dir_gocs;
uniform highp vec3      u_moon_dir_gocs;
uniform highp float     u_moon_illuminance;         // 0 なら月の半球散乱光を引かない
uniform highp float     u_bottom_radius_km;
uniform highp float     u_top_radius_km;
uniform highp float     u_ambient;
uniform highp float     u_multi_scattering_factor;  // MS 物理倍率 (multi_scattering パラメータの素通し、既定 1.0)
uniform bool            u_atmosphere_lut_ready;     // LUT (T/MS) が有効か (env ON のとき true)

out vec4 v_position;       // 位置 (モデル座標系)
out vec3 v_normal;         // 法線 (モデル座標系)
out vec3 v_gocs_position;  // GOCS 座標 (Hillaire AP / T_sun サンプル用)
out vec3 v_sky_ambient;    // 水面へ降る半球散乱光 (太陽。E_sun = 1 あたり)
out vec3 v_moon_ambient;   // 同、月 (E_moon = 1 あたり。tint は frag で掛ける)


void
main()
{
    gl_Position = u_obj_to_clip * a_position;
    v_position = a_position;
    v_normal = a_normal;

    vec3 vertex_position = vec3( u_obj_to_gocs * a_position );
    v_gocs_position = vertex_position;

    // 水面アンビエント光。多重散乱 LUT から天頂方向の半球散乱光を引き、
    // u_ambient·π (ランバート半球受光面係数) [0,1] に clamp する。
    // 環境シェーダー OFF / 大気なしでは LUT が更新されないので固定 ambient に戻す (水面が黒くなるのを防ぐ)。
    vec3 sky_ambient  = vec3( clamp( u_ambient, 0.0, 1.0 ) );
    vec3 moon_ambient = vec3( 0.0 );
    if ( u_atmosphere_lut_ready ) {
        vec3  pos_km             = vertex_position * 0.001;
        float view_height_km     = max( length( pos_km ), u_bottom_radius_km );
        vec3  zenith             = pos_km / view_height_km;
        float ms_v               = clamp( ( view_height_km - u_bottom_radius_km )
                                        / max( u_top_radius_km - u_bottom_radius_km, 1e-3 ), 0.0, 1.0 );
        float cos_sun_zenith     = clamp( dot( zenith, u_sun_dir_gocs ), -1.0, 1.0 );
        float ms_u               = clamp( cos_sun_zenith * 0.5 + 0.5, 0.0, 1.0 );
        vec3  psi_ms             = texture( u_multi_scattering_lut, vec2( ms_u, ms_v ) ).rgb;
        // u_multi_scattering_factor は multi_scattering の素通し (TS 側の校正定数は恒等 1.0)。
        sky_ambient              = clamp( u_multi_scattering_factor * u_ambient * MAPRAY_PI * psi_ms, vec3( 0.0 ), vec3( 1.0 ) );

        // 月も太陽と同じ Ψ_ms で半球散乱光を持つ (地表と同じ形)。
        if ( u_moon_illuminance > 0.0 ) {
            float cos_moon_zenith = clamp( dot( zenith, u_moon_dir_gocs ), -1.0, 1.0 );
            float mm_u            = clamp( cos_moon_zenith * 0.5 + 0.5, 0.0, 1.0 );
            vec3  psi_ms_moon     = texture( u_multi_scattering_lut, vec2( mm_u, ms_v ) ).rgb;
            moon_ambient          = clamp( u_multi_scattering_factor * u_ambient * MAPRAY_PI * psi_ms_moon, vec3( 0.0 ), vec3( 1.0 ) );
        }
    }

    v_sky_ambient  = sky_ambient;
    v_moon_ambient = moon_ambient;
}
