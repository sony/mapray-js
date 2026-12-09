#version 300 es
in vec4 a_position;
uniform mat4 u_obj_to_clip;
void main() {
    gl_Position = u_obj_to_clip * a_position;
    // near 平面より光源側にあるキャスタを near 平面へクランプする (WebGL 2 には depth clamp が無く、クリップされると影が欠落するため)
    gl_Position.z = max( gl_Position.z, -gl_Position.w );
}
