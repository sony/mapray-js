import Moon from "../dist/es/Moon";
import Sun from "../dist/es/Sun";
import * as AtmosphereLighting from "../dist/es/AtmosphereLighting";


test( "Moon starts at the default illuminance and angular diameter", () => {
    const moon = new Moon();
    expect( moon.illuminance ).toBe( Moon.DEFAULT_ILLUMINANCE );
    expect( moon.angular_diameter_degree ).toBe( Moon.DEFAULT_ANGULAR_DIAMETER_DEGREE );
    expect( moon.solid_angle ).toBeCloseTo( Moon.solidAngleOf( Moon.DEFAULT_ANGULAR_DIAMETER_DEGREE ), 12 );
} );


test( "Moon.solidAngleOf follows 2π(1 − cos(θ/2)) and the moon is slightly smaller than the sun", () => {
    expect( Moon.solidAngleOf( 0.5181 ) ).toBeCloseTo( 6.42e-5, 7 );
    expect( Moon.solidAngleOf( 0.5181 ) ).toBeLessThan( Sun.solidAngleOf( Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE ) );
    // Ω ∝ θ² (小角)
    expect( Moon.solidAngleOf( 1.0 ) / Moon.solidAngleOf( 0.5 ) ).toBeCloseTo( 4.0, 3 );
} );


test( "Moon setters clamp and reject non-finite values", () => {
    const moon = new Moon();
    moon.setIlluminance( -1 );
    expect( moon.illuminance ).toBe( 0 );
    moon.setIlluminance( NaN );
    expect( moon.illuminance ).toBe( 0 );
    moon.setIlluminance( 0.2 );
    expect( moon.illuminance ).toBe( 0.2 );
    moon.setAngularDiameterDegree( 0 );
    expect( moon.angular_diameter_degree ).toBe( Moon.DEFAULT_ANGULAR_DIAMETER_DEGREE );
    moon.setAngularDiameterDegree( 1.0 );
    expect( moon.solid_angle ).toBeCloseTo( Moon.solidAngleOf( 1.0 ), 12 );
} );


test( "the default illuminance is the physical full moon times the night adaptation gain", () => {
    expect( Moon.NIGHT_ADAPTATION_GAIN ).toBe( 20000 );
    expect( Moon.DEFAULT_ILLUMINANCE ).toBeCloseTo( 0.05, 12 );
    expect( Moon.DEFAULT_ILLUMINANCE / Moon.PHYSICAL_FULL_MOON_ILLUMINANCE ).toBeCloseTo( Moon.NIGHT_ADAPTATION_GAIN, 6 );
} );


test( "adaptationFactorOf is 1 at night, 1/gain by day, and interpolates the exponent through twilight", () => {
    const sin = ( deg ) => Math.sin( deg * Math.PI / 180 );
    expect( Moon.adaptationFactorOf( -1.0 ) ).toBe( 1.0 );
    expect( Moon.adaptationFactorOf( sin( Moon.NIGHT_SUN_ELEVATION_DEGREE ) ) ).toBe( 1.0 );
    expect( Moon.adaptationFactorOf( sin( Moon.DAY_SUN_ELEVATION_DEGREE ) ) ).toBeCloseTo( 1.0 / Moon.NIGHT_ADAPTATION_GAIN, 12 );
    expect( Moon.adaptationFactorOf( 1.0 ) ).toBeCloseTo( 1.0 / Moon.NIGHT_ADAPTATION_GAIN, 12 );
    // smoothstep の中点 (sin の中点) で指数が半分 → 係数は gain^-0.5
    const mid = 0.5 * ( sin( Moon.NIGHT_SUN_ELEVATION_DEGREE ) + sin( Moon.DAY_SUN_ELEVATION_DEGREE ) );
    expect( Moon.adaptationFactorOf( mid ) ).toBeCloseTo( Math.pow( Moon.NIGHT_ADAPTATION_GAIN, -0.5 ), 9 );
    let prev = Moon.adaptationFactorOf( sin( -20 ) );
    for ( let deg = -19; deg <= 2; ++deg ) {
        const f = Moon.adaptationFactorOf( sin( deg ) );
        expect( f ).toBeLessThanOrEqual( prev );
        prev = f;
    }
} );


test( "illuminanceAt scales the set value by the adaptation factor", () => {
    const moon = new Moon();
    moon.setIlluminance( 0.5 );
    expect( moon.illuminanceAt( -1.0 ) ).toBeCloseTo( 0.5, 12 );
    expect( moon.illuminanceAt( 1.0 ) ).toBeCloseTo( 0.5 / Moon.NIGHT_ADAPTATION_GAIN, 12 );
    expect( new Moon().illuminanceAt( 1.0 ) ).toBeCloseTo( Moon.PHYSICAL_FULL_MOON_ILLUMINANCE, 12 );
} );


test( "resolveMoonIlluminance reads the one value on Moon at the camera's sun elevation, and is 0 without a viewer", () => {
    const moon = new Moon();
    moon.setIlluminance( 0.123 );
    // 太陽もカメラも無いスタブは夜扱い (減衰なし)
    expect( AtmosphereLighting.resolveMoonIlluminance( { moon } ) ).toBe( 0.123 );
    expect( AtmosphereLighting.resolveMoonIlluminance( undefined ) ).toBe( 0 );
    // カメラ天頂 +z、太陽 +z → 昼
    const camera = { view_to_gocs: [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,6378137,1 ] };
    expect( AtmosphereLighting.resolveMoonIlluminance( { moon, camera, sun: { sun_direction: [ 0, 0, 1 ] } } ) )
        .toBeCloseTo( 0.123 / Moon.NIGHT_ADAPTATION_GAIN, 12 );
    expect( AtmosphereLighting.resolveMoonIlluminance( { moon, camera, sun: { sun_direction: [ 0, 0, -1 ] } } ) )
        .toBeCloseTo( 0.123, 12 );
} );
