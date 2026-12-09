/**
 * マウスピック用ID描画シェーダ (フラグメントシェーダ)
 */

precision highp float;

out vec4 o_color;
uniform vec4 u_rid; // rid

void main()
{
    o_color = u_rid;
}
