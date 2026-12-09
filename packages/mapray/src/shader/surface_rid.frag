precision mediump float;

uniform vec4 u_rid; // rid

in vec2  v_texcoord_mask; // ラベル画像のテクスチャ座標
uniform sampler2D u_image_mask; // マスク画像

out vec4 o_color;


void main()
{
    vec4 color_mask = texture( u_image_mask, v_texcoord_mask );

    if (color_mask.x == 0.0) {
        o_color = u_rid;
    }
    else {
        discard;
    }
}
