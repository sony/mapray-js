// 自動露出のために輝度を縮小し、重み付き平均を求める。
//
// 計算式は ae_downsample.frag に合わせる。MAPRAY_* 定数は ShaderConstants.wgslShaderConstants が供給する。

// 最初の縮小ステップで使う測光サンプルの格子 (FIRST_TAPS × FIRST_TAPS)。
const FIRST_TAPS : i32 = 4;


// (重み付き log 輝度, 重み, 明るいピクセルの log 輝度, 明るいピクセルの数)
fn log_lum_w( uv : vec2<f32> ) -> vec4<f32>
{
    let c = textureSampleLevel( u_source, u_source_sampler, uv, 0.0 ).rgb;
    let lum = dot( c, MAPRAY_LUMA_WEIGHTS ) * u_post.u_meter_scale;
    // いずれかの色成分が無限大または NaN のピクセルは測光から除く。
    let finite = all( abs( c ) <= vec3<f32>( MAPRAY_FP16_MAX ) );
    if ( !finite || lum < MAPRAY_AE_LUM_THRESHOLD ) { return vec4<f32>( 0.0 ); }
    let l = log( max( lum, 1e-4 ) );
    var hi = 0.0;
    if ( lum >= MAPRAY_AE_HIGHLIGHT_LEVEL ) { hi = 1.0; }
    return vec4<f32>( l, 1.0, l * hi, hi );
}


fn avg_rgba( uv : vec2<f32> ) -> vec4<f32>
{
    return textureSampleLevel( u_source, u_source_sampler, uv, 0.0 );
}


// 最初のステップ: 出力テクセルが覆う範囲を FIRST_TAPS² に等分し、各小ブロックの中心で測光する
fn metered_average( v_texcoord : vec2<f32> ) -> vec4<f32>
{
    var sum = vec4<f32>( 0.0 );
    for ( var y : i32 = 0; y < FIRST_TAPS; y = y + 1 ) {
        for ( var x : i32 = 0; x < FIRST_TAPS; x = x + 1 ) {
            let offset = ( ( vec2<f32>( f32( x ), f32( y ) ) + 0.5 ) / f32( FIRST_TAPS ) - 0.5 )
                       * u_post.u_dest_texel;
            sum += log_lum_w( v_texcoord + offset );
        }
    }
    return sum / f32( FIRST_TAPS * FIRST_TAPS );
}


@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    var v = vec4<f32>( 0.0 );
    if ( u_post.u_first > 0.5 ) {
        v = metered_average( v_texcoord );
    }
    else {
        let o = u_post.u_source_texel;
        v = 0.25 * ( avg_rgba( v_texcoord + vec2<f32>( -o.x, -o.y ) )
                   + avg_rgba( v_texcoord + vec2<f32>(  o.x, -o.y ) )
                   + avg_rgba( v_texcoord + vec2<f32>( -o.x,  o.y ) )
                   + avg_rgba( v_texcoord + vec2<f32>(  o.x,  o.y ) ) );
    }

    return v;
}
