// 多角形 (フラグメントシェーダ)

@fragment
fn main( @location(0) v_lit_diffuse : vec3<f32> ) -> @location(0) vec4<f32>
{
#ifdef RID
    return u_draw.u_rid;
#else
    let color   = u_draw.u_color.xyz * v_lit_diffuse;
    let opacity = u_draw.u_color.w;
    return vec4<f32>( color * u_view.u_display_to_scene, opacity );
#endif
}
