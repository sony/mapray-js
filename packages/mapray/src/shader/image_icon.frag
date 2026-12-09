/**
 * 画像アイコン (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

in vec2      v_texcoord;              // テクスチャ座標
uniform sampler2D u_image;                 // 画像
uniform float     u_alpha_clip_threshold;  // アルファクリップの閾値
uniform vec3      u_mask_color;            // マスク色
uniform float     u_trans_factor;          // 透明度
uniform float u_display_to_scene;

void
main()
{
    vec4 texColor = texture( u_image, v_texcoord );

    if ( texColor.a <= u_alpha_clip_threshold ) {
        discard;
    }

    if ( all( lessThan( abs( texColor.rgb - u_mask_color ), vec3( 0.00196078431 ) ) ) ) {
        discard;
    }

    o_color = vec4( texColor.xyz * u_display_to_scene, texColor.w * u_trans_factor );
}
