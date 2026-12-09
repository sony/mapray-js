#version 300 es
precision highp float;

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source_texture;
uniform vec2 u_texel_size;    // 1.0 / texture_dimensions
uniform vec2 u_direction;     // (1,0) for horizontal, (0,1) for vertical
uniform float u_radius;       // blur spread multiplier

// 13-tap ガウス重み (sigma ≈ 4.0, 合計 = 1.0 に正規化済み)
const float weights[7] = float[7](
    0.1954178, 0.1735633, 0.1214094, 0.0665357, 0.0286285, 0.0097127, 0.0024282
);

void
main()
{
    vec2 step_offset = u_texel_size * u_direction * u_radius;
    vec3 result = texture( u_source_texture, v_texcoord ).rgb * weights[0];

    for ( int i = 1; i < 7; ++i ) {
        vec2 offset = step_offset * float( i );
        result += texture( u_source_texture, v_texcoord + offset ).rgb * weights[i];
        result += texture( u_source_texture, v_texcoord - offset ).rgb * weights[i];
    }

    o_color = vec4( result, 1.0 );
}
