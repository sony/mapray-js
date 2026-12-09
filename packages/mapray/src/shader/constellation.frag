/**
 * 星座 (フラグメントシェーダ)
 */

precision mediump float;

out vec4 o_color;

in vec3 v_color;

void
main()
{
    o_color = vec4( v_color,  1.0 );
}
