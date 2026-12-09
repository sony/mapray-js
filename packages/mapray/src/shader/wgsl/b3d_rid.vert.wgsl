// B3D の建物のピック (頂点シェーダ)。

#include "common/clip_space.wgsl"

struct B3dRidVertex {
    @builtin(position)              position      : vec4<f32>,
    // GL の flat は三角形の最後の頂点の値を使う。WebGPU は最初の頂点なので、`B3dBinary` が
    // WebGPU 向けに三角形の頂点を巡回させ、パレットインデックスを埋め込んだ頂点を先頭に置く
    @location(0) @interpolate(flat) feature_index : f32,
};

@vertex
fn main( @location(0) a_position      : vec4<f32>,
#ifndef B3D_NO_FEATURE_INDEX
         @location(1) a_feature_index : f32,
#endif
       ) -> B3dRidVertex
{
    var out : B3dRidVertex;
    out.position = mapray_clip_space( u_draw.u_obj_to_clip * a_position );
#ifndef B3D_NO_FEATURE_INDEX
    out.feature_index = a_feature_index;
#else
    out.feature_index = 0.0;
#endif
    return out;
}
