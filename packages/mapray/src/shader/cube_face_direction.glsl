// Portions derived from three.js PMREMGenerator environment shader.
// See third_party/LICENSES.md for the MIT license notice.

// environment.vert の精度で計算する (頂点・断片のどちらに連結しても結果を揃える)
precision mediump float;

// RH coordinate system; PMREM face-indexing convention
vec3 getDirection( vec2 uv, float face ) {

    uv = 2.0 * uv - 1.0;

    vec3 direction = vec3( uv, 1.0 );

    if ( face == 0.0 ) {

        direction = direction.zyx; // ( 1, v, u ) pos x

    } else if ( face == 1.0 ) {

        direction = direction.xzy;
        direction.xz *= -1.0; // ( -u, 1, -v ) pos y

    } else if ( face == 2.0 ) {

        direction.x *= -1.0; // ( -u, v, 1 ) pos z

    } else if ( face == 3.0 ) {

        direction = direction.zyx;
        direction.xz *= -1.0; // ( -1, v, -u ) neg x

    } else if ( face == 4.0 ) {

        direction = direction.xzy;
        direction.xy *= -1.0; // ( -u, -1, v ) neg y

    } else if ( face == 5.0 ) {

        direction.z *= -1.0; // ( u, v, -1 ) neg z

    }
    return direction;

}
