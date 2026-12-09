// Portions derived from three.js CubeUV shader utilities.
// See third_party/LICENSES.md for the MIT license notice.

// 方向ベクトルからキューブマップの面番号 (0〜5) と面内の UV 座標を求める。

fn getFace( direction : vec3<f32> ) -> f32 {

    let absDirection = abs( direction );

    var face = - 1.0;

    if ( absDirection.x > absDirection.z ) {

        if ( absDirection.x > absDirection.y ) {

            face = select( 3.0, 0.0, direction.x > 0.0 );

        } else {

            face = select( 4.0, 1.0, direction.y > 0.0 );

        }

    } else {

        if ( absDirection.z > absDirection.y ) {

            face = select( 5.0, 2.0, direction.z > 0.0 );

        } else {

            face = select( 4.0, 1.0, direction.y > 0.0 );

        }

    }

    return face;

}

// 右手座標系。面の番号は PMREM の規約に従う。
fn getUV( direction : vec3<f32>, face : f32 ) -> vec2<f32> {

    var uv : vec2<f32>;

    if ( face == 0.0 ) {

        uv = vec2<f32>( direction.z, direction.y ) / abs( direction.x ); // pos x

    } else if ( face == 1.0 ) {

        uv = vec2<f32>( - direction.x, - direction.z ) / abs( direction.y ); // pos y

    } else if ( face == 2.0 ) {

        uv = vec2<f32>( - direction.x, direction.y ) / abs( direction.z ); // pos z

    } else if ( face == 3.0 ) {

        uv = vec2<f32>( - direction.z, direction.y ) / abs( direction.x ); // neg x

    } else if ( face == 4.0 ) {

        uv = vec2<f32>( - direction.x, direction.z ) / abs( direction.y ); // neg y

    } else {

        uv = vec2<f32>( direction.x, direction.y ) / abs( direction.z ); // neg z

    }

    uv = clamp( uv, vec2<f32>( -1.0, -1.0 ), vec2<f32>( 1.0, 1.0 ) );
    return 0.5 * ( uv + 1.0 );

}
