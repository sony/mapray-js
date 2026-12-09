// Portions derived from three.js equirectangular environment shader.
// See third_party/LICENSES.md for the MIT license notice.

precision highp float;
precision highp int;

in vec3 vOutputDirection;
layout( location = 0 ) out vec4 fragColor;

uniform sampler2D envMap;


#define RECIPROCAL_PI ( 1.0 / MAPRAY_PI )
#define RECIPROCAL_PI2 ( 1.0 / MAPRAY_TWO_PI )

vec2 equirectUv( in vec3 dir ) {

	// dir is assumed to be unit length

	float u = atan( dir.z, dir.x ) * RECIPROCAL_PI2 + 0.5;

	float v = asin( clamp( dir.y, - 1.0, 1.0 ) ) * RECIPROCAL_PI + 0.5;

	return vec2( u, v );

}

#ifdef SOURCE_IS_RGBE
#define RGBE_SOURCE_SIZE vec2( RGBE_SOURCE_WIDTH, RGBE_SOURCE_HEIGHT )
vec3 decodeRGBE( vec4 rgbe ) {

    return rgbe.rgb * pow( 2.0, rgbe.a * 255.0 - MAPRAY_RGBE_EXPONENT_BIAS );

}
#endif

void main() {

    vec3 outputDirection = normalize( vOutputDirection );
    vec2 uv = equirectUv( outputDirection );

#ifdef SOURCE_IS_RGBE
    // Interpolating the shared exponent corrupts the value, so filter bilinearly after decoding
    vec2 st = uv * RGBE_SOURCE_SIZE - 0.5;
    vec2 i0 = floor( st );
    vec2 f  = st - i0;
    vec2 t0 = ( i0 + 0.5 ) / RGBE_SOURCE_SIZE;
    vec2 t1 = t0 + 1.0 / RGBE_SOURCE_SIZE;
    vec3 c00 = decodeRGBE( texture( envMap, t0 ) );
    vec3 c10 = decodeRGBE( texture( envMap, vec2( t1.x, t0.y ) ) );
    vec3 c01 = decodeRGBE( texture( envMap, vec2( t0.x, t1.y ) ) );
    vec3 c11 = decodeRGBE( texture( envMap, t1 ) );
    vec3 color = mix( mix( c00, c10, f.x ), mix( c01, c11, f.x ), f.y );
#else
    vec3 color = texture( envMap, uv ).rgb;
#endif
    fragColor = vec4( color, 1.0 );

}