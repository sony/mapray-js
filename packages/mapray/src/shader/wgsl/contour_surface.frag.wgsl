// 等高線 (フラグメントシェーダ)
//
// contour_surface.frag の WGSL 実装。`dFdx` / `dFdy` は `dpdx` / `dpdy`。

@fragment
fn main( @location(0) v_height     : f32,
         @location(1) v_pixel_rate : f32 ) -> @location(0) vec4<f32>
{
    // WGSL の `%` は切り捨て剰余なので、負の高さで GLSL の mod と食い違う
    let contour_distance = v_height - u_draw.u_interval * floor( v_height / u_draw.u_interval );

    let dx_height = abs( dpdx( v_height ) );
    let dy_height = abs( dpdy( v_height ) );
    let dF_height = max( dx_height, dy_height ) * v_pixel_rate * u_draw.u_width;

    if ( step( dF_height, contour_distance ) > 0.0 ) {
        discard;
    }

    return vec4<f32>( u_draw.u_color.rgb * u_view.u_display_to_scene, u_draw.u_color.a * u_draw.u_opacity );
}
