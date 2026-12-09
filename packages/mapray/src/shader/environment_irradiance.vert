// 書き込み範囲 (viewport) を覆う 2 枚の三角形。位置は NDC
in vec2 position;

void main()
{
    gl_Position = vec4( position, 0.0, 1.0 );
}
