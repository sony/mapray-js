// Flake の緯度経度高度による BBOX (フラグメントシェーダ)

@fragment
fn main() -> @location(0) vec4<f32>
{
    return vec4<f32>( vec3<f32>( u_view.u_display_to_scene ), 1.0 );
}
