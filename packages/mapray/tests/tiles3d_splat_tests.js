import GeoMath from "../dist/es/GeoMath";
import { isSplatGlb } from "../dist/es/3dtiles/MeshLoader";
import TileSplat, { splatToItrf, localItrfToGocs } from "../dist/es/3dtiles/TileSplat";
import { itrfToGocs } from "../dist/es/3dtiles/TileGeometry";
import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import { createContentNodeMock } from "./helpers/tiles3d";
import { createMinimalGlb, createB3dmBytes } from "./helpers/tiles3d_bytes";


/** glTF のノードが単位行列のときの、データの変換の行列 (y と z の反転) */
const GLTF_TO_FILE = new Float64Array( [ 1, 0, 0, 0,  0, -1, 0, 0,  0, 0, -1, 0,  0, 0, 0, 1 ] );


/** WGS84 の経緯度と楕円体高から ITRF */
function geodeticToItrf( lon, lat, height )
{
    const a = 6378137, f = 1 / 298.257223563, e2 = f * ( 2 - f );
    const la = lat * Math.PI / 180, lo = lon * Math.PI / 180;
    const n = a / Math.sqrt( 1 - e2 * Math.sin( la ) ** 2 );
    return GeoMath.createVector3( [ ( n + height ) * Math.cos( la ) * Math.cos( lo ),
                                    ( n + height ) * Math.cos( la ) * Math.sin( lo ),
                                    ( n * ( 1 - e2 ) + height ) * Math.sin( la ) ] );
}


describe( "isSplatGlb", () => {

    test.each( [
        [ "KHR_gaussian_splatting", { extensionsUsed: [ "KHR_gaussian_splatting" ] } ],
        [ "the SPZ compression only", { extensionsUsed: [ "KHR_gaussian_splatting_compression_spz_2" ] } ],
    ] )( "finds %s in the JSON chunk", ( _label, extra ) => {
        expect( isSplatGlb( createMinimalGlb( { asset: { version: "2.0" }, ...extra } ) ) ).toBe( true );
    } );

    test.each( [
        [ "a mesh glb", () => createMinimalGlb( { asset: { version: "2.0" }, extensionsUsed: [ "KHR_draco_mesh_compression" ] } ) ],
        [ "a b3dm holding a splat glb",
          () => createB3dmBytes( createMinimalGlb( { asset: { version: "2.0" }, extensionsUsed: [ "KHR_gaussian_splatting" ] } ) ) ],
        [ "a short buffer", () => new ArrayBuffer( 8 ) ],
    ] )( "does not take %s for a splat glb", ( _, makeBuffer ) => {
        expect( isSplatGlb( makeBuffer() ) ).toBe( false );
    } );

    test( "does not take the extension name in other strings for a splat glb", () => {
        const copyright = createMinimalGlb( { asset: { version: "2.0", copyright: "KHR_gaussian_splatting Research Group" } } );
        expect( isSplatGlb( copyright ) ).toBe( false );
    } );

} );


describe( "splatToItrf", () => {

    // メッシュのタイルと同じ置き方: glTF (x, y, z) をタイルの (x, −z, y) に置き、タイルの変換を掛ける
    test( "places a glTF point where a mesh vertex at the same point goes", () => {
        const tile = GeoMath.setIdentity( GeoMath.createMatrix() );
        tile[12] = 100; tile[13] = 200; tile[14] = 300;
        const m = splatToItrf( tile, GLTF_TO_FILE, GeoMath.createMatrix() );
        const p = GeoMath.transformPosition_A( m, GeoMath.createVector3( [ 1, 2, 3 ] ), GeoMath.createVector3() );
        expect( Array.from( p ) ).toEqual( [ 101, 197, 302 ] );
    } );

} );


describe( "TileSplat", () => {

    /** 描くときの SH の次数として `degree` を返すシーン */
    function sceneOf( degree, atmosphere_lighting_mode = "inherit" )
    {
        return { degree, atmosphere_lighting_mode, splatShDegreeToDraw() { return this.degree; } };
    }

    // GPU のリソースを作らずに描画の値だけを見るため、constructor を通さずに組む
    function tileSplat( scene, data_sh_degree )
    {
        const splat = Object.create( TileSplat.prototype );
        splat.content = { getNode: () => ( { getScene: () => scene } ) };
        splat._data_sh_degree = data_sh_degree;
        splat._render_parameters = { sh_degree: data_sh_degree, atmosphere_lighting_mode: "inherit" };
        return splat;
    }

    test.each( [
        [ 3, 3, 3 ],
        [ 1, 3, 1 ],
        [ 3, 2, 2 ],
        [ 0, 3, 0 ],
    ] )( "draws with the scene's SH degree %i capped by the data's %i", ( scene_degree, data_degree, want ) => {
        expect( tileSplat( sceneOf( scene_degree ), data_degree ).render_parameters.sh_degree ).toBe( want );
    } );

    test( "follows a change of the scene's SH degree after loading", () => {
        const scene = sceneOf( 3 );
        const splat = tileSplat( scene, 3 );
        expect( splat.render_parameters.sh_degree ).toBe( 3 );
        scene.degree = 1;
        expect( splat.render_parameters.sh_degree ).toBe( 1 );
    } );

    test( "follows the scene's atmosphere lighting mode", () => {
        const scene = sceneOf( 3 );
        const splat = tileSplat( scene, 3 );
        expect( splat.render_parameters.atmosphere_lighting_mode ).toBe( "inherit" );
        scene.atmosphere_lighting_mode = "off";
        expect( splat.render_parameters.atmosphere_lighting_mode ).toBe( "off" );
    } );

} );


describe( "localItrfToGocs", () => {

    // メッシュは頂点ごとに itrfToGocs で写す。splat は近似の行列で写すので、タイルの大きさの範囲でずれが小さいこと
    test( "stays within 1 cm of itrfToGocs 300 m around the center", () => {
        const center = geodeticToItrf( 139.764, 35.6719, 40 );
        const m = localItrfToGocs( center, GeoMath.createMatrix() );
        for ( const offset of [ [ 300, 0, 0 ], [ 0, -300, 0 ], [ 0, 0, 300 ], [ 200, 200, -200 ] ] ) {
            const p = GeoMath.add3( center, GeoMath.createVector3( offset ), GeoMath.createVector3() );
            const want = itrfToGocs( p );
            const got = GeoMath.transformPosition_A( m, p, GeoMath.createVector3() );
            expect( Math.hypot( got[0] - want[0], got[1] - want[1], got[2] - want[2] ) ).toBeLessThan( 0.01 );
        }
    } );

} );


describe( "Tiles3DNodeContent with a splat", () => {

    function fakeTileSplat( bytes )
    {
        return { bytes, dispose: jest.fn() };
    }

    test( "counts the splat bytes in the tile cache until it unloads", () => {
        const { node, accounting } = createContentNodeMock();
        const content = new Tiles3DNodeContent( node, { uri: "tile.glb" } );
        const splat = fakeTileSplat( 1000 );

        content.setLoadedSplat( splat );
        expect( content.getLoadedSplat() ).toBe( splat );
        expect( content.getResidentBytes() ).toBe( 1000 );
        expect( accounting.cache_bytes ).toBe( 1000 );

        content.unloadMeshData();
        expect( splat.dispose ).toHaveBeenCalledTimes( 1 );
        expect( content.getLoadedSplat() ).toBeNull();
        expect( content.getResidentBytes() ).toBe( 0 );
        expect( accounting.cache_bytes ).toBe( 0 );
    } );

    test( "disposes the splat it replaces", () => {
        const { node, accounting } = createContentNodeMock();
        const content = new Tiles3DNodeContent( node, { uri: "tile.glb" } );
        const first = fakeTileSplat( 1000 );
        const second = fakeTileSplat( 300 );

        content.setLoadedSplat( first );
        content.setLoadedSplat( second );
        expect( first.dispose ).toHaveBeenCalledTimes( 1 );
        expect( second.dispose ).not.toHaveBeenCalled();
        expect( accounting.cache_bytes ).toBe( 300 );
    } );

} );
