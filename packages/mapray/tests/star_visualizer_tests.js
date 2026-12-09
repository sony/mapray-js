import StarVisualizer from "../dist/es/StarVisualizer";
import { DIGITS_TRIG } from "./helpers/numeric";

// オリオン座の中心と 2 つの星だけの星表
const star_data = {
    stars: [
        [ 24436, 2, 144, 169, 255, 46.22087463320461, 229.9437459367179, -33.80503564341446, "Rigel" ],
        [ 27989, 5, 255, 160, 86, 2.738009296184429, 129.93909043306024, 16.896117963861105, "Betelgeuse" ],
    ],
    constellations: [
        [ "Ori", 0.2381983221025874, 0.9565336373445454, 0.16824077976497104, 1.693982764778222, [ 24436, 27989 ] ],
    ],
};

const mockMeshGlenvs = [];
jest.mock( "../dist/es/Mesh", () => ( { __esModule: true, default: class Mesh {
    constructor( glenv ) { mockMeshGlenvs.push( glenv ); }
    dispose() {}
} } ) );
jest.mock( "../dist/es/StarMaterial", () => ( { __esModule: true, default: class StarMaterial { dispose() {} } } ) );
jest.mock( "../dist/es/ConstellationMaterial", () => ( { __esModule: true, default: class ConstellationMaterial { dispose() {} } } ) );
jest.mock( "../dist/es/MilkyWayMaterial", () => ( { __esModule: true, default: class MilkyWayMaterial { dispose() {} } } ) );

const original_fetch = global.fetch;
const [ , x, y, z ] = star_data.constellations.find( ( [ code ] ) => code === "Ori" );

beforeEach( () => {
    mockMeshGlenvs.length = 0;
    global.fetch = async () => ( { ok: true, json: async () => star_data } );
} );

afterEach( () => {
    global.fetch = original_fetch;
} );

// Z 軸の正方向から見て、既定経度は 180°、90° と 270° の指定はそれぞれ 270° と 450° の反時計回り。
test.each( [
    [ "the default longitude", undefined, [ -x, -y, z ] ],
    [ "90 degrees", 90, [ y, -x, z ] ],
    [ "270 degrees", 270, [ -y, x, z ] ],
] )( "getConstellationPoint rotates Orion's catalog center at %s", async ( _label, longitude, expected ) => {
    const visualizer = new StarVisualizer( "stars.json" );
    await visualizer.init( { glenv: {} } );
    if ( longitude !== undefined ) {
        visualizer.setLongitude( longitude );
    }

    const point = visualizer.getConstellationPoint( "Ori" );
    for ( let i = 0; i < expected.length; ++i ) {
        expect( point[i] ).toBeCloseTo( expected[i], DIGITS_TRIG );
    }
} );

test.each( [
    [ "Rigel", 90 ],
    [ "Rigel", 270 ],
    [ "Betelgeuse", 90 ],
    [ "Betelgeuse", 270 ],
] )( "getStarPoint rotates %s in the drawing direction at %i degrees", async ( name, longitude ) => {
    const catalog_star = star_data.stars.find( star => star[8] === name );
    const [ x, y, z ] = catalog_star.slice( 5, 8 );
    const expected = longitude === 90 ? [ y, -x, z ] : [ -y, x, z ];

    const visualizer = new StarVisualizer( "stars.json" );
    await visualizer.init( { glenv: {} } );
    visualizer.setLongitude( longitude );

    const point = visualizer.getStarPoint( name );
    for ( let i = 0; i < expected.length; ++i ) {
        expect( point[i] ).toBeCloseTo( expected[i], DIGITS_TRIG );
    }
} );

test( "destroy() leaves no loaded stars until init on the next viewer completes", async () => {
    const visualizer = new StarVisualizer( "stars.json" );
    await visualizer.init( { glenv: {} } );
    visualizer.destroy();
    expect( visualizer.getStarPoint( "Rigel" ) ).toBeUndefined();

    await visualizer.init( { glenv: {} } );
    expect( visualizer.getStarPoint( "Rigel" ) ).toBeDefined();
} );

// fetch() の応答を、呼び出し側が resolve するまで返さない
function deferFetch()
{
    let respond;
    global.fetch = () => new Promise( resolve => {
        respond = () => resolve( { ok: true, json: async () => star_data } );
    } );
    return () => respond();
}

test( "init that resolves after destroy() creates no resources on the destroyed viewer", async () => {
    const respond = deferFetch();
    const visualizer = new StarVisualizer( "stars.json" );
    const glenv_a = {};
    const init_a = visualizer.init( { glenv: glenv_a } );
    visualizer.destroy();

    respond();
    await init_a;

    expect( mockMeshGlenvs ).not.toContain( glenv_a );
    expect( visualizer.getStarPoint( "Rigel" ) ).toBeUndefined();
} );

test( "init on the first viewer that resolves after init on the next viewer creates no resources again", async () => {
    const respond_a = deferFetch();
    const visualizer = new StarVisualizer( "stars.json" );
    const glenv_a = {};
    const init_a = visualizer.init( { glenv: glenv_a } );
    visualizer.destroy();

    const respond_b = deferFetch();
    const glenv_b = {};
    const init_b = visualizer.init( { glenv: glenv_b } );
    respond_b();
    await init_b;
    const mesh_count = mockMeshGlenvs.length;
    respond_a();
    await init_a;

    expect( mockMeshGlenvs.length ).toBe( mesh_count );
    expect( mockMeshGlenvs ).not.toContain( glenv_a );
    expect( visualizer.getStarPoint( "Rigel" ) ).toBeDefined();
} );
