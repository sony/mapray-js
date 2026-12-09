// 3D Tiles の影のキャスタ (フラグメントシェーダ)。深度だけを書く。
// alphaMode が MASK のときは、通常描画と同じアルファ値と alphaCutoff でピクセルを除外する。
// スタイルで非表示にした地物も深度を書き込まない。

#ifdef DEPTH_FEATURE_STYLE
#include "common/feature_style.wgsl"
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(TEXTURE) && defined(TEXTURE_TRANSFORM)
#include "common/tiles3d_uv_transform.wgsl"
#endif

@fragment
fn main(
#ifdef DEPTH_FEATURE_STYLE
         @location(0) @interpolate(flat) feature_id : f32,
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(TEXTURE)
         @location(1) base_texcoord : vec2<f32>,
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(VERTEX_COLOR)
         @location(2) vertex_alpha : f32,
#endif
       )
{
#ifdef DEPTH_ALPHA_CUTOFF
    var alpha = u_draw.u_base_color.a;
#ifdef TEXTURE
#ifdef TEXTURE_TRANSFORM
    let uv = tiles3d_transform_uv( base_texcoord, u_draw.u_base_color_uv_xform, u_draw.u_base_color_uv_offset );
#else
    let uv = base_texcoord;
#endif
    alpha *= textureSample( u_teximage, u_teximage_sampler, uv ).a;
#endif
#ifdef VERTEX_COLOR
    alpha *= vertex_alpha;
#endif
    if ( alpha < u_draw.u_alpha_cutoff ) {
        discard;
    }
#endif
#ifdef DEPTH_FEATURE_STYLE
    if ( mapray_feature_style( u_feature_style, feature_id ).a <= 0.0 ) {
        discard;
    }
#endif
}
