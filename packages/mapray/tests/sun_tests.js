// Sun が持つ物理量 (照度・視直径・立体角) の検証。
//
// ディスクの放射輝度は L = E / Ω で決まる。視直径を変えると Ω が変わって L も
// 変わるが、総フラックス (照度) は変わらない、という関係がこのクラスの要である。
import Sun from "../dist/es/Sun";



// --- 既定値 ---------------------------------------------------------------

test( "the default angular diameter is the mean apparent diameter of the sun", () => {
    expect( Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE ).toBeCloseTo( 0.5334, 10 );
} );

test( "the default solid angle matches 2pi(1 - cos(theta/2))", () => {
    const sun = new Sun();
    expect( sun.solid_angle ).toBeCloseTo( 6.807e-5, 8 );
} );

test( "a new sun starts at the reference illuminance", () => {
    const sun = new Sun();
    expect( sun.illuminance ).toBe( 1.0 );
    expect( sun.illuminance_lux ).toBeCloseTo( Sun.SOLAR_ILLUMINANCE_LUX );
} );


// --- 立体角 ---------------------------------------------------------------

test( "the solid angle grows with the square of the angular diameter", () => {
    // Ω = 2π(1 − cos(θ/2)) ≈ πθ²/4 なので、θ を 2 倍にすると Ω はほぼ 4 倍になる。
    const one = Sun.solidAngleOf( 0.5334 );
    const two = Sun.solidAngleOf( 2.0 * 0.5334 );
    expect( two / one ).toBeCloseTo( 4.0, 3 );
} );

test( "setting the angular diameter updates the derived solid angle", () => {
    const sun = new Sun();
    sun.setAngularDiameterDegree( 1.0 );
    expect( sun.angular_diameter_degree ).toBeCloseTo( 1.0 );
    expect( sun.solid_angle ).toBeCloseTo( Sun.solidAngleOf( 1.0 ), 12 );
} );

test( "a non-positive or non-finite angular diameter is ignored", () => {
    const sun = new Sun();
    const before = sun.solid_angle;
    sun.setAngularDiameterDegree( 0.0 );
    sun.setAngularDiameterDegree( -1.0 );
    sun.setAngularDiameterDegree( NaN );
    expect( sun.solid_angle ).toBe( before );
} );


// --- 照度 -----------------------------------------------------------------

test( "illuminance can be set in lux and reads back unchanged", () => {
    const sun = new Sun();
    sun.setIlluminanceLux( 64000.0 );
    expect( sun.illuminance ).toBeCloseTo( 0.5 );
    expect( sun.illuminance_lux ).toBeCloseTo( 64000.0 );
} );

test( "a negative illuminance clamps to zero and NaN is ignored", () => {
    const sun = new Sun();
    sun.setIlluminance( -1.0 );
    expect( sun.illuminance ).toBe( 0.0 );
    sun.setIlluminance( NaN );
    expect( sun.illuminance ).toBe( 0.0 );
} );


// --- L = E / Ω ------------------------------------------------------------

test( "widening the disc dims it in inverse proportion to the solid angle", () => {
    // 総フラックス (照度) は変えずに視直径だけ広げると、放射輝度が Ω の分だけ下がる。
    const sun = new Sun();
    const narrow = sun.illuminance / sun.solid_angle;
    sun.setAngularDiameterDegree( 2.0 * Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE );
    const wide = sun.illuminance / sun.solid_angle;
    expect( narrow / wide ).toBeCloseTo( 4.0, 3 );
    expect( sun.illuminance ).toBe( 1.0 );
} );
