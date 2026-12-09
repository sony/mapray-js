#version 300 es
precision highp float;

// bloom のミップ連鎖の下り (Jimenez 2014, "Next Generation Post Processing in
// Call of Duty: Advanced Warfare" の 13 タップ)。
//
// 2x2 の箱を 5 つ重ねた形で、1 回の縮小で 4x4 の箱より裾が滑らかになる。
// 単純な 2x2 平均で縮めると、明るい点が縮小の格子に対してどこにあるかで
// 暈の形が変わり、カメラが動くと明滅する。
//
// Karis 平均 (輝度で重みを割る) は使わない。抽出がしきい値で既に輝点だけを
// 残しており、太陽ディスクを弱めるとにじみの総量が変わるため。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source_texture;
uniform vec2 u_source_texel;    // 1 / 入力の寸法

void
main()
{
    vec2 t = u_source_texel;
    vec2 uv = v_texcoord;

    vec3 a = texture( u_source_texture, uv + t * vec2( -2.0,  2.0 ) ).rgb;
    vec3 b = texture( u_source_texture, uv + t * vec2(  0.0,  2.0 ) ).rgb;
    vec3 c = texture( u_source_texture, uv + t * vec2(  2.0,  2.0 ) ).rgb;
    vec3 d = texture( u_source_texture, uv + t * vec2( -2.0,  0.0 ) ).rgb;
    vec3 e = texture( u_source_texture, uv ).rgb;
    vec3 f = texture( u_source_texture, uv + t * vec2(  2.0,  0.0 ) ).rgb;
    vec3 g = texture( u_source_texture, uv + t * vec2( -2.0, -2.0 ) ).rgb;
    vec3 h = texture( u_source_texture, uv + t * vec2(  0.0, -2.0 ) ).rgb;
    vec3 i = texture( u_source_texture, uv + t * vec2(  2.0, -2.0 ) ).rgb;
    vec3 j = texture( u_source_texture, uv + t * vec2( -1.0,  1.0 ) ).rgb;
    vec3 k = texture( u_source_texture, uv + t * vec2(  1.0,  1.0 ) ).rgb;
    vec3 l = texture( u_source_texture, uv + t * vec2( -1.0, -1.0 ) ).rgb;
    vec3 m = texture( u_source_texture, uv + t * vec2(  1.0, -1.0 ) ).rgb;

    vec3 down = e * 0.125
              + ( a + c + g + i ) * 0.03125
              + ( b + d + f + h ) * 0.0625
              + ( j + k + l + m ) * 0.125;

    o_color = vec4( down, 1.0 );
}
