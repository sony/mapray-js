// ワイヤーフレーム (フラグメントシェーダ)
//
// wireframe.frag の WGSL 実装。`u_inner_grid_visibility` は bool を持てないので u32。

@fragment
fn main( @location(0) v_uv : vec2<f32> ) -> @location(0) vec4<f32>
{
    if ( v_uv.x < 0.005 || v_uv.y < 0.005 || v_uv.x > 0.995 || v_uv.y > 0.995 ) {
        return vec4<f32>( vec3<f32>( 1.0, 1.0, 0.0 ) * u_view.u_display_to_scene, 1.0 );
    }

    if ( u_draw.u_inner_grid_visibility == 0u ) {
        discard;
    }
    return vec4<f32>( u_draw.u_color * u_view.u_display_to_scene, 1.0 );
}
