import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";


// B3dStage is internal. Exercise its built implementation without exposing a
// test-only API or constructing the WebGL renderer.
const source = fs.readFileSync( path.join( __dirname, "../dist/es/B3dScene.js" ), "utf8" );
const stage_source = source.slice( source.indexOf( "class B3dStage " ), source.indexOf( "class B3dCube " ) );
const Stage = vm.runInNewContext( `(${stage_source})`, {
    GeoMath: { maprayLog2: Math.log2 },
    B3dScene: { RADIUS_FACTOR: Math.sqrt( 3 ), LEVEL_INTERVAL: 0.5 },
} );


// 既定の main_planes は全体を裏側に置く平面で、影の走査のすべての cube が主描画の視体積の外になる
function stage( eye, main_planes = [ [0, 0, 0, -1] ] )
{
    const result = Object.create( Stage.prototype );
    result._eye_a0cs = eye;
    result._main_planes = eye ? main_planes : [];
    result._depth_plane = [0, 0, 1, 0];
    result._min_lod_depth = 0.001;
    result._lod_offset = 2;
    return result;
}


test( "B3D shadow LOD stops subdividing the cube containing the camera", () => {
    const s = stage( [0.5, 0.5, 0.5] );
    let target = -1;
    let level = 0;
    for ( ; level < 30; ++level ) {
        target = s._get_tile_target_level( {
            area_size: 2 ** -level,
            area_origin: level === 0 ? [0, 0, 0] : [0.5, 0.5, 0.5],
            level,
        } );
        if ( target >= 0 ) break;
    }
    expect( level ).toBeLessThan( 30 );
    expect( target ).toBeGreaterThanOrEqual( 0 );
    expect( target ).toBeLessThanOrEqual( level );
} );


test( "B3D shadow LOD stays finite when the cube centre rounds to the camera", () => {
    const s = stage( [0.6391011862395175, 0.7161629354128148, 0.5285254496336927] );
    expect( s._get_tile_target_level( {
        area_size: 2 ** -101,
        area_origin: [...s._eye_a0cs],
        level: 101,
    } ) ).toBe( 12 );
} );


test( "B3D keeps distant shadow LOD and ordinary main-view subdivision unchanged", () => {
    const cube = { area_size: 0.01, area_origin: [0, 0, 10], level: 10 };
    expect( stage( [0, 0, 0] )._get_tile_target_level( cube ) ).toBe( 0 );
    const main = stage( null );
    expect( main._get_tile_target_level( cube ) ).toBe( 0 );
    expect( main._get_tile_target_level( {
        area_size: 1, area_origin: [0, 0, 0], level: 0,
    } ) ).toBe( -1 );
} );


// 受光面 (主描画) と影を落とす面が違うレベルのメッシュになると、自分の影がずれる
test( "B3D shadow LOD uses the main-view depth for cubes inside the main view and the distance outside it", () => {
    // 中心 (10, 0, 10): 深度 10、距離 10√2。lod_offset 10 で深度なら 6.68 → 7、距離なら 6.18 → 6
    const cube = { area_size: 0.01, area_origin: [9.995, -0.005, 9.995], level: 10 };
    const main = stage( null );
    main._lod_offset = 10;
    const inside = stage( [0, 0, 0], [ [0, 0, 1, 0] ] );
    inside._lod_offset = 10;
    const outside = stage( [0, 0, 0] );
    outside._lod_offset = 10;

    expect( main._get_tile_target_level( cube ) ).toBe( 7 );
    expect( inside._get_tile_target_level( cube ) ).toBe( 7 );
    expect( outside._get_tile_target_level( cube ) ).toBe( 6 );
} );
