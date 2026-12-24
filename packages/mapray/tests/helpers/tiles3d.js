// 3D Tiles の単体テスト (tiles3d_*_tests.js) が共有するモックと生成関数

import GeoMath, { GeoPoint } from "../../dist/es/GeoMath";
import Tiles3DScene from "../../dist/es/3dtiles/Tiles3DScene";
import { createGLStub } from "../mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "../mocks/glenv-stub.js";
import { getItrf } from "../../dist/es/3dtiles/TileGeometry";
import { Attribution } from "../../dist/es/Attribution";
import AttributionTracker from "../../dist/es/3dtiles/AttributionTracker";
import DatasetSummary from "../../dist/es/3dtiles/DatasetSummary";
import StyleApplier from "../../dist/es/3dtiles/style/StyleApplier";
import { withLogger, collectLogs } from "./logs";


/** ログ 1 件のうち、アプリが読む項目の値だけを取り出す */
export function loadErrorFields( info )
{
    return { code: info.code, feature: info.feature, url: info.url, level: info.level, source: info.source, message: info.message };
}


/**
 * 読み込みの協力クラス (TileTree / ImplicitTileTree / Tiles3DNode / RequestManager / MeshLoader) に渡すシーン
 * (Tiles3DLoadContext と Tiles3DLoadSink を満たす)。
 * ログは本物の Tiles3DScene.log と viewer の Logger を通して load_errors に溜め、イベントは events に溜める。
 *
 * @param overrides 差し替えるメンバー
 */
export function createSceneMock( scene_transform, overrides = {} )
{
    const transform = scene_transform ?? GeoMath.setIdentity( GeoMath.createMatrix() );
    const viewer = withLogger();
    const load_errors = collectLogs( viewer );
    const events = [];
    const emitter = {
        emit: ( name, event ) => { events.push( { name, event } ); },
    };
    const scene = {
        load_errors,
        events,
        _owner: { viewer },
        provider: undefined,
        max_content_bytes: Number.POSITIVE_INFINITY,
        max_texture_size: 0,
        texture_compression: false,
        texture_compression_format: undefined,
        camera_position: GeoMath.createVector3(),
        vertical_offset: 0,
        splatShDegreeToDraw: () => 3,
        splatMaxShDegreeToLoad: () => 3,
        getSceneTransform: ( dst ) => GeoMath.copyMatrix( transform, dst ),
        log: Tiles3DScene.prototype.log,
        isCanceled: () => false,
        addCacheBytes: () => {},
        addTextureSizeInfo: () => {},
        initTilesetInfo: () => {},
        mergeExternalTilesetInfo: () => {},
        addLoadMesh: ( meshes, metadata ) => emitter.emit( "meshLoaded", { meshes, metadata } ),
        removeLoadMesh: ( meshes ) => emitter.emit( "meshUnloaded", { meshes } ),
        pruneFeatureStates: () => {},
        noteLoadedContent: () => {},
        getEventEmitter: () => emitter,
        ...overrides,
    };
    // 本物の Tiles3DScene.log が読む source の getter も、本物を使う
    Object.defineProperty( scene, "_log_source", Object.getOwnPropertyDescriptor( Tiles3DScene.prototype, "_log_source" ) );
    return scene;
}


export function createTranslationSceneTransform( dz )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[14] = dz;
    return m;
}


export function createStageMock( camera_pos, height = 400, fov = 60, volume_planes = [], width = 600 )
{
    const view_to_gocs = GeoMath.setIdentity( GeoMath.createMatrix() );
    view_to_gocs[12] = camera_pos[0];
    view_to_gocs[13] = camera_pos[1];
    view_to_gocs[14] = camera_pos[2];

    return {
        viewer: { camera: { fov } },
        view_to_gocs,
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        getVolumePlanes: () => volume_planes,   // 空 → 全ノード可視
        width,
        height,
    };
}


export function createFrameSceneMock( sse_threshold = 10, lod_factor = 1, min_distance = 0, max_distance = Number.POSITIVE_INFINITY )
{
    return {
        sse_threshold,
        lod_factor,
        min_distance,
        max_distance,
        getCacheDeleteInterval: () => 600,
    };
}


/** ITRF 位置 (lon, lat, alt) を中心とする box 型 boundingVolume を生成 */
export function createBoxVolumeAt( lon, lat, alt, half_size )
{
    const center = getItrf( new GeoPoint( lon, lat, alt ) );
    return {
        box: [
            center[0], center[1], center[2],
            half_size, 0, 0,
            0, half_size, 0,
            0, 0, half_size,
        ],
    };
}


/** Texture / MeshBuffer 構築用の GLEnv */
export function createGLEnvMock()
{
    return createGLEnvStub( createGLStub( { max_texture_size: 16384 } ) );
}


export { flushMicrotasks } from "./async";


// シーンを使わない部分は別ファイル。シーンを使うテストは、これまでどおりここから全部を import できる
export * from "./tiles3d_url";
export * from "./tiles3d_bytes";
export * from "./tiles3d_worker";


/** tileset_info テスト用の scene モック。log・initTilesetInfo 等は本物の prototype を使い、常駐量の会計だけ捨てる */
export function createLoadErrorSceneMock( provider )
{
    const scene = Object.create( Tiles3DScene.prototype );
    scene._provider = provider;   // Tiles3DScene.prototype.provider は getter なので裏の field へ
    scene._owner = { viewer: withLogger() };
    scene.load_errors = collectLogs( scene._owner.viewer );
    scene.getSceneTransform = ( dst ) => GeoMath.setIdentity( dst );
    scene._event_emitter = { emit: () => {} };
    scene.getEventEmitter = () => scene._event_emitter;
    scene._load_mesh_set = new Set();
    scene._dataset_summary = new DatasetSummary();
    scene._style_applier = new StyleApplier( scene );
    scene.addCacheBytes = () => {};
    return scene;
}


export function createContentNodeMock( on_emit )
{
    const accounting = { cache_bytes: 0, calls: 0 };
    const scene = createSceneMock( undefined, {
        getEventEmitter: () => ( { count: () => 0, emit: on_emit ?? ( () => {} ) } ),
        removeLoadMesh: ( meshes ) => { on_emit?.( "meshUnloaded", { meshes } ); },
        addCacheBytes: ( delta ) => { accounting.cache_bytes += delta; ++accounting.calls; },
    } );
    return { node: { getScene: () => scene }, accounting };
}


// 式は色名・正規表現パターンをフィーチャーのプロパティ (= 第三者データ) から受け取れるので、データ次第で評価が throw する。
// _drawTile → StyleApplier.ensureStyleTexture で受けないと例外が Viewer._updateFrame まで伝わり、毎フレーム 3D Tiles 以降の描画が止まって MRT / blend / depthMask も戻らない。

/** StyleApplier の ensureStyleTexture / _updateFeatureTexel を動かす最小限の scene */
export function createStyleSceneStub( style, max_size = 16 )
{
    const stub = createGLStub();
    const scene = Object.create( Tiles3DScene.prototype );
    scene._owner = { viewer: withLogger( { glenv: createGLEnvStub( stub ) } ) };
    scene._style_applier = new StyleApplier( scene, scene._owner.viewer.glenv );
    scene._style_applier._style = style;
    scene._style_applier._style_version = 1;
    scene._style_applier._style_tex_max_size = max_size;
    return { scene, stub };
}


// show_attributions のシーンは、描いているタイルの出典を getDisplayedAttributions() で出典欄に渡す
export function createAttributionSceneMock( { show_attributions, nodes, post_render_nodes = [], root_attributions = [], event_emitter } ) {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._visibility = true;
    scene._show_attributions = show_attributions;
    scene._owner = { viewer: { getVisibility: () => true } };
    scene._tile_tree = {
        getRenderNodes: () => nodes,
        getPostRenderNodes: () => post_render_nodes,
        // TileTree と同じく、文字列は { display } として受け取る
        root_attributions: root_attributions.map( attribution =>
            typeof attribution === "string" ? new Attribution( attribution ) : Attribution.createFromJson( attribution ) ),
    };
    scene._event_emitter = event_emitter ?? { count: () => 0, on: () => {}, emit: () => {} };
    scene._attribution = new AttributionTracker( scene, scene._tile_tree, scene._event_emitter );
    return scene;
}
