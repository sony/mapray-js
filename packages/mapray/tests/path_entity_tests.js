import PathEntity from "../dist/es/PathEntity";
import Entity from "../dist/es/Entity";
import { DIGITS_GLOBE_SCALE_LENGTH } from "./helpers/numeric";
import LinePipeline from "../dist/es/LinePipeline";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";


function newScene()
{
    return {
        glenv: {},
    };
}


test( "PathEntity.num_points starts at zero", () => {
    const entity = new PathEntity( newScene() );
    expect( entity.num_points ).toBe( 0 );
} );


test( "PathEntity.addPoints stores points and lengths in parallel", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [
            139.7, 35.6, 0,
            139.8, 35.7, 10,
            139.9, 35.8, 20,
        ],
        [ 0, 1000, 2000 ]
    );
    expect( entity.num_points ).toBe( 3 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
    expect( entity.getPointAt( 2 ) ).toEqual( [ 139.9, 35.8, 20 ] );
    expect( entity.getLengthAt( 0 ) ).toBe( 0 );
    expect( entity.getLengthAt( 1 ) ).toBe( 1000 );
    expect( entity.getLengthAt( 2 ) ).toBe( 2000 );
} );


test( "PathEntity.addPoints rejects mismatched lengths", () => {
    const entity = new PathEntity( newScene() );
    // 3 positions but 4 length entries → must throw.
    expect( () => entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000, 3000 ]
    ) ).toThrow();
} );


test( "PathEntity.getLengthAt supports negative indices", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000 ]
    );
    expect( entity.getLengthAt( -1 ) ).toBe( 2000 );
    expect( entity.getLengthAt( -3 ) ).toBe( 0 );
} );


test( "PathEntity.removePointAt removes both position and length entries", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000 ]
    );
    entity.removePointAt( 1 );
    expect( entity.num_points ).toBe( 2 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
    expect( entity.getPointAt( 1 ) ).toEqual( [ 139.9, 35.8, 20 ] );
    expect( entity.getLengthAt( 0 ) ).toBe( 0 );
    expect( entity.getLengthAt( 1 ) ).toBe( 2000 );
} );


test.each( [
    { label: "-1 (last)",   index: -1, points: [ [ 139.7, 35.6, 0 ], [ 139.8, 35.7, 10 ] ], lengths: [ 0, 1000 ] },
    { label: "-2 (middle)", index: -2, points: [ [ 139.7, 35.6, 0 ], [ 139.9, 35.8, 20 ] ], lengths: [ 0, 2000 ] },
] )( "PathEntity.removePointAt with index $label removes the matching length", ( { index, points, lengths } ) => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000 ]
    );
    entity.removePointAt( index );
    expect( entity.num_points ).toBe( 2 );
    expect( [ entity.getPointAt( 0 ), entity.getPointAt( 1 ) ] ).toEqual( points );
    expect( [ entity.getLengthAt( 0 ), entity.getLengthAt( 1 ) ] ).toEqual( lengths );
} );


test( "PathEntity.removeAllPoints empties both buffers", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10 ],
        [ 0, 1000 ]
    );
    entity.removeAllPoints();
    expect( entity.num_points ).toBe( 0 );
} );


test( "PathEntity.getLengthAt throws on out-of-range index", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0 ],
        [ 0 ]
    );
    expect( () => entity.getLengthAt( 5 ) ).toThrow();
    expect( () => entity.getLengthAt( -5 ) ).toThrow();
} );


// 緯度 10° の 2 点 (経度差 40°) を結ぶ大円は約 39.4° なので、1° 間隔で 40 等分される
function newGeodesicPath()
{
    const entity = new PathEntity( newScene() );
    entity.addPoints( [ 100, 10, 30,  140, 10, 40 ], [ 100, 1100 ] );
    entity.setArcType( Entity.ArcType.GEODESIC );
    return entity;
}


test( "PathEntity with GEODESIC interpolates the lengths of the inserted points", () => {
    const entity = newGeodesicPath();
    expect( Array.from( entity.createSubdividedLine( entity.getPointArray() ).attributes ) ).toEqual( Array.from( { length: 41 }, ( _, i ) => 100 + 25 * i ) );
} );


test( "PathEntity.getLengthAt with GEODESIC returns the lengths of the input vertices", () => {
    const entity = newGeodesicPath();
    expect( [ entity.getLengthAt( 0 ), entity.getLengthAt( 1 ) ] ).toEqual( [ 100, 1100 ] );
} );


test( "PathEntity with a positive arc_height_ratio interpolates the lengths along the lifted line", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints( [ 100, 0, 0,  140, 0, 0 ], [ 100, 1100 ] );
    entity.setArcHeightRatio( 1 );
    const lengths = Array.from( entity.createSubdividedLine( entity.getPointArray() ).attributes );
    // 両端の高度が同じ弧は中央で左右対称なので、中央の点は両端の長さの中間
    const last = lengths.length - 1;
    expect( [ lengths[0], lengths[last / 2], lengths[last] ] ).toEqual( [ 100, expect.closeTo( 600, DIGITS_GLOBE_SCALE_LENGTH ), 1100 ] );
} );


test( "PathEntity.getLengthAt with a positive arc_height_ratio returns the lengths of the input vertices", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints( [ 100, 0, 0,  140, 0, 0 ], [ 100, 1100 ] );
    entity.setArcHeightRatio( 1 );
    expect( [ entity.getLengthAt( 0 ), entity.getLengthAt( 1 ) ] ).toEqual( [ 100, 1100 ] );
} );


// プロパティの更新は公開 API では観測できず、private の _producer で見る
test.each( [
    [ "setLowerLength", ( e, v ) => e.setLowerLength( v ) ],
    [ "setUpperLength", ( e, v ) => e.setUpperLength( v ) ],
] )( "PathEntity.%s notifies a property change only when the value changes", ( _label, set ) => {
    const entity = new PathEntity( newScene() );
    set( entity, NaN );
    const property = jest.spyOn( entity._producer, "onChangeProperty" );
    set( entity, NaN );
    set( entity, 10 );
    set( entity, 10 );
    expect( property.mock.calls.length ).toBe( 1 );
} );


// 線の頂点シェーダは近クリップ面で切った端点の距離を両端の距離から補間するので、線分の 4 頂点すべてが両端の距離を持つ
test( "PathEntity line vertices carry both endpoint lengths in a_length", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2500 ]
    );
    const gocs = new Float64Array( [
        -3959000, 3352000, 3697000,
        -3966000, 3345000, 3706000,
        -3974000, 3338000, 3715000,
    ] );
    const vertices = entity.getPrimitiveProducer()._createVertices( gocs, 3, entity.attribute_info, entity.getAttributeArray() );

    const option = LinePipeline.option( new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
                                        new RenderState( {} ), { rid: false, path: true } );
    const a_length = option.vertex_buffers[0].attributes.find( a => a.name === "a_length" );
    expect( a_length.format ).toBe( "float32x2" );
    expect( entity.attribute_info ).toEqual( [ { name: "a_length", size: 2 } ] );

    const stride = vertices.length / ( 4 * 2 );
    expect( stride ).toBe( 13 );
    const expected = [ [ 0, 1000 ], [ 1000, 2500 ] ];
    for ( let segment = 0; segment < 2; ++segment ) {
        for ( let corner = 0; corner < 4; ++corner ) {
            const base = ( 4 * segment + corner ) * stride;
            expect( [ vertices[base + 11], vertices[base + 12] ] ).toEqual( expected[segment] );
        }
    }
} );
