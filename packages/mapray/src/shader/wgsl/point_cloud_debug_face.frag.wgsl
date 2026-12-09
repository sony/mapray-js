// 点群デバッグ表示の面 (フラグメントシェーダ)
//
// point_cloud_debug_face.frag の WGSL 実装。3 ピクセルおきの点で塗る。

#include "common/frag_coord.wgsl"

@fragment
fn main( @builtin(position) frag_coord : vec4<f32> ) -> @location(0) vec4<f32>
{
    // gl_FragCoord is bottom-origin. Convert before the 3px stipple.
    let gl_frag = mapray_gl_frag_coord( frag_coord, u_draw.u_viewport_height );
    if ( gl_frag.x % 3.0 < 1.0 && gl_frag.y % 3.0 < 1.0 ) {
        return vec4<f32>( u_draw.u_color.xyz * u_draw.u_display_to_scene, 1.0 );
    }
    discard;
    return vec4<f32>( 0.0 );
}
