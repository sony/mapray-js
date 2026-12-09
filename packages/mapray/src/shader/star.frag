/**
 * 恒星 (フラグメントシェーダ)
 *
 * u_ldr_output と mapray_ldr_tonemap は、StarMaterial が前置する common/ldr_output.glsl にある。
 */

precision mediump float;

out vec4 o_color;

in vec3 v_color;

void
main()
{
    vec2 p = 2.0 * gl_PointCoord - 1.0;
    float z = 1.0 - dot( p, p );
    if ( z < 0.0 ) discard;

    float len = 1.0 - sqrt(p.x * p.x + p.y * p.y);
    len = pow ( len, 3.0 );
    vec3 rgb = v_color * len;
    if ( u_ldr_output ) {
        rgb = mapray_ldr_tonemap( rgb );
    }
    o_color = vec4( rgb, 1.0 );
}
