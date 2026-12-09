// 地表の影のキャスタ (頂点シェーダ)

#include "common/shadow_caster.wgsl"

@vertex
fn main( @location(0) a_position : vec4<f32> ) -> @builtin(position) vec4<f32>
{
    return mapray_shadow_caster_clip( u_draw.u_obj_to_clip * a_position );
}
