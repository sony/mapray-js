#version 300 es
precision highp float;

// bloom のミップ連鎖の上り。1 段粗いレベルを 3x3 のテントで拡大し、書き込み先
// (同じレベルの下りの結果) へ加算ブレンドする。書き込み先を読まないので
// ping-pong のバッファが要らない。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source_texture;
uniform vec2 u_source_texel;    // 1 / 入力 (粗い側) の寸法
uniform float u_radius;         // テントの広がり [入力テクセル]

void
main()
{
    vec2 t = u_source_texel * u_radius;
    vec2 uv = v_texcoord;

    vec3 s = texture( u_source_texture, uv ).rgb * 4.0;
    s += ( texture( u_source_texture, uv + vec2( -t.x, 0.0 ) ).rgb
         + texture( u_source_texture, uv + vec2(  t.x, 0.0 ) ).rgb
         + texture( u_source_texture, uv + vec2( 0.0, -t.y ) ).rgb
         + texture( u_source_texture, uv + vec2( 0.0,  t.y ) ).rgb ) * 2.0;
    s +=   texture( u_source_texture, uv + vec2( -t.x, -t.y ) ).rgb
         + texture( u_source_texture, uv + vec2(  t.x, -t.y ) ).rgb
         + texture( u_source_texture, uv + vec2( -t.x,  t.y ) ).rgb
         + texture( u_source_texture, uv + vec2(  t.x,  t.y ) ).rgb;

    o_color = vec4( s * ( 1.0 / 16.0 ), 1.0 );
}
