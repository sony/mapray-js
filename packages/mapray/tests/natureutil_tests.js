import GeoMath from "../dist/es/GeoMath";
import NatureUtil from "../dist/es/NatureUtil";


test( "calc_wave_vector_in_mlocs_0deg", () => {
    const actual = NatureUtil.calcWaveVectorInMLOCS( 0, 2, GeoMath.createVector3() );

    expect( actual[0] ).toBeCloseTo( 2 );
    expect( actual[1] ).toBeCloseTo( 0 );
    expect( actual[2] ).toBeCloseTo( 0 );
} );


test( "calc_wave_vector_in_mlocs_90deg", () => {
    const actual = NatureUtil.calcWaveVectorInMLOCS( 90, 3, GeoMath.createVector3() );

    expect( actual[0] ).toBeCloseTo( 0 );
    expect( actual[1] ).toBeCloseTo( 3 );
    expect( actual[2] ).toBeCloseTo( 0 );
} );


test( "get_wave_vector_in_modelcs_length", () => {
    const pos_model = GeoMath.createVector3( [GeoMath.EARTH_RADIUS, 0, 0] );
    const model_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    const wave_mlocs = NatureUtil.calcWaveVectorInMLOCS( 30, 1, GeoMath.createVector3() );
    const wave_model = NatureUtil.getWaveVectorInModelCS( pos_model, model_to_gocs, wave_mlocs, GeoMath.createVector3() );

    expect( Number.isFinite( wave_model[0] ) ).toBeTruthy();
    expect( Number.isFinite( wave_model[1] ) ).toBeTruthy();
    expect( Number.isFinite( wave_model[2] ) ).toBeTruthy();
    expect( GeoMath.length3( wave_model ) ).toBeCloseTo( 1, 5 );
} );


test( "calc_wave_vector_in_mlocs_170deg", () => {
    const actual = NatureUtil.calcWaveVectorInMLOCS( 170, 1, GeoMath.createVector3() );

    expect( actual[0] ).toBeCloseTo( Math.cos( 170 * GeoMath.DEGREE ), 7 );
    expect( actual[1] ).toBeCloseTo( Math.sin( 170 * GeoMath.DEGREE ), 7 );
    expect( actual[2] ).toBeCloseTo( 0, 7 );
} );


test( "calc_wave_vector_in_mlocs_scale_applied", () => {
    const base = NatureUtil.calcWaveVectorInMLOCS( 52, 1, GeoMath.createVector3() );
    const scaled = NatureUtil.calcWaveVectorInMLOCS( 52, 2.5, GeoMath.createVector3() );

    expect( scaled[0] ).toBeCloseTo( base[0] * 2.5, 7 );
    expect( scaled[1] ).toBeCloseTo( base[1] * 2.5, 7 );
    expect( scaled[2] ).toBeCloseTo( base[2] * 2.5, 7 );
} );
