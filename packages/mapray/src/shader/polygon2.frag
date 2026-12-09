/**
 * 多角形のフラグメントシェーダ
 */

precision mediump float;

in vec3 v_lit_diffuse;  // 拡散光ライト

uniform vec4 u_color;        // 基本色と不透明度
uniform float u_display_to_scene;

// 地表だけ / 構造物だけに貼るとき、どちらが手前かを深度で判定する。
// 両方に貼るときは判定が無いので何も読まない。
#ifndef GROUND_AND_STRUCTURE
uniform sampler2D u_ground_texture;
uniform sampler2D u_structure_texture;
#endif

#ifdef RID
uniform highp vec4 u_rid;           // rid
#endif // RID

out vec4 o_color;

void
main()
{
    vec3  color   = u_color.xyz * v_lit_diffuse;
    float opacity = u_color.w;

#ifndef GROUND_AND_STRUCTURE
    float ground_depth = texelFetch( u_ground_texture, ivec2( gl_FragCoord.xy ), 0).r;
    float structure_depth = texelFetch( u_structure_texture, ivec2( gl_FragCoord.xy ), 0).r;
#endif

#ifdef GROUND
    if( ground_depth > structure_depth ) {
        discard;
    }
#endif

#ifdef STRUCTURE
    if( ground_depth <= structure_depth ) {
        discard;
    }
#endif

#ifdef RID
        o_color = u_rid;
#else // RID
        o_color = vec4( color * u_display_to_scene, opacity );
#endif // RID
}
