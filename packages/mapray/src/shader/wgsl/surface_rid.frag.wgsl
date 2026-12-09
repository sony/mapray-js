// 地表のピッキング用の ID 描画 (フラグメントシェーダ)
//
// surface_rid.frag の WGSL 実装。マスク画像が非 0 のピクセルは落とす。

struct SurfaceVertex {
    @builtin(position) position      : vec4<f32>,
    @location(0)       texcoord_hi   : vec2<f32>,
    @location(1)       texcoord_lo   : vec2<f32>,
    @location(2)       texcoord_mask : vec2<f32>,
    @location(3)       lod           : f32,
    @location(4)       gocs_position : vec3<f32>,
};

@fragment
fn main( in : SurfaceVertex ) -> @location(0) vec4<f32>
{
    let color_mask = textureSample( u_image_mask, u_image_mask_sampler, in.texcoord_mask );

    if ( color_mask.x != 0.0 ) {
        discard;
    }
    return u_draw.u_rid;
}
