// Portions derived from three.js PMREMGenerator environment shader.
// See third_party/LICENSES.md for the MIT license notice.

precision mediump float;
precision mediump int;

in vec3 position;
in vec2 uv;
in float faceIndex;

out vec3 vOutputDirection;

void main() {

    vOutputDirection = getDirection( uv, faceIndex );
    gl_Position = vec4( position, 1.0 );

}