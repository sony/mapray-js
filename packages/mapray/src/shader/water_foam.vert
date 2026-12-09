/**
 * 泡マップの更新パス (頂点)。
 *
 * パッチ全面を覆う 2 枚の三角形。波の評価はフラグメント側で行う
 * (コースティクスと違って格子を変形させないので、頂点で解く必要がない)。
 */

precision highp float;

in vec2 a_grid;      // [0,1]^2

out vec2 v_uv;

void main()
{
    v_uv = a_grid;
    gl_Position = vec4( a_grid * 2.0 - 1.0, 0.0, 1.0 );
}
