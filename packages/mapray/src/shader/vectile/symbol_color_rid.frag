/**
 * SymbolLayer の通常アイコン (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;
uniform highp vec4 u_rid; // rid

in vec2 v_texcoord;     // アイコン画像上での位置

uniform sampler2D u_image;   // アイコン画像

uniform float u_opacity;     // アイコン全体の不透明度


void main()
{
    vec4 color = texture( u_image, v_texcoord );

    // 混合は C = Cs + (1 - As) Cd を前提
    float alpha = color.a * u_opacity;

    if( alpha > 0.0 ) {
        o_color = u_rid;
    }
    else {
        discard;
    }
}
