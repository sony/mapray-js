/**
 * 多角形のフラグメントシェーダ
 */

precision mediump float;

in vec3 v_lit_diffuse;  // 拡散光ライト

uniform vec4 u_color;        // 基本色と不透明度
uniform float u_display_to_scene;

#ifdef RID
uniform highp vec4 u_rid;           // rid
#endif // RID

out vec4 o_color;

void
main()
{
    vec3  color   = u_color.xyz * v_lit_diffuse;
    float opacity = u_color.w;

#ifdef RID
    o_color = u_rid;
#else // RID
    o_color = vec4( color * u_display_to_scene, opacity );
#endif // RID
}
