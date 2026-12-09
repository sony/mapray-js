// 多角形 (フラグメントシェーダ、地表クランプ対応)。

#include "polygon2_vertex.wgsl"

@fragment
fn main( in : Polygon2Vertex ) -> @location(0) vec4<f32>
{
    // 地表だけ / 構造物だけに貼るとき、どちらが手前かを深度で判定する。
    // 両方に貼るときは判定が無いので何も読まない。
#ifndef GROUND_AND_STRUCTURE
    let at = vec2<i32>( in.position.xy );
    let ground_depth    = textureLoad( u_ground_texture,    at, 0 ).r;
    let structure_depth = textureLoad( u_structure_texture, at, 0 ).r;
#endif

#ifdef GROUND
    if ( ground_depth > structure_depth ) {
        discard;
    }
#endif

#ifdef STRUCTURE
    if ( ground_depth <= structure_depth ) {
        discard;
    }
#endif

#ifdef RID
    return u_draw.u_rid;
#else
    let color   = u_draw.u_color.xyz * in.lit_diffuse;
    let opacity = u_draw.u_color.w;
    return vec4<f32>( color * u_view.u_display_to_scene, opacity );
#endif
}
