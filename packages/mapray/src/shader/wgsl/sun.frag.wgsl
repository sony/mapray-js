// 太陽 (フラグメントシェーダ)。
// 出力は HDR 物理輝度なので、LDR 直描画では tonemap を掛ける。glow (u_legacy_glow) の v_color は表示色なので掛けない

#include "common/ldr_output.wgsl"

@fragment
fn main( @location(0) @interpolate(perspective, centroid) v_color : vec4<f32> ) -> @location(0) vec4<f32>
{
    var color = vec4<f32>( v_color.rgb * u_draw.u_disc_radiance, v_color.a );
    if ( u_ldr.u_ldr_output != 0u && u_draw.u_legacy_glow == 0u ) {
        color = vec4<f32>( mapray_ldr_tonemap( color.rgb ), color.a );
    }
    return color;
}
