// フラットシェーダ (フラグメントシェーダ)

@fragment
fn main() -> @location(0) vec4<f32>
{
    return vec4<f32>( u_draw.u_color.xyz * u_view.u_display_to_scene, u_draw.u_opacity );
}
