#version 300 es

/**
 * RID の読み出し用のリパック (フラグメントシェーダ)
 *
 * WebGPU だけが使う。WebGL2 は RID の描画先をそのまま読める。
 */

// RID は 4bit x 4 で最大 65535 になるので mediump では表せない
precision highp float;

uniform sampler2D u_sampler;

out vec4 o_color;


void
main( void ) {
    vec4 c = texelFetch( u_sampler, ivec2( gl_FragCoord.xy ), 0 );

    vec4 n = floor( c * 15.0 + 0.5 );
    float id = n.x * 4096.0 + n.y * 256.0 + n.z * 16.0 + n.w;

    float hi = floor( id / 256.0 );
    float lo = id - hi * 256.0;
    o_color = vec4( hi / 255.0, lo / 255.0, 0.0, 1.0 );
}
