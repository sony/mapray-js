// 泡マップの更新パス (water_foam.frag の WGSL 実装)。波の場は common/water_wave.wgsl を可視の水面と共有する。
// uniform 構造体 (`u_draw`) とテクスチャの宣言はプリアンブルにある。

#include "common/water_wave.wgsl"

#include "water_foam_vertex.wgsl"

@fragment
fn main( in : WaterFoamVertex ) -> @location(0) vec4<f32>
{
    let p2   = u_draw.u_patch_origin + in.uv * u_draw.u_patch_size;
    let p_ag = p2.x * u_draw.u_f_ag + p2.y * u_draw.u_s_ag + u_draw.u_plane_offset * u_draw.u_n_ag;

    // --- いま砕けている所 ---
    var hb : f32;
    var sigma2 : f32;
    var surf : f32;
    var crest_curv : f32;
    var group : f32;
    var hess : vec3<f32>;
    // 汀線経路は使わない (浅水砕波は下で自前でサンプリングする) ので、水深は「不明」で渡す。
    let hg = waterWaveAt( p2, p_ag, u_draw.u_f_ag, u_draw.u_s_ag, u_draw.u_texel, u_draw.u_texel,
                          vec4<f32>( 0.0, 0.0, 1.0, 0.0 ), 0.0, false,
                          &hb, &sigma2, &hess, &surf, &crest_curv, &group );

    var crest : f32;
    var steep : f32;
    foamCrestSteep( hg, crest_curv, u_draw.u_foam_crest, u_draw.u_foam_slope, &crest, &steep );

    let open = steep * crest * mix( 1.0 - u_draw.u_foam_group, 1.0, group * group );

    var shoal = 0.0;
    if ( u_draw.u_foam_use_shore != 0u ) {
        var suv : vec2<f32>;
        if ( shoreUVFromRel( p_ag - u_draw.u_shore_rel_origin, &suv ) ) {
            let t     = shoreMapFetch( suv );
            let depth = shoreDepthOf( t.a );
            if ( depth > 0.0 && ( t.z < 1.0 || u_draw.u_foam_seabed_real != 0u ) ) {
                let ratio = u_draw.u_wave_height / max( depth, 0.05 );
                shoal = smoothstep( 0.7 * u_draw.u_foam_break_ratio, u_draw.u_foam_break_ratio, ratio );
            }
        }
    }

    let gen = vec2<f32>( open, shoal * crest );

    // --- 前フレームの泡を流す ---
    // 分岐の中でサンプリングするので textureSample は使えない。ミップは無いので level 0 で同じ
    var prev = vec2<f32>( 0.0 );
    if ( u_draw.u_has_prev != 0u ) {
        let src = ( p2 - u_draw.u_flow * u_draw.u_dt - u_draw.u_prev_origin ) / u_draw.u_prev_size;
        if ( all( src >= vec2<f32>( 0.0 ) ) && all( src <= vec2<f32>( 1.0 ) ) ) {
            prev = textureSampleLevel( u_prev, u_prev_sampler, src, 0.0 ).rg;
        }
    }

    // 1 回に最低 1 LSB 減らす理由は water_foam.frag
    var decayed = prev * exp( -u_draw.u_dt / max( u_draw.u_foam_life, 0.05 ) );
    decayed = max( min( decayed, prev - step( 1e-6, u_draw.u_dt ) / 255.0 ), vec2<f32>( 0.0 ) );
    let foam = decayed + gen * u_draw.u_dt / max( u_draw.u_foam_rise, 0.05 );

    return vec4<f32>( clamp( foam, vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ), 0.0, 1.0 );
}
