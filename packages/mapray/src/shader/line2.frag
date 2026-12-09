/**
 * 太さ付き線分のフラグメントシェーダ
 * RID描画に対応
 */

precision mediump float;

in vec4 v_start_normal;
in vec4 v_end_normal;
in vec4 v_right_normal;

in vec4 v_start_aligne_normal;
in vec4 v_end_aligne_normal;

in vec2 v_progress;
in highp float v_width;
in highp float v_pixel_step;

in vec2 v_length;      // 始点からの距離 (PathEntityのみ利用)


#ifdef PATH
uniform highp float u_lower_length; // 距離の下限値 (PathEntityのみ利用)
uniform highp float u_upper_length; // 距離の上限値 (PathEntityのみ利用)
#endif // PATH

uniform vec4 u_clip_param;
uniform float u_all_distance;
uniform bool u_show_volume;
uniform bool u_start_arrow;
uniform bool u_end_arrow;

uniform vec4 u_color;               // 線の基本色と不透明度
uniform float u_display_to_scene;

#ifdef RID
uniform highp vec4 u_rid;           // rid
uniform vec4 u_pick_param;
#endif // RID

#ifdef GROUND_AND_STRUCTURE
uniform sampler2D u_ground_and_structure_texture;
#else
uniform sampler2D u_ground_texture;
uniform sampler2D u_structure_texture;
#endif

out vec4 o_color;


highp float getPlaneDistance( vec4 plane_normal, vec3 position )
{
        //plane_normal.wにはvs側で計算した特定の値が入っている
        return dot( plane_normal.xyz, position ) + plane_normal.w;
}

vec3 getPositionVCFromDepth( float depth, float pixel_step, vec4 clip_param )
{

        vec2 view_port_size = clip_param.xy;
        float near = clip_param.z;
        float far = clip_param.w;

        //テクスチャから読み取ったdepthをリニア値に変換する(メートル単位)
        float depth_clip = 2.0 * depth - 1.0;


        //画面中央を原点とした視点座標系に復元する
#ifdef RID
        float w = ( depth_clip + u_pick_param.z ) / u_pick_param.w;
        return vec3( u_pick_param.x / w, u_pick_param.y / w, -1.0 / w );
#endif // RID

        float z = ( 2.0 * near * far ) / ( far + near - depth_clip * ( far - near) );
        vec2 screen_pos = gl_FragCoord.xy - view_port_size / 2.0;
        return vec3( pixel_step * screen_pos * z, -z );
}


vec4 getColor( vec2 texcoord, float meter_per_pixel )
{
        vec4 color = u_color;
        if ( u_start_arrow || u_end_arrow ) {
                float x = texcoord.x * 2.0 - 1.0;
                float y = texcoord.y * 2.0 - 1.0;;
                float p = meter_per_pixel * v_width * 4.0 / u_all_distance;
                float p_tip = 1.0 - p;

                float arrow_tip = mix ( mix( mix( 0.0, -y, float( u_start_arrow ) ), y, float( u_end_arrow ) ), abs(y), float( u_start_arrow && u_end_arrow ) );
                if ( arrow_tip > p_tip ) {
                        float arrow = ( arrow_tip - p_tip ) / p + abs(x);
                        if ( arrow > 1.0 ) {
                                discard;
                        }
                } else if ( abs(x) > 0.5 ) {
                        discard;
                }
        }


#ifdef RID
        return u_rid;
#else // RID
        return color;
#endif // RID
}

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
        float depth =  texelFetch( u_ground_and_structure_texture, ivec2( gl_FragCoord.xy ), 0).r;
#else
        float ground_depth = texelFetch( u_ground_texture, ivec2( gl_FragCoord.xy ), 0).r;
        float structure_depth = texelFetch( u_structure_texture, ivec2( gl_FragCoord.xy ), 0).r;
#endif

#ifdef GROUND
        if( ground_depth > structure_depth ) {
                discard;
        }
        float depth = ground_depth;
#endif

#ifdef STRUCTURE
        if( ground_depth <= structure_depth ) {
                discard;
        }
        float depth = structure_depth;
#endif

        if ( depth == 1.0 || gl_FrontFacing ) {
                discard;
        }

        vec3 view_pos = getPositionVCFromDepth( depth, v_pixel_step, u_clip_param );
        float right_dist = getPlaneDistance( v_right_normal, view_pos );
        float start_dist = getPlaneDistance( v_start_normal, view_pos );
        float end_dist = getPlaneDistance( v_end_normal, view_pos );

        float max_width = v_width * -view_pos.z * v_pixel_step;

        //不要部分をdiscardする。
        if ( abs( right_dist ) > max_width || start_dist < 0.0 || end_dist < 0.0 ) {
                discard;
        }

        start_dist = getPlaneDistance( v_start_aligne_normal, view_pos );
        end_dist = getPlaneDistance( v_end_aligne_normal, view_pos );

        float progress_per_line = clamp( start_dist / ( start_dist + end_dist ), 0.0, 1.0 );

        //PathEntity用のlength計算
#ifdef PATH
        float length = mix( v_length.x, v_length.y, progress_per_line );
        if ( u_lower_length > length || length > u_upper_length ) {
                discard;
        }
#endif // PATH

        float progress = mix( v_progress.x, v_progress.y, progress_per_line );
        vec2 texcoord = vec2( ( right_dist / max_width + 1.0 ) / 2.0, progress );

        o_color = getColor( texcoord, -view_pos.z * v_pixel_step );
#ifndef RID
        o_color.rgb *= u_display_to_scene;
#endif // RID

}
