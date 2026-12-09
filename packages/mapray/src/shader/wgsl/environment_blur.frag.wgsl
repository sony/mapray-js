// Portions derived from three.js PMREMGenerator blur shader.
// See third_party/LICENSES.md for the MIT license notice.


#include "util_cubemap.wgsl"
#include "util_reflection.wgsl"

// 重みは 4 個ずつ vec4 に詰めてある (uniform ブロックの配列は vec4 単位)
#define BLUR_WEIGHT( i ) u_draw.weights[( i ) / 4][( i ) - 4 * ( ( i ) / 4 )]

fn getSample( theta : f32, axis : vec3<f32>, vOutputDirection : vec3<f32> ) -> vec3<f32> {

    let cosTheta = cos( theta );
    // ロドリゲスの回転公式。
    let sampleDirection = vOutputDirection * cosTheta
        + cross( axis, vOutputDirection ) * sin( theta )
        + axis * dot( axis, vOutputDirection ) * ( 1.0 - cosTheta );

    let cubeUV = bilinearCubeUV( sampleDirection, u_draw.mipInt );
    return textureSampleLevel( envMap, envMap_sampler, cubeUV, 0.0 ).rgb;

}

@fragment
fn main( @location(0) vOutputDirection : vec3<f32> ) -> @location(0) vec4<f32> {

    var axis = select( cross( u_draw.poleAxis, vOutputDirection ), u_draw.poleAxis, u_draw.latitudinal != 0u );

    if ( all( axis == vec3<f32>( 0.0 ) ) ) {

        axis = vec3<f32>( vOutputDirection.z, 0.0, - vOutputDirection.x );
    }

    axis = normalize( axis );

    var color = vec3<f32>( 0.0 );
    color += BLUR_WEIGHT( 0 ) * getSample( 0.0, axis, vOutputDirection );

    for ( var i : i32 = 1; i < BLUR_MAX_SAMPLES; i = i + 1 ) {

        if ( i >= u_draw.samples ) {

            break;

        }

        let theta = u_draw.dTheta * f32( i );
        color += BLUR_WEIGHT( i ) * getSample( -1.0 * theta, axis, vOutputDirection );
        color += BLUR_WEIGHT( i ) * getSample( theta, axis, vOutputDirection );
    }

    return vec4<f32>( color, 1.0 );
}
