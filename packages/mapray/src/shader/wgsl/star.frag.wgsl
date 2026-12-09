// 恒星 (フラグメントシェーダ)
//
// star.frag の WGSL 実装。`gl_PointCoord` は頂点シェーダが配る。

#include "common/ldr_output.wgsl"

@fragment
fn main( @location(0) v_color : vec3<f32>,
         @location(1) v_coord : vec2<f32> ) -> @location(0) vec4<f32>
{
    let p = 2.0 * v_coord - 1.0;
    let z = 1.0 - dot( p, p );
    if ( z < 0.0 ) {
        discard;
    }

    var len = 1.0 - sqrt( p.x * p.x + p.y * p.y );
    len = pow( len, 3.0 );
    var rgb = v_color * len;
    if ( u_ldr.u_ldr_output != 0u ) {
        rgb = mapray_ldr_tonemap( rgb );
    }
    return vec4<f32>( rgb, 1.0 );
}
