// SymbolLayer のシンボル (頂点シェーダ)

#include "common/clip_space.wgsl"

#include "vectile/symbol_vertex.wgsl"

@vertex
fn main( @location(0) a_offset   : vec3<f32>,
         @location(1) a_texcoord : vec2<f32> ) -> SymbolVertex
{
    // ビュー座標変換と深度変位
    var view_pos = u_draw.u_obj_to_view * vec4<f32>( u_draw.u_position, 1.0 );
    view_pos = vec4<f32>( view_pos.xyz * ( 1.0 - a_offset.z * u_draw.u_sparam.z ), view_pos.w );

    // クリップ座標変換と XY 変位
    var clip_pos = u_view.u_view_to_clip * view_pos;
    clip_pos = vec4<f32>( clip_pos.xy + a_offset.xy * u_draw.u_sparam.xy * clip_pos.w, clip_pos.zw );

    var out : SymbolVertex;
    out.position = mapray_clip_space( clip_pos );
    out.texcoord = a_texcoord;
    return out;
}
