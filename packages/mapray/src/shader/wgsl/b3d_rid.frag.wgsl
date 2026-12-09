// B3D の建物をピッキングする。RID とパレットインデックスを出力する。

#include "common/feature_id.wgsl"

struct B3dRidOutput {
    @location(0) rid   : vec4<f32>,
    @location(1) index : vec4<f32>,
};

@fragment
fn main( @location(0) @interpolate(flat) feature_index : f32 ) -> B3dRidOutput
{
    var out : B3dRidOutput;
    out.rid   = u_draw.u_rid;
    out.index = mapray_encode_feature_id( feature_index );
    return out;
}
