// 空気遠近 LUT (Hillaire 2020 5.4 節)。
// 出力: rgb は線形散乱光、a は平均透過率。

#include "common/atmosphere_math.wgsl"

// 視線が地表と交差した後も積分する距離 (km)。
const GROUND_EXTEND_KM = 300.0;


@fragment
fn main( @builtin(position) frag_coord : vec4<f32> ) -> @location(0) vec4<f32>
{
    // アトラス格子: 列×行に layer をタイリングし 1 パスで描画する
    let col = i32( frag_coord.x / u_draw.u_block_width );
    let row = i32( frag_coord.y / u_draw.u_block_width );
    let layer_index = row * u_draw.u_cols + col;
    let local_x = frag_coord.x - f32( col ) * u_draw.u_block_width;
    let local_y = frag_coord.y - f32( row ) * u_draw.u_block_width;

    // ブロック内ピクセルを画面 UV に変換する (padding ピクセルは clamp で端を複製)
    let screen_uv_x = clamp( ( local_x - u_draw.u_pad_pixels ) / u_draw.u_tile_width, 0.0, 1.0 );
    // y は反転しない。読む側 (`atmosphere_ground`) は GL と同じ向き (原点が左下) の画面座標をそのままテクセル行に
    // 対応付けるので、`frag_coord.y` = テクセル行で GL の実装と同じ式にしないと画面の上下が逆の視線になる
    let screen_uv_y = clamp( ( local_y - u_draw.u_pad_pixels ) / u_draw.u_tile_width, 0.0, 1.0 );

    let dir_bot = mix( u_draw.u_corner_00, u_draw.u_corner_10, screen_uv_x );
    let dir_top = mix( u_draw.u_corner_01, u_draw.u_corner_11, screen_uv_x );
    let ray_dir = normalize( mix( dir_bot, dir_top, screen_uv_y ) );

    // レイヤー i の二乗分布深度。t_far は大気入口を起点とした路長
    let w_i   = ( f32( layer_index ) + 0.5 ) / f32( u_draw.u_layer_count );
    let t_far = w_i * w_i * u_draw.u_max_distance_km;

    var world_pos = u_draw.u_view_position_km;
    let sun_dir   = normalize( u_draw.u_sun_direction );

    let view_height = length( world_pos );
    var t_top : f32;
    if ( view_height >= u_draw.u_top_radius ) {
        // LUT の参照側も実際の大気上端を路長の起点にする。
        let interval = ray_sphere_interval( world_pos, ray_dir, u_draw.u_top_radius );
        t_top = interval.y - interval.x;
        if ( t_top <= 0.0 ) {
            return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
        }
        world_pos += ray_dir * interval.x;
    }
    else {
        t_top = ray_sphere_nearest( world_pos, ray_dir, u_draw.u_top_radius );
    }

    // 大気上端 (出口) までの距離。地面ヒット後も GROUND_EXTEND_KM まで積分を延長する
    let t_bot = ray_sphere_nearest( world_pos, ray_dir, u_draw.u_bottom_radius );
    var t_atm = 0.0;
    if ( t_top > 0.0 ) { t_atm = t_top; }

    if ( t_bot > 0.0 ) {
        t_atm = min( t_atm, t_bot + GROUND_EXTEND_KM );
    }
    let t_max = min( t_far, t_atm );

    if ( t_max <= 0.0 ) {
        return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
    }

    // 品質プリセットで遠方レイヤーのレイマーチ回数を抑える
    var steps = ( layer_index + 1 ) * 2;
    steps = min( steps, clamp( u_draw.u_step_count, 1, MAPRAY_LUT_MAX_STEP_COUNT ) );

    let dt = t_max / f32( steps );
    let cos_sun_view = dot( sun_dir, ray_dir );
    let phase_r = rayleigh_phase( cos_sun_view );
    let phase_m = cornette_shanks( cos_sun_view, u_draw.u_mie_phase_g );

    var luminance  = vec3<f32>( 0.0 );
    var throughput = vec3<f32>( 1.0 );

    // 中点則: サンプル位置 (i+0.5)·dt × 重み dt
    for ( var i : i32 = 0; i < MAPRAY_LUT_MAX_STEP_COUNT; i = i + 1 ) {
        if ( i >= steps ) { break; }
        let t = ( f32( i ) + 0.5 ) * dt;

        let sample_pos = world_pos + t * ray_dir;
        let r_km = length( sample_pos );
        // 地面延長部 (r < bottom) のサンプルは海面密度に飽和させる
        let h_km   = max( r_km - u_draw.u_bottom_radius, 0.0 );
        let zenith = sample_pos / r_km;

        let m = calc_scatter_medium( h_km );
        let sample_T = exp( -m.extinction * dt );

        let cos_sun_zenith = dot( sun_dir, zenith );
        let T_sun = sample_transmittance_to_top( r_km, cos_sun_zenith );

        // 惑星影: 地平線 cos との比較で判定 (r²−R² の桁落ち回避)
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

    // 出力 alpha は透過率。消費側で base * trans + inscatter に使う
    let trans_scalar = clamp( ( throughput.r + throughput.g + throughput.b ) / 3.0, 0.0, 1.0 );
    return vec4<f32>( luminance, trans_scalar );
}
