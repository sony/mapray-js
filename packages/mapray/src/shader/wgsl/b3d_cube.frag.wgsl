// B3D の立方体空間の表示 (フラグメントシェーダ)。

@fragment
fn main() -> @location(0) vec4<f32>
{
    return vec4<f32>( u_draw.u_color * u_view.u_display_to_scene, 1.0 );
}
