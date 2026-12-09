// 幅のある線分 (line2.frag の WGSL 実装、ボリューム用)。ピッキング時は RID を出力する。
// bool の uniform (`u_show_volume` / `u_start_arrow` / `u_end_arrow`) は u32。

struct Line2Vertex {
    @builtin(position)     position            : vec4<f32>,
    @builtin(front_facing) front_facing        : bool,
    @location(0)           start_normal        : vec4<f32>,
    @location(1)           end_normal          : vec4<f32>,
    @location(2)           right_normal        : vec4<f32>,
    @location(3)           start_aligne_normal : vec4<f32>,
    @location(4)           end_aligne_normal   : vec4<f32>,
    @location(5)           progress            : vec2<f32>,
    @location(6)           width               : f32,
    @location(7)           pixel_step          : f32,
#ifdef PATH
    @location(8)           length              : vec2<f32>,
#endif // PATH
};


#include "line2_plane.wgsl"


fn getPositionVCFromDepth( frag_coord : vec2<f32>, depth : f32,
                           pixel_step : f32, clip_param : vec4<f32> ) -> vec3<f32>
{
    let view_port_size = clip_param.xy;
    let near = clip_param.z;
    let far  = clip_param.w;

    // テクスチャの深度 [0, 1] をクリップ空間の z [-1, 1] に戻す
    let depth_clip = 2.0 * depth - 1.0;

    // 画面中央を原点とした視点座標系に復元する
#ifdef RID
    let w = ( depth_clip + u_draw.u_pick_param.z ) / u_draw.u_pick_param.w;
    return vec3<f32>( u_draw.u_pick_param.x / w, u_draw.u_pick_param.y / w, -1.0 / w );
#else
    let z = ( 2.0 * near * far ) / ( far + near - depth_clip * ( far - near ) );
    // `@builtin(position).y` は上原点。GLSL の `gl_FragCoord.y` は下原点なので、
    // 視点座標へ戻す前に縦を入れ替える (深度の `textureLoad` は左上原点の座標を使う)
    let screen_pos = vec2<f32>( frag_coord.x, view_port_size.y - frag_coord.y )
                   - view_port_size / 2.0;
    return vec3<f32>( pixel_step * screen_pos * z, -z );
#endif
}


fn getColor( in : Line2Vertex, texcoord : vec2<f32>, meter_per_pixel : f32 ) -> vec4<f32>
{
    let color = u_draw.u_color;

    let start_arrow = ( u_draw.u_start_arrow != 0u );
    let end_arrow   = ( u_draw.u_end_arrow   != 0u );
    if ( start_arrow || end_arrow ) {
        let x = texcoord.x * 2.0 - 1.0;
        let y = texcoord.y * 2.0 - 1.0;
        let p = meter_per_pixel * in.width * 4.0 / u_draw.u_all_distance;
        let p_tip = 1.0 - p;

        let arrow_tip = mix( mix( mix( 0.0, -y, f32( start_arrow ) ), y, f32( end_arrow ) ),
                             abs( y ), f32( start_arrow && end_arrow ) );
        if ( arrow_tip > p_tip ) {
            let arrow = ( arrow_tip - p_tip ) / p + abs( x );
            if ( arrow > 1.0 ) {
                discard;
            }
        }
        else if ( abs( x ) > 0.5 ) {
            discard;
        }
    }

#ifdef RID
    return u_draw.u_rid;
#else
    return color;
#endif
}


@fragment
fn main( in : Line2Vertex ) -> @location(0) vec4<f32>
{
    if ( u_draw.u_show_volume != 0u ) {
#ifdef RID
        return u_draw.u_rid;
#else
        return vec4<f32>( u_draw.u_color.xyz * u_view.u_display_to_scene, u_draw.u_color.w );
#endif
    }

    let at = vec2<i32>( in.position.xy );

#ifdef GROUND_AND_STRUCTURE
    let depth = textureLoad( u_ground_and_structure_texture, at, 0 ).r;
#else
    let ground_depth    = textureLoad( u_ground_texture,    at, 0 ).r;
    let structure_depth = textureLoad( u_structure_texture, at, 0 ).r;
#endif

#ifdef GROUND
    if ( ground_depth > structure_depth ) {
        discard;
    }
    let depth = ground_depth;
#endif

#ifdef STRUCTURE
    if ( ground_depth <= structure_depth ) {
        discard;
    }
    let depth = structure_depth;
#endif

    if ( depth == 1.0 || in.front_facing ) {
        discard;
    }

    let view_pos   = getPositionVCFromDepth( in.position.xy, depth, in.pixel_step, u_draw.u_clip_param );
    let right_dist = getPlaneDistance( in.right_normal, view_pos );
    var start_dist = getPlaneDistance( in.start_normal, view_pos );
    var end_dist   = getPlaneDistance( in.end_normal,   view_pos );

    let max_width = in.width * -view_pos.z * in.pixel_step;

    if ( abs( right_dist ) > max_width || start_dist < 0.0 || end_dist < 0.0 ) {
        discard;
    }

    start_dist = getPlaneDistance( in.start_aligne_normal, view_pos );
    end_dist   = getPlaneDistance( in.end_aligne_normal,   view_pos );

    let progress_per_line = clamp( start_dist / ( start_dist + end_dist ), 0.0, 1.0 );

#ifdef PATH
    // PathEntity 用の length 計算
    let path_length = mix( in.length.x, in.length.y, progress_per_line );
    if ( u_draw.u_lower_length > path_length || path_length > u_draw.u_upper_length ) {
        discard;
    }
#endif

    let progress = mix( in.progress.x, in.progress.y, progress_per_line );
    let texcoord = vec2<f32>( ( right_dist / max_width + 1.0 ) / 2.0, progress );

    let color = getColor( in, texcoord, -view_pos.z * in.pixel_step );
#ifdef RID
    return color;
#else
    return vec4<f32>( color.rgb * u_view.u_display_to_scene, color.a );
#endif
}
