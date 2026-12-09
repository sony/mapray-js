// ニア面を越えて光源側にある頂点の深度は、ニア面に合わせる。
// 頂点がクリップされて影が欠けるのを防ぐ。

#include "common/clip_space.wgsl"

fn mapray_shadow_caster_clip( clip : vec4<f32> ) -> vec4<f32>
{
    return mapray_clip_space( vec4<f32>( clip.xy, max( clip.z, -clip.w ), clip.w ) );
}
