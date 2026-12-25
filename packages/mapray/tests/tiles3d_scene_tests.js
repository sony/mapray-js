// Tiles3DScene (draw の例外隔離 / 出典とロゴ / 破棄)

import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import Viewer from "../dist/es/Viewer";
import AttributionController from "../dist/es/AttributionController";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import TileTree from "../dist/es/3dtiles/TileTree";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import StandardTiles3DProvider from "../dist/es/3dtiles/StandardTiles3DProvider";
import Resource from "../dist/es/Resource";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import ShadowDirtyState from "../dist/es/ShadowDirtyState";
import { MaprayError } from "../dist/es/MaprayError";
import { createBoxVolumeAt, createAttributionSceneMock, flushMicrotasks, createStyleSceneStub, createSceneMock, loadErrorFields, createStageMock } from "./helpers/tiles3d";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { withLogger, collectLogs } from "./helpers/logs";
import { DIGITS_TRIG, DIGITS_GOCS_DISTANCE_DIFFERENCE } from "./helpers/numeric";


// 既定は上限なし。弱い端末向けには DeviceProfile (tiles3d.max_content_bytes) が値を入れる
test( "Tiles3DScene has no content size limit by default and takes it as an opt-in", () => {
    expect( Tiles3DScene.DEFAULT_MAX_CONTENT_BYTES ).toBe( Number.POSITIVE_INFINITY );

    const scene = Object.create( Tiles3DScene.prototype );
    scene._max_content_bytes = Tiles3DScene.DEFAULT_MAX_CONTENT_BYTES;
    expect( scene.max_content_bytes ).toBe( Number.POSITIVE_INFINITY );

    scene.setMaxContentBytes( 4096 );
    expect( scene.max_content_bytes ).toBe( 4096 );
} );


test( "Tiles3DScene takes the vertical offset from the options and from setVerticalOffset", () => {
    const stub = createGLStub();
    const viewer = { glenv: createGLEnvStub( stub ), atmosphere: undefined, attribution_controller: {}, getVisibility: () => true,
                     scene: { punctual_ready: false } };
    const provider = { init: () => new Promise( () => {} ) };
    const create = ( options ) => new Tiles3DScene( { viewer, shader_cache: {} }, provider, { getThreadCount: () => 1 }, options );

    expect( create().vertical_offset ).toBe( 0 );

    const scene = create( { vertical_offset: -40 } );
    expect( scene.vertical_offset ).toBe( -40 );

    scene.setVerticalOffset( -80 );
    expect( scene.vertical_offset ).toBe( -80 );
} );


describe( "Tiles3DScene splat SH degrees", () => {

    function create( options, log = () => {} )
    {
        const viewer = { glenv: createGLEnvStub( createGLStub() ), atmosphere: undefined, attribution_controller: {},
                         getVisibility: () => true, scene: { punctual_ready: false }, log };
        const provider = { init: () => new Promise( () => {} ) };
        return new Tiles3DScene( { viewer, shader_cache: {} }, provider, { getThreadCount: () => 1 }, options );
    }

    test.each( [ "splat_sh_degree", "splat_max_sh_degree" ] )( "%s is 3 by default", ( name ) => {
        expect( create()[name] ).toBe( 3 );
    } );

    test.each( [
        [ "splat_sh_degree", -1 ],
        [ "splat_sh_degree", 2.7 ],
        [ "splat_max_sh_degree", 7 ],
        [ "splat_max_sh_degree", NaN ],
    ] )( "keeps %s %s from the options as given", ( name, value ) => {
        expect( create( { [name]: value } )[name] ).toBe( value );
    } );

    test( "keeps the degree passed to setSplatShDegree as given", () => {
        const scene = create();
        scene.setSplatShDegree( -1 );
        expect( scene.splat_sh_degree ).toBe( -1 );
    } );

    test.each( [
        [ 2.7, 2 ],
        [ 5,   5 ],
        [ -1,  0 ],
        [ NaN, 3 ],
    ] )( "draws with a splat SH degree of %s as %s", ( degree, want ) => {
        expect( create( { splat_sh_degree: degree } ).splatShDegreeToDraw() ).toBe( want );
    } );

    test( "logs an invalid splat SH degree once while it stays invalid", () => {
        const log = jest.fn();
        const scene = create( { splat_sh_degree: NaN }, log );
        scene.splatShDegreeToDraw();
        scene.splatShDegreeToDraw();
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.feature, e.target ] ) )
            .toEqual( [ [ "invalid_value", "Tiles3DScene.setSplatShDegree()", scene ] ] );
    } );

    test( "logs an invalid splat SH degree again after a valid one", () => {
        const log = jest.fn();
        const scene = create( { splat_sh_degree: -1 }, log );
        scene.splatShDegreeToDraw();
        scene.setSplatShDegree( 1 );
        scene.splatShDegreeToDraw();
        scene.setSplatShDegree( -2 );
        scene.splatShDegreeToDraw();
        expect( log ).toHaveBeenCalledTimes( 2 );
    } );

    test.each( [
        [ 7,   3 ],
        [ 1.5, 1 ],
        [ -1,  0 ],
        [ NaN, 3 ],
    ] )( "loads with a splat max SH degree of %s as %s", ( degree, want ) => {
        expect( create( { splat_max_sh_degree: degree } ).splatMaxShDegreeToLoad() ).toBe( want );
    } );

    test( "logs an invalid splat max SH degree once for the scene", () => {
        const log = jest.fn();
        const scene = create( { splat_max_sh_degree: -1 }, log );
        scene.splatMaxShDegreeToLoad();
        scene.splatMaxShDegreeToLoad();
        expect( log.mock.calls.map( ( [ e ] ) => [ e.code, e.feature, e.target ] ) )
            .toEqual( [ [ "invalid_value", "Tiles3DScene.Option.splat_max_sh_degree", scene ] ] );
    } );

} );


// 描画行列は GL を通さないと公開の入口から観測できないので、行列を作る private メソッドを直接呼ぶ
test( "TileRenderer moves the tile matrix toward the earth center by the vertical offset", () => {
    const tile_center = [ -3959512.8, 3352520.8, 3697479.7 ];   // browser-test の 3D Tiles fixture 付近 (東京タワー脇)
    const tile = { gocs_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ), box_center: tile_center };
    tile.gocs_matrix[12] = tile_center[0];
    tile.gocs_matrix[13] = tile_center[1];
    tile.gocs_matrix[14] = tile_center[2];

    const matrixWithOffset = ( vertical_offset ) => {
        const renderer = Object.create( TileRenderer.prototype );
        renderer._scene = { vertical_offset };
        return renderer._createGocsMatrix( tile, GeoMath.createMatrix() );
    };

    expect( Array.from( matrixWithOffset( 0 ) ) ).toEqual( Array.from( tile.gocs_matrix ) );

    const moved = matrixWithOffset( -80 );
    const translation = [ moved[12], moved[13], moved[14] ];
    // 地球中心からの距離が 80 m 縮み、方向は変わらない
    expect( GeoMath.length3( tile_center ) - GeoMath.length3( translation ) ).toBeCloseTo( 80, DIGITS_GOCS_DISTANCE_DIFFERENCE );
    const along = GeoMath.dot3( translation, tile_center ) / ( GeoMath.length3( translation ) * GeoMath.length3( tile_center ) );
    expect( along ).toBeCloseTo( 1, DIGITS_TRIG );
    // 回転部は変えない
    expect( Array.from( moved.slice( 0, 12 ) ) ).toEqual( Array.from( tile.gocs_matrix.slice( 0, 12 ) ) );
} );


test( "TileRenderer takes the up direction from the box center, not from the matrix origin", () => {
    // gocs_matrix の平行移動は箱の角。角を中心から 500 km 離し、向きの違いを測れる大きさにする
    const box_center = new GeoPoint( 139.7454, 35.6586, 0 ).getAsGocs( GeoMath.createVector3() );
    const corner = new GeoPoint( 139.7454, 40.1586, 0 ).getAsGocs( GeoMath.createVector3() );
    const tile = { gocs_matrix: GeoMath.setIdentity( GeoMath.createMatrix() ), box_center };
    tile.gocs_matrix[12] = corner[0];
    tile.gocs_matrix[13] = corner[1];
    tile.gocs_matrix[14] = corner[2];

    const renderer = Object.create( TileRenderer.prototype );
    renderer._scene = { vertical_offset: -80 };
    const moved = renderer._createGocsMatrix( tile, GeoMath.createMatrix() );

    const shift = GeoMath.sub3( [ moved[12], moved[13], moved[14] ], corner, GeoMath.createVector3() );
    expect( GeoMath.length3( shift ) ).toBeCloseTo( 80, DIGITS_GOCS_DISTANCE_DIFFERENCE );
    const along_center = GeoMath.dot3( shift, box_center ) / ( GeoMath.length3( shift ) * GeoMath.length3( box_center ) );
    expect( along_center ).toBeCloseTo( -1, DIGITS_TRIG );
} );


test( "Tiles3DScene reports a finite number of loading tiles", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._request_manager = { getNumLoading: () => 3 };
    scene._mesh_loader = { getNumPending: ( s ) => ( s === scene ? 2 : 99 ) };
    scene._tile_tree = { initializing: false };

    expect( scene.getNumRequested() ).toBe( 5 );

    // tileset.json の取得は RequestManager を通らない
    scene._tile_tree = { initializing: true };
    expect( scene.getNumRequested() ).toBe( 6 );
} );


// mesh.draw() 等のデータ依存の例外はシーン単位で catch し、このシーンだけ以後の描画を飛ばす (他のシーン・地形は呼び出し側で続く)。
test( "Tiles3DScene.draw catches a drawing exception, logs draw_error once, and stops drawing this scene", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._canceled = false;
    scene._draw_failed = false;
    scene._visibility = true;
    scene._owner = { viewer: withLogger( { getVisibility: () => true } ) };
    scene._event_emitter = { emit: () => {} };
    const load_errors = collectLogs( scene._owner.viewer );

    let draw_calls = 0;
    // 本物の _drawTile / mesh.draw() 一式の代わりに、壊れたタイルの例外だけを模する
    scene._drawUnsafe = () => {
        draw_calls++;
        throw new Error( "mesh.draw boom" );
    };

    const stage = {};

    // 1 フレーム目: 例外はここで吸収され、呼び出し元 (B3dCollection.draw) へは伝わらない
    expect( () => scene.draw( stage ) ).not.toThrow();
    expect( draw_calls ).toBe( 1 );
    expect( scene._draw_failed ).toBe( true );
    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0].code ).toBe( "draw_error" );
    expect( load_errors[0].level ).toBe( "error" );
    expect( load_errors[0].target ).toBe( scene );

    // 次フレーム以降: このシーンの draw は何もしない (他のシーンの draw は呼び出し元が続ける)
    expect( () => scene.draw( stage ) ).not.toThrow();
    expect( draw_calls ).toBe( 1 );
    expect( load_errors ).toHaveLength( 1 );   // _draw_failed で描画自体を止めるので、ログも増えない
} );


test( "Tiles3DScene stops shadow caster collection, depth drawing, and hashing once canceled or draw-failed", () => {
    const stale_tile = { style_texture_version: 3 };
    let shadow_tiles = [ stale_tile ];
    let depth_calls = 0;

    const scene = Object.create( Tiles3DScene.prototype );
    scene._canceled = false;
    scene._draw_failed = false;
    scene._visibility = true;
    scene._vertical_offset = 0;
    scene._shadow_casters_from_traversal = true;
    scene._owner = { viewer: withLogger( { getVisibility: () => true } ) };
    collectLogs( scene._owner.viewer );
    scene._style_applier = { revision: 1 };
    scene._tile_tree = {
        getShadowTileList: () => shadow_tiles,
        getRenderTileList: () => shadow_tiles,
        clearShadowCasters: () => { shadow_tiles = []; },
    };
    scene._renderer = {
        encodeShadowCasters: ( _stage, tiles ) => {
            depth_calls++;
            return tiles.length;
        },
    };

    const hashOf = () => {
        const hasher = new ShadowDirtyState.CasterHasher();
        hasher.reset();
        scene.hashShadowCasters( hasher );
        return hasher.value;
    };
    const emptyHash = () => {
        const hasher = new ShadowDirtyState.CasterHasher();
        hasher.reset();
        hasher.addNumber( 0 );
        return hasher.value;
    };

    expect( scene.encodeShadowCasters( {} ) ).toBe( 1 );
    expect( hashOf() ).not.toBe( emptyHash() );

    // 描画失敗後は影深度パスもハッシュもスキップし、保持していた影キャスタ一覧を空にする
    scene._drawUnsafe = () => { throw new Error( "mesh.draw boom" ); };
    scene.draw( {} );
    expect( scene._draw_failed ).toBe( true );
    expect( shadow_tiles ).toEqual( [] );
    expect( scene.encodeShadowCasters( {} ) ).toBe( 0 );
    expect( depth_calls ).toBe( 1 );
    expect( hashOf() ).toBe( emptyHash() );

    // 破棄済み (_canceled = true) でも同様に影パスとハッシュをスキップし、collectShadowCasters で一覧を空にする
    scene._draw_failed = false;
    shadow_tiles = [ stale_tile ];
    scene._canceled = true;
    scene.collectShadowCasters( {}, [] );
    expect( shadow_tiles ).toEqual( [] );
    expect( scene.encodeShadowCasters( {} ) ).toBe( 0 );
    expect( depth_calls ).toBe( 1 );
    expect( hashOf() ).toBe( emptyHash() );
} );


// splat は影を落とさないので、splat だけのシーンは影のために走査しない (走査すると画面外のタイルを読む)
test( "Tiles3DScene skips the shadow caster traversal while it has loaded only splats", () => {
    let traversals = 0;
    let shadow_tiles = [ {} ];
    const scene = Object.create( Tiles3DScene.prototype );
    Object.assign( scene, {
        _canceled: false, _draw_failed: false, _visibility: true, _frame_count: 0,
        _sse_threshold: 16, _lod_factor: 1, _cache_delete_interval: 1, _min_distance: 0, _max_distance: Infinity,
        _owner: { viewer: withLogger( { getVisibility: () => true } ) },
        _tile_tree: {
            collectShadowCasters: () => { traversals++; },
            clearShadowCasters: () => { shadow_tiles = []; },
        },
    } );
    const stage = createStageMock( [ 0, 0, 0 ] );

    scene.noteLoadedContent( "splat" );
    scene.collectShadowCasters( stage, [] );
    expect( traversals ).toBe( 0 );
    expect( shadow_tiles ).toEqual( [] );

    scene.noteLoadedContent( "mesh" );
    scene.collectShadowCasters( stage, [] );
    expect( traversals ).toBe( 1 );
} );


function renderNode( ...attributions ) {
    return { contents: attributions.map( attribution => ( { attribution } ) ) };
}


// PLATEAU の tileset と glTF は出典を持たないので、アプリが provider に出典を渡す
const PLATEAU_CREDIT = "出典：「3D都市モデル（Project PLATEAU）港区（2023年度）」（国土交通省）";


class JsonResource extends Resource {
    constructor( json, sub_json ) {
        super();
        this._json = json;
        this._sub_json = sub_json;
    }
    async load() { return this._json; }
    resolveResource() { return new JsonResource( this._sub_json ); }
}


const ATTRIBUTION_TILESET = {
    asset: { version: "1.0" }, geometricError: 64,
    root: {
        boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
        geometricError: 64,
        content: { uri: "root.glb" },
    },
};


/** provider から TileTree がルートで受け取る出典 */
async function rootAttributionsOf( provider ) {
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    await flushMicrotasks();
    return tree.root_attributions.map( attribution => attribution.display );
}


const EMPTY_TILESET_MESSAGE = "the 3D Tiles tileset has no tile content, so nothing will be drawn";


/** TileTree を作って root を読み終えるまで待ち、scene と、その間の console.warn の引数を返す */
async function warningsWhileLoadingRoot( tileset )
{
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const scene = createSceneMock( undefined, { provider: new StandardTiles3DProvider( new JsonResource( tileset ) ) } );
        new TileTree( scene );
        await flushMicrotasks();
        return { warnings: warn.mock.calls.map( args => args.join( " " ) ), scene };
    }
    finally {
        warn.mockRestore();
    }
}


/** 中身の無い tileset の警告として届いたログ */
function emptyTilesetLogs( scene )
{
    return scene.load_errors.filter( info => info.message === EMPTY_TILESET_MESSAGE );
}


// root に content も children も無い tileset は仕様上は正しいので、error にはしない。ただ、何も描かれないまま成功したように見える
test( "TileTree logs a warning once when no tile of the tileset has content", async () => {
    const tileset = {
        asset: { version: "1.0" }, geometricError: 64,
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, refine: "ADD" },
    };
    const { warnings, scene } = await warningsWhileLoadingRoot( tileset );

    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: Viewer.LogCode.MISSING_REFERENCE, feature: "content", url: undefined,
        level: Viewer.LogLevel.WARNING, source: Viewer.LogSource.TILES_3D, message: EMPTY_TILESET_MESSAGE,
    } ] );
    expect( scene.load_errors[0].target ).toBe( scene );
    expect( warnings ).toEqual( [] );
} );


test( "TileTree does not warn about an empty tileset when only a deep tile has content", async () => {
    const tileset = {
        asset: { version: "1.0" }, geometricError: 64,
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, refine: "ADD",
            children: [ {
                boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32,
                children: [ { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 25 ), geometricError: 0, content: { uri: "leaf.glb" } } ],
            } ],
        },
    };
    const { scene } = await warningsWhileLoadingRoot( tileset );

    expect( scene.load_errors ).toEqual( [] );
} );


// 組み立てた木では、展開できない implicit tiling の content と、深さの上限より先のタイルは捨てられる。
// 木を見て判定すると、content のある tileset を空と取り違える
test( "TileTree does not warn about an empty tileset when a child tile uses implicit tiling", async () => {
    const tileset = {
        asset: { version: "1.1" }, geometricError: 64,
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, refine: "ADD",
            children: [ {
                boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32,
                content: { uri: "content/{level}/{x}/{y}.glb" },
                implicitTiling: { subdivisionScheme: "QUADTREE", subtreeLevels: 2, availableLevels: 2, subtrees: { uri: "subtrees/{level}/{x}/{y}.subtree" } },
            } ],
        },
    };
    const { scene } = await warningsWhileLoadingRoot( tileset );

    expect( scene.load_errors.map( info => info.code ) ).toContain( Viewer.LogCode.UNSUPPORTED_FEATURE );
    expect( emptyTilesetLogs( scene ) ).toEqual( [] );
} );


test( "TileTree does not warn about an empty tileset when only a tile beyond the depth limit has content", async () => {
    const leaf = { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 1 ), geometricError: 0, content: { uri: "leaf.glb" } };
    let node = leaf;
    for ( let i = 0; i < Tiles3DNode.MAX_NODE_DEPTH + 4; ++i ) {
        node = { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, children: [ node ] };
    }
    const tileset = { asset: { version: "1.0" }, geometricError: 64, root: node };
    const { scene } = await warningsWhileLoadingRoot( tileset );

    expect( scene.load_errors.map( info => info.code ) ).toContain( Viewer.LogCode.EXCEEDED_LIMIT );
    expect( emptyTilesetLogs( scene ) ).toEqual( [] );
} );


test( "StandardTiles3DProvider hands its attributions option to the tile tree", async () => {
    const provider = new StandardTiles3DProvider( new JsonResource( ATTRIBUTION_TILESET ), { attributions: [ PLATEAU_CREDIT ] } );

    expect( await rootAttributionsOf( provider ) ).toEqual( [ PLATEAU_CREDIT ] );
} );


test( "StandardTiles3DProvider is not affected by later changes to the caller's attributions array", async () => {
    const attributions = [ PLATEAU_CREDIT ];
    const provider = new StandardTiles3DProvider( new JsonResource( ATTRIBUTION_TILESET ), { attributions } );

    attributions[0] = "changed";
    attributions.push( "added" );

    expect( await rootAttributionsOf( provider ) ).toEqual( [ PLATEAU_CREDIT ] );
} );


test( "StandardTiles3DProvider adds its attributions to those of a mapray cloud dataset", async () => {
    const cloud_info = { url: "tileset.json", attributions: [ { display: "©Cloud" } ] };
    const provider = new StandardTiles3DProvider( new JsonResource( cloud_info, ATTRIBUTION_TILESET ), { attributions: [ PLATEAU_CREDIT ] } );

    expect( await rootAttributionsOf( provider ) ).toEqual( [ PLATEAU_CREDIT, "©Cloud" ] );
} );


test( "StandardTiles3DProvider hands the link and logo of an attribution object to the tile tree", async () => {
    const attribution = { display: "©Provider", link: "https://example.com/", logo: "logo.svg", logo_display: { height: 16 } };
    const provider = new StandardTiles3DProvider( new JsonResource( ATTRIBUTION_TILESET ), { attributions: [ attribution ] } );
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    await flushMicrotasks();

    const [ root ] = tree.root_attributions;
    expect( [ root.display, root.link, root.logo, root.logo_display ] ).toEqual( [ "©Provider", "https://example.com/", "logo.svg", { height: 16 } ] );
} );


test( "StandardTiles3DProvider keeps the link and logo of a mapray cloud attribution", async () => {
    const cloud_info = { url: "tileset.json", attributions: [ { display: "©Cloud", link: "https://example.com/", logo: "cloud.svg" } ] };
    const provider = new StandardTiles3DProvider( new JsonResource( cloud_info, ATTRIBUTION_TILESET ) );
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    await flushMicrotasks();

    const [ root ] = tree.root_attributions;
    expect( [ root.display, root.link, root.logo ] ).toEqual( [ "©Cloud", "https://example.com/", "cloud.svg" ] );
} );


test( "StandardTiles3DProvider without the attributions option hands no attributions to the tile tree", async () => {
    const provider = new StandardTiles3DProvider( new JsonResource( ATTRIBUTION_TILESET ) );

    expect( await rootAttributionsOf( provider ) ).toEqual( [] );
} );


/** シーンが出典欄に渡す出典の文字 */
function shownTexts( scene ) {
    return scene.getDisplayedAttributions()?.asArray().map( attribution => attribution.display ) ?? [];
}


test( "Tiles3DScene shows the attributions of the drawn tiles with show_attributions and none while it draws no tile", () => {
    const nodes = [ renderNode( "Data ©Google" ) ];
    const scene = createAttributionSceneMock( { show_attributions: true, nodes } );
    expect( shownTexts( scene ) ).toEqual( [ "Data ©Google" ] );

    nodes.length = 0;
    expect( shownTexts( scene ) ).toEqual( [] );
} );


test( "Tiles3DScene removes an attribution whose tiles leave the view while another stays", () => {
    const nodes = [ renderNode( "©A" ), renderNode( "©B" ) ];
    const scene = createAttributionSceneMock( { show_attributions: true, nodes } );
    expect( shownTexts( scene ) ).toEqual( [ "©A", "©B" ] );

    nodes.pop();
    expect( shownTexts( scene ) ).toEqual( [ "©A" ] );
} );


// 届いていない子の箱を埋める親は getRenderNodes に入らないが、その親の絵を出している
test( "Tiles3DScene shows the attribution of a parent that fills unloaded child boxes", () => {
    const scene = createAttributionSceneMock( { show_attributions: true, nodes: [ renderNode( "©Child" ) ],
                                                post_render_nodes: [ renderNode( "©Parent" ) ] } );
    expect( shownTexts( scene ) ).toEqual( [ "©Child", "©Parent" ] );
} );


test( "Tiles3DScene passes the attribution of a parent that fills unloaded child boxes to the application", () => {
    const received = [];
    const scene = createAttributionSceneMock( { show_attributions: false, nodes: [ renderNode( "©Child" ) ],
                                                post_render_nodes: [ renderNode( "©Parent" ) ],
                                                event_emitter: { count: () => 1, emit: ( _name, event ) => received.push( event.attributions ) } } );

    scene._attribution.update();

    expect( received ).toEqual( [ [ "©Child", "©Parent" ] ] );
} );


// プロバイダの出典を先に、タイルの出典は描いているタイルに多く出てくる順に並べる
test( "Tiles3DScene orders tile attributions by how many drawn tiles carry them, after the provider's", () => {
    const nodes = [ renderNode( "©B" ), renderNode( "©A;©B" ), renderNode( "©A;©B" ), renderNode( "©C" ) ];
    const scene = createAttributionSceneMock( { show_attributions: true, nodes, root_attributions: [ "©Provider" ] } );
    expect( shownTexts( scene ) ).toEqual( [ "©Provider", "©B", "©A", "©C" ] );
} );


test( "Tiles3DScene keeps the provider's attributions while no drawn tile carries one", () => {
    const scene = createAttributionSceneMock( { show_attributions: true, nodes: [ renderNode( "" ) ], root_attributions: [ "©Cloud" ] } );
    expect( shownTexts( scene ) ).toEqual( [ "©Cloud" ] );
} );


test( "Tiles3DScene passes the logo of a provider attribution even for tiles without a copyright string", () => {
    const logo = { display: "Provider", logo: "logo.svg", logo_display: { height: 16 } };
    const scene = createAttributionSceneMock( { show_attributions: true, nodes: [ renderNode( "" ) ], root_attributions: [ logo ] } );

    const [ attribution ] = scene.getDisplayedAttributions().asArray();
    expect( attribution.logo ).toBe( "logo.svg" );
    expect( attribution.logo_display ).toEqual( { height: 16 } );
} );


// 出典欄は毎フレーム呼ぶので、描いているタイルの出典が前と同じ間は、分割や並べ替えをせずに同じものを返す
test( "Tiles3DScene returns the same attributions while the drawn tiles carry the same ones", () => {
    const nodes = [ renderNode( "©A" ) ];
    const scene = createAttributionSceneMock( { show_attributions: true, nodes } );
    const first = scene.getDisplayedAttributions();
    expect( scene.getDisplayedAttributions() ).toBe( first );

    nodes.push( renderNode( "©B" ) );
    expect( scene.getDisplayedAttributions() ).not.toBe( first );
} );


test( "Tiles3DScene trims the tile attributions split at ';' and drops the empty ones", () => {
    const nodes = [ renderNode( "Data SIO; Google" ), renderNode( "Google" ), renderNode( "©A;" ), renderNode( " ; " ) ];
    const scene = createAttributionSceneMock( { show_attributions: true, nodes } );
    expect( shownTexts( scene ) ).toEqual( [ "Google", "Data SIO", "©A" ] );
} );


test( "Tiles3DScene shows no attributions after drawing it failed", () => {
    const scene = createAttributionSceneMock( { show_attributions: true, nodes: [ renderNode( "©A" ) ] } );
    scene._draw_failed = true;
    expect( scene.getDisplayedAttributions() ).toBeUndefined();
} );


test( "Tiles3DScene shows no attributions while the scene is hidden and shows them again when shown", () => {
    const scene = createAttributionSceneMock( { show_attributions: true, nodes: [ renderNode( "" ) ], root_attributions: [ PLATEAU_CREDIT ] } );

    scene._visibility = false;
    expect( shownTexts( scene ) ).toEqual( [] );

    scene._visibility = true;
    expect( shownTexts( scene ) ).toEqual( [ PLATEAU_CREDIT ] );
} );


test( "Tiles3DScene does not show the provider's attributions while it draws no tile", () => {
    const scene = createAttributionSceneMock( { show_attributions: true, nodes: [], root_attributions: [ PLATEAU_CREDIT ] } );
    expect( shownTexts( scene ) ).toEqual( [] );
} );


test( "Tiles3DScene passes the provider's attributions to the application without show_attributions", () => {
    const received = [];
    const scene = createAttributionSceneMock( { show_attributions: false, nodes: [ renderNode( "" ) ], root_attributions: [ PLATEAU_CREDIT ],
                                                event_emitter: { count: () => 1, emit: ( _name, event ) => received.push( event.attributions ) } } );

    scene._attribution.update();

    expect( received ).toEqual( [ [ PLATEAU_CREDIT ] ] );
    expect( scene.getDisplayedAttributions() ).toBeUndefined();
    // 出典一覧のダイアログには show_attributions によらず出す
    expect( scene.getAttributions().asArray().map( attribution => attribution.display ) ).toEqual( [ PLATEAU_CREDIT ] );
} );


// 出典欄は表示中のシーンの出典を毎フレーム集めて 1 つにまとめる。外したシーンは集める対象から消える
test( "Two Tiles3DScenes with the same attribution show it once until both stop drawing", () => {
    const nodes_a = [ renderNode( "©PLATEAU" ) ];
    const scene_a = createAttributionSceneMock( { show_attributions: true, nodes: nodes_a } );
    const scene_b = createAttributionSceneMock( { show_attributions: true, nodes: [ renderNode( "©PLATEAU" ) ] } );
    const scenes = [ scene_a, scene_b ];
    const container_element = document.createElement( "div" );
    container_element.appendChild( document.createElement( "div" ) ).classList.add( "control-bottom-right" );
    const viewer = {
        container_element,
        layers: { num_layers: 0 }, dem_layers: { num_layers: 0 }, point_cloud_collection: { length: 0 },
        b3d_collection: {
            getIterator() {
                let i = 0;
                return { get value() { return scenes[i] ?? null; }, next() { ++i; } };
            }
        },
    };
    const ctrl = new AttributionController();
    ctrl.init( viewer );
    const texts = () => Array.from( ctrl._data_container.children ).map( e => e.textContent );

    ctrl.updateDataAttributions();
    expect( texts() ).toEqual( [ "©PLATEAU" ] );

    nodes_a.length = 0;
    ctrl.updateDataAttributions();
    expect( texts() ).toEqual( [ "©PLATEAU" ] );

    scenes.pop();
    ctrl.updateDataAttributions();
    expect( texts() ).toEqual( [] );
} );


test( "Tiles3DScene.log delivers a repeated failure every time instead of deduplicating it", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._owner = { viewer: withLogger() };
    const emitted = collectLogs( scene._owner.viewer );

    // 同じ問題を間引くかどうかは発生源が決める。Tiles3DScene と Logger では間引かない
    for ( let i = 0; i < 3; i++ ) {
        scene.log( new MaprayError( Viewer.LogCode.FETCH_ERROR, "m", { url: "https://example.com/a" } ) );
    }
    expect( emitted ).toHaveLength( 3 );
    expect( emitted.every( e => e.url === "https://example.com/a" && e.source === "tiles_3d" ) ).toBe( true );
} );


test( "Tiles3DScene.log strips credential queries from the URL in the message as well as from url", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._owner = { viewer: withLogger() };
    const received = collectLogs( scene._owner.viewer );

    const url = "tiles/a.glb?token=secret&v=2";
    scene.log( new MaprayError( Viewer.LogCode.FETCH_ERROR, "3D Tiles mesh load failed: " + url + ": empty", { url } ) );

    expect( received ).toEqual( [
        { code: Viewer.LogCode.FETCH_ERROR, message: "3D Tiles mesh load failed: tiles/a.glb?v=2: empty", url: "tiles/a.glb?v=2", target: scene,
          level: "warning", source: "tiles_3d" },
    ] );
} );


test( "Tiles3DScene logs a draw failure and dropped style features with their codes", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._canceled = false;
    scene._draw_failed = false;
    scene._visibility = true;
    scene._owner = { viewer: withLogger( { getVisibility: () => true } ) };
    const load_errors = collectLogs( scene._owner.viewer );
    scene._drawUnsafe = () => { throw new Error( "mesh.draw boom" ); };
    scene.draw( {} );

    const styled = createStyleSceneStub( Tiles3DStyle.fromJson( { color: "color('red')" } ), 4 ).scene;
    styled._owner = scene._owner;
    styled._style_applier.ensureStyleTexture( { feature_count: 20, get_feature_properties: () => ( {} ) } );

    expect( load_errors.map( loadErrorFields ) ).toEqual( [
        { code: Viewer.LogCode.DRAW_ERROR, feature: undefined, url: undefined, level: "error", source: "tiles_3d",
          message: "3D Tiles scene draw failed; this scene will no longer be drawn: mesh.draw boom" },
        { code: Viewer.LogCode.EXCEEDED_LIMIT, feature: "feature_style_texture", url: undefined, level: "warning", source: "tiles_3d",
          message: "3D Tiles feature-style: 4 features exceed max texture area (4x4); those are left unstyled." },
    ] );
    expect( load_errors.map( e => e.target ) ).toEqual( [ scene, styled ] );
} );


test( "Tiles3DScene.log prints to console.warn only when nobody listens", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._owner = { viewer: withLogger() };
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        scene.log( new MaprayError( Viewer.LogCode.FETCH_ERROR, "no listener", { url: "https://example.com/a" } ) );
        expect( warn.mock.calls ).toEqual( [ [ "mapray: no listener" ] ] );

        const received = [];
        scene._owner.viewer.addEventListenerForLog( info => { received.push( info.message ); } );
        scene.log( new MaprayError( Viewer.LogCode.FETCH_ERROR, "with listener", { url: "https://example.com/b" } ) );
        expect( received ).toEqual( [ "with listener" ] );
        expect( warn ).toHaveBeenCalledTimes( 1 );
    }
    finally {
        warn.mockRestore();
    }
} );
