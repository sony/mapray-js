// 自動露出を時間方向になめらかに更新するパス (1×1)。
//
// 計算式は ae_adapt.frag に合わせる。MAPRAY_* 定数は ShaderConstants.wgslShaderConstants が供給する。

@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let cw = textureSampleLevel( u_current, u_current_sampler, vec2<f32>( 0.5 ), 0.0 );
    var cur = ( cw.x + MAPRAY_AE_PRIOR_WEIGHT * u_post.u_neutral_loglum ) / ( cw.y + MAPRAY_AE_PRIOR_WEIGHT );
    var dark = 1.0;
    if ( cur < u_post.u_neutral_loglum ) { dark = u_post.u_dark_compensation; }
    cur = u_post.u_neutral_loglum + ( cur - u_post.u_neutral_loglum ) * dark;
    if ( u_post.u_highlight_protection > 0.5 && cw.w > 0.0 ) {
        // 明るいピクセルの平均を MAPRAY_AE_HIGHLIGHT_LEVEL に収める露出に対応する、平均対数輝度を求める。
        let hl     = cw.z / cw.w + u_post.u_neutral_loglum - log( MAPRAY_AE_HIGHLIGHT_LEVEL );
        let weight = clamp( cw.w / MAPRAY_AE_HIGHLIGHT_FULL_COVERAGE, 0.0, 1.0 );
        cur += weight * clamp( hl - cur, 0.0, MAPRAY_AE_HIGHLIGHT_MAX_PULL_EV * log( 2.0 ) );
    }
    let prev = textureSampleLevel( u_previous, u_previous_sampler, vec2<f32>( 0.5 ), 0.0 ).r;
    // 前フレームの値が無限大または NaN なら、今のフレームの値で初期化する。
    var adapted = cur;
    if ( abs( prev ) <= MAPRAY_FP16_MAX ) { adapted = mix( prev, cur, u_post.u_blend ); }
    return vec4<f32>( adapted, 0.0, 0.0, 1.0 );
}
