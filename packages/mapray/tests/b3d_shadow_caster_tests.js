import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import GeoMath from "../dist/es/GeoMath";
import LightShadow from "../dist/es/LightShadow";
import ShadowCasterCulling from "../dist/es/ShadowCasterCulling";


// B3dScene needs a WebAssembly module to reach READY. Exercise the built shadow
// methods with the module's own TreeState instead of loading B3D data.
const source = fs.readFileSync( path.join( __dirname, "../dist/es/B3dScene.js" ), "utf8" );
const scene_source = source.slice( source.indexOf( "class B3dScene " ), source.indexOf( "\nB3dScene.DEFAULT_LOD_FACTOR" ) );
const stage_source = source.slice( source.indexOf( "class B3dStage " ), source.indexOf( "class B3dCube " ) );
const state_source = source.slice( source.indexOf( "const TreeState = {" ), source.indexOf( "const B3dState = {" ) );
// RenderStage.RenderTarget は const enum なので、ビルドで文字列に置き換わる
const SCENE = "SCENE";
// 既定はカスケード錐台カリングを素通しにし、カリングを見るテストだけ本物を渡す
let cascade_culling = { aabbAffectsCascade: () => true };
const { B3dScene, B3dStage, TreeState } = vm.runInNewContext(
    `${state_source}\n${scene_source}\n({ B3dScene, B3dStage: (${stage_source}), TreeState })`, {
        B3dSceneBase: class {},
        Category: { B3D_SCENE: "b3d_scene" },
        ShadowCasterCulling: { aabbAffectsCascade: ( ...args ) => cascade_culling.aabbAffectsCascade( ...args ) },
        GeoMath,
        LightShadow,
    } );

afterEach( () => {
    cascade_culling = { aabbAffectsCascade: () => true };
} );


function createScene( category_visible )
{
    const scene = createBareScene( category_visible );
    return { scene, ...createDrawingNode( [ 10, 0, 0 ] ) };
}


/** 影を描ける状態の B3dScene。キャスタのノードは createDrawingNode で作る */
function createBareScene( category_visible )
{
    const scene = Object.create( B3dScene.prototype );
    scene._status = TreeState.READY;
    scene._visibility = true;
    scene._owner = { viewer: { getVisibility: category => category !== "b3d_scene" || category_visible } };
    scene._a0cs_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    scene._shadow_casters_from_traversal = false;
    scene._num_touch_cubes = 0;
    scene._getShadowDepthMaterial = () => ( { setShadowCasterParameters() {} } );
    return scene;
}


/** 一辺 2 の cube (原点側の角が area_origin) に属するノード。draws に積んだ回数が貯まる */
function createDrawingNode( area_origin )
{
    const draws = [];
    const mesh = { draws };
    const node = {
        _cube: { area_size: 2, area_origin },
        getTileMesh: () => mesh,
        getTransform: () => GeoMath.setIdentity( GeoMath.createMatrix() ),
    };
    return { node, draws };
}


/** 光源の行列が単位行列のカスケードを開いているステージ。積んだメッシュの draws に 1 を足す */
function shadowStage()
{
    return {
        shadow_light_view_proj: GeoMath.setIdentity( GeoMath.createMatrix() ),
        shadow_pass: {
            encodeMesh: ( material, mesh, _state, record ) => {
                record();
                mesh.draws.push( 1 );
                return true;
            },
        },
    };
}


/** B3dStage.render() の SCENE パスで、nodes を可視一覧として scene に渡す */
function renderMainPass( scene, nodes )
{
    const stage = Object.create( B3dStage.prototype );
    stage._render_target = SCENE;
    stage._tree = scene;
    stage._traverse = () => { stage._mesh_node_list = Array.isArray( nodes ) ? nodes : [ nodes ]; };
    stage._draw_meshes = () => {};
    stage.render();
}


test( "B3D buildings hidden by the B3D_SCENE category do not cast shadows", () => {
    const shown = createScene( true );
    renderMainPass( shown.scene, shown.node );
    expect( shown.scene.encodeShadowCasters( shadowStage() ) ).toBe( 1 );
    expect( shown.draws ).toHaveLength( 1 );

    const hidden = createScene( false );
    renderMainPass( hidden.scene, hidden.node );
    expect( hidden.scene.encodeShadowCasters( shadowStage() ) ).toBe( 0 );
    expect( hidden.draws ).toHaveLength( 0 );

    const range = new Float64Array( [ Infinity, -Infinity ] );
    hidden.scene.accumulateViewDistanceRange( [ 0, 0, 0 ], range );
    expect( range[0] ).toBe( Infinity );

    hidden.scene.collectShadowCasters( {}, [] );
    expect( hidden.scene._shadow_mesh_node_list ).toBeNull();
} );


test( "the B3D view distance range reads the last main pass after endFrame", () => {
    const { scene, node } = createScene( true );
    renderMainPass( scene, node );
    scene.endFrame();

    // Viewer は前フレームの endFrame の後、次の主描画の前に範囲を聞く
    const range = new Float64Array( [ Infinity, -Infinity ] );
    scene.accumulateViewDistanceRange( [ 0, 0, 0 ], range );
    expect( range[0] ).toBeGreaterThanOrEqual( 10 - 1e-9 );
    expect( range[0] ).toBeLessThan( 11 );
    expect( range[1] ).toBeGreaterThan( 12 );
} );


test( "B3D buildings outside a cascade are culled and counted, and those inside it are drawn", () => {
    cascade_culling = ShadowCasterCulling;
    const scene = createBareScene( true );
    // light clip を単位行列にすると、カスケード箱は GOCS の [-1,1]^3 そのものになる
    const inside  = createDrawingNode( [ -1.5, -0.5, -1 ] );  // x [-1.5,0.5] は箱に掛かる
    const outside = createDrawingNode( [ 10, 0, 0 ] );        // x [10,12] は箱の外
    renderMainPass( scene, [ inside.node, outside.node ] );

    const counters = { culled: 0 };
    expect( scene.encodeShadowCasters( shadowStage(), counters ) ).toBe( 1 );
    expect( inside.draws ).toHaveLength( 1 );
    expect( outside.draws ).toHaveLength( 0 );
    expect( counters.culled ).toBe( 1 );
} );
