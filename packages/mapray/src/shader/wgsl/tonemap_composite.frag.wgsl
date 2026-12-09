// HDR の色にトーンマッピングと出力ガンマを適用する。計算式は tonemap_composite.frag に合わせる。

#include "common/frag_coord.wgsl"

// MAPRAY_* 定数 (白色点、ACES の行列と係数、PBR Neutral の定数) は ShaderConstants.wgslShaderConstants が供給する。

// ACES filmic fit (Stephen Hill, MJP "BakingLab", MIT License。帰属表示は third_party/LICENSES.md)。


fn aces_rrt_odt_fit( v : vec3<f32> ) -> vec3<f32>
{
    let a = v * ( v + MAPRAY_ACES_FIT_A ) - MAPRAY_ACES_FIT_B;
    let b = v * ( MAPRAY_ACES_FIT_C * v + MAPRAY_ACES_FIT_D ) + MAPRAY_ACES_FIT_E;
    return a / b;
}


// Khronos PBR Neutral。帰属表示は third_party/LICENSES.md。
// common/ldr_output と同じ式を保つこと。

fn pbr_neutral( color : vec3<f32> ) -> vec3<f32>
{
    var c = color;
    let x = min( c.r, min( c.g, c.b ) );
    var offset = MAPRAY_PBR_NEUTRAL_OFFSET;
    if ( x < MAPRAY_PBR_NEUTRAL_TOE ) { offset = x - MAPRAY_PBR_NEUTRAL_TOE_CURVE * x * x; }
    c -= offset;
    let peak = max( c.r, max( c.g, c.b ) );
    if ( peak < MAPRAY_PBR_NEUTRAL_START ) { return c; }
    let d = 1.0 - MAPRAY_PBR_NEUTRAL_START;
    let new_peak = 1.0 - d * d / ( peak + d - MAPRAY_PBR_NEUTRAL_START );
    c *= new_peak / peak;
    let g = 1.0 - 1.0 / ( MAPRAY_PBR_NEUTRAL_DESAT * ( peak - new_peak ) + 1.0 );
    return mix( c, vec3<f32>( new_peak ), g );
}


@fragment
fn main( @builtin(position) frag_coord : vec4<f32>,
         @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    // 無限大は有限値に丸め、ACES の有理式で NaN が生じるのを防ぐ。地図の色を復元した際に生じる負値は保持する。
    let hdr    = clamp( textureSampleLevel( u_hdr_texture,    u_hdr_texture_sampler,    v_texcoord, 0.0 ).rgb,
                        vec3<f32>( -MAPRAY_FP16_MAX ), vec3<f32>( MAPRAY_FP16_MAX ) );
    let bloom  = clamp( textureSampleLevel( u_bloom_texture,  u_bloom_texture_sampler,  v_texcoord, 0.0 ).rgb,
                        vec3<f32>( -MAPRAY_FP16_MAX ), vec3<f32>( MAPRAY_FP16_MAX ) );
    let shafts = clamp( textureSampleLevel( u_shafts_texture, u_shafts_texture_sampler, v_texcoord, 0.0 ).rgb,
                        vec3<f32>( -MAPRAY_FP16_MAX ), vec3<f32>( MAPRAY_FP16_MAX ) );

    var ae_mult = 1.0;
    if ( u_post.u_auto_exposure > 0.5 ) {
        let avg_lum = exp( textureSampleLevel( u_adapted_lum, u_adapted_lum_sampler,
                                               vec2<f32>( 0.5 ), 0.0 ).r );
        ae_mult = clamp( u_post.u_ae_params.x / max( avg_lum, 1e-4 ),
                         u_post.u_ae_params.y, u_post.u_ae_params.z );
    }

    let combined = ( hdr
                   + bloom  * u_post.u_bloom_intensity
                   + shafts * u_post.u_shafts_intensity ) * ( u_post.u_exposure * ae_mult );

        var ldr = vec3<f32>( 0.0 );
    if ( u_post.u_tonemap_mode == MAPRAY_TONEMAP_MODE_ACES ) {
        ldr = clamp( MAPRAY_ACES_OUTPUT_MAT * aces_rrt_odt_fit( MAPRAY_ACES_INPUT_MAT * combined ),
                     vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
    }
    else if ( u_post.u_tonemap_mode == MAPRAY_TONEMAP_MODE_PBR_NEUTRAL ) {
        ldr = clamp( pbr_neutral( combined * MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH ),
                     vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
    }
    else {
        ldr = vec3<f32>( 1.0 ) - exp( -combined / MAPRAY_TONEMAP_WHITE_POINT );
    }

    if ( u_post.u_tonemap_gamma != 0u ) {
        // 1-exp は負の入力 (負の光度の局所光源など) で負を返す。WGSL の pow は底が負だと結果が不定なので、符号を保って変換する
        ldr = sign( ldr ) * pow( abs( ldr ), vec3<f32>( 1.0 / 2.2 ) );
    }

    // 8 ビット出力のバンディングを抑えるため、±0.5 LSB の 4×4 Bayer ディザを加える。
    var bayer4x4 = array<f32,16>(
         0.0,  8.0,  2.0, 10.0,
        12.0,  4.0, 14.0,  6.0,
         3.0, 11.0,  1.0,  9.0,
        15.0,  7.0, 13.0,  5.0 );
    // 表の行は GL と同じ向き (原点が左下) のピクセル座標で参照する
    let dp = vec2<i32>( mapray_gl_frag_coord( frag_coord, f32( textureDimensions( u_hdr_texture ).y ) ) ) & vec2<i32>( 3 );
    let bayer = ( bayer4x4[ dp.y * 4 + dp.x ] + 0.5 ) / 16.0 - 0.5;
    ldr += bayer * ( 1.0 / 255.0 );

    return vec4<f32>( ldr, 1.0 );
}
