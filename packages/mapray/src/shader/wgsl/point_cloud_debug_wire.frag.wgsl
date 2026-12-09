// 点群デバッグ表示のワイヤー (フラグメントシェーダ)

@fragment
fn main() -> @location(0) vec4<f32>
{
    return vec4<f32>( u_draw.u_color.xyz * u_draw.u_display_to_scene, 1.0 );
}
