import { isValidDash, isDashedPattern, normalizeDash, dashEnds, dashCycle, MAX_DASH_ELEMENTS } from "../dist/es/LineDash";
import LinePipeline from "../dist/es/LinePipeline";
import LineMaterial from "../dist/es/LineMaterial";
import RenderStage from "../dist/es/RenderStage";
import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import AltitudeMode from "../dist/es/AltitudeMode";
import Entity from "../dist/es/Entity";
import AreaUtil from "../dist/es/AreaUtil";
import GeoMath from "../dist/es/GeoMath";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { withLogger, collectLogs } from "./helpers/logs";
import { DIGITS_FLOAT32_RATIO } from "./helpers/numeric";


/** 線の頂点の、破線の頂点属性の前までの要素数 (a_position, a_direction, a_up, a_where) */
const BASE_SIZE = 11;

/** 破線の頂点属性の要素数 (a_dash_start, a_dash_end, a_dash_t) */
const DASH_SIZE = 7;


const SCENE_STAGE = { getRenderTarget: () => RenderStage.RenderTarget.SCENE, getTranslucentMode: () => false };


describe( "isValidDash", () => {

    test.each( [
        [ [] ],
        [ [ 12, 3, 2, 3 ] ],
        [ [ 5, 3, 1 ] ],
        [ [ 0, 5 ] ],
        [ new Array( 16 ).fill( 1 ) ],
    ] )( "%j is valid", value => {
        expect( isValidDash( value ) ).toBe( true );
    } );

    test.each( [
        [ [ -1, 2 ] ],
        [ [ NaN, 2 ] ],
        [ [ Infinity, 2 ] ],
        [ [ 0, 0 ] ],
        [ [ 1e39, 2 ] ],
        [ [ 1e-50, 0 ] ],
        [ new Array( 17 ).fill( 1 ) ],
        [ [ "1", 2 ] ],
        [ [ null ] ],
        [ "12,3" ],
        [ 12 ],
        [ null ],
        [ undefined ],
        [ new Float64Array( [ 1, 2 ] ) ],
    ] )( "%j is not valid", value => {
        expect( isValidDash( value ) ).toBe( false );
    } );

    test( "the limit is 16 elements counted on the given array", () => {
        expect( MAX_DASH_ELEMENTS ).toBe( 16 );
        expect( isValidDash( new Array( 15 ).fill( 1 ) ) ).toBe( true );
    } );

} );


describe( "isDashedPattern", () => {

    test( "a non-empty valid array is dashed", () => {
        expect( isDashedPattern( [ 12, 3, 2, 3 ] ) ).toBe( true );
    } );

    test.each( [
        [ [] ],
        [ [ 0, 0 ] ],
        [ [ -1, 2 ] ],
    ] )( "%j is not dashed", value => {
        expect( isDashedPattern( value ) ).toBe( false );
    } );

} );


describe( "normalizeDash", () => {

    test( "an even array is kept", () => {
        expect( normalizeDash( [ 12, 3, 2, 3 ] ) ).toEqual( [ 12, 3, 2, 3 ] );
    } );

    test( "an odd array is repeated twice", () => {
        expect( normalizeDash( [ 5, 3, 1 ] ) ).toEqual( [ 5, 3, 1, 5, 3, 1 ] );
    } );

    test( "the input array is copied", () => {
        const array = [ 4, 2 ];
        const dash = normalizeDash( array );
        array[0] = 9;
        expect( dash ).toEqual( [ 4, 2 ] );
    } );

} );


test( "dashEnds accumulates the lengths and pads with the cycle", () => {
    const ends = dashEnds( [ 12, 3, 2, 3 ] );
    expect( ends ).toHaveLength( 32 );
    expect( Array.from( ends.subarray( 0, 6 ) ) ).toEqual( [ 12, 15, 17, 20, 20, 20 ] );
    expect( ends[31] ).toBe( 20 );
} );


test( "dashEnds fills the vec4 array of the line uniform block", () => {
    const uniform = LinePipeline.DRAW_UNIFORMS.require( "u_dash_ends" );
    expect( dashEnds( [ 1 ] ) ).toHaveLength( 4 * uniform.count );
} );


test( "dashCycle is the sum", () => {
    expect( dashCycle( [ 12, 3, 2, 3 ] ) ).toBe( 20 );
} );


test( "the translucent gap makes a line translucent only where the dashed shader draws it", () => {
    const material = new LineMaterial( createGLEnvStub( createGLStub() ), false );
    const stage = target => ( { getRenderTarget: () => target } );
    const dash = { dash_gap_color: [ 1, 0, 0 ], dash_gap_opacity: 0.5 };
    const of = ( target, properties ) => material.isTranslucent( stage( target ), { properties } );
    expect( of( RenderStage.RenderTarget.SCENE, { opacity: 1, dash } ) ).toBe( true );
    expect( of( RenderStage.RenderTarget.SCENE, { opacity: 1, dash: { ...dash, dash_gap_color: null } } ) ).toBe( false );
    // ピックは隙間も線として描くので、深度を書く不透明の扱いにする
    expect( of( RenderStage.RenderTarget.RID, { opacity: 1, dash } ) ).toBe( false );
    expect( of( RenderStage.RenderTarget.SCENE, { opacity: 1, volume: true, dash } ) ).toBe( true );
    expect( of( RenderStage.RenderTarget.RID, { opacity: 0.5, dash } ) ).toBe( true );
} );


// 空中の線は描くたびにプリミティブを更新するので、更新を描画の代わりに呼んでログを見る
describe( "undrawable dash arrays of airborne lines", () => {

    function newAirborneLine()
    {
        const scene = { glenv: createGLEnvStub( createGLStub() ), viewer: withLogger() };
        const entity = new MarkerLineEntity( scene );
        entity.addPoints( [ 139.70, 35.60, 100, 139.71, 35.61, 100 ] );
        entity._producer.getPrimitives( SCENE_STAGE );
        return entity;
    }

    function setAndDraw( entity, dash )
    {
        entity.setDash( dash );
        entity._producer.getPrimitives( SCENE_STAGE );
        entity._producer.getPrimitives( SCENE_STAGE );
    }

    test( "an undrawable array set on a solid line is logged once", () => {
        const entity = newAirborneLine();
        const logs = collectLogs( entity.scene.viewer );
        setAndDraw( entity, [ -1 ] );
        expect( logs.map( item => item.message ) ).toEqual( [ "the dash pattern is [-1], which rendering cannot draw; a solid line is drawn instead" ] );
    } );

    test( "an undrawable array set again after an empty array is logged again", () => {
        const entity = newAirborneLine();
        const logs = collectLogs( entity.scene.viewer );
        setAndDraw( entity, [ -1 ] );
        setAndDraw( entity, [] );
        setAndDraw( entity, [ -2 ] );
        expect( logs ).toHaveLength( 2 );
    } );

    test( "an undrawable array replaced by another undrawable array is not logged again", () => {
        const entity = newAirborneLine();
        const logs = collectLogs( entity.scene.viewer );
        setAndDraw( entity, [ -1 ] );
        setAndDraw( entity, [ -2 ] );
        expect( logs ).toHaveLength( 1 );
    } );

} );


describe( "dash vertex attributes of airborne lines", () => {

    function newAirborneLine()
    {
        const scene = { glenv: createGLEnvStub( createGLStub() ), viewer: withLogger() };
        const entity = new MarkerLineEntity( scene );
        entity.addPoints( [ 139.70, 35.60, 100, 139.71, 35.61, 100 ] );
        return entity;
    }

    test( "each vertex holds the ends of its piece in model coordinates and its fraction in the piece", () => {
        const entity = newAirborneLine();
        const gocs = new Float64Array( [ 10, 0, 0, 13, 4, 0, 13, 4, 12 ] );
        const vertices = entity._producer._createVertices( gocs, 3, [], undefined, true );
        const stride = BASE_SIZE + DASH_SIZE;
        expect( vertices.length ).toBe( 4 * 2 * stride );
        const dashOf = v => Array.from( vertices.subarray( v * stride + BASE_SIZE, ( v + 1 ) * stride ) );
        // 始左、始右、終左、終右の順で、ピースの端はどの頂点でも同じ値
        expect( [ 0, 1, 2, 3 ].map( dashOf ) ).toEqual( [ 0, 0, 1, 1 ].map( t => [ 0, 0, 0, 3, 4, 0, t ] ) );
        expect( [ 4, 5, 6, 7 ].map( dashOf ) ).toEqual( [ 0, 0, 1, 1 ].map( t => [ 3, 4, 0, 3, 4, 12, t ] ) );
    } );

    test( "a dashed line draws a mesh with the dash attributes and passes the dash properties", () => {
        const entity = newAirborneLine();
        entity.setDash( [ 4, 2 ] );
        const [ primitive ] = entity._producer.getPrimitives( SCENE_STAGE );
        expect( [ "a_dash_start", "a_dash_end", "a_dash_t" ].map( name => primitive.mesh.hasAttribute( name ) ) ).toEqual( [ true, true, true ] );
        expect( primitive.properties.dash ).toMatchObject( { dash_cycle: 6, dash_count: 2 } );
    } );

    test( "a solid line has neither the dash attributes nor the dash properties", () => {
        const entity = newAirborneLine();
        const [ primitive ] = entity._producer.getPrimitives( SCENE_STAGE );
        expect( primitive.mesh.hasAttribute( "a_dash_start" ) ).toBe( false );
        expect( primitive.properties.dash ).toBeUndefined();
    } );

} );


describe( "CLAMP dashed lines", () => {

    const AREA_HEIGHT = 40;

    // 東経 135〜157.5 度、北緯 21〜41 度付近
    const TOKYO_AREA = { x: 14, y: 6, z: 4 };

    // 東経 0〜22.5 度、北緯 0〜22 度付近
    const EAST_OF_ZERO = { x: 8, y: 7, z: 4 };

    const HEIGHT_RANGE = { height_min: 0, height_max: 0 };

    const POINTS = [ 139.70, 35.60, 0, 139.71, 35.61, 0, 139.73, 35.61, 0 ];

    function newClampLine( points = POINTS )
    {
        const scene = { glenv: createGLEnvStub( createGLStub() ), viewer: withLogger() };
        const entity = new MarkerLineEntity( scene );
        entity.setAltitudeMode( AltitudeMode.CLAMP );
        entity.addPoints( points );
        return entity;
    }

    function samplerProvider( height )
    {
        return { newLinearSampler: () => ( { sample: () => height } ) };
    }

    /**
     * createMesh() で作った頂点の、属性 name の値を頂点ごとに返す
     */
    function attributeOf( entity, area, name, height = AREA_HEIGHT )
    {
        const producer = entity._producer;
        const spy = jest.spyOn( producer, entity.render_type === Entity.RenderType.BAKE ? "_createVerticesForPrism" : "_createVertices" );
        const mesh = producer.createMesh( area, [ 0, 0 ], samplerProvider( height ), HEIGHT_RANGE );
        const vertices = spy.mock.results[0].value;
        spy.mockRestore();
        const entry = mesh._attrib_data[name];
        if ( entry === undefined ) {
            return undefined;
        }
        const stride = entry.byte_stride / 4;
        const offset = entry.byte_offset / 4;
        return Array.from( { length: vertices.length / stride },
                           ( _, v ) => Array.from( vertices.subarray( v * stride + offset, v * stride + offset + entry.num_components ) ) );
    }

    function heightOf( area, model_point )
    {
        const center = AreaUtil.getCenter( area, GeoMath.createVector3() );
        return GeoMath.length3( model_point.map( ( v, i ) => v + center[i] ) ) - GeoMath.EARTH_RADIUS;
    }

    test( "the piece ends are at height 0, not at the heights of the area", () => {
        const entity = newClampLine();
        entity.setDash( [ 4, 2 ] );
        const heights = name => attributeOf( entity, TOKYO_AREA, name ).map( p => heightOf( TOKYO_AREA, p ) );
        expect( heights( "a_position" ) ).toEqual( new Array( 8 ).fill( expect.closeTo( AREA_HEIGHT, 0 ) ) );
        expect( heights( "a_dash_start" ) ).toEqual( new Array( 8 ).fill( expect.closeTo( 0, 0 ) ) );
        expect( heights( "a_dash_end" ) ).toEqual( new Array( 8 ).fill( expect.closeTo( 0, 0 ) ) );
    } );

    test( "the piece ends do not change with the DEM of later meshes", () => {
        const entity = newClampLine();
        entity.setDash( [ 4, 2 ] );
        const first = attributeOf( entity, TOKYO_AREA, "a_dash_start" );
        expect( attributeOf( entity, TOKYO_AREA, "a_dash_start", 300 ) ).toEqual( first );
    } );

    test( "changing the points makes the piece ends again", () => {
        const entity = newClampLine();
        entity.setDash( [ 4, 2 ] );
        attributeOf( entity, TOKYO_AREA, "a_dash_start" );
        entity.addPoints( [ 139.74, 35.62, 0 ] );
        const heights = attributeOf( entity, TOKYO_AREA, "a_dash_end" ).map( p => heightOf( TOKYO_AREA, p ) );
        expect( heights ).toEqual( new Array( 12 ).fill( expect.closeTo( 0, 0 ) ) );
    } );

    test( "a piece end at a vertex that is not finite is NaN", () => {
        const entity = newClampLine( [ 139.70, 35.60, 0, NaN, 35.61, 0, 139.73, 35.61, 0 ] );
        entity.setDash( [ 4, 2 ] );
        entity._producer._prepareDashPoints();
        const points = Array.from( entity._producer._dash_points );
        expect( points.slice( 3, 6 ).every( Number.isNaN ) ).toBe( true );
        for ( const i of [ 0, 2 ] ) {
            expect( GeoMath.length3( points.slice( 3 * i, 3 * i + 3 ) ) - GeoMath.EARTH_RADIUS ).toBeCloseTo( 0, 0 );
        }
    } );

    test( "a_dash_t is the position of the vertex in its piece, also for a piece cut at the edge of the area", () => {
        const entity = newClampLine( [ -0.02, 10, 0, 0.02, 10, 0 ] );
        entity.setDash( [ 4, 2 ] );
        const t = attributeOf( entity, EAST_OF_ZERO, "a_dash_t" ).map( ( [ v ] ) => v );
        expect( t ).toEqual( [ 0.5, 0.5, 1, 1 ].map( v => expect.closeTo( v, 6 ) ) );
    } );

    describe( "a piece whose longitude difference is exactly 180°", () => {

        // 東経 157.5〜180 度、北緯 0〜22 度付近
        const WEST_OF_180 = { x: 15, y: 7, z: 4 };

        // 西経 45〜22.5 度、北緯 0〜22 度付近
        const WEST_OF_22_5 = { x: 6, y: 7, z: 4 };

        function dashT( points, area )
        {
            const entity = newClampLine( points );
            entity.setDash( [ 4, 2 ] );
            return attributeOf( entity, area, "a_dash_t" ).map( ( [ v ] ) => v );
        }

        /** BAKE で描いたときの、プリズムごとの a_dash_range */
        function dashRanges( points, area )
        {
            const entity = newClampLine( points );
            entity.setRenderType( Entity.RenderType.BAKE );
            entity.setDash( [ 4, 2 ] );
            // プリズムごとに 24 頂点
            return attributeOf( entity, area, "a_dash_range" ).filter( ( _, v ) => v % 24 === 0 );
        }

        const closeTo = values => values.map( v => expect.closeTo( v, DIGITS_FLOAT32_RATIO ) );

        test.each( [ 180, -180, 540, 1980 ] )( "goes east from 0° to %p° like the drawn segment", end_lon => {
            const points = [ 0, 10, 0, end_lon, 10, 0 ];
            expect( dashT( points, EAST_OF_ZERO ) ).toEqual( closeTo( [ 0, 0, 0.125, 0.125 ] ) );
            expect( dashT( points, WEST_OF_180 ) ).toEqual( closeTo( [ 0.875, 0.875, 1, 1 ] ) );
            expect( dashRanges( points, EAST_OF_ZERO ) ).toEqual( [ closeTo( [ 0, 0.125 ] ) ] );
            expect( dashRanges( points, WEST_OF_180 ) ).toEqual( [ closeTo( [ 0.875, 1 ] ) ] );
        } );

        test( "reaches 1 at the end vertex when the difference in radians rounds past π", () => {
            const points = [ 140.22, 10, 0, -39.78, 10, 0 ];
            expect( dashT( points, WEST_OF_22_5 ) ).toEqual( closeTo( [ 174.78 / 180, 174.78 / 180, 1, 1 ] ) );
            expect( dashRanges( points, WEST_OF_22_5 ) ).toEqual( [ closeTo( [ 174.78 / 180, 1 ] ) ] );
        } );

        test( "goes west when the difference is -179.99999999999997° in degrees and exactly -π in radians", () => {
            const points = [ -143.15, 10, 0, -323.15, 10, 0 ];
            // 線分の始点側の頂点が先に並ぶ
            expect( dashT( points, WEST_OF_180 ) ).toEqual( closeTo( [ 36.85 / 180, 36.85 / 180, 59.35 / 180, 59.35 / 180 ] ) );
            expect( dashRanges( points, WEST_OF_180 ) ).toEqual( [ closeTo( [ 36.85 / 180, 59.35 / 180 ] ) ] );
        } );
    } );

    test( "a solid line has no dash attributes and does not make the piece ends", () => {
        const entity = newClampLine();
        expect( attributeOf( entity, TOKYO_AREA, "a_dash_start" ) ).toBeUndefined();
        entity.addPoints( [ 139.74, 35.62, 0 ] );
        attributeOf( entity, TOKYO_AREA, "a_position" );
        expect( entity._producer._dash_points.length ).toBe( 0 );
    } );

    test( "a BAKE line has the same piece ends as a NORMAL line, and the ranges of its prisms start and end at a_dash_t of the NORMAL line", () => {
        const normal = newClampLine();
        normal.setDash( [ 4, 2 ] );
        const baked = newClampLine();
        baked.setRenderType( Entity.RenderType.BAKE );
        baked.setDash( [ 4, 2 ] );
        // 通常の描画は線分ごとに 4 頂点、BAKE はプリズムごとに 24 頂点
        const ofPiece = ( values, size ) => values.filter( ( _, v ) => v % size === 0 );
        const normal_t = attributeOf( normal, TOKYO_AREA, "a_dash_t" ).map( ( [ t ] ) => t );
        expect( ofPiece( attributeOf( baked, TOKYO_AREA, "a_dash_start" ), 24 ) ).toEqual( ofPiece( attributeOf( normal, TOKYO_AREA, "a_dash_start" ), 4 ) );
        expect( ofPiece( attributeOf( baked, TOKYO_AREA, "a_dash_end" ), 24 ) ).toEqual( ofPiece( attributeOf( normal, TOKYO_AREA, "a_dash_end" ), 4 ) );
        expect( ofPiece( attributeOf( baked, TOKYO_AREA, "a_dash_range" ), 24 ) ).toEqual( [ 0, 1 ].map( i => [ normal_t[4 * i], normal_t[4 * i + 2] ] ) );
        const heights = attributeOf( baked, TOKYO_AREA, "a_dash_start" ).map( p => heightOf( TOKYO_AREA, p ) );
        expect( heights ).toEqual( new Array( 48 ).fill( expect.closeTo( 0, 0 ) ) );
    } );

    test( "the ratio a BAKE line interpolates the range with is the same on the ground and above it", () => {
        // line2 の頂点シェーダとフラグメントシェーダの progress_per_line を、プリズムの情報から同じ式で求める
        const entity = newClampLine();
        entity.setRenderType( Entity.RenderType.BAKE );
        entity.setDash( [ 4, 2 ] );
        const producer = entity._producer;
        const spy = jest.spyOn( producer, "_createVerticesForPrism" );
        producer.createMesh( TOKYO_AREA, [ 0, 0 ], samplerProvider( AREA_HEIGHT ), HEIGHT_RANGE );
        const prisms = spy.mock.calls[0][2].vert_data;
        spy.mockRestore();

        const { cross3, normalize3, dot3, sub3, createVector3 } = GeoMath;
        const aligned = ( r, n ) => normalize3( cross3( cross3( r, n, createVector3() ), r, createVector3() ), createVector3() );
        const ratioOf = ( prism, p ) => {
            const ds = dot3( aligned( prism.right_normal, prism.start_normal ), sub3( p, prism.start_center, createVector3() ) );
            const de = dot3( aligned( prism.right_normal, prism.end_normal ),   sub3( p, prism.end_center, createVector3() ) );
            return ds / (ds + de);
        };
        const raise = ( p, h ) => {
            const up = normalize3( p, createVector3() );
            return p.map( ( v, i ) => v + h * up[i] );
        };
        for ( const prism of prisms ) {
            expect( ratioOf( prism, prism.start_center ) ).toBeCloseTo( 0, 9 );
            expect( ratioOf( prism, prism.end_center ) ).toBeCloseTo( 1, 9 );
            for ( const f of [ 0.25, 0.5, 0.75 ] ) {
                // 線から横へずらした地表の点と、その上の構造物の高さの点
                const side = prism.right_normal.map( v => 5 * v );
                const ground = prism.start_center.map( ( v, i ) => v + f * (prism.end_center[i] - v) + side[i] );
                const ratio = ratioOf( prism, ground );
                expect( ratio ).toBeCloseTo( f, 3 );
                expect( ratioOf( prism, raise( ground, 300 ) ) ).toBeCloseTo( ratio, 7 );
            }
        }
    } );

    test( "a line given an undrawable array is drawn without the dash attributes and properties", () => {
        const entity = newClampLine();
        entity.setDash( [ -1 ] );
        expect( attributeOf( entity, TOKYO_AREA, "a_dash_start" ) ).toBeUndefined();
        expect( entity._producer.getMaterialAndProperties( SCENE_STAGE ).properties.dash ).toBeUndefined();
    } );

} );
