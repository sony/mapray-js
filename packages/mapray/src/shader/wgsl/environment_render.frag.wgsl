// Portions derived from three.js equirectangular environment shader.
// See third_party/LICENSES.md for the MIT license notice.


const RECIPROCAL_PI  = 1.0 / MAPRAY_PI;
const RECIPROCAL_PI2 = 1.0 / MAPRAY_TWO_PI;

fn equirectUv( dir : vec3<f32> ) -> vec2<f32> {

	// dir は単位ベクトル。

	let u = atan2( dir.z, dir.x ) * RECIPROCAL_PI2 + 0.5;

	let v = asin( clamp( dir.y, - 1.0, 1.0 ) ) * RECIPROCAL_PI + 0.5;

	return vec2<f32>( u, v );

}

#ifdef SOURCE_IS_RGBE
#define RGBE_SOURCE_SIZE vec2<f32>( RGBE_SOURCE_WIDTH, RGBE_SOURCE_HEIGHT )
fn decodeRGBE( rgbe : vec4<f32> ) -> vec3<f32> {

    return rgbe.rgb * pow( 2.0, rgbe.a * 255.0 - MAPRAY_RGBE_EXPONENT_BIAS );

}
#endif

@fragment
fn main( @location(0) vOutputDirection : vec3<f32> ) -> @location(0) vec4<f32> {

    let outputDirection = normalize( vOutputDirection );
    let uv = equirectUv( outputDirection );

#ifdef SOURCE_IS_RGBE
    // 共有指数を補間すると値が崩れるため、デコード後にバイリニア補間する。
    let st = uv * RGBE_SOURCE_SIZE - 0.5;
    let i0 = floor( st );
    let f  = st - i0;
    let t0 = ( i0 + 0.5 ) / RGBE_SOURCE_SIZE;
    let t1 = t0 + 1.0 / RGBE_SOURCE_SIZE;
    let c00 = decodeRGBE( textureSample( envMap, envMap_sampler, t0 ) );
    let c10 = decodeRGBE( textureSample( envMap, envMap_sampler, vec2<f32>( t1.x, t0.y ) ) );
    let c01 = decodeRGBE( textureSample( envMap, envMap_sampler, vec2<f32>( t0.x, t1.y ) ) );
    let c11 = decodeRGBE( textureSample( envMap, envMap_sampler, t1 ) );
    let color = mix( mix( c00, c10, f.x ), mix( c01, c11, f.x ), f.y );
#else
    let color = textureSample( envMap, envMap_sampler, uv ).rgb;
#endif
    return vec4<f32>( color, 1.0 );

}
