/**
 * 太さ付き線分のフラグメントシェーダ
 * RID描画に対応
 */

precision mediump float;

in highp vec4 v_start_normal;
in highp vec4 v_end_normal;
in vec4 v_right_normal;

in highp vec4 v_start_aligne_normal;
in highp vec4 v_end_aligne_normal;

in vec2 v_progress;
in highp float v_width;
in highp float v_pixel_step;

in vec2 v_length;      // 始点からの距離 (PathEntityのみ利用)

#ifdef LINE_OUTLINE
in highp float v_extent;  // 縁取りの外形の半分の太さ (画素)
#endif // LINE_OUTLINE


#ifdef PATH
uniform highp float u_lower_length; // 距離の下限値 (PathEntityのみ利用)
uniform highp float u_upper_length; // 距離の上限値 (PathEntityのみ利用)
#endif // PATH

uniform highp vec4 u_clip_param;
uniform bool u_show_volume;

uniform vec4 u_color;               // 線の基本色と不透明度
uniform float u_display_to_scene;

#ifdef RID
uniform highp vec4 u_rid;           // rid
uniform vec4 u_pick_param;
#endif // RID

#ifdef GROUND_AND_STRUCTURE
uniform highp sampler2D u_ground_and_structure_texture;
#else
uniform highp sampler2D u_ground_texture;
uniform highp sampler2D u_structure_texture;
#endif

#ifdef DASH
// 破線の uniform と関数は本文の前に置く line_dash.frag.glsl にある

uniform highp mat4 u_gocs_to_view;
uniform highp mat4 u_view_to_clip;

flat in highp vec4 v_dash_start;  // 破線の周期を収めるピースの始点のクリップ座標
flat in highp vec4 v_dash_end;    // 破線の周期を収めるピースの終点のクリップ座標
flat in highp vec3 v_dash_param;  // {ピースに収める周期の数, プリズムの始端と終端のピースの中での長さの割合}
flat in highp vec3 v_dash_center_start;  // 中心線の始点と終点の視点座標
flat in highp vec3 v_dash_center_end;
#endif // DASH


#ifdef ARROW
bool arrowCut( vec2 texcoord, float meter_per_pixel );
bool arrowOutlineSection( highp float progress, highp float meter_per_pixel, out highp float h, out highp float ho );
#endif // ARROW


out vec4 o_color;


highp float getPlaneDistance( highp vec4 plane_normal, highp vec3 position )
{
        //plane_normal.wにはvs側で計算した特定の値が入っている
        return dot( plane_normal.xyz, position ) + plane_normal.w;
}

highp vec3 getPositionVCFromDepth( highp float depth, highp float pixel_step, highp vec4 clip_param )
{

        highp vec2 view_port_size = clip_param.xy;
        highp float near = clip_param.z;
        highp float far = clip_param.w;

        //テクスチャから読み取ったdepthをリニア値に変換する(メートル単位)
        highp float depth_clip = 2.0 * depth - 1.0;


        //画面中央を原点とした視点座標系に復元する
#ifdef RID
        highp float w = ( depth_clip + u_pick_param.z ) / u_pick_param.w;
        return vec3( u_pick_param.x / w, u_pick_param.y / w, -1.0 / w );
#endif // RID

        highp float z = ( 2.0 * near * far ) / ( far + near - depth_clip * ( far - near) );
        highp vec2 screen_pos = gl_FragCoord.xy - view_port_size / 2.0;
        return vec3( pixel_step * screen_pos * z, -z );
}


#ifdef DASH
/**
 * 描く点の中心線からの高さを画面上の長さにした値 (画素、中心線より下では負)
 *
 * @param p   描く点の視点座標
 * @param c   中心線の上で progress_per_line の点の視点座標
 * @param up  鉛直上向きの単位ベクトル (視点座標系)
 */
highp float
dashHeightPhase( highp vec3 p, highp vec3 c, highp vec3 up )
{
        highp float near = u_clip_param.z;
        if ( p.z >= -near ) {
                return 0.0;
        }
        // 中心線は地表の高さを持つので、地表の点では h がほぼ 0 になる
        highp float h    = dot( up, p - c );
        highp vec3  foot = p - h * up;
        if ( foot.z > -near ) {
                foot = mix( p, foot, ( -near - p.z ) / ( foot.z - p.z ) );
        }
        highp vec2 d = p.xy / -p.z - foot.xy / -foot.z;
        return sign( h ) * length( d ) / v_pixel_step;
}


/**
 * 描く点の破線の位相 (画素)
 *
 * 線に沿って数えた位相に中心線からの高さの分を足す。構造物の壁では同じ高さの点の位相が揃い、模様が高さで切り替わる。
 *
 * @param progress_per_line  描く点の、プリズムの始端からの長さの割合
 * @param view_pos           描く点の視点座標
 */
highp float
dashPhaseAt( highp float progress_per_line, highp vec3 view_pos )
{
        // 割合は描く点の経度と緯度で決まり、構造物の壁でも真下の地表と同じになる
        highp float dash_t = mix( v_dash_param.y, v_dash_param.z, progress_per_line );
        highp vec3  c      = mix( v_dash_center_start, v_dash_center_end, progress_per_line );
        // 鉛直は地心から中心線の点へ向かう向きで近似する
        highp vec3  up     = normalize( v_dash_center_start - u_gocs_to_view[3].xyz );
        highp float h      = dashHeightPhase( view_pos, c, up );
        if ( c.z >= -u_clip_param.z ) {
                // 中心線の点が近クリップ面の後ろにあり画面に写せないので、ピースの長さの割合で数える
                return v_dash_param.x * u_dash_cycle * ( ( dash_t <= 0.5 ) ? dash_t : dash_t - 1.0 ) + h;
        }
        highp vec4  cc     = u_view_to_clip * vec4( c, 1.0 );
        highp vec4  dir    = u_view_to_clip * vec4( v_dash_center_end - v_dash_center_start, 0.0 );
        return dashPhase( v_dash_start, v_dash_end, v_dash_param.x, dash_t, cc.xyw, dir.xyw ) + h;
}
#endif // DASH


vec4 getColor()
{
#ifdef RID
        return u_rid;
#else // RID
        return u_color;
#endif // RID
}


#ifdef LINE_OUTLINE
vec4 getOutlineColor( highp float right_dist, highp float progress, highp float progress_per_line, highp float meter_per_pixel, highp vec3 view_pos )
{
        highp float lat = abs( right_dist ) / meter_per_pixel;

        // 芯 h と外形 ho の半分の太さ (画素)
        highp float h;
        highp float ho;
#ifdef ARROW
        bool in_arrow_head = arrowOutlineSection( progress, meter_per_pixel, h, ho );
#else // ARROW
        h  = v_width;
        ho = h + lineOuterMargin();
        bool in_arrow_head = false;
#endif // ARROW

        vec3  base         = u_color.xyz;
        float base_alpha   = u_color.w;
        bool  gap_unfilled = false;

#ifdef DASH
        if ( !in_arrow_head && isDashGapAt( dashPhaseAt( progress_per_line, view_pos ) ) ) {
                if ( u_dash_gap_fill ) {
                        base       = u_dash_gap_color.xyz;
                        base_alpha = u_color.w * u_dash_gap_color.w;
                }
                else {
                        gap_unfilled = true;
                }
        }
#endif // DASH

        vec3  c;
        float alpha;
        bool  band;
        if ( !sectionColor( lat, h, ho, false, base, base_alpha, u_color.w, gap_unfilled, c, alpha, band ) ) {
                discard;
        }

#ifdef RID
        return u_rid;
#else // RID
        return vec4( c, alpha );
#endif // RID
}
#endif // LINE_OUTLINE

void
main()
{

        if( u_show_volume ) {
#ifdef RID
                o_color = u_rid;
#else // RID
                o_color = vec4( u_color.xyz * u_display_to_scene, u_color.w );
#endif // RID
                return;
        }

#ifdef GROUND_AND_STRUCTURE
        highp float depth =  texelFetch( u_ground_and_structure_texture, ivec2( gl_FragCoord.xy ), 0).r;
#else
        highp float ground_depth = texelFetch( u_ground_texture, ivec2( gl_FragCoord.xy ), 0).r;
        highp float structure_depth = texelFetch( u_structure_texture, ivec2( gl_FragCoord.xy ), 0).r;
#endif

#ifdef GROUND
        if( ground_depth > structure_depth ) {
                discard;
        }
        highp float depth = ground_depth;
#endif

#ifdef STRUCTURE
        if( ground_depth <= structure_depth ) {
                discard;
        }
        highp float depth = structure_depth;
#endif

        if ( depth == 1.0 || gl_FrontFacing ) {
                discard;
        }

        highp vec3 view_pos = getPositionVCFromDepth( depth, v_pixel_step, u_clip_param );
        float right_dist = getPlaneDistance( v_right_normal, view_pos );
        highp float start_dist = getPlaneDistance( v_start_normal, view_pos );
        highp float end_dist = getPlaneDistance( v_end_normal, view_pos );

#ifdef LINE_OUTLINE
        float max_width = v_extent * -view_pos.z * v_pixel_step;
#else // LINE_OUTLINE
        float max_width = v_width * -view_pos.z * v_pixel_step;
#endif // LINE_OUTLINE

        //不要部分をdiscardする。
        if ( abs( right_dist ) > max_width || start_dist < 0.0 || end_dist < 0.0 ) {
                discard;
        }

        start_dist = getPlaneDistance( v_start_aligne_normal, view_pos );
        end_dist = getPlaneDistance( v_end_aligne_normal, view_pos );

        highp float progress_per_line = clamp( start_dist / ( start_dist + end_dist ), 0.0, 1.0 );

        //PathEntity用のlength計算
#ifdef PATH
        float length = mix( v_length.x, v_length.y, progress_per_line );
        if ( u_lower_length > length || length > u_upper_length ) {
                discard;
        }
#endif // PATH

        float progress = mix( v_progress.x, v_progress.y, progress_per_line );
        vec2 texcoord = vec2( ( right_dist / max_width + 1.0 ) / 2.0, progress );

#ifdef LINE_OUTLINE
        o_color = getOutlineColor( right_dist, progress, progress_per_line, -view_pos.z * v_pixel_step, view_pos );
#else // LINE_OUTLINE
#ifdef ARROW
        bool in_arrow_head = arrowCut( texcoord, -view_pos.z * v_pixel_step );
#else // ARROW
        bool in_arrow_head = false;
#endif // ARROW
        o_color = getColor();

#ifdef DASH
        if ( !in_arrow_head && isDashGapAt( dashPhaseAt( progress_per_line, view_pos ) ) ) {
                if ( !u_dash_gap_fill ) {
                        discard;
                }
                o_color = vec4( u_dash_gap_color.xyz, u_color.w * u_dash_gap_color.w );
        }
#endif // DASH
#endif // LINE_OUTLINE

#ifndef RID
        o_color.rgb *= u_display_to_scene;
#endif // RID

}
