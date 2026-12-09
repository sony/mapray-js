#version 300 es
precision highp float;

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_hdr_texture;
uniform float u_threshold;
uniform float u_soft_knee;   // 0.0=ハード閾値、1.0=フルソフトニー
uniform float u_output_scale;   // PostProcessPipeline.BLOOM_STORAGE_SCALE

void
main()
{
    // ±inf を有限に戻し、下の割り算で NaN を作らない。fp16 の有限値は ±65504 に収まるので、
    // 変わるのは inf の画素だけ。
    vec3 color = clamp( texture( u_hdr_texture, v_texcoord ).rgb, vec3( -MAPRAY_FP16_MAX ), vec3( MAPRAY_FP16_MAX ) );
    float brightness = dot( color, MAPRAY_LUMA_WEIGHTS );

    // ソフトニー: 閾値付近をなめらかに遷移させる。
    float knee = u_threshold * u_soft_knee;
    float soft = brightness - u_threshold + knee;
    soft = clamp( soft, 0.0, 2.0 * knee );
    soft = soft * soft / ( 4.0 * knee + 1e-5 );

    float contribution = max( soft, brightness - u_threshold ) / max( brightness, 1e-5 );
    o_color = vec4( color * ( max( contribution, 0.0 ) * u_output_scale ), 1.0 );
}
