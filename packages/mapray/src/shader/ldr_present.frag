#version 300 es
precision highp float;

// LDR FBO → キャンバス転送。
//
// エンティティは表示色 (sRGB) で作られているため、HDR パイプライン有効時は
// トーンマップ後の LDR FBO に描いてから、この pass でキャンバスへ複製する。
// キャンバスは MSAA (antialias: true) で確保されており blitFramebuffer では
// サンプル数不一致で INVALID_OPERATION になるため、全画面 quad で転送する。
//
// 転送は無変換。トーンマップとガンマは tonemap_composite.frag が済ませており、
// ここで再度掛けると二重になる。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform sampler2D u_source_texture;

void
main()
{
    o_color = texture( u_source_texture, v_texcoord );
}
