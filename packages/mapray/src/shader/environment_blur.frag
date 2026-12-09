// Portions derived from three.js PMREMGenerator blur shader.
// See third_party/LICENSES.md for the MIT license notice.


in vec3 vOutputDirection;
layout( location = 0 ) out vec4 fragColor;

uniform sampler2D envMap;
uniform int samples;
// 重みは 4 個ずつ vec4 に詰めてある (uniform ブロックの配列は vec4 単位)
uniform vec4 weights[( BLUR_MAX_SAMPLES + 3 ) / 4];
#define BLUR_WEIGHT( i ) weights[( i ) / 4][( i ) - 4 * ( ( i ) / 4 )]
uniform bool latitudinal;
uniform float dTheta;
uniform float mipInt;
uniform vec3 poleAxis;

vec3 getSample( float theta, vec3 axis ) {

    float cosTheta = cos( theta );
    // Rodrigues' axis-angle rotation
    vec3 sampleDirection = vOutputDirection * cosTheta
        + cross( axis, vOutputDirection ) * sin( theta )
        + axis * dot( axis, vOutputDirection ) * ( 1.0 - cosTheta );

    vec2 cubeUV = bilinearCubeUV(sampleDirection, mipInt );
    return texture(envMap, cubeUV).rgb;

}

void main() {

    vec3 axis = latitudinal ? poleAxis : cross( poleAxis, vOutputDirection );

    if ( all( equal( axis, vec3( 0.0 ) ) ) ) {

        axis = vec3( vOutputDirection.z, 0.0, - vOutputDirection.x );
    }

    axis = normalize( axis );

    fragColor = vec4( 0.0, 0.0, 0.0, 1.0 );
	fragColor.rgb += BLUR_WEIGHT( 0 ) * getSample( 0.0, axis );

    for ( int i = 1; i < BLUR_MAX_SAMPLES; i++ ) {

        if ( i >= samples ) {

            break;

        }

        float theta = dTheta * float( i );
        fragColor.rgb += BLUR_WEIGHT( i ) * getSample( -1.0 * theta, axis );
		fragColor.rgb += BLUR_WEIGHT( i ) * getSample( theta, axis );
    }
}