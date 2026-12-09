/**
 * テキスト (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

in vec2 v_texcoord;        // アイコンのテクスチャ座標
in vec2 v_maskcoord;       // テクスチャ座標
in float v_edge_dist;      // エッジ距離
in vec3 v_fg_color;        // 前景色
in vec3 v_bg_color;        // 背景色
in vec3 v_border_color;    // ボーダー色

uniform sampler2D u_image;      // アイコン画像
uniform float u_trans_factor;   // 透明度
uniform float u_display_to_scene;


void
main()
{
    if ( v_edge_dist < 0.0 ) {
        o_color = vec4( v_border_color, u_trans_factor );
    }
    else {
        if ( v_maskcoord.x < 0.0 || 1.0 < v_maskcoord.x ) {
            o_color = vec4( v_bg_color, u_trans_factor );
        }
        else if ( v_maskcoord.y < 0.0 || 1.0 < v_maskcoord.y ) {
            o_color = vec4( v_bg_color, u_trans_factor );
        }
        else {
            float alpha = texture( u_image, v_texcoord ).w;          // 輝度
            o_color = vec4( v_fg_color * alpha + v_bg_color * ( 1.0 - alpha ), u_trans_factor );
        }
    }
    o_color.rgb *= u_display_to_scene;
}
