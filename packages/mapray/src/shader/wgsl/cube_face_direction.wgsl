// Portions derived from three.js PMREMGenerator environment shader.
// See third_party/LICENSES.md for the MIT license notice.

// キューブマップの面番号 (0〜5) と面内の UV 座標から方向ベクトルを求める。

// 右手座標系。面の番号は PMREM の規約に従う。
fn getDirection( uv_in : vec2<f32>, face : f32 ) -> vec3<f32> {

    let uv = 2.0 * uv_in - 1.0;

    var direction = vec3<f32>( uv, 1.0 );

    if ( face == 0.0 ) {

        direction = direction.zyx; // ( 1, v, u ) pos x

    } else if ( face == 1.0 ) {

        direction = direction.xzy;
        direction = vec3<f32>( - direction.x, direction.y, - direction.z ); // ( -u, 1, -v ) pos y

    } else if ( face == 2.0 ) {

        direction.x *= -1.0; // ( -u, v, 1 ) pos z

    } else if ( face == 3.0 ) {

        direction = direction.zyx;
        direction = vec3<f32>( - direction.x, direction.y, - direction.z ); // ( -1, v, -u ) neg x

    } else if ( face == 4.0 ) {

        direction = direction.xzy;
        direction = vec3<f32>( - direction.x, - direction.y, direction.z ); // ( -u, -1, v ) neg y

    } else if ( face == 5.0 ) {

        direction.z *= -1.0; // ( u, v, -1 ) neg z

    }

    return direction;

}
