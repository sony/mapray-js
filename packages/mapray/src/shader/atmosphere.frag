/**
 * Hillaire 2020 SkyView LUT 消費用スカイ FS。
 * 視線は AP LUT と同じ frustum 4 コーナー補間（GOCS 方向）。
 * tonemap は PostProcessPipeline で 1 回だけ（#version は SkyMaterial が付与）。LDR 直描画ではここで同じ tonemap を掛ける。
 */

precision highp float;

uniform vec3  u_camera_position;
uniform float u_camera_height;
uniform sampler2D u_skyViewLUT;
uniform sampler2D u_moonSkyViewLUT;   // 月光散乱 (夜空の月暈)。太陽 LUT と同じ basis/座標。
uniform vec3  u_local_zenith;
uniform vec3  u_local_forward;
uniform vec3  u_local_right;
uniform float u_view_height_km;
uniform float u_bottom_radius_km;
uniform float u_top_radius_km;   // 大気上端半径 (km)。宇宙リムマスク + aureole の T_sun 算出に使用。

// 光源の円光 (aureole) 用。mapray_light_aureole を参照。
uniform vec3      u_sun_direction;     // GOCS, normalized
uniform float     u_sun_illuminance;
uniform vec3      u_moon_direction;    // GOCS, normalized (月の円光用)
uniform float     u_moon_illuminance;  // 0 で月の円光を無効
uniform float     u_mie_phase_g;
uniform float     u_mie_scattering;    // σ_s^Mie (km^-1) = もや量。円光強度を物理的に駆動 (太陽/月共通)
uniform float     u_sun_aureole_intensity;  // 太陽の円光の強さ (既定 0.3, もや量とは別のアート補正。太陽が非表示なら 0)
uniform float     u_moon_aureole_intensity; // 月の円光の強さ (同上。月が非表示なら 0)
uniform sampler2D u_transmittance_lut;

uniform vec2  u_viewport_size;
uniform vec3  u_corner_00;
uniform vec3  u_corner_10;
uniform vec3  u_corner_01;
uniform vec3  u_corner_11;

// u_ldr_output と mapray_ldr_tonemap は、SkyMaterial が前置する common/ldr_output.glsl にある。

layout(location = 0) out vec4 o_color;


// Cornette-Shanks Mie 位相 (atmosphere_skyview_lut.frag と同一式)。
float mapray_cornette_shanks( float cos_t, float g ) {
    float g2 = g * g;
    float k = ( 3.0 / ( 8.0 * MAPRAY_PI ) ) * ( 1.0 - g2 ) / ( 2.0 + g2 );
    float denom = pow( max( 1.0 + g2 - 2.0 * g * cos_t, 1e-3 ), 1.5 );
    return k * ( 1.0 + cos_t * cos_t ) / denom;
}


// common/atmosphere_math.glsl の transmittance_lut_uv と同一式。
vec2 mapray_transmittance_lut_uv( vec2 unit_range ) {
    return 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE
         + unit_range * ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}

// Bruneton 2017 Table 4: (view_height_km, cos_zenith) → Transmittance LUT。
// atmosphere_skyview_lut.frag の sample_transmittance_to_top と同一 (aureole の T_sun 用)。
vec3 mapray_T_to_top( float view_height_km, float cos_zenith ) {
    float bottom_sq      = u_bottom_radius_km * u_bottom_radius_km;
    float top_sq         = u_top_radius_km    * u_top_radius_km;
    float horizon_km     = sqrt( max( 0.0, top_sq - bottom_sq ) );
    float rho_km         = sqrt( max( 0.0, view_height_km * view_height_km - bottom_sq ) );
    float discr          = view_height_km * view_height_km * ( cos_zenith * cos_zenith - 1.0 ) + top_sq;
    float dist_to_top_km = max( 0.0, -view_height_km * cos_zenith + sqrt( max( discr, 0.0 ) ) );
    float dist_min_km    = u_top_radius_km - view_height_km;
    float dist_max_km    = rho_km + horizon_km;
    float lut_u = ( dist_max_km - dist_min_km > 0.0 ) ? ( dist_to_top_km - dist_min_km ) / ( dist_max_km - dist_min_km ) : 0.0;
    float lut_v = ( horizon_km > 0.0 ) ? rho_km / horizon_km : 0.0;
    vec2 uv = mapray_transmittance_lut_uv( clamp( vec2( lut_u, lut_v ), 0.0, 1.0 ) );
    return texture( u_transmittance_lut, uv ).rgb;
}

// 光源 (太陽/月) 方向まわりの Mie 前方散乱による円光 (aureole)。SkyView LUT はこのローブを
// 十分に解像しており、ここでの加算は LUT の不足を補うものではなく、実写 (低い太陽の暖色
// 円光) の見た目に合わせた演出増幅である。位相と T_to_top は LUT 生成器と同じ式を使い、
// 全画面解像度で加算する。
// 強度は σ_s^Mie (もや量) と intensity (演出用の自由ゲイン) の積に線形で、幅は位相 g が決める。
// circum_radiance = E · T_light を基準にするので、低い光源での赤化を含み、太陽/月・昼夜で
// 自動的にスケールし、露光に依存せず中心で最大になる。
vec3 mapray_light_aureole( vec3 view_dir, vec3 light_dir, vec3 circum_radiance, float intensity ) {
    // MAPRAY_AUREOLE_PATH_KM (固定) と intensity (可変) は raw の式で同一自由度の積であり、
    // 一方を k 倍・他方を 1/k 倍しても mult は不変 (恒等)。どちらかだけを直しても絵は変わらない。
    float cos_vl = clamp( dot( view_dir, light_dir ), -1.0, 1.0 );
    if ( cos_vl <= MAPRAY_AUREOLE_COS_CUT ) return vec3( 0.0 );
    float pm     = mapray_cornette_shanks( cos_vl,  u_mie_phase_g );
    float pm_cut = mapray_cornette_shanks( MAPRAY_AUREOLE_COS_CUT, u_mie_phase_g );
    float peak   = max( pm - pm_cut, 0.0 );   // 円光近傍のみ残る前方ピーク超過分
    // 円光倍率 = ω0·σ_s^Mie·path·intensity·前方ピーク。x/(1+x/MAX) で MAPRAY_AUREOLE_MAX_MULT に soft 飽和。
    float raw  = MAPRAY_AUREOLE_MIE_ALBEDO * u_mie_scattering * MAPRAY_AUREOLE_PATH_KM * intensity * peak;
    float mult = raw / ( 1.0 + raw / MAPRAY_AUREOLE_MAX_MULT );
    return circum_radiance * mult;
}

void
main()
{
    vec2 uv = gl_FragCoord.xy / u_viewport_size;
    vec3 dir_bot = mix( u_corner_00, u_corner_10, uv.x );
    vec3 dir_top = mix( u_corner_01, u_corner_11, uv.x );
    vec3 dir     = normalize( mix( dir_bot, dir_top, uv.y ) );

#ifdef FROM_SPACE
    // 宇宙視点: 視線レイが大気上端球に当たらない方向には大気が無い → 透明にして
    // 背景 (星 / 宇宙) を素通しする。これにより画面全体が空色で塗られず、大気リム
    // (空気層) だけが滑らかに見える。
    {
        float atmo_top = MAPRAY_SKY_PLANET_RADIUS * ( u_top_radius_km / max( u_bottom_radius_km, 1e-3 ) );
        float b = dot( dir, u_camera_position );
        float c = dot( u_camera_position, u_camera_position ) - atmo_top * atmo_top;
        float disc = b * b - c;
        bool hits_atmo = ( disc >= 0.0 ) && ( ( -b - sqrt( disc ) >= 0.0 ) || ( -b + sqrt( disc ) >= 0.0 ) );
        if ( !hits_atmo ) {
            o_color = vec4( 0.0 );   // 加算 / α ブレンドとも 0 → 背景透過
            return;
        }
    }
#endif

    vec3  nadir       = u_camera_position * ( -1.0 / max( u_camera_height, 1e-6 ) );
    float cos_vert    = dot( dir, nadir );
    float ratio       = MAPRAY_SKY_PLANET_RADIUS / max( u_camera_height, MAPRAY_SKY_PLANET_RADIUS + 0.001 );
    float cos_horizon = sqrt( max( 1.0 - ratio * ratio, 0.0 ) );

    // 大気 pass は地形より先。discard すると地形未到達画素に HDR クリア黒が残る。
    // 幾何地平線より下は horizon LUT に clamp（後段 depth で地表を上書き）。
    bool below_geom_horizon = ( cos_vert > cos_horizon );

    // atmosphere_skyview_lut.frag の compute_world_dir の逆変換 (パラメタ化変更時は両方を揃えること)。
    float cos_view_zenith = clamp( dot( dir, u_local_zenith ), -1.0, 1.0 );
    float view_zenith_angle = acos( cos_view_zenith );

    float v_horizon_sq = max( u_view_height_km * u_view_height_km - u_bottom_radius_km * u_bottom_radius_km, 0.0 );
    float v_horizon = sqrt( v_horizon_sq );
    float ground_to_horizon = acos( clamp( v_horizon / max( u_view_height_km, 1e-3 ), -1.0, 1.0 ) );
    float zenith_horizon_angle = MAPRAY_PI - ground_to_horizon;

    if ( below_geom_horizon || view_zenith_angle > zenith_horizon_angle ) {
        view_zenith_angle = zenith_horizon_angle;
    }

    float v;
    if ( view_zenith_angle < zenith_horizon_angle ) {
        float coord = 1.0 - sqrt( max( 1.0 - view_zenith_angle / zenith_horizon_angle, 0.0 ) );
        v = coord * 0.5;
    } else {
        float coord = ( view_zenith_angle - zenith_horizon_angle ) / max( ground_to_horizon, 1e-3 );
        v = sqrt( max( coord, 0.0 ) ) * 0.5 + 0.5;
    }

    float azimuth = atan( dot( dir, u_local_right ), dot( dir, u_local_forward ) );
    float u = azimuth / ( 2.0 * MAPRAY_PI ) + 0.5;

    vec3 sky_color = texture( u_skyViewLUT, vec2( u, v ) ).rgb;

    // 月光散乱 (夜空の月暈)。月 SkyView LUT は太陽と同じ basis・同じ (u, v) 座標で焼かれて
    // いるので同座標で引ける。月暈の青白さ (Purkinje 知覚効果) は LUT に焼かず、地表シェーダ
    // (atmosphere_ground) と同じ MOONLIGHT_TINT を消費側で掛けて見た目を一致させる。
    // 月光無効時は LUT が黒なので寄与 0。
    vec3 moon_sky = texture( u_moonSkyViewLUT, vec2( u, v ) ).rgb;

    // 円光は大気内視点のみ。地平線下の光源では T≒0 で自動的に消える。
    // 月の円光は moon_sky に足すので、月暈と同じく MOONLIGHT_TINT で青白くなる。
    //
    // u_mie_scattering は高度非依存なので、円光は大気上端でも物理的には減衰しない。
    // 殻を跨いだ瞬間に消えないよう、上端手前 MAPRAY_AUREOLE_TOP_FADE_KM で smoothstep する。
    float aureole_fade = smoothstep( 0.0, MAPRAY_AUREOLE_TOP_FADE_KM, u_top_radius_km - u_view_height_km );
    if ( aureole_fade > 0.0 ) {
        if ( u_sun_aureole_intensity > 0.0 ) {
            float cos_sun_zenith = clamp( dot( u_sun_direction, u_local_zenith ), -1.0, 1.0 );
            vec3  circum_sun = u_sun_illuminance * mapray_T_to_top( u_view_height_km, cos_sun_zenith );
            sky_color += mapray_light_aureole( dir, u_sun_direction, circum_sun, u_sun_aureole_intensity ) * aureole_fade;
        }

        if ( u_moon_aureole_intensity > 0.0 && u_moon_illuminance > 0.0 ) {
            float cos_moon_zenith = clamp( dot( u_moon_direction, u_local_zenith ), -1.0, 1.0 );
            vec3  circum_moon = u_moon_illuminance * mapray_T_to_top( u_view_height_km, cos_moon_zenith );
            moon_sky += mapray_light_aureole( dir, u_moon_direction, circum_moon, u_moon_aureole_intensity ) * aureole_fade;
        }
    }

    vec3 exposed = sky_color + moon_sky * MAPRAY_MOONLIGHT_TINT;

#ifdef MASK_SKY
    // 昼間など大気が明るい所で星/天の川を確実に隠すため mask の飽和を早める。
    // (係数を上げるほど薄い大気でも星が消える。薄明で星を残したいので過大にしない。)
    // 係数は露出後の輝度に対して決めてある。露出は tonemap で掛かり、ここの exposed は
    // まだ露出前の値なので、u_ldr_exposure を掛けてから判定する。
    float lum = dot( exposed * u_ldr_exposure, MAPRAY_LUMA_WEIGHTS );
    float mask_alpha = clamp( 1.0 - exp( -lum * MAPRAY_STAR_MASK_GAIN ), 0.0, 1.0 );
    o_color = vec4( vec3( 0.0 ), mask_alpha );
#else
    // LDR 直描画時は tonemap パスが無いため、tonemap_composite.frag と同じ
    // tonemap + 出力ガンマ (露光込み) をここで適用して canvas に直接書く。
    if ( u_ldr_output ) {
        exposed = mapray_ldr_tonemap( exposed );
    }
    o_color = vec4( exposed, 1.0 );
#endif
}
