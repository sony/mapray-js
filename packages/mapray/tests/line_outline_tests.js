import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PathEntity from "../dist/es/PathEntity";
import LineMaterial from "../dist/es/LineMaterial";
import Entity from "../dist/es/Entity";
import AltitudeMode from "../dist/es/AltitudeMode";
import GeoMath from "../dist/es/GeoMath";
import { normalizeLineOutline } from "../dist/es/LineOutline";
import LinePipeline from "../dist/es/LinePipeline";
import RenderState from "../dist/es/gpu/RenderState";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { withLogger, collectLogs } from "./helpers/logs";


const POINTS = [ 139.70, 35.60, 10, 139.71, 35.61, 20, 139.73, 35.61, 30 ];


function newScene()
{
    return { glenv: createGLEnvStub( createGLStub() ) };
}


function newStage( render_target = "SCENE" )
{
    return {
        getRenderTarget: () => render_target,
        getTranslucentMode: () => false,
        display_to_scene: 1,
        gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        width: 800,
        height: 600,
    };
}


function newLine( points = POINTS )
{
    const entity = new MarkerLineEntity( newScene() );
    entity.addPoints( points );
    return entity;
}


function primitiveWith( properties )
{
    return { properties };
}


const OUTLINE = { outline_width: 2, outline_color: [ 0, 0, 0 ] };


describe( "setters and getters", () => {

    test( "default to no outline", () => {
        const entity = new MarkerLineEntity( newScene() );
        expect( [ Array.from( entity.outline_color ), entity.outline_width, entity.getLineOutline() ] )
            .toEqual( [ [ 0, 0, 0 ], 0, undefined ] );
    } );

    test( "store the values as given and the outline is normalized", () => {
        const entity = new PathEntity( newScene() );
        entity.setOutlineColor( [ 1, 0.5, 0 ] );
        entity.setOutlineWidth( 2 );
        expect( [ Array.from( entity.outline_color ), entity.outline_width ] )
            .toEqual( [ [ 1, 0.5, 0 ], 2 ] );
        const outline = entity.getLineOutline();
        expect( { ...outline, outline_color: Array.from( outline.outline_color ) } )
            .toEqual( { outline_width: 2, outline_color: [ 1, 0.5, 0 ] } );
    } );

    test( "setOutlineColor copies the color and the getter returns the stored color", () => {
        const entity = new MarkerLineEntity( newScene() );
        const color = GeoMath.createVector3( [ 0.1, 0.2, 0.3 ] );
        entity.setOutlineColor( color );
        color[0] = 1;
        expect( [ Array.from( entity.outline_color ), entity.outline_color === entity.outline_color ] ).toEqual( [ [ 0.1, 0.2, 0.3 ], true ] );
    } );

    test.each( [
        [ -1,       "the outline width is -1, which is negative; 0 is used instead" ],
        [ Infinity, "the outline width is Infinity, which rendering cannot compute; 0 is used instead" ],
        [ NaN,      "the outline width is NaN, which rendering cannot compute; 0 is used instead" ],
    ] )( "an outline width of %s is stored, drawn as no outline and logged once", ( width, message ) => {
        const entity = new MarkerLineEntity( { ...newScene(), viewer: withLogger() } );
        const logs = collectLogs( entity.scene.viewer );
        entity.setOutlineWidth( width );
        entity.getLineOutline();
        expect( [ entity.outline_width, entity.getLineOutline() ] ).toEqual( [ width, undefined ] );
        expect( logs.map( item => [ item.feature, item.message ] ) ).toEqual( [
            [ "AbstractLineEntity.setOutlineWidth()", message ],
        ] );
    } );

    test( "a value logged again after a drawable value", () => {
        const entity = new MarkerLineEntity( { ...newScene(), viewer: withLogger() } );
        const logs = collectLogs( entity.scene.viewer );
        entity.setOutlineWidth( -1 );
        entity.getLineOutline();
        entity.setOutlineWidth( 1 );
        entity.getLineOutline();
        entity.setOutlineWidth( -2 );
        entity.getLineOutline();
        expect( logs ).toHaveLength( 2 );
    } );

    test( "setOutlineWidth does not log", () => {
        const entity = new MarkerLineEntity( { ...newScene(), viewer: withLogger() } );
        const logs = collectLogs( entity.scene.viewer );
        entity.setOutlineWidth( NaN );
        entity.setOutlineWidth( 2 );
        entity.setOutlineWidth( -1 );
        expect( logs ).toEqual( [] );
    } );

    test( "the outline is cached until a setter is called", () => {
        const entity = new MarkerLineEntity( newScene() );
        entity.setOutlineWidth( 2 );
        const outline = entity.getLineOutline();
        expect( entity.getLineOutline() ).toBe( outline );
        entity.setOutlineWidth( 1 );
        expect( entity.getLineOutline() ).not.toBe( outline );
        expect( entity.getLineOutline().outline_width ).toBe( 1 );
    } );

    // 作り直しとプロパティの更新は公開 API では観測できず、private の _producer と _line_outline_valid で見る
    test.each( [
        [ "setOutlineWidth",  e => e.setOutlineWidth( NaN ) ],
        [ "setOutlineColor",  e => e.setOutlineColor( GeoMath.createVector3( [ 0.1, NaN, 0.3 ] ) ) ],
    ] )( "%s with the same value again notifies nothing", ( _label, set ) => {
        const entity = new MarkerLineEntity( { ...newScene(), viewer: withLogger() } );
        set( entity );
        entity.getLineOutline();
        const points = jest.spyOn( entity._producer, "onChangePoints" );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        set( entity );
        expect( [ points.mock.calls.length, property.mock.calls.length, entity._line_outline_valid ] ).toEqual( [ 0, 0, true ] );
    } );

    test( "setOutlineColor with a different color notifies a property change", () => {
        const entity = new MarkerLineEntity( newScene() );
        const property = jest.spyOn( entity._producer, "onChangeProperty" );
        entity.setOutlineColor( GeoMath.createVector3( [ 0, 0, 0.5 ] ) );
        expect( [ property.mock.calls.length, Array.from( entity.outline_color ) ] ).toEqual( [ 1, [ 0, 0, 0.5 ] ] );
    } );

} );


describe( "normalizeLineOutline", () => {

    test.each( [
        [ 0, undefined ],
        [ 3, 3 ],
        [ 0.5, 0.5 ],
        [ -2, undefined ],
        [ NaN, undefined ],
        [ Infinity, undefined ],
        [ 1e39, undefined ],
    ] )( "outline width %s -> %s", ( width, expected ) => {
        const color = [ 1, 1, 1 ];
        const outline = normalizeLineOutline( width, color );
        expect( outline?.outline_width ).toBe( expected );
        if ( outline ) {
            expect( outline.outline_color ).toBe( color );
        }
    } );

} );


describe( "mesh", () => {

    test( "outline setters do not rebuild the mesh", () => {
        const entity = newLine();
        const spy = jest.spyOn( entity._producer, "onChangePoints" );
        entity.setOutlineWidth( 2 );
        entity.setOutlineColor( [ 1, 0, 0 ] );
        expect( spy ).not.toHaveBeenCalled();
    } );

} );


describe( "airborne primitives", () => {

    // jest では Primitive と LineMaterial がスタブなので、半透明の判定だけ本物の LineMaterial で行う
    let primitive_class;
    beforeAll( () => {
        primitive_class = Object.getPrototypeOf( newLine()._producer._primitive );
        primitive_class.isTranslucent = function( stage ) { return LineMaterial.prototype.isTranslucent( stage, this ); };
    } );
    afterAll( () => { delete primitive_class.isTranslucent; } );

    test( "one primitive without the outline, two passes for a translucent outlined line", () => {
        const entity = newLine();
        const producer = entity._producer;
        const stage = newStage();
        expect( producer.getPrimitives( stage ) ).toEqual( [ producer._primitive ] );

        entity.setOutlineWidth( 2 );
        expect( producer.getPrimitives( stage ) ).toEqual( [ producer._primitive ] );

        entity.setOpacity( 0.5 );
        const passes = producer.getPrimitives( stage );
        expect( passes.length ).toBe( 2 );
        expect( passes.map( p => p.properties.line_pass ) ).toEqual( [ 1, 2 ] );
        expect( producer.getPrimitives( stage ) ).toBe( passes );

        entity.setAnchorMode( true );
        expect( producer.getPrimitives( stage ) ).toEqual( [ producer._primitive ] );
        entity.setAnchorMode( false );

        entity.setOutlineWidth( 0 );
        expect( producer.getPrimitives( stage ) ).toEqual( [ producer._primitive ] );
    } );

    test( "pass properties inherit the updated base properties in the same frame", () => {
        const entity = new PathEntity( newScene() );
        entity.addPoints( POINTS, [ 0, 1, 2 ] );
        entity.setOutlineWidth( 2 );
        entity.setOpacity( 0.5 );
        const producer = entity._producer;
        const stage = newStage();
        producer.getPrimitives( stage );
        entity.setUpperLength( 1.5 );
        entity.setLineWidth( 7 );
        const [ band, core ] = producer.getPrimitives( stage );
        expect( Object.getPrototypeOf( band.properties ) ).toBe( producer._properties );
        expect( [ band.properties.upper_length, core.properties.upper_length, core.properties.width ] ).toEqual( [ 1.5, 1.5, 7 ] );
    } );

    test( "the pick primitive has no line pass", () => {
        const entity = newLine();
        entity.setOutlineWidth( 2 );
        entity.setOpacity( 0.5 );
        const producer = entity._producer;
        const picks = producer.getPrimitives( newStage( "RID" ) );
        expect( picks.length ).toBe( 1 );
        expect( picks[0].properties.line_pass ).toBeUndefined();
    } );

    test( "a rebuilt mesh is set to every primitive and the old mesh is disposed once", () => {
        const entity = newLine();
        const producer = entity._producer;
        producer.getPrimitives( newStage() );
        const old_mesh = producer._primitive.mesh;
        const dispose = jest.spyOn( old_mesh, "dispose" );
        entity.setDash( [ 4, 2 ] );
        producer.getPrimitives( newStage() );
        const mesh = producer._primitive.mesh;
        expect( mesh ).not.toBe( old_mesh );
        expect( [ ...producer._twoPassPrimitives, ...producer._pickPrimitives ].every( p => p.mesh === mesh ) ).toBe( true );
        expect( dispose ).toHaveBeenCalledTimes( 1 );
    } );

} );


describe( "CLAMP NORMAL passes", () => {

    function flakeProducer( entity )
    {
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        return entity._producer;
    }

    test( "two passes only for an outlined line in the scene without anchor mode", () => {
        const entity = newLine();
        const producer = flakeProducer( entity );
        const props = { width: 3, outline: OUTLINE };
        const passes = producer.getDrawPassProperties( newStage(), props );
        expect( passes.map( p => [ p.line_pass, p.width, Object.getPrototypeOf( p ) === props ] ) ).toEqual( [ [ 1, 3, true ], [ 2, 3, true ] ] );

        expect( producer.getDrawPassProperties( newStage( "RID" ), props ) ).toBeUndefined();
        expect( producer.getDrawPassProperties( newStage(), {} ) ).toBeUndefined();
        entity.setAnchorMode( true );
        expect( producer.getDrawPassProperties( newStage(), props ) ).toBeUndefined();
    } );

    test( "the pass properties are reused until the base properties are rebuilt", () => {
        const entity = newLine();
        entity.setOutlineWidth( 2 );
        const producer = flakeProducer( entity );
        const first_props = producer.getMaterialAndProperties( newStage() ).properties;
        const first = producer.getDrawPassProperties( newStage(), first_props );
        const again = producer.getDrawPassProperties( newStage(), producer.getMaterialAndProperties( newStage() ).properties );
        expect( [ again === first, again[0] === first[0], again[1] === first[1] ] ).toEqual( [ true, true, true ] );

        entity.setOutlineWidth( 3 );
        const props = producer.getMaterialAndProperties( newStage() ).properties;
        const passes = producer.getDrawPassProperties( newStage(), props );
        expect( props === first_props ).toBe( false );
        expect( passes.map( p => [ p === first[0] || p === first[1], Object.getPrototypeOf( p ) === props, p.line_pass, p.outline.outline_width ] ) )
            .toEqual( [ [ false, true, 1, 3 ], [ false, true, 2, 3 ] ] );
    } );

    test( "the flake properties carry the normalized outline", () => {
        const entity = newLine();
        const producer = flakeProducer( entity );
        expect( producer.getMaterialAndProperties( newStage() ).properties.outline ).toBeUndefined();
        entity.setOutlineWidth( 2 );
        expect( producer.getMaterialAndProperties( newStage() ).properties.outline.outline_width ).toBe( 2 );
    } );

} );


describe( "LineMaterial", () => {

    test.each( [
        [ {},                                              false, "SCENE" ],
        [ { outline_width: 2 },                            false, "SCENE" ],
        [ { outline_width: 2, opacity: 0.5 },              true,  "SCENE" ],
        [ { outline_width: 2 },                            false, "RID" ],
        [ { outline_width: 2, opacity: 0.5 },              true,  "RID" ],
    ] )( "isTranslucent %j -> %s (%s)", ( values, expected, target ) => {
        const { opacity = 1, ...outline } = values;
        const props = { opacity, outline: Object.keys( outline ).length > 0 ? { ...OUTLINE, ...outline } : undefined };
        expect( LineMaterial.prototype.isTranslucent( newStage( target ), primitiveWith( props ) ) ).toBe( expected );
    } );

    function variantOf( target, is_path, props )
    {
        return LineMaterial.variantOf( newStage( target ), { properties: props }, is_path );
    }

    test.each( [
        [ "SCENE", false, undefined,                         false, { rid: false, path: false, outline: false } ],
        [ "SCENE", true,  undefined,                         false, { rid: false, path: true,  outline: false } ],
        [ "RID",   false, undefined,                         true,  { rid: true,  path: false, outline: false } ],
        [ "SCENE", false, { outline_width: 1 },              false, { rid: false, path: false, outline: true } ],
        [ "SCENE", true,  { outline_width: 1 },              true,  { rid: false, path: true,  outline: true } ],
        [ "RID",   false, { outline_width: 1 },              false, { rid: true,  path: false, outline: false } ],
        [ "RID",   false, { outline_width: 1 },              true,  { rid: true,  path: false, outline: true } ],
    ] )( "variant in %s (path %s, outline %j, volume %s) is %j", ( target, is_path, outline, volume, expected ) => {
        const props = {
            volume,
            bake_target: volume ? Entity.BakeTarget.GROUND_AND_STRUCTURE : undefined,
            outline: outline && { ...OUTLINE, ...outline },
        };
        expect( variantOf( target, is_path, props ) ).toMatchObject( expected );
    } );

    test( "a line without the outline does not get the outline code", () => {
        const { shader } = LinePipeline.option( null, new RenderState( {} ), variantOf( "SCENE", false, { opacity: 1 } ) );
        expect( [ shader.vertex_glsl.includes( "#define LINE_OUTLINE" ), shader.fragment_glsl.includes( "#define LINE_OUTLINE" ), shader.fragment_glsl.includes( "sectionColor( highp float" ) ] )
            .toEqual( [ false, false, false ] );
        expect( shader.fragment_wgsl ).not.toMatch( /sectionColor|u_draw\.u_(core_half|outline_|line_pass)/ );
    } );

    test( "a line with the outline gets the define and the outline code after it", () => {
        const { shader } = LinePipeline.option( null, new RenderState( {} ), variantOf( "SCENE", false, { opacity: 1, outline: OUTLINE } ) );
        expect( shader.vertex_glsl.includes( "#define LINE_OUTLINE" ) ).toBe( true );
        expect( shader.fragment_glsl.indexOf( "#define LINE_OUTLINE" ) ).toBeLessThan( shader.fragment_glsl.indexOf( "sectionColor( highp float" ) );
        expect( shader.fragment_wgsl ).toMatch( /fn sectionColor\(/ );
    } );

    function setParameters( props, target = "SCENE" )
    {
        const material = new LineMaterial( createGLEnvStub( createGLStub() ), false );
        const values = {};
        material.sendUniforms = ( _format, sent ) => {
            for ( const [ name, value ] of Object.entries( sent ) ) {
                values[name] = ArrayBuffer.isView( value ) ? Array.from( value ) : value;
            }
        };
        material.setObjToClip = () => {};
        material.setObjToView = () => {};
        const stage = newStage( target );
        const primitive = { properties: props, transform: GeoMath.setIdentity( GeoMath.createMatrix() ), rid: 1 };
        material.updateMaterial( stage, primitive );
        material.setParameters( stage, primitive );
        return values;
    }

    test( "a line without the outline sets the same uniforms as before", () => {
        const values = setParameters( { width: 6, color: [ 1, 0, 0 ], opacity: 1 } );
        expect( values.u_thickness ).toEqual( [ 0, 3 ] );
        expect( Object.keys( values ).filter( name => /outline|core|line_pass/.test( name ) ) ).toEqual( [] );
    } );

    test( "an outlined line extrudes the outline and sets the outline uniforms", () => {
        const outline = { outline_width: 2, outline_color: [ 0, 0, 1 ] };
        const values = setParameters( { width: 6, color: [ 1, 0, 0 ], opacity: 1, outline, line_pass: 2 } );
        expect( [ values.u_thickness, values.u_core_half, values.u_outline_width, values.u_outline_color, values.u_line_pass ] )
            .toEqual( [ [ 0, 5 ], 3, 2, [ 0, 0, 1 ], 2 ] );
    } );

    test( "the outline uniforms reuse one object and carry the values of each primitive", () => {
        const material = new LineMaterial( createGLEnvStub( createGLStub() ), false );
        const sent_outline = [];
        material.sendUniforms = ( _format, sent ) => {
            if ( "u_outline_width" in sent ) {
                sent_outline.push( [ sent, sent.u_outline_width, sent.u_outline_color, sent.u_line_pass ] );
            }
        };
        material.setObjToClip = () => {};
        const stage = newStage();
        const colors = [ [ 0, 0, 1 ], [ 1, 0, 0 ] ];
        [ [ 2, 1 ], [ 4, 2 ] ].forEach( ( [ outline_width, line_pass ], i ) => {
            const outline = { outline_width, outline_color: colors[i] };
            const primitive = { properties: { width: 6, opacity: 1, outline, line_pass }, transform: GeoMath.setIdentity( GeoMath.createMatrix() ) };
            material.updateMaterial( stage, primitive );
            material.setParameters( stage, primitive );
        } );
        expect( sent_outline.map( ( [ sent, ...rest ] ) => [ sent === sent_outline[0][0], ...rest ] ) )
            .toEqual( [ [ true, 2, colors[0], 1 ], [ true, 4, colors[1], 2 ] ] );
    } );

    test( "the pick of an outlined line extrudes the outline without the outline shader", () => {
        const values = setParameters( { width: 6, outline: OUTLINE, line_pass: 1 }, "RID" );
        expect( values.u_thickness ).toEqual( [ 0, 5 ] );
        expect( values.u_line_pass ).toBeUndefined();
    } );

} );
