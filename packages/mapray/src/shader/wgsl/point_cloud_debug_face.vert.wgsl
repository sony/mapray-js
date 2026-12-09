// 点群デバッグ表示の面 (頂点シェーダ)
// GLSL が varying `pos` へ入れる未初期化の gl_Position は、読み手がいないので持たない。

#include "common/clip_space.wgsl"

@vertex
fn main( @location(0) a_position : vec4<f32> ) -> @builtin(position) vec4<f32>
{
    return mapray_clip_space( u_draw.u_obj_to_clip * a_position );
}
