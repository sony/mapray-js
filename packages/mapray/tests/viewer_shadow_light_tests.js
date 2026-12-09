// Viewer が影を焼く光源 (太陽 / 月 / 無し) を選び、その方向を影の地図に渡す経路のユニットテスト。
//
// 実 Viewer は WebGL コンテキストとキャンバスを要求するので、光源の選択が触るフィールドだけを
// Viewer.prototype 上に載せたスタブで呼ぶ。選択はフレームの中でしか走らないため private を直接呼ぶ。
import GeoMath from "../dist/es/GeoMath";
import Viewer from "../dist/es/Viewer";
import LightShadow from "../dist/es/LightShadow";
import Sun from "../dist/es/Sun";
import Moon from "../dist/es/Moon";


// カメラは北極の地表 (天頂 = +Z)
const CAMERA = { view_to_gocs: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 6378137, 1 ] };

// 北極での仰角 el、方位 az (北基準) の方向
function directionAt( elevation_deg, azimuth_deg = 135 ) {
    const el = elevation_deg * GeoMath.DEGREE, az = azimuth_deg * GeoMath.DEGREE;
    return GeoMath.createVector3( [ Math.cos( el ) * Math.sin( az ), Math.cos( el ) * Math.cos( az ), Math.sin( el ) ] );
}

function createViewerStub( { sun_elevation, moon_elevation = 45, atmosphere = {}, override = null } ) {
    const viewer = Object.create( Viewer.prototype );
    viewer._camera = CAMERA;
    viewer._sun = new Sun();
    viewer._sun.setSunDirection( directionAt( sun_elevation, 135 ) );
    viewer._moon = new Moon();
    viewer._moon.setMoonDirection( directionAt( moon_elevation, 225 ) );
    viewer._atmosphere = atmosphere;
    viewer._light_shadow = { enabled: true, computeCascadeLightViewProjs: jest.fn() };
    viewer._light_shadow_direction_override = override;
    viewer._light_shadow_dir_tmp = new Float64Array( 3 );
    viewer._light_shadow_view_tmp = GeoMath.createMatrix();
    return viewer;
}

const negated = v => [ -v[0], -v[1], -v[2] ];


test( "the sun above the horizon bakes the shadow map along the sun", () => {
    const viewer = createViewerStub( { sun_elevation: 35.7 } );
    expect( viewer._resolveShadowLight() ).toBe( LightShadow.Light.SUN );
    expect( Array.from( viewer._resolveShadowLightDir() ) ).toEqual( negated( viewer._sun.sun_direction ) );
    expect( viewer.shadow_light_direction ).not.toBeNull();
} );


test( "the sun below the horizon with the moon up bakes the shadow map along the moon", () => {
    const viewer = createViewerStub( { sun_elevation: -15, moon_elevation: 45 } );
    expect( viewer._resolveShadowLight() ).toBe( LightShadow.Light.MOON );
    expect( Array.from( viewer._resolveShadowLightDir() ) ).toEqual( negated( viewer._moon.moon_direction ) );
} );


test( "the sun below the horizon without a moon bakes nothing and reports no shadow light direction", () => {
    const viewer = createViewerStub( { sun_elevation: -15, moon_elevation: -30 } );
    expect( viewer._resolveShadowLight() ).toBe( LightShadow.Light.NONE );
    expect( viewer.shadow_light_direction ).toBeNull();
    const dst = new Float32Array( 64 ).fill( 7 );
    expect( viewer.computeShadowCascadeViewProjs( dst ) ).toBe( false );
    expect( viewer._light_shadow.computeCascadeLightViewProjs ).not.toHaveBeenCalled();
    expect( dst.every( v => v === 7 ) ).toBe( true );
} );


test( "a moon set to zero illuminance bakes nothing at night even above the horizon", () => {
    const viewer = createViewerStub( { sun_elevation: -15, moon_elevation: 45 } );
    viewer._moon.setIlluminance( 0 );
    expect( viewer._resolveShadowLight() ).toBe( LightShadow.Light.NONE );
    expect( viewer.shadow_light_direction ).toBeNull();
} );


test( "a viewer without an atmosphere has no moonlight, so the night bakes nothing", () => {
    const viewer = createViewerStub( { sun_elevation: -15, moon_elevation: 45, atmosphere: null } );
    expect( viewer._resolveShadowLight() ).toBe( LightShadow.Light.NONE );
} );


test( "an explicit shadow direction is treated as the sun's shadow even at night", () => {
    const override = new Float64Array( [ 0.3, 0.5, -0.8 ] );
    const viewer = createViewerStub( { sun_elevation: -15, moon_elevation: 45, override } );
    expect( viewer._resolveShadowLight() ).toBe( LightShadow.Light.SUN );
    expect( viewer._resolveShadowLightDir() ).toBe( override );
} );


test( "a disabled LightShadow reports no shadow light direction whatever the sun does", () => {
    const viewer = createViewerStub( { sun_elevation: 35.7 } );
    viewer._light_shadow.enabled = false;
    expect( viewer.shadow_light_direction ).toBeNull();
    expect( viewer.computeShadowCascadeViewProjs( new Float32Array( 64 ) ) ).toBe( false );
} );
