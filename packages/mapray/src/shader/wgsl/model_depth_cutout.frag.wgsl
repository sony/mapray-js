// alphaMode MASK の glTF のキャスタの深度 (フラグメントシェーダ)。ModelPipeline の DEPTH_CUTOUT_FS_ES3 の WGSL 実装
//
// α の合成は model.frag の base color と同じ (base_color.a × baseColorTexture.a × インスタンスカラーの a。頂点カラーは α に乗算しない)。

#include "model_depth_vertex.wgsl"

@fragment
fn main( in : ModelDepthVertex )
{
    var alpha = u_draw.u_base_color.a;
#ifdef TEXTURE
#ifdef HAS_TEXCOORD_1
    let uv = select( in.v_texcoord, in.v_texcoord1, u_draw.u_base_uv_set == 1 );
#else
    let uv = in.v_texcoord;
#endif
    alpha *= textureSample( u_base_image, u_base_image_sampler, ( u_draw.u_base_uv_xform * vec3<f32>( uv, 1.0 ) ).xy ).a;
#endif
#ifdef HAS_INSTANCING
    alpha *= in.v_instance_color.a;
#endif
    if ( alpha < u_draw.u_alpha_cutoff ) {
        discard;
    }
}
