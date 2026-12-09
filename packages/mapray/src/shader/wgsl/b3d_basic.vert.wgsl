// B3D の建物 (頂点シェーダ)。

#include "common/clip_space.wgsl"

#include "b3d_basic_vertex.wgsl"

// 法線とテクスチャ座標の無いタイルがある。WebGPU は宣言した属性が配置に全部要るので、無い分は宣言しない。
// 既定は「両方あり」で、無いときだけ `B3dPipeline` が define を立てる。
// 法線が無いときに 0 を normalize すると NaN になり、HDR の bloom で周りへ広がるので、向きを決め打ちにする (GLSL と同じ)
@vertex
fn main( @location(0) a_position : vec4<f32>,
#ifndef B3D_NO_NORMAL
         @location(1) a_normal   : vec3<f32>,
#endif
#ifndef B3D_NO_TEXCOORD
         @location(2) a_texcoord : vec2<f32>,
#endif
       ) -> B3dVertex
{
#ifndef B3D_NO_TEXCOORD
    let texcoord_in = a_texcoord;
#else
    let texcoord_in = vec2<f32>( 0.0 );
#endif

    var out : B3dVertex;
    out.position = mapray_clip_space( u_draw.u_obj_to_clip * a_position );

    out.texcoord = texcoord_in;

    out.gocs_position = ( u_draw.u_obj_to_gocs * a_position ).xyz;
    out.view_position = ( u_draw.u_obj_to_view * a_position ).xyz;

#ifndef B3D_NO_NORMAL
    out.normal      = normalize( ( u_draw.u_obj_to_view * vec4<f32>( a_normal, 0.0 ) ).xyz );
    out.gocs_normal = normalize( ( u_draw.u_obj_to_gocs * vec4<f32>( a_normal, 0.0 ) ).xyz );
#else
    // カメラへ向く面、GOCS では鉛直上向き (地心から外向き)
    out.normal      = vec3<f32>( 0.0, 0.0, 1.0 );
    out.gocs_normal = normalize( out.gocs_position );
#endif
    return out;
}
