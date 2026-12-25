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
#ifdef DASH
    @location(9)  @interpolate(flat) dash_start : vec4<f32>,
    @location(10) @interpolate(flat) dash_end   : vec4<f32>,
    @location(11) @interpolate(flat) dash_param : vec3<f32>,
    @location(13) @interpolate(flat) dash_center_start : vec3<f32>,
    @location(14) @interpolate(flat) dash_center_end   : vec3<f32>,
#endif // DASH
#ifdef LINE_OUTLINE
    @location(12)          extent              : f32,
#endif // LINE_OUTLINE
};


#include "line2_plane.wgsl"

#ifdef DASH
#include "line_dash.wgsl"
#endif // DASH

#if defined(ARROW) || defined(LINE_OUTLINE)
#include "line_width.wgsl"
#endif

#ifdef ARROW
#include "line2_arrow.frag.wgsl"
#endif // ARROW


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


#ifdef DASH
// 描く点の中心線からの高さを画面上の長さにした値 (画素、中心線より下では負)
//
// p は描く点の視点座標、c は中心線の上で progress_per_line の点の視点座標、up は鉛直上向きの単位ベクトル。
fn dashHeightPhase( in : Line2Vertex, p : vec3<f32>, c : vec3<f32>, up : vec3<f32> ) -> f32
{
    let near = u_draw.u_clip_param.z;
    if ( p.z >= -near ) {
        return 0.0;
    }
    // 中心線は地表の高さを持つので、地表の点では h がほぼ 0 になる
    let h    = dot( up, p - c );
    var foot = p - h * up;
    if ( foot.z > -near ) {
        foot = mix( p, foot, ( -near - p.z ) / ( foot.z - p.z ) );
    }
    let d = p.xy / -p.z - foot.xy / -foot.z;
    return sign( h ) * length( d ) / in.pixel_step;
}


// 描く点の破線の位相 (画素)
//
// 線に沿って数えた位相に中心線からの高さの分を足す。構造物の壁では同じ高さの点の位相が揃い、模様が高さで切り替わる。
// progress_per_line は描く点の、プリズムの始端からの長さの割合、view_pos は描く点の視点座標。
fn dashPhaseAt( in : Line2Vertex, progress_per_line : f32, view_pos : vec3<f32> ) -> f32
{
    // 割合は描く点の経度と緯度で決まり、構造物の壁でも真下の地表と同じになる
    let dash_t = mix( in.dash_param.y, in.dash_param.z, progress_per_line );
    let c      = mix( in.dash_center_start, in.dash_center_end, progress_per_line );
    // 鉛直は地心から中心線の点へ向かう向きで近似する
    let up     = normalize( in.dash_center_start - u_view.u_gocs_to_view[3].xyz );
    let h      = dashHeightPhase( in, view_pos, c, up );
    if ( c.z >= -u_draw.u_clip_param.z ) {
        // 中心線の点が近クリップ面の後ろにあり画面に写せないので、ピースの長さの割合で数える
        return in.dash_param.x * u_draw.u_dash_cycle * select( dash_t - 1.0, dash_t, dash_t <= 0.5 ) + h;
    }
    let cc     = u_view.u_view_to_clip * vec4<f32>( c, 1.0 );
    let dir    = u_view.u_view_to_clip * vec4<f32>( in.dash_center_end - in.dash_center_start, 0.0 );
    return dashPhase( in.dash_start, in.dash_end, in.dash_param.x, dash_t, cc.xyw, dir.xyw ) + h;
}
#endif // DASH


fn getColor() -> vec4<f32>
{
#ifdef RID
    return u_draw.u_rid;
#else
    return u_draw.u_color;
#endif
}


#ifdef LINE_OUTLINE
#include "line_outline.wgsl"


fn getOutlineColor( in : Line2Vertex, right_dist : f32, progress : f32, progress_per_line : f32, meter_per_pixel : f32,
                    view_pos : vec3<f32> ) -> vec4<f32>
{
    let lat = abs( right_dist ) / meter_per_pixel;

#ifdef ARROW
    let shape = arrowOutlineSection( in, progress, meter_per_pixel );
    let h  = shape.h;
    let ho = shape.ho;
    let in_arrow_head = shape.in_head;
#else // ARROW
    let h  = in.width;
    let ho = h + lineOuterMargin();
    let in_arrow_head = false;
#endif // ARROW

    var base         = u_draw.u_color.xyz;
    var base_alpha   = u_draw.u_color.w;
    var gap_unfilled = false;

#ifdef DASH
    if ( !in_arrow_head && isDashGapAt( dashPhaseAt( in, progress_per_line, view_pos ) ) ) {
        if ( u_draw.u_dash_gap_fill != 0u ) {
            base       = u_draw.u_dash_gap_color.xyz;
            base_alpha = u_draw.u_color.w * u_draw.u_dash_gap_color.w;
        }
        else {
            gap_unfilled = true;
        }
    }
#endif // DASH

    let section = sectionColor( lat, h, ho, false, base, base_alpha, u_draw.u_color.w, gap_unfilled );
    if ( !section.ok ) {
        discard;
    }

#ifdef RID
    return u_draw.u_rid;
#else
    return vec4<f32>( section.c, section.alpha );
#endif
}
#endif // LINE_OUTLINE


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

#ifdef LINE_OUTLINE
    let max_width = in.extent * -view_pos.z * in.pixel_step;
#else
    let max_width = in.width * -view_pos.z * in.pixel_step;
#endif // LINE_OUTLINE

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

#ifdef LINE_OUTLINE
    let color = getOutlineColor( in, right_dist, progress, progress_per_line, -view_pos.z * in.pixel_step, view_pos );
#else
#ifdef ARROW
    let in_arrow_head = arrowCut( in, texcoord, -view_pos.z * in.pixel_step );
#else
    let in_arrow_head = false;
#endif // ARROW
    let color = getColor();
#ifdef DASH
    if ( !in_arrow_head && isDashGapAt( dashPhaseAt( in, progress_per_line, view_pos ) ) ) {
        if ( u_draw.u_dash_gap_fill == 0u ) {
            discard;
        }
        return vec4<f32>( u_draw.u_dash_gap_color.xyz * u_view.u_display_to_scene,
                          u_draw.u_color.w * u_draw.u_dash_gap_color.w );
    }
#endif // DASH
#endif // LINE_OUTLINE
#ifdef RID
    return color;
#else
    return vec4<f32>( color.rgb * u_view.u_display_to_scene, color.a );
#endif
}
