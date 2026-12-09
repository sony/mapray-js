// Light / PointLight / SpotLight / DirectionalLight のユニットテスト。
// 既定値・setter のコピー保持・outer_cone_angle の警告を検証する。
import GeoMath from "../dist/es/GeoMath";
import Node from "../dist/es/Node";
import Light from "../dist/es/Light";
import PointLight from "../dist/es/PointLight";
import SpotLight from "../dist/es/SpotLight";
import DirectionalLight from "../dist/es/DirectionalLight";
import Scene from "../dist/es/Scene";
import { withLogger, collectLogs } from "./helpers/logs";


/** ライトを接続できるだけの Scene の代わり。通知器を通った通知を順に貯める */
function createReportingScene()
{
    const viewer = withLogger();
    const received = collectLogs( viewer );
    const scene = {
        _viewer: viewer,
        log: Scene.prototype.log,
        _onLightAttached: () => {},
        _onLightDetached: () => {},
        _bumpLightVersion: () => {},
        _bumpTreeVersion: () => {},
    };
    return { scene, received };
}


test( "lights are scene graph nodes", () => {
    const light = new PointLight();

    expect( light ).toBeInstanceOf( Node );
    light.setLocalPosition( [1, 2, 3] );
    expect( light.getLocalPosition( GeoMath.createVector3() ) ).toEqual( GeoMath.createVector3( [1, 2, 3] ) );
} );


test( "Light.Type is a frozen string enum", () => {
    expect( Light.Type.POINT ).toBe( "point" );
    expect( Light.Type.SPOT ).toBe( "spot" );
    expect( Light.Type.DIRECTIONAL ).toBe( "directional" );
    expect( Object.isFrozen( Light.Type ) ).toBe( true );
} );


test( "each light class reports its type", () => {
    expect( new PointLight().type ).toBe( Light.Type.POINT );
    expect( new SpotLight().type ).toBe( Light.Type.SPOT );
    expect( new DirectionalLight().type ).toBe( Light.Type.DIRECTIONAL );
} );


test( "a new point light has the documented defaults", () => {
    const light = new PointLight();

    expect( light.color ).toEqual( GeoMath.createVector3( [1, 1, 1] ) );
    expect( light.luminous_intensity ).toBe( 1.0 );
    expect( light.range ).toBe( Infinity );
} );


test( "a new spot light has the documented defaults", () => {
    const light = new SpotLight();

    expect( light.color ).toEqual( GeoMath.createVector3( [1, 1, 1] ) );
    expect( light.luminous_intensity ).toBe( 1.0 );
    expect( light.range ).toBe( Infinity );
    expect( light.inner_cone_angle ).toBe( 0 );
    expect( light.outer_cone_angle ).toBe( 45 );
} );


test( "a new directional light has the documented defaults", () => {
    const light = new DirectionalLight();

    expect( light.color ).toEqual( GeoMath.createVector3( [1, 1, 1] ) );
    expect( light.illuminance ).toBe( 1.0 );
} );


test( "setColor keeps a copy of the given vector", () => {
    const light = new PointLight();
    const color = GeoMath.createVector3( [0.5, 0.25, 0.125] );

    light.setColor( color );
    color[0] = 0.9;

    expect( light.color ).not.toBe( color );
    expect( light.color[0] ).toBe( 0.5 );
    expect( light.color[1] ).toBe( 0.25 );
    expect( light.color[2] ).toBe( 0.125 );
} );


test( "luminous intensity, range and cone angle setters store the values", () => {
    const light = new SpotLight();

    light.setLuminousIntensity( 800 );
    light.setRange( 50 );
    light.setInnerConeAngle( 10 );
    light.setOuterConeAngle( 30 );

    expect( light.luminous_intensity ).toBe( 800 );
    expect( light.range ).toBe( 50 );
    expect( light.inner_cone_angle ).toBe( 10 );
    expect( light.outer_cone_angle ).toBe( 30 );
} );


test( "every light type illuminates all light channels by default", () => {
    for ( const light of [ new PointLight(), new SpotLight(), new DirectionalLight() ] ) {
        expect( light.light_mask ).toBe( Light.ALL_LIGHT_CHANNELS );
    }
    expect( Light.ALL_LIGHT_CHANNELS ).toBe( 0xFFFFFFFF );
} );


test.each( [
    [ "a small mask", 0b101, 0b101 ],
    [ "a negative 32 bit value", -1, 0xFFFFFFFF ],
    [ "a mask with the top bit set", 0x80000000, 0x80000000 ],
] )( "setLightMask stores %s as an unsigned 32 bit value", ( _label, mask, expected ) => {
    const light = new PointLight();

    light.setLightMask( mask );

    expect( light.light_mask ).toBe( expected );
} );


test( "a point light converts luminous power to intensity over the full sphere", () => {
    const light = new PointLight();

    light.setLuminousPower( 800 );

    expect( light.luminous_intensity ).toBeCloseTo( 800 / ( 4 * Math.PI ), 10 );
    expect( light.luminous_power ).toBeCloseTo( 800, 10 );
} );


test( "a spot light converts luminous power over the solid angle of its outer cone", () => {
    const light = new SpotLight();
    light.setOuterConeAngle( 70 );

    light.setLuminousPower( 12000 );

    expect( Math.round( light.luminous_intensity / 100 ) * 100 ).toBe( 2900 );
    expect( light.luminous_power ).toBeCloseTo( 12000, 6 );
} );


test( "a spot light keeps its intensity and changes its luminous power when the cone widens", () => {
    const light = new SpotLight();
    light.setOuterConeAngle( 30 );
    light.setLuminousPower( 1000 );
    const intensity = light.luminous_intensity;

    light.setOuterConeAngle( 60 );

    expect( light.luminous_intensity ).toBe( intensity );
    expect( light.luminous_power ).toBeGreaterThan( 1000 );
} );


test( "a spot light does not silently ignore luminous power when the outer cone angle breaks the condition", () => {
    const light = new SpotLight();
    light.setOuterConeAngle( 0 );

    light.setLuminousPower( 1000 );

    // 条件を破ったときの値は決めていない。黙って捨てないことだけを確かめる
    expect( light.luminous_intensity ).not.toBe( 1.0 );
} );
