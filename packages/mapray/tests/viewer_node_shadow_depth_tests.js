// Viewer._encodeNodeShadowCasters (木の Renderable の影キャスタ) のユニットテスト。
//
// 収集 (実 Scene) でカスケードのビューに入らなかったキャスタは捨て、Scene のカリングを止めると捨てずに積むこと、
// 主カメラの外でカスケードの中のキャスタは主描画に出ずにそのカスケードの影だけに描かれること、
// 深度の variant が頂点フック・スキン・インスタンシングごとに 1 つに intern され、頂点フック付きは GL を直接呼ぶ経路で描かれてその uniform で深度パスでも走ることを固定する。
// 実 Viewer は WebGL コンテキストとキャンバスを要求するので、この関数が触るフィールドだけを
// Viewer.prototype 上に載せたスタブで呼ぶ。影のパスは描画の中でしか走らないため private を直接呼ぶ。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Viewer from "../dist/es/Viewer";
import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import ModelMaterial from "../dist/es/ModelMaterial";
import LightShadow from "../dist/es/LightShadow";
import ModelEntity from "../dist/es/ModelEntity";
import { CASCADE_0, EMPTY_CASCADE } from "./helpers/cascade";
import { createShadowStage } from "./helpers/shadow_stage";


// カスケード 0 だけが原点付近の箱で、残りは何も無い遠くの箱
const CASCADES = [ CASCADE_0, EMPTY_CASCADE, EMPTY_CASCADE, EMPTY_CASCADE ];


/**
 * 影を描く主カメラ (視点空間 = GOCS、平面 main_planes) の実 Scene に、position の単位箱の MeshNode を 1 つ載せ、
 * それを影のパスに渡す Viewer のスタブ
 */
function createShadowScene( position, main_planes = [], stub = createGLStub() )
{
    const scene_viewer = {
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            createRenderInfo: () => ( { volume_planes: main_planes } ),
        },
        computeShadowCascadeViewProjs: ( dst ) => {
            CASCADES.forEach( ( m, i ) => dst.set( m, i * 16 ) );
            return true;
        },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    };
    const scene = new Scene( scene_viewer, createGLEnvStub( stub ) );
    const node = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    node.setLocalPosition( position );
    scene.addNode( node );

    const stage = {
        viewer: scene_viewer,
        getRenderTarget: () => "SCENE",
        display_to_scene: 1.0,
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
    };
    const collect = () => {
        ++scene_viewer.frame_number;
        scene.updateNodeFrame( stage );
    };

    const viewer = internDepthMaterials( Object.create( Viewer.prototype ), stub );
    viewer._node_visibility = true;
    viewer._scene = scene;
    return { scene, scene_viewer, node, stage, collect, viewer, stub, shadow_stage: createShadowStage() };
}


/** 影の深度 variant を実際に intern する Viewer のスタブ */
function internDepthMaterials( viewer, stub )
{
    viewer._glenv = createGLEnvStub( stub );
    viewer._shadow_depth_materials = new Map();
    viewer._shadow_depth_of = new Map();
    viewer._shadow_depth_of_entity = new Map();
    return viewer;
}


/** 全カスケードの影を描き、カスケード毎の描く Renderable の数と、捨てた数 */
function drawShadows( viewer, { stage, setCascade } )
{
    const counters = { culled: 0 };
    const draws = CASCADES.map( ( m, i ) => {
        setCascade( m );
        return viewer._encodeNodeShadowCasters( stage, i, counters );
    } );
    return { draws, culled: counters.culled };
}


// x = 50 の箱 (半径 √3 / 2) はどのカスケードの箱の外。主カメラの視体積は全空間
const OUTSIDE = [ 50, 0, 2 ];


test( "a node caster outside the cascade is culled while scene culling is on", () => {
    const { collect, viewer, shadow_stage } = createShadowScene( OUTSIDE );
    collect();

    expect( drawShadows( viewer, shadow_stage ) ).toEqual( { draws: [ 0, 0, 0, 0 ], culled: 4 } );
    expect( shadow_stage.encoded ).toEqual( [] );
} );


test( "a node caster outside the cascade is encoded while scene culling is off", () => {
    const { scene, collect, viewer, shadow_stage } = createShadowScene( OUTSIDE );
    scene.setCulling( false );
    collect();

    expect( drawShadows( viewer, shadow_stage ) ).toEqual( { draws: [ 1, 1, 1, 1 ], culled: 0 } );
    const renderable = scene.node_renderables[0];
    expect( shadow_stage.encoded.map( e => [ e.renderable, e.material ] ) ).toEqual( new Array( 4 ).fill( [ renderable, viewer._getShadowDepthMaterial( renderable ) ] ) );
} );


test( "a MeshNode casts shadows by default", () => {
    expect( createShadowScene( OUTSIDE ).node.cast_shadows ).toBe( true );
} );


test( "a MeshNode with cast shadows disabled is not drawn in any cascade", () => {
    const { scene, node, collect, viewer, shadow_stage } = createShadowScene( OUTSIDE );
    scene.setCulling( false );
    node.setCastShadows( false );
    collect();

    expect( drawShadows( viewer, shadow_stage ).draws ).toEqual( [ 0, 0, 0, 0 ] );
    expect( shadow_stage.encoded ).toEqual( [] );
} );


// z = 2 の箱は主カメラの平面 z = 10 の外で、カスケード 0 の中
test( "a node inside a cascade but outside the main view is skipped by the main pass and encoded by that cascade only", () => {
    const { scene, stage, collect, viewer, shadow_stage } = createShadowScene( [ 0, 0, 2 ], [ [0, 0, 1, -10] ] );
    collect();
    expect( scene.node_renderables[0].view_mask ).toBe( 0b00010 );

    const op = [], tr = [], tp = [];
    scene._classify_renderables( stage, op, tr, tp );
    expect( op.length + tr.length + tp.length ).toBe( 0 );

    expect( drawShadows( viewer, shadow_stage ) ).toEqual( { draws: [ 1, 0, 0, 0 ], culled: 3 } );
    expect( shadow_stage.encoded.map( e => e.renderable ) ).toEqual( [ scene.node_renderables[0] ] );
    expect( shadow_stage.encoded[0].uniform( "u_obj_to_clip" ) )
        .toEqual( Array.from( Float32Array.from( GeoMath.mul_AA( CASCADE_0, scene.node_renderables[0].world_matrix, GeoMath.createMatrix() ) ) ) );
} );


// 影を描き始めたフレームの影のパスは、影を描かずに集めた view_mask を読む
test( "a node caster without a bounding sphere is drawn in every cascade even when shadows start after its collection", () => {
    const { scene_viewer, node, collect, viewer, shadow_stage } = createShadowScene( OUTSIDE, [ [0, 0, 1, -10] ] );
    node.mesh.bounding_sphere = undefined;
    scene_viewer.computeShadowCascadeViewProjs = () => false;
    collect();
    expect( drawShadows( viewer, shadow_stage ) ).toEqual( { draws: [ 1, 1, 1, 1 ], culled: 0 } );
} );


test( "culling off sets every view bit on every renderable", () => {
    const { scene, collect } = createShadowScene( [ 0, 0, -100 ], [ [0, 0, 1, -10] ] );
    scene.setCulling( false );
    collect();
    expect( scene.node_renderables[0].view_mask ).toBe( 0b11111 );
} );


// 収集で使うカスケードの錐台は、同じフレームで焼く錐台と同じでなければならない (違うと焼いたキャスタが欠ける)
test( "the cascade frusta computed for collection equal the frusta _updateLightShadow bakes in the same frame", () => {
    const stub = createGLStub();
    const light_shadow = new LightShadow( createGLEnvStub( stub ) );
    light_shadow.setEnabled( true );

    const viewer = Object.create( Viewer.prototype );
    viewer._light_shadow = light_shadow;
    const c = Math.cos( 1 ), s = Math.sin( 1 );
    viewer._camera = {
        view_to_gocs: GeoMath.createMatrix( [ 1, 0, 0, 0,  0, c, s, 0,  0, -s, c, 0,  1000, 2000, 6378237, 1 ] ),
        near: 0.5, far: 8000, fov: 46,
    };
    viewer._canvas_element = { width: 640, height: 400 };
    viewer._light_shadow_direction_override = new Float64Array( [ 0.3, -0.2, -1 ] );
    viewer._light_shadow_view_tmp = GeoMath.createMatrix();
    viewer._light_shadow_proj_tmp = GeoMath.createMatrix();

    const culling = new Float32Array( 64 );
    expect( viewer.computeShadowCascadeViewProjs( culling ) ).toBe( true );
    viewer._updateLightShadow();
    expect( Array.from( light_shadow.cascade_light_view_proj_matrices ) ).toEqual( Array.from( culling ) );
    expect( culling.some( v => v !== 0 ) ).toBe( true );

    // 影を描かないときは書かない
    light_shadow.setEnabled( false );
    const untouched = new Float32Array( 64 );
    expect( viewer.computeShadowCascadeViewProjs( untouched ) ).toBe( false );
    expect( untouched.every( v => v === 0 ) ).toBe( true );
} );


test( "a shadow map that cannot be allocated logs once, draws no casters and leaves the frame running", () => {
    const stub = createGLStub();
    const light_shadow = new LightShadow( createGLEnvStub( stub ) );
    light_shadow.setEnabled( true );
    // 最初の確保 (本来の解像度) だけ FBO が作れない。1×1 に戻すときは作れる
    let fail = true;
    const status = stub.gl.checkFramebufferStatus;
    stub.gl.checkFramebufferStatus = ( target ) => ( fail ? ( fail = false, 0 ) : status( target ) );

    const viewer = Object.create( Viewer.prototype );
    viewer._light_shadow = light_shadow;
    viewer._camera = { view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ), near: 0.5, far: 8000, fov: 46 };
    viewer._canvas_element = { width: 640, height: 400 };
    viewer._light_shadow_direction_override = new Float64Array( [ 0, 0, -1 ] );
    viewer._light_shadow_view_tmp = GeoMath.createMatrix();
    viewer._light_shadow_proj_tmp = GeoMath.createMatrix();
    const logs = [];
    viewer.log = ( error ) => { logs.push( error ); };

    expect( viewer._updateLightShadow() ).toBe( false );
    expect( light_shadow.enabled ).toBe( false );
    expect( logs.map( e => [ e.code, e.feature ] ) ).toEqual( [ [ "missing_capability", "LightShadow" ] ] );

    // 無効になった影は次のフレームで確保し直さず、ログも増えない
    viewer._updateLightShadow();
    expect( logs.length ).toBe( 1 );
} );


test( "the shadow depth range takes in the model entities and the last collected node bounds", () => {
    const ranges = [];
    const viewer = Object.create( Viewer.prototype );
    viewer._light_shadow = { setSceneDepthRange: ( near, far ) => { ranges.push( [ near, far ] ); } };
    viewer._camera = { view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ), fov: 0 };
    viewer._ground_visibility = false;
    viewer._b3d_collection = { accumulateViewDistanceRange() {} };
    viewer._shadow_distance_range = new Float64Array( 2 );
    viewer._shadow_eye_tmp = GeoMath.createVector3();
    viewer._shadow_box_tmp = new Float64Array( 6 );

    const model = Object.create( ModelEntity.prototype );
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[14] = -30;
    Object.defineProperty( model, "visibility", { value: true } );
    model.getPrimitiveProducer = () => ( { getPrimitives: () => [ { transform, bbox: [ [ -1, -1, -1 ], [ 1, 1, 1 ] ] } ] } );
    const node = { bounds: { center: [ 0, 0, -100 ], radius: 10 } };
    viewer._scene = { num_entities: 1, getEntity: () => model, node_renderables: [ { node }, { node: { bounds: undefined } }, { node, cast_shadows: false } ] };

    viewer._entity_visibility = true;
    viewer._node_visibility = true;
    viewer._updateShadowSceneDepthRange( {} );
    // モデルの箱が手前 (29 m)、ノードの球を囲む箱が奥 (角まで √(10² + 10² + 110²) m)
    expect( ranges[0][0] ).toBeCloseTo( 29, 9 );
    expect( ranges[0][1] ).toBeCloseTo( Math.sqrt( 200 + 110 * 110 ), 9 );

    // 隠したものは加えない
    viewer._entity_visibility = false;
    viewer._node_visibility = false;
    viewer._updateShadowSceneDepthRange( {} );
    expect( ranges[1] ).toEqual( [ Infinity, -Infinity ] );
} );


// --- 深度の variant -------------------------------------------------------

const VERTEX_HOOK = `
void materialVertex( inout VertexInputs v ) {
    v.position.z += amp;
}`;


test( "the depth variant is interned by vertex hook source, normal, skin and instancing and shared across main variants", () => {
    const stub = createGLStub();
    const viewer = internDepthMaterials( Object.create( Viewer.prototype ), stub );
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    const depthOf = options => viewer._getShadowDepthMaterial( { model_material: { options } } );

    const hooked = depthOf( { has_normal: true, hook } );
    expect( hooked.options.depth_only ).toBe( true );
    expect( hooked.options.hook.hashFor( viewer.glenv ) ).toBe( hook.hashFor( viewer.glenv ) );
    // 主描画の variant が違っても、同じソースのフックなら同じ深度 variant
    expect( depthOf( { has_normal: true, has_texture: true, hook: new MaterialHook( { vertex_glsl: VERTEX_HOOK } ) } ) ).toBe( hooked );
    expect( depthOf( { has_normal: true, hook: new MaterialHook( { vertex_glsl: VERTEX_HOOK + " " } ) } ) ).not.toBe( hooked );
    expect( depthOf( { has_normal: false, hook } ) ).not.toBe( hooked );

    // fragment だけのフックは深度 variant を変えない
    const plain = depthOf( {} );
    expect( depthOf( { has_normal: true, hook: new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) {}" } ) } ) ).toBe( plain );
    expect( plain.options.hook ).toBeUndefined();
    // ModelEntity のプリミティブはスキン・頂点フックを引き継がないので、素の深度 variant と同じになる
    expect( viewer._getShadowDepthEntityMaterial( { material: { options: { has_skin: true, has_normal: true, hook } } } ) ).toBe( plain );
    // 切り抜き (alphaMode MASK) は木のノードと ModelEntity の両方の経路で引き継ぎ、同じキャッシュの同じ variant になる
    const masked = depthOf( { has_normal: true, alpha_mode: "MASK", has_texture: true } );
    expect( masked.options.alpha_mode ).toBe( "MASK" );
    expect( masked ).not.toBe( plain );
    expect( viewer._getShadowDepthEntityMaterial( { material: { options: { has_skin: true, alpha_mode: "MASK", has_texture: true } } } ) ).toBe( masked );

    const skin = depthOf( { has_skin: true } );
    const instanced = depthOf( { has_instancing: true } );
    expect( new Set( [ plain, skin, instanced, hooked, depthOf( { has_instancing: true, has_normal: true, hook } ) ] ).size ).toBe( 5 );
    expect( depthOf( { has_skin: true } ) ).toBe( skin );

    // 同じ主描画の variant は intern をやり直さない
    const main = { options: { has_normal: true, hook } };
    viewer._getShadowDepthMaterial( { model_material: main } );
    const intern = jest.spyOn( ModelMaterial, "internDepthVariant" );
    try {
        expect( viewer._getShadowDepthMaterial( { model_material: main } ) ).toBe( hooked );
        expect( intern ).not.toHaveBeenCalled();
    }
    finally {
        intern.mockRestore();
    }
} );


test( "a MASK depth variant is shared by the scene graph node and ModelEntity paths", () => {
    const stub = createGLStub();
    const viewer = internDepthMaterials( Object.create( Viewer.prototype ), stub );
    const depthOf = options => viewer._getShadowDepthMaterial( { model_material: { options } } );
    // 切り抜き (alphaMode MASK) は木のノードと ModelEntity の両方の経路で引き継ぎ、同じキャッシュの同じ variant になる
    const masked = depthOf( { has_normal: true, alpha_mode: "MASK", has_texture: true } );
    expect( masked.options.alpha_mode ).toBe( "MASK" );
    expect( masked ).not.toBe( depthOf( {} ) );
    expect( viewer._getShadowDepthEntityMaterial( { material: { options: { has_skin: true, alpha_mode: "MASK", has_texture: true } } } ) ).toBe( masked );
} );


test( "a MeshNode vertex hook runs in the depth pass of the cascade with the uniform values of the main pass", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const { node, collect, viewer, shadow_stage } = createShadowScene( [ 0, 0, 2 ], [], stub );
    const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
    hook.setFloat( "amp", 3 );
    node.setMaterialHook( hook );
    node.setBoundsMargin( 3 );
    collect();
    stub.clear();

    expect( drawShadows( viewer, shadow_stage ).draws ).toEqual( [ 1, 0, 0, 0 ] );
    const [ entry ] = shadow_stage.encoded;
    expect( shadow_stage.encoded.length ).toBe( 1 );
    expect( entry.material ).toBe( viewer._getShadowDepthMaterial( entry.renderable ) );

    // 深度 variant の頂点シェーダーはフックを含み、fragment は色を出さない
    const { vertex_glsl: vs, fragment_glsl: fs } = entry.material.pipelineOption( LightShadow.CASTER_PASS, LightShadow.CASTER_STATE ).shader;
    expect( vs ).toContain( "materialVertex( mapray_hook_vertex )" );
    expect( vs ).toContain( "v.position.z += amp;" );
    expect( fs ).toMatch( /void main\(\) \{\}/ );
    expect( fs ).not.toContain( "frag_color" );
    expect( entry.uniform_buffers.get( "u_hook" ) ).toBe( hook.uniformBufferFor( viewer._glenv ) );
} );


test( "two MeshNodes whose vertex hooks share the source share one depth variant and draw with their own uniform values", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const { scene, node, collect, viewer, shadow_stage } = createShadowScene( [ 0, 0, 2 ], [], stub );
    const other = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    other.setLocalPosition( [ 0, 0, 2 ] );
    scene.addNode( other );
    [ [ node, 3 ], [ other, 5 ] ].forEach( ( [ target, amp ] ) => {
        const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
        hook.setFloat( "amp", amp );
        target.setMaterialHook( hook );
        target.setBoundsMargin( 5 );
    } );
    collect();
    const [ a, b ] = scene.node_renderables;
    expect( b.model_material ).toBe( a.model_material );
    expect( viewer._getShadowDepthMaterial( b ) ).toBe( viewer._getShadowDepthMaterial( a ) );
    stub.clear();

    expect( drawShadows( viewer, shadow_stage ).draws ).toEqual( [ 2, 0, 0, 0 ] );
    expect( shadow_stage.encoded.map( e => e.uniform_buffers.get( "u_hook" ) ) )
        .toEqual( [ a.hook.uniformBufferFor( viewer._glenv ), b.hook.uniformBufferFor( viewer._glenv ) ] );
    expect( a.hook.uniformBufferFor( viewer._glenv ) ).not.toBe( b.hook.uniformBufferFor( viewer._glenv ) );
} );


test( "a vertex hook that reads the LOD inputs gets the screen error and the LodNode-less defaults as uniforms in the depth pass", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const { scene, node, collect, viewer, shadow_stage } = createShadowScene( [ 0, 0, 2 ], [], stub );
    node.setMaterialHook( new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend + v.screen_error * 0.0 + float( v.level ); }" } ) );
    node.setBoundsMargin( 1 );
    collect();
    const renderable = scene.node_renderables[0];

    // 境界球が無い (NaN) は 0、カメラが球の中 (+Infinity) は float の最大値
    const sent = [ 12.5, NaN, Infinity ].map( rho => {
        renderable.screen_error = rho;
        shadow_stage.encoded.length = 0;
        drawShadows( viewer, shadow_stage );
        const [ entry ] = shadow_stage.encoded;
        return [ entry.uniform( "u_screen_error" )[0], entry.uniform( "u_lod_blend" )[0], entry.uniform( "u_level", "i32" )[0] ];
    } );
    expect( sent ).toEqual( [ [ 12.5, 0, 0 ], [ 0, 0, 0 ], [ 3.4028234663852886e38, 0, 0 ] ] );
} );
