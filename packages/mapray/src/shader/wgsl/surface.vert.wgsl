// 地表 (頂点シェーダ)。テクスチャ座標 / LOD 間の補間と、LUT 用の GOCS 位置・smooth normal を出力する。
//
// uniform 構造体と `u_draw` の宣言は UniformBufferFormat.toWgslStruct() がプリアンブルに置く。

#include "common/clip_space.wgsl"

#ifdef USE_SMOOTH_NORMAL
#include "common/packed_normal.wgsl"
#endif

#include "surface_vertex.wgsl"


#ifdef NIGHTIMAGE
#include "common/sigmoid.wgsl"
#endif

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_uv       : vec2<f32>
#ifdef USE_SMOOTH_NORMAL
         , @location(3) a_normal : u32
#endif
       ) -> SurfaceVertex
{
    var out : SurfaceVertex;

    out.position = mapray_clip_space( u_draw.u_obj_to_clip * a_position );

    out.texcoord_hi   = u_draw.u_texcoord_rect_hi.xy + u_draw.u_texcoord_rect_hi.zw * a_uv;
    out.texcoord_lo   = u_draw.u_texcoord_rect_lo.xy + u_draw.u_texcoord_rect_lo.zw * a_uv;
    out.texcoord_mask = a_uv;

    out.gocs_position = ( u_draw.u_lut_obj_to_gocs * a_position ).xyz;
    out.view_position = ( u_draw.u_obj_to_view * a_position ).xyz;

#ifdef USE_SMOOTH_NORMAL
    // 位置は flake-center 平行移動なので、方向ベクトル (w=0) は GOCS フレームへ純粋回転で写る
    let normal = mapray_unpack_normal( a_normal );
    out.gocs_normal = normalize( ( u_draw.u_lut_obj_to_gocs * vec4<f32>( normal, 0.0 ) ).xyz );
#endif

    let lod_u0 = mix( u_draw.u_corner_lod.x, u_draw.u_corner_lod.y, a_uv.x );
    let lod_u1 = mix( u_draw.u_corner_lod.z, u_draw.u_corner_lod.w, a_uv.x );
    out.lod    = mix( lod_u0, lod_u1, a_uv.y );

#ifdef NIGHTIMAGE
    let ground_vector = normalize( ( u_draw.u_obj_to_gocs * a_position ).xyz );
    let dir = dot( ground_vector, u_view.u_sun_direction );
    let sun_opacity = 1.0 - sigmoid( MAPRAY_TERMINATOR_SIGMOID_GAIN, dir );
    out.opacity = sun_opacity * u_draw.u_opacity;
#elif defined(OPACITY_BY_DISTANCE)
    let vertex_position = ( u_draw.u_obj_to_gocs * a_position ).xyz;
    out.camera_distance = length( vertex_position - u_view.u_camera_position );
#endif

    return out;
}
