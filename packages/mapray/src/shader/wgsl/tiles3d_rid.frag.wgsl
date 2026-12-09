// 3D Tiles のピック (フラグメントシェーダ)。RID と feature ID の 2 出力。
// スタイルで非表示にした地物はピッキングの対象からも除外する。

#include "common/feature_id.wgsl"
#ifdef RID_FEATURE_STYLE
#include "common/feature_style.wgsl"
#endif

struct Tiles3DRidOutput {
    @location(0) rid     : vec4<f32>,
    @location(1) feature : vec4<f32>,
};

@fragment
fn main( @location(6) @interpolate(flat) feature_id : f32 ) -> Tiles3DRidOutput
{
#ifdef RID_FEATURE_STYLE
    if ( mapray_feature_style( u_feature_style, feature_id ).a <= 0.0 ) {
        discard;
    }
#endif
    var out : Tiles3DRidOutput;
    out.rid     = u_draw.u_rid;
    out.feature = mapray_encode_feature_id( feature_id );
    return out;
}
