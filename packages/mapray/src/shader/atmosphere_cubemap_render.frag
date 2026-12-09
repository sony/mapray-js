// mapray 大気 SkyView LUT を直接 PMREM cubemap atlas に焼き込む shader。
// PMREMGenerator.renderEnvironmentMapFromAtmosphere() が、緯度経度の画像 (environment_render.frag) を
// 経ずに atlas の段 0 を 1 パスで描くのに使う。
//
// vert は environment.vert を流用。vOutputDirection は cubemap face の出力方向 (model local Y-up
// frame; model_sample_envmap が GOCS→local Y-up の rotate を入れる前提と一致)。
//
// SkyView LUT は camera basis で焼かれる (atmosphere_skyview_lut.frag)。本 shader では
// 出力方向 (model local Y-up frame) をカメラ basis に投影し直して LUT を引く。
// 近距離視点 (camera_zenith ≈ model_zenith) なら誤差は無視できる近似。
//
// 期待 uniform:
//   u_sky_view_lut      : sampler2D — SkyView LUT
//   u_local_zenith / forward / right : SkyView LUT 生成時のカメラ basis (GOCS 系)
//   u_view_height_km   : SkyView LUT 生成時のカメラ高度
//   u_bottom_radius_km : 地球半径 (LUT 生成時の値)
//   u_sky_exposure     : LUT の値に掛ける倍率 (LUT はシーン単位なので、大気から焼くときは 1)

precision highp float;
precision highp int;

in vec3 vOutputDirection;
layout( location = 0 ) out vec4 fragColor;

uniform sampler2D u_sky_view_lut;
uniform vec3  u_local_zenith;
uniform vec3  u_local_forward;
uniform vec3  u_local_right;
uniform float u_view_height_km;
uniform float u_bottom_radius_km;
uniform float u_sky_exposure;


void main()
{
    // vOutputDirection は cubemap face 出力方向 (model local Y-up frame)。
    // これを GOCS の camera basis 方向にマップして SkyView LUT を引く。
    //
    // ベイク基準 frame: local Y-up (Y=zenith, X/Z は arbitrary 横方向)
    // → GOCS 方向: dir_gocs = local_right * dir.x + local_zenith * dir.y + local_forward * dir.z
    //   (model_sample_envmap が GOCS→Y-up を rotate するときの逆変換)
    vec3 dir = normalize( vOutputDirection );
    vec3 dir_gocs = u_local_right   * dir.x
                  + u_local_zenith  * dir.y
                  + u_local_forward * dir.z;

    // SkyView LUT の UV。atmosphere.frag と同じ式だが、地平線より下の方向も地平線に寄せずに LUT の下半分を引く
    float cos_view_zenith = clamp( dot( dir_gocs, u_local_zenith ), -1.0, 1.0 );
    float view_zenith_angle = acos( cos_view_zenith );

    float v_horizon_sq = max( u_view_height_km * u_view_height_km - u_bottom_radius_km * u_bottom_radius_km, 0.0 );
    float v_horizon = sqrt( v_horizon_sq );
    float ground_to_horizon = acos( clamp( v_horizon / max( u_view_height_km, 1e-3 ), -1.0, 1.0 ) );
    float zenith_horizon_angle = MAPRAY_PI - ground_to_horizon;

    float v;
    if ( view_zenith_angle < zenith_horizon_angle ) {
        float coord = 1.0 - sqrt( max( 1.0 - view_zenith_angle / zenith_horizon_angle, 0.0 ) );
        v = coord * 0.5;
    } else {
        float coord = ( view_zenith_angle - zenith_horizon_angle ) / max( ground_to_horizon, 1e-3 );
        v = sqrt( max( coord, 0.0 ) ) * 0.5 + 0.5;
    }

    float azimuth = atan( dot( dir_gocs, u_local_right ), dot( dir_gocs, u_local_forward ) );
    float u = azimuth / ( 2.0 * MAPRAY_PI ) + 0.5;

    vec3 sky_color = texture( u_sky_view_lut, vec2( u, v ) ).rgb;
    fragColor = vec4( sky_color * u_sky_exposure, 1.0 );
}
