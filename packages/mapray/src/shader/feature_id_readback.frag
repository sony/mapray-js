#version 300 es

/**
 * feature ID の読み出し用のリパック (フラグメントシェーダ)
 *
 * WebGPU だけが使う。WebGL2 は feature ID の描画先をそのまま読める。
 */

precision highp float;

uniform sampler2D u_sampler;

out vec4 o_color;


void
main( void ) {
    // 読み出したアルファ値は 255 に固定されるため、下位 3 バイトに ID を格納する。
    o_color = vec4( texelFetch( u_sampler, ivec2( gl_FragCoord.xy ), 0 ).rgb, 1.0 );
}
