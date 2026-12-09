// Sky-View LUT — Hillaire 2020 Section 5.3.
// 192 × 108 RGBA16F。横方向 (u) はカメラ basis に対する uniform azimuth、
// 縦方向 (v) は地平線中心の非線形パラメタ化（地平線付近に解像度集中）。
// 出力: rgb = 単一散乱 + 多重散乱寄与の積分輝度、a = 1 - 平均透過率。
//
// 共通の uniform と関数は common/atmosphere_math.glsl にある (AtmosphereLUT.ts が前に結合する)。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform float u_mie_phase_g;
uniform float u_sun_illuminance;

uniform vec3  u_sun_direction;          // GOCS, normalized
uniform vec3  u_view_position_km;       // camera in atmosphere coords (planet center origin), km
uniform vec3  u_local_zenith;           // = normalize(view_position_km)
uniform vec3  u_local_forward;          // horizontal projection of camera forward (perp to zenith)
uniform vec3  u_local_right;            // = cross(forward, zenith)
uniform int   u_step_count;

// u_step_count の上限 MAPRAY_LUT_MAX_STEP_COUNT でループを括り、シェーダーが展開できる形を保つ。

// uv → world_dir (camera-aligned, uniform azimuth + Hillaire 非線形 horizon)
vec3 compute_world_dir( vec2 uv, float view_height ) {
    float v_horizon_sq = max( view_height * view_height - u_bottom_radius * u_bottom_radius, 0.0 );
    float v_horizon = sqrt( v_horizon_sq );
    float ground_to_horizon = acos( clamp( v_horizon / max( view_height, 1e-3 ), -1.0, 1.0 ) );
    float zenith_horizon_angle = MAPRAY_PI - ground_to_horizon;

    float cos_view_zenith;
    if ( uv.y < 0.5 ) {
        float coord = 1.0 - 2.0 * uv.y;
        cos_view_zenith = cos( zenith_horizon_angle * ( 1.0 - coord * coord ) );
    } else {
        float coord = 2.0 * uv.y - 1.0;
        cos_view_zenith = cos( zenith_horizon_angle + ground_to_horizon * coord * coord );
    }
    float sin_view_zenith = sqrt( max( 1.0 - cos_view_zenith * cos_view_zenith, 0.0 ) );

    // Uniform azimuth: camera forward を u=0.5 とする。
    float azimuth = ( uv.x - 0.5 ) * 2.0 * MAPRAY_PI;
    float ca = cos( azimuth );
    float sa = sin( azimuth );

    return cos_view_zenith * u_local_zenith
         + sin_view_zenith * ( ca * u_local_forward + sa * u_local_right );
}

void main() {
    vec2 uv = v_texcoord;
    float view_height = max( length( u_view_position_km ), u_bottom_radius + 0.001 );
    // 高度だけ下限で止めて位置を素のままにすると、地表下 (負の標高・丸め誤差) のカメラで
    // レイが地球の内側から出て、地表球との交差が全方向で最初に当たり空が黒くなる。
    vec3 world_pos = normalize( u_view_position_km ) * view_height;
    vec3 world_dir = compute_world_dir( uv, view_height );

    float t_top;
    if ( view_height >= u_top_radius ) {
        // 入口へ移動してから再交差すると、丸め誤差で入口を拾い直すことがある。
        vec2 interval = ray_sphere_interval( world_pos, world_dir, u_top_radius );
        t_top = interval.y - interval.x;
        if ( t_top <= 0.0 ) {
            o_color = vec4( 0.0, 0.0, 0.0, 1.0 );
            return;
        }
        world_pos += world_dir * interval.x;
    } else {
        t_top = ray_sphere_nearest( world_pos, world_dir, u_top_radius );
    }

    float t_bot = ray_sphere_nearest( world_pos, world_dir, u_bottom_radius );
    float t_max;
    bool intersects_ground = ( t_bot > 0.0 );
    if ( intersects_ground ) {
        t_max = ( t_top > 0.0 ) ? min( t_top, t_bot ) : t_bot;
    } else {
        t_max = ( t_top > 0.0 ) ? t_top : 0.0;
    }
    if ( t_max <= 0.0 ) {
        o_color = vec4( 0.0, 0.0, 0.0, 1.0 );
        return;
    }

    int steps = clamp( u_step_count, 4, MAPRAY_LUT_MAX_STEP_COUNT );
    float dt = t_max / float( steps );

    vec3 sun_dir = normalize( u_sun_direction );
    float cos_sun_view = dot( sun_dir, world_dir );
    float phase_r = rayleigh_phase( cos_sun_view );
    float phase_m = cornette_shanks( cos_sun_view, u_mie_phase_g );

    vec3 luminance = vec3( 0.0 );
    vec3 throughput = vec3( 1.0 );

    for ( int i = 0; i < MAPRAY_LUT_MAX_STEP_COUNT; i++ ) {
        if ( i >= steps ) break;
        float t = ( float( i ) + 0.5 ) * dt;

        vec3 sample_pos = world_pos + t * world_dir;
        float r_km = length( sample_pos );
        float h_km = r_km - u_bottom_radius;
        vec3 zenith = sample_pos / r_km;

        ScatterMedium m = calc_scatter_medium( h_km );
        vec3 sample_T = exp( -m.extinction * dt );

        float cos_sun_zenith = dot( sun_dir, zenith );
        vec3 T_sun = sample_transmittance_to_top( r_km, cos_sun_zenith );

        // 惑星影: 太陽が局所地平線より下なら地球に遮られる。r²−R² の差分は惑星スケール
        // (fp32) で桁落ちし、地表付近 (r≒R) でサンプル自身の接地点を誤って遮蔽してしまうので、
        // 地平線 cos との比較で判定する (atmosphere_ground.glsl の T_to_top と同じ形)。
        float shadow_ratio    = u_bottom_radius / max( r_km, 1e-3 );
        float cos_sun_horizon = -sqrt( max( 1.0 - shadow_ratio * shadow_ratio, 0.0 ) );
        float shadow = ( cos_sun_zenith < cos_sun_horizon ) ? 0.0 : 1.0;

        vec3 phase_scatter = m.mie_scattering * phase_m + m.rayleigh_scattering * phase_r;
        vec3 ms_lum = sample_multi_scattering( r_km, cos_sun_zenith );

        vec3 scattered = u_sun_illuminance * (
              shadow * T_sun * phase_scatter
            + ms_lum * m.scattering );

        vec3 inv_sigma = 1.0 / max( m.extinction, vec3( 1e-7 ) );
        vec3 integrated = ( scattered - scattered * sample_T ) * inv_sigma;
        luminance += throughput * integrated;
        throughput *= sample_T;
    }

    float trans_scalar = clamp( ( throughput.r + throughput.g + throughput.b ) / 3.0, 0.0, 1.0 );
    o_color = vec4( luminance, 1.0 - trans_scalar );
}
