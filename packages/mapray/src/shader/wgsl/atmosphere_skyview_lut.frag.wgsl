// SkyView LUT (Hillaire 2020 §5.3)。
// 出力: rgb = 単一散乱 + 多重散乱寄与の積分輝度、a = 1 - 平均透過率。

#include "common/atmosphere_math.wgsl"


// uv → world_dir (camera-aligned, uniform azimuth + Hillaire 非線形 horizon)
fn compute_world_dir( uv : vec2<f32>, view_height : f32 ) -> vec3<f32>
{
    let v_horizon_sq = max( view_height * view_height
                          - u_draw.u_bottom_radius * u_draw.u_bottom_radius, 0.0 );
    let v_horizon = sqrt( v_horizon_sq );
    let ground_to_horizon = acos( clamp( v_horizon / max( view_height, 1e-3 ), -1.0, 1.0 ) );
    let zenith_horizon_angle = MAPRAY_PI - ground_to_horizon;

    var cos_view_zenith = 0.0;
    if ( uv.y < 0.5 ) {
        // 空 (地平線より上)
        let coord = 1.0 - 2.0 * uv.y;
        cos_view_zenith = cos( zenith_horizon_angle * ( 1.0 - coord * coord ) );
    }
    else {
        // 地面側
        let coord = 2.0 * uv.y - 1.0;
        cos_view_zenith = cos( zenith_horizon_angle + ground_to_horizon * coord * coord );
    }
    let sin_view_zenith = sqrt( max( 1.0 - cos_view_zenith * cos_view_zenith, 0.0 ) );

    // Uniform azimuth: camera forward を u=0.5 とする
    let azimuth = ( uv.x - 0.5 ) * 2.0 * MAPRAY_PI;
    let ca = cos( azimuth );
    let sa = sin( azimuth );

    return cos_view_zenith * u_draw.u_local_zenith
         + sin_view_zenith * ( ca * u_draw.u_local_forward + sa * u_draw.u_local_right );
}


@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let uv = v_texcoord;
    let view_height = max( length( u_draw.u_view_position_km ), u_draw.u_bottom_radius + 0.001 );
    // 高度だけ下限で止めて位置を生のままにすると、地表下 (負の標高・丸め誤差) のカメラで
    // レイが地球の内側から出て、地表球との交差が全方向で最初に当たり空が黒くなる。
    var world_pos = normalize( u_draw.u_view_position_km ) * view_height;
    let world_dir = compute_world_dir( uv, view_height );

    var t_top : f32;
    if ( view_height >= u_draw.u_top_radius ) {
        // 入口へ移動してから再交差すると、丸め誤差で入口を拾い直すことがある。
        let interval = ray_sphere_interval( world_pos, world_dir, u_draw.u_top_radius );
        t_top = interval.y - interval.x;
        if ( t_top <= 0.0 ) {
            return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
        }
        world_pos += world_dir * interval.x;
    }
    else {
        t_top = ray_sphere_nearest( world_pos, world_dir, u_draw.u_top_radius );
    }

    let t_bot = ray_sphere_nearest( world_pos, world_dir, u_draw.u_bottom_radius );
    var t_max = 0.0;
    let intersects_ground = ( t_bot > 0.0 );
    if ( intersects_ground ) {
        if ( t_top > 0.0 ) { t_max = min( t_top, t_bot ); } else { t_max = t_bot; }
    }
    else {
        if ( t_top > 0.0 ) { t_max = t_top; } else { t_max = 0.0; }
    }
    if ( t_max <= 0.0 ) {
        return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
    }

    let steps = clamp( u_draw.u_step_count, 4, MAPRAY_LUT_MAX_STEP_COUNT );
    let dt = t_max / f32( steps );

    let sun_dir = normalize( u_draw.u_sun_direction );
    let cos_sun_view = dot( sun_dir, world_dir );
    let phase_r = rayleigh_phase( cos_sun_view );
    let phase_m = cornette_shanks( cos_sun_view, u_draw.u_mie_phase_g );

    var luminance  = vec3<f32>( 0.0 );
    var throughput = vec3<f32>( 1.0 );

    // 中点則: サンプル位置 (i+0.5)·dt × 重み dt
    for ( var i : i32 = 0; i < MAPRAY_LUT_MAX_STEP_COUNT; i = i + 1 ) {
        if ( i >= steps ) { break; }
        let t = ( f32( i ) + 0.5 ) * dt;

        let sample_pos = world_pos + t * world_dir;
        let r_km   = length( sample_pos );
        let h_km   = r_km - u_draw.u_bottom_radius;
        let zenith = sample_pos / r_km;

        let m = calc_scatter_medium( h_km );
        let sample_T = exp( -m.extinction * dt );

        let cos_sun_zenith = dot( sun_dir, zenith );
        let T_sun = sample_transmittance_to_top( r_km, cos_sun_zenith );

        // 惑星の影は、天頂角の余弦を地平線の値と比較して求める。これで r²−R² の桁落ちを避ける。
        let shadow_ratio    = u_draw.u_bottom_radius / max( r_km, 1e-3 );
        let cos_sun_horizon = -sqrt( max( 1.0 - shadow_ratio * shadow_ratio, 0.0 ) );
        var shadow = 1.0;
        if ( cos_sun_zenith < cos_sun_horizon ) { shadow = 0.0; }

        let phase_scatter = m.mie_scattering * phase_m + m.rayleigh_scattering * phase_r;
        let ms_lum = sample_multi_scattering( r_km, cos_sun_zenith );

        let scattered = u_draw.u_sun_illuminance * (
              shadow * T_sun * phase_scatter
            + ms_lum * m.scattering );

        let inv_sigma = vec3<f32>( 1.0 ) / max( m.extinction, vec3<f32>( 1e-7 ) );
        let integrated = ( scattered - scattered * sample_T ) * inv_sigma;
        luminance += throughput * integrated;
        throughput *= sample_T;
    }

    let trans_scalar = clamp( ( throughput.r + throughput.g + throughput.b ) / 3.0, 0.0, 1.0 );
    return vec4<f32>( luminance, 1.0 - trans_scalar );
}
