// 3D Tiles の影のキャスタ (頂点シェーダ)。スタイル付きは feature ID を、alphaMode MASK の切り抜きは α の入力を渡す

#include "common/shadow_caster.wgsl"

#if defined(DEPTH_ALPHA_CUTOFF) && defined(TEXTURE)
#define TILES3D_DEPTH_TEXCOORD
#endif
#if defined(DEPTH_ALPHA_CUTOFF) && defined(VERTEX_COLOR)
#define TILES3D_DEPTH_VERTEX_ALPHA
#endif

struct Tiles3DDepthVertex {
    @builtin(position)              position      : vec4<f32>,
#ifdef DEPTH_FEATURE_STYLE
    @location(0) @interpolate(flat) feature_id    : f32,
#endif
#ifdef TILES3D_DEPTH_TEXCOORD
    @location(1)                    base_texcoord : vec2<f32>,
#endif
#ifdef TILES3D_DEPTH_VERTEX_ALPHA
    @location(2)                    vertex_alpha  : f32,
#endif
};

@vertex
fn main( @location(0) a_position : vec4<f32>,
#if defined(DEPTH_FEATURE_STYLE) && !defined(TILES3D_NO_FEATURE_ID)
         @location(5) a_feature_id : f32,
#endif
#if defined(TILES3D_DEPTH_TEXCOORD) && !defined(BASE_COLOR_UV1) && !defined(TILES3D_NO_TEXCOORD)
         @location(2) a_texcoord : vec2<f32>,
#endif
#if defined(TILES3D_DEPTH_TEXCOORD) && defined(BASE_COLOR_UV1) && !defined(TILES3D_NO_TEXCOORD1)
         @location(3) a_texcoord1 : vec2<f32>,
#endif
#if defined(TILES3D_DEPTH_VERTEX_ALPHA) && !defined(TILES3D_NO_VERTEX_COLOR)
         @location(4) a_vertex_color : vec4<f32>,
#endif
       ) -> Tiles3DDepthVertex
{
    var out : Tiles3DDepthVertex;
    out.position = mapray_shadow_caster_clip( u_draw.u_obj_to_clip * a_position );
#ifdef DEPTH_FEATURE_STYLE
#ifndef TILES3D_NO_FEATURE_ID
    out.feature_id = a_feature_id;
#else
    out.feature_id = 0.0;
#endif
#endif
    // メッシュが持たない属性は、GL が補う既定値 (0, 0, 0, 1) と同じ値にする
#ifdef TILES3D_DEPTH_TEXCOORD
#if defined(BASE_COLOR_UV1) && !defined(TILES3D_NO_TEXCOORD1)
    out.base_texcoord = a_texcoord1;
#elif !defined(BASE_COLOR_UV1) && !defined(TILES3D_NO_TEXCOORD)
    out.base_texcoord = a_texcoord;
#else
    out.base_texcoord = vec2<f32>( 0.0 );
#endif
#endif
#ifdef TILES3D_DEPTH_VERTEX_ALPHA
#ifndef TILES3D_NO_VERTEX_COLOR
    out.vertex_alpha = a_vertex_color.a;
#else
    out.vertex_alpha = 1.0;
#endif
#endif
    return out;
}
