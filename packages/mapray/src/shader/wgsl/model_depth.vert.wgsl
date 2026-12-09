// glTF の影のキャスタの深度 (頂点シェーダ)。ModelPipeline の深度の GLSL (素・スキン・インスタンス・切り抜き) の WGSL 実装
//
// フックのバリアントは WGSL を持たない。モーフは GLSL の深度のバリアントと同じく扱わない。

#include "common/shadow_caster.wgsl"
#include "model_position.wgsl"

struct ModelDepthAttributes {
    @location(0)  a_position : vec3<f32>,
#ifdef HAS_SKIN
    @location(6)  a_joint : vec4<u32>,
    @location(7)  a_weight : vec4<f32>,
#endif
#ifdef ALPHA_CUTOFF
#ifndef NO_TEXCOORD_0
    @location(3)  a_texcoord : vec2<f32>,
#endif
#ifdef HAS_TEXCOORD_1
    @location(4)  a_texcoord1 : vec2<f32>,
#endif
#endif
#ifdef HAS_INSTANCING
    @location(8)  a_instance_row0 : vec4<f32>,
    @location(9)  a_instance_row1 : vec4<f32>,
    @location(10) a_instance_row2 : vec4<f32>,
#ifdef ALPHA_CUTOFF
    @location(11) a_instance_color : vec4<f32>,
#endif
#endif
};

#include "model_depth_vertex.wgsl"

@vertex
fn main( in : ModelDepthAttributes ) -> ModelDepthVertex
{
    var out : ModelDepthVertex;
    var obj_pos = vec4<f32>( in.a_position, 1.0 );
#ifdef HAS_SKIN
    obj_pos = mapray_skin_matrix( in.a_joint, in.a_weight ) * obj_pos;
#endif
#ifdef HAS_INSTANCING
    obj_pos = mapray_instance_position( obj_pos, in.a_instance_row0, in.a_instance_row1, in.a_instance_row2 );
#endif
    out.position = mapray_shadow_caster_clip( u_draw.u_obj_to_clip * obj_pos );
#ifdef ALPHA_CUTOFF
#ifdef NO_TEXCOORD_0
    // GLSL はメッシュに無い a_texcoord を宣言したまま読み、GL が補う (0, 0) になる
    out.v_texcoord = vec2<f32>( 0.0 );
#else
    out.v_texcoord = in.a_texcoord;
#endif
#ifdef HAS_TEXCOORD_1
    out.v_texcoord1 = in.a_texcoord1;
#endif
#ifdef HAS_INSTANCING
    out.v_instance_color = in.a_instance_color;
#endif
#endif
    return out;
}
