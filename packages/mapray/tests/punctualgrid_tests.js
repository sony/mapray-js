// PunctualGrid (ライトグリッド) のユニットテスト。
//
// スライス式の境界値・無効化条件・影響距離の除外・フェード・セル cap の近い順・
// リスト容量あふれ・dirty skip・>256 の近傍選択・directional の重複警告と、
// Node/Light 変更によるライト世代番号の増加を検証する。
// テクスチャの中身は GL スタブに渡された texSubImage の引数 (= 実際に
// アップロードされるデータ) を検査する。
import { DIGITS_LUMINOUS_FLUX } from "./helpers/numeric";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

import GeoMath from "../dist/es/GeoMath";
import Node from "../dist/es/Node";
import PointLight from "../dist/es/PointLight";
import SpotLight from "../dist/es/SpotLight";
import DirectionalLight from "../dist/es/DirectionalLight";
import FrameTextures from "../dist/es/FrameTextures";
import PunctualGrid, { punctualSliceForDepth, punctualShaderDefines, PUNCTUAL_LIGHTS_FORMAT } from "../dist/es/PunctualGrid";
import punctual_glsl from "../dist/es/shader/common/punctual.glsl";


// PunctualGrid.ts と同じ仕様値 (brief 準拠)
const Z0 = 1.0;
const F = 200.0;
const N_SLICES = 16;
const TILE_PX = 32;
const MAX_PER_CELL = 16;
const MAX_LIGHTS = 256;
const LIST_CAPACITY = 1048576;


// --- ヘルパー ---------------------------------------------------------

/** 仕様のスライス式をテスト内で独立に書いたもの (実装の写しではない) */
function specSlice( z )
{
    if ( z <= Z0 ) return 0;
    return Math.min( N_SLICES - 1, Math.floor( Math.log( z / Z0 ) * N_SLICES / Math.log( F / Z0 ) ) );
}


/** Light の接続通知と世代番号だけを持つ Scene の代役 */
function createFakeScene()
{
    return {
        punctual_quality: "standard",
        punctual_distance: 200,
        light_version: 0,
        num_attached: 0,
        // log に来たログ (LogItem) を順に貯める
        errors: [],
        log( error ) { this.errors.push( error.toLogItem( "rendering" ) ); },
        _bumpLightVersion() { ++this.light_version; },
        _bumpTreeVersion() {},
        _onLightAttached() { ++this.num_attached; ++this.light_version; },
        _onLightDetached() { --this.num_attached; ++this.light_version; },
    };
}


/** シーンに接続済みの根ノードを作る */
function createRoot( scene )
{
    const root = new Node();
    root._setScene( scene );
    return root;
}


function createPerspective( fovy_deg, aspect, near, far )
{
    const f = 1 / Math.tan( fovy_deg * Math.PI / 360 );
    const m = GeoMath.createMatrix();
    m.fill( 0 );
    m[0] = f / aspect;
    m[5] = f;
    m[10] = ( far + near ) / ( near - far );
    m[11] = -1;
    m[14] = 2 * far * near / ( near - far );
    return m;
}


/** build が読む分だけの RenderStage の代役 (view = GOCS、カメラは原点で -Z 向き) */
function createStageMock( scene, { width = 640, height = 384 } = {} )
{
    return {
        viewer: { scene },
        width,
        height,
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _view_to_clip: createPerspective( 45, width / height, 0.5, 1000 ),
    };
}


/** グリッドと記録付き GL スタブの組を作る */
function createGrid()
{
    const stub = createGLStub();
    const grid = new PunctualGrid( createGLEnvStub( stub ) );
    return { grid, stub };
}


/** ライト値バッファ (uniform block) のアップロードを取り出す */
function valuesUploads( stub )
{
    return stub.of( "bufferSubData" );
}


/** ライト値バッファのアップロード 1 回分の灯数 (1 灯 = float 16 個) */
function uploadedLightCount( upload )
{
    return upload.args[2].length / 16;
}


/** 番号リストテクスチャ (幅 2048) のアップロードを取り出す */
function listUploads( stub )
{
    return stub.of( "texSubImage2D" ).filter( c => c.args[4] === 2048 );
}


/** セル索引テクスチャ (3D) のアップロードを取り出す */
function cellUploads( stub )
{
    return stub.of( "texSubImage3D" );
}


/** position に点光源を作りシーンへ接続する */
function addPointLight( root, position, { intensity = 1, range = Infinity } = {} )
{
    const light = new PointLight();
    light.setLocalPosition( position );
    light.setLuminousIntensity( intensity );
    light.setRange( range );
    root.addChild( light );
    return light;
}


function collectLights( root )
{
    // Scene.updateNodeFrame と同じ経路 (Light._collectRenderables) で収集する
    const lights = [];
    root._collectRenderables( [], lights );
    return lights;
}


// --- スライス式 -------------------------------------------------------

test( "slice formula matches the spec at boundaries and interior points", () => {
    // z <= Z0 は最前面スライス
    expect( punctualSliceForDepth( 0 ) ).toBe( 0 );
    expect( punctualSliceForDepth( Z0 ) ).toBe( 0 );
    expect( punctualSliceForDepth( Z0 + 1e-9 ) ).toBe( 0 );

    // F は最終スライスへクランプされる
    expect( punctualSliceForDepth( F ) ).toBe( N_SLICES - 1 );
    expect( punctualSliceForDepth( F * 10 ) ).toBe( N_SLICES - 1 );

    // スライス境界 z = F^(k/N) の両側と中点
    for ( let k = 1; k < N_SLICES; ++k ) {
        const boundary = Math.pow( F / Z0, k / N_SLICES ) * Z0;
        expect( punctualSliceForDepth( boundary ) ).toBe( specSlice( boundary ) );
        expect( punctualSliceForDepth( boundary * ( 1 - 1e-12 ) ) ).toBe( specSlice( boundary * ( 1 - 1e-12 ) ) );
        expect( punctualSliceForDepth( boundary * ( 1 + 1e-12 ) ) ).toBe( specSlice( boundary * ( 1 + 1e-12 ) ) );

        const mid = Math.pow( F / Z0, ( k + 0.5 ) / N_SLICES ) * Z0;
        expect( punctualSliceForDepth( mid ) ).toBe( specSlice( mid ) );
        expect( punctualSliceForDepth( mid ) ).toBe( k );
    }

    // 全域で単調・値域内
    let prev = 0;
    for ( let z = 0.25; z <= F + 10; z += 0.25 ) {
        const s = punctualSliceForDepth( z );
        expect( s ).toBe( specSlice( z ) );
        expect( s ).toBeGreaterThanOrEqual( prev );
        expect( s ).toBeLessThanOrEqual( N_SLICES - 1 );
        prev = s;
    }
} );


// GLSL は log( z / Z0 ) * N * ( 1 / log( F / Z0 ) ) と評価するので、その順序で 200 m の結果が同じになること
test( "the reciprocal-log form of the slice formula matches the spec at 200 m", () => {
    const inv = 1 / Math.log( F / Z0 );
    for ( let z = 0.25; z <= F + 10; z += 0.25 ) {
        const s = z <= Z0 ? 0 : Math.min( N_SLICES - 1, Math.floor( Math.log( z / Z0 ) * N_SLICES * inv ) );
        expect( s ).toBe( specSlice( z ) );
    }
} );


test( "the slice formula follows the influence distance", () => {
    for ( const f of [ 50, 100, 400 ] ) {
        expect( punctualSliceForDepth( f, f ) ).toBe( N_SLICES - 1 );
        expect( punctualSliceForDepth( f * 10, f ) ).toBe( N_SLICES - 1 );
        for ( let k = 1; k < N_SLICES; ++k ) {
            const mid = Math.pow( f / Z0, ( k + 0.5 ) / N_SLICES ) * Z0;
            expect( punctualSliceForDepth( mid, f ) ).toBe( k );
        }
    }
} );


// --- 無効化条件 -------------------------------------------------------

test( "the grid is disabled when quality is off or there is no light at all", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();

    scene.punctual_quality = "off";
    grid.build( createStageMock( scene ), collectLights( root ) );
    expect( grid.enabled ).toBe( false );

    scene.punctual_quality = "standard";
    grid.build( createStageMock( scene ), [] );
    expect( grid.enabled ).toBe( false );

    // 無効の間は何もアップロードしない
    expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );
    expect( stub.of( "texSubImage3D" ).length ).toBe( 0 );
    expect( stub.of( "bufferSubData" ).length ).toBe( 0 );
} );


test( "a directional light alone enables the grid and registers no textures", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const dir = new DirectionalLight();
    dir.setIlluminance( 2000 );
    root.addChild( dir );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.enabled ).toBe( true );
    expect( grid.directional_lux ).toBe( 2000 );
    // グリッドは空のままアップロードしない
    expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );
    expect( stub.of( "texSubImage3D" ).length ).toBe( 0 );

    // 空のグリッドは表へ登録しない (材質は空テクスチャを読む)
    const frame = new FrameTextures();
    grid.registerTo( frame );
    expect( frame.get( "punctual_cells" ) ).toBeUndefined();
    expect( frame.get( "punctual_list" ) ).toBeUndefined();
    // 空でもライト値の uniform block は表に置く (バインドが無いと描画が失敗する)
    expect( grid.lights_gpu_buffer ).not.toBeNull();
} );


test( "a spot light packs its view-space direction and cone cosines after the colour, a point light marks itself as not a spot", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const spot = new SpotLight();
    spot.setLocalPosition( [0, 0, -40] );
    spot.setLuminousIntensity( 3 );
    spot.setInnerConeAngle( 20 );
    spot.setOuterConeAngle( 30 );
    root.addChild( spot );
    addPointLight( root, [1, 0, -50] );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );
    const values = valuesUploads( stub )[0].args[2];
    expect( uploadedLightCount( valuesUploads( stub )[0] ) ).toBe( 2 );

    // 近い順なので spot が 0 番。進行方向は -Z (ノードの -Z 軸、view = GOCS)
    expect( Array.from( values.slice( 8, 11 ) ).map( v => Math.round( v * 1e6 ) / 1e6 + 0 ) ).toEqual( [0, 0, -1] );
    expect( values[11] ).toBeCloseTo( Math.cos( 20 * Math.PI / 180 ), 6 );
    expect( values[12] ).toBeCloseTo( Math.cos( 30 * Math.PI / 180 ), 6 );
    expect( values[13] ).toBe( 1 );
    // point は spot 判定 0、cos は -1 (未使用)
    expect( values[16 + 11] ).toBe( -1 );
    expect( values[16 + 12] ).toBe( -1 );
    expect( values[16 + 13] ).toBe( 0 );
} );


test( "the light values live in a 16 KB uniform buffer allocated once and refilled per rebuild", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();
    const gl = stub.gl;

    grid.build( createStageMock( scene ), collectLights( root ) );
    const alloc = stub.of( "bufferData" );
    expect( alloc.length ).toBe( 1 );
    expect( alloc[0].args.slice( 0, 2 ) ).toEqual( [ gl.UNIFORM_BUFFER, 64 * 256 ] );
    expect( valuesUploads( stub ).length ).toBe( 1 );

    scene.light_version++;
    grid.build( createStageMock( scene ), collectLights( root ) );
    expect( stub.of( "bufferData" ).length ).toBe( 1 );
    expect( valuesUploads( stub ).length ).toBe( 2 );
} );


test( "a point light registers the two grid textures, disabling removes them", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50], { intensity: 7 } );
    const { grid } = createGrid();
    const frame = new FrameTextures();

    grid.build( createStageMock( scene ), collectLights( root ) );
    grid.registerTo( frame );

    expect( frame.get( "punctual_cells" ) ).toBe( grid._cells );
    expect( frame.get( "punctual_list" ) ).toBe( grid._list );
    expect( grid._cells ).not.toBe( grid._list );

    scene.punctual_quality = "off";
    grid.build( createStageMock( scene ), collectLights( root ) );
    grid.registerTo( frame );
    expect( frame.get( "punctual_cells" ) ).toBeUndefined();
} );


test( "a light whose influence starts beyond the limit distance is excluded", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50], { intensity: 7 } );
    addPointLight( root, [0, 0, -250], { range: 20 } );   // z_min = 230 > F
    addPointLight( root, [0, 0, 30], { range: 20 } );     // 影響球が完全にカメラ後方
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.enabled ).toBe( true );
    const uploads = valuesUploads( stub );
    expect( uploads.length ).toBe( 1 );
    expect( uploadedLightCount( uploads[0] ) ).toBe( 1 );  // 採用 1 本のみ
    const values = uploads[0].args[2];
    expect( values[2] ).toBeCloseTo( -50, 5 );  // pos_view.z
    expect( values[7] ).toBeCloseTo( 7, 5 );    // intensity (fade = 1)
} );


// --- フェード ---------------------------------------------------------

test( "intensity is premultiplied by the camera distance fade", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -185], { intensity: 100 } );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    // fade = 1 - smoothstep(170, 200, 185) = 0.5
    const values = valuesUploads( stub )[0].args[2];
    expect( values[7] ).toBeCloseTo( 50, 5 );
    // range Infinity は F でクランプされる
    expect( values[3] ).toBeCloseTo( F, 5 );
} );


test.each( [ NaN, Infinity, -Infinity ] )( "a point light with the colour and intensity %s is packed as unlit", value => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -40], { intensity: value } );
    light.setColor( [ value, 1, value ] );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    const values = valuesUploads( stub )[0].args[2];
    expect( Array.from( values.slice( 4, 8 ) ) ).toEqual( [ 0, 1, 0, 0 ] );
    // getter は渡した値のまま
    expect( light.luminous_intensity ).toBe( value );
} );


test.each( [ NaN, Infinity ] )( "a directional light with the colour and illuminance %s is passed as unlit", value => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const dir = new DirectionalLight();
    dir.setIlluminance( value );
    dir.setColor( [ 1, value, 1 ] );
    root.addChild( dir );
    const { grid } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.directional_lux ).toBe( 0 );
    expect( Array.from( grid.directional_color ) ).toEqual( [ 1, 0, 1 ] );
} );


test.each( [ NaN, Infinity, -Infinity, 1e39 ] )( "a point light with the intensity %s logs one invalid_value warning targeting the light", value => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -40], { intensity: value } );
    const { grid } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );
    // 値が壊れたままの再構築では出し直さない
    light.setRange( 1000 );
    grid.build( stage, collectLights( root ) );

    expect( scene.errors.map( item => [ item.code, item.level, item.source, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", "rendering", "PointLight.setLuminousIntensity()", light ] ] );
} );


test.each( [
    [ "inner", NaN, 20, 0, 20 ],
    [ "outer", 10, Infinity, 10, 45 ],
    [ "inner and outer", NaN, -Infinity, 0, 45 ],
] )( "a spot light with the %s cone angle not finite packs the default angle and logs one warning per angle", ( _, inner, outer, used_inner, used_outer ) => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const spot = new SpotLight();
    spot.setLocalPosition( [0, 0, -40] );
    spot.setInnerConeAngle( inner );
    spot.setOuterConeAngle( outer );
    root.addChild( spot );
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );
    // 値が壊れたままの再構築では出し直さない
    spot.setRange( 1000 );
    grid.build( stage, collectLights( root ) );

    const values = valuesUploads( stub )[0].args[2];
    expect( values[11] ).toBeCloseTo( Math.cos( used_inner * Math.PI / 180 ), 6 );
    expect( values[12] ).toBeCloseTo( Math.cos( used_outer * Math.PI / 180 ), 6 );
    const expected = [];
    if ( !Number.isFinite( outer ) ) expected.push( [ "invalid_value", "warning", "rendering", "SpotLight.setOuterConeAngle()", spot ] );
    if ( !Number.isFinite( inner ) ) expected.push( [ "invalid_value", "warning", "rendering", "SpotLight.setInnerConeAngle()", spot ] );
    expect( scene.errors.map( item => [ item.code, item.level, item.source, item.feature, item.target ] ) ).toEqual( expected );
} );


test( "a spot light with finite cone angles outside 0 to 180 degrees packs their cosines without a warning", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const spot = new SpotLight();
    spot.setLocalPosition( [0, 0, -40] );
    spot.setInnerConeAngle( -10 );
    spot.setOuterConeAngle( 200 );
    root.addChild( spot );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    const values = valuesUploads( stub )[0].args[2];
    const cos_outer = Math.fround( Math.cos( 200 * Math.PI / 180 ) );
    expect( values[12] ).toBeCloseTo( cos_outer, 6 );
    expect( values[11] ).toBeCloseTo( Math.max( Math.fround( Math.cos( -10 * Math.PI / 180 ) ), cos_outer ), 6 );
    expect( scene.errors ).toEqual( [] );
} );


test.each( [
    [ "point", NaN, true ],
    [ "spot", NaN, true ],
    [ "point", 0, false ],
    [ "spot", -10, false ],
    [ "point", -Infinity, false ],
] )( "a %s light with the range %s packs no light and warns only for NaN", ( kind, range, warns ) => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = kind === "spot" ? new SpotLight() : new PointLight();
    light.setLocalPosition( [0, 0, -40] );
    light.setRange( range );
    root.addChild( light );
    const { grid } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );
    // 値が壊れたままの再構築では出し直さない
    light.setLuminousIntensity( 2 );
    grid.build( stage, collectLights( root ) );

    expect( grid.enabled ).toBe( false );
    const feature = ( kind === "spot" ? "SpotLight" : "PointLight" ) + ".setRange()";
    expect( scene.errors.map( item => [ item.code, item.level, item.source, item.feature, item.target ] ) )
        .toEqual( warns ? [ [ "invalid_value", "warning", "rendering", feature, light ] ] : [] );
} );


test( "a light value fixed and broken again logs the warning again", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -40], { intensity: NaN } );
    const { grid } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );
    light.setLuminousIntensity( 10 );
    grid.build( stage, collectLights( root ) );
    light.setLuminousIntensity( Infinity );
    grid.build( stage, collectLights( root ) );

    expect( scene.errors.map( item => item.feature ) )
        .toEqual( [ "PointLight.setLuminousIntensity()", "PointLight.setLuminousIntensity()" ] );
} );


test( "a colour with one broken component keeps its warning while another component is fixed", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -40] );
    light.setColor( [ NaN, NaN, 1 ] );
    const { grid } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );
    light.setColor( [ NaN, 1, 1 ] );
    grid.build( stage, collectLights( root ) );
    // 赤の成分が無効なままなら、緑と青が有効になっても通知済みの記録を保持する。
    for ( let i = 0; i < 3; ++i ) {
        scene._bumpLightVersion();
        grid.build( stage, collectLights( root ) );
    }

    expect( scene.errors.map( item => item.message.match( /the (\w+) of the color/ )[1] ) ).toEqual( [ "red", "green" ] );
} );


test( "a broken light value is warned once per grid, so another grid (another Viewer) warns it again", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -40], { intensity: NaN } );
    const stage = createStageMock( scene );
    const { grid } = createGrid();
    const { grid: other } = createGrid();

    grid.build( stage, collectLights( root ) );
    scene._bumpLightVersion();
    grid.build( stage, collectLights( root ) );
    other.build( stage, collectLights( root ) );

    expect( scene.errors.map( item => [ item.feature, item.target ] ) ).toEqual( [
        [ "PointLight.setLuminousIntensity()", light ], [ "PointLight.setLuminousIntensity()", light ],
    ] );
} );


test.each( [ NaN, Infinity ] )( "a directional light with the illuminance %s logs one invalid_value warning", value => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const dir = new DirectionalLight();
    dir.setIlluminance( value );
    root.addChild( dir );
    const { grid } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( scene.errors.map( item => [ item.code, item.level, item.feature, item.target ] ) )
        .toEqual( [ [ "invalid_value", "warning", "DirectionalLight.setIlluminance()", dir ] ] );
    expect( dir.illuminance ).toBe( value );
} );


const PUNCTUAL_LIGHT_TYPES = [ [ "point", PointLight ], [ "spot", SpotLight ] ];

test.each( PUNCTUAL_LIGHT_TYPES )( "negative intensity leaves the %s light unlit without a warning", ( _, LightClass ) => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = new LightClass();
    light.setLocalPosition( [0, 0, -40] );
    light.setLuminousIntensity( -6000 );
    root.addChild( light );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( valuesUploads( stub )[0].args[2][7] ).toBe( 0 );
    expect( light.luminous_intensity ).toBe( -6000 );
    expect( scene.errors ).toEqual( [] );
} );


test.each( PUNCTUAL_LIGHT_TYPES )( "negative luminous power leaves the %s light unlit without a warning", ( _, LightClass ) => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = new LightClass();
    light.setLocalPosition( [0, 0, -40] );
    light.setLuminousPower( -100 );
    root.addChild( light );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( valuesUploads( stub )[0].args[2][7] ).toBe( 0 );
    expect( light.luminous_power ).toBeCloseTo( -100, DIGITS_LUMINOUS_FLUX );
    expect( scene.errors ).toEqual( [] );
} );


test( "negative illuminance leaves the directional light unlit without a warning", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = new DirectionalLight();
    light.setIlluminance( -5 );
    root.addChild( light );
    const { grid } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.directional_lux ).toBe( 0 );
    expect( light.illuminance ).toBe( -5 );
    expect( scene.errors ).toEqual( [] );
} );


test( "the distance fade, range clamp and exclusion follow Scene.punctual_distance", () => {
    const scene = createFakeScene();
    scene.punctual_distance = 100;
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -92.5], { intensity: 100 } );
    addPointLight( root, [0, 0, -130], { range: 20 } );   // z_min = 110 > 100
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.influence_distance ).toBe( 100 );
    // fade = 1 - smoothstep(85, 100, 92.5) = 0.5、range Infinity は 100 でクランプ、2 本目は除外
    const values = valuesUploads( stub )[0].args[2];
    expect( values[7] ).toBeCloseTo( 50, 5 );
    expect( values[3] ).toBeCloseTo( 100, 5 );
    expect( uploadedLightCount( valuesUploads( stub )[0] ) ).toBe( 1 );
} );


test( "changing the distance rebuilds the grid even when the lights and view are unchanged", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    const { grid } = createGrid();
    const stage = createStageMock( scene );
    const lights = collectLights( root );

    grid.build( stage, lights );
    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 1 );

    scene.punctual_distance = 300;
    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 2 );
    expect( grid.influence_distance ).toBe( 300 );
} );


test.each( [ 1, 0.5, 0, -10, NaN, Infinity, -Infinity ] )( "an invalid distance of %s renders at 200 m and warns until the distance recovers", distance => {
    const scene = createFakeScene();
    scene.punctual_distance = distance;
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    root.addChild( new DirectionalLight() );
    const { grid } = createGrid();
    const stage = createStageMock( scene );
    const lights = collectLights( root );

    grid.build( stage, lights );
    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 1 );
    expect( grid.influence_distance ).toBe( F );
    expect( grid.uniformValues().u_punctual_inv_log_range ).toBe( 1 / Math.log( F / Z0 ) );
    const warning = [ "invalid_value", "warning", "rendering", "Scene.setPunctualDistance()" ];
    const logs = () => scene.errors.map( item => [ item.code, item.level, item.source, item.feature ] );
    expect( logs() ).toEqual( [ warning ] );
    expect( scene.punctual_distance ).toBe( distance );

    scene.punctual_distance = -20;
    grid.build( stage, lights );
    expect( logs() ).toEqual( [ warning ] );

    scene.punctual_distance = 300;
    grid.build( stage, lights );
    expect( grid.influence_distance ).toBe( 300 );
    scene.punctual_distance = distance;
    grid.build( stage, lights );
    expect( logs() ).toEqual( [ warning, warning ] );
} );


test( "uniformValues gives the slice range of the influence distance", () => {
    const scene = createFakeScene();
    scene.punctual_distance = 120;
    const { grid } = createGrid();
    const root = createRoot( scene );
    root.addChild( new DirectionalLight() );
    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.uniformValues().u_punctual_inv_log_range ).toBe( 1 / Math.log( 120 / Z0 ) );
} );


test( "a light packs its light channels as two 16 bit halves that floats represent exactly", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const linked = addPointLight( root, [0, 0, -40] );
    linked.setLightMask( 0xABCD1234 );
    addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );
    const values = valuesUploads( stub )[0].args[2];

    expect( [ values[14], values[15] ] ).toEqual( [ 0x1234, 0xABCD ] );
    // 既定は全チャンネル
    expect( [ values[16 + 14], values[16 + 15] ] ).toEqual( [ 0xFFFF, 0xFFFF ] );
} );


test( "uniformValues gives the complement of the directional light channels so that an unset uniform means every channel", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const dir = new DirectionalLight();
    dir.setLightMask( 0b0110 );
    root.addChild( dir );
    const { grid } = createGrid();
    grid.build( createStageMock( scene ), collectLights( root ) );

    expect( grid.directional_mask ).toBe( 0b0110 );
    expect( grid.uniformValues().u_punctual_dir_exclude ).toBe( ~0b0110 );
} );


test( "changing the light mask bumps the scene light version so that the grid is rebuilt", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -40] );
    const before = scene.light_version;

    light.setLightMask( 1 );

    expect( scene.light_version ).toBeGreaterThan( before );
} );


test( "the shader skips a light whose channels do not overlap the receive channels of the mesh", () => {
    const code = punctual_glsl.replace( /\/\/[^\n]*/g, "" );

    expect( code ).toMatch( /uniform\s+int\s+u_punctual_light_exclude;/ );
    expect( code ).toMatch( /uniform\s+int\s+u_punctual_dir_exclude;/ );
    expect( code ).toContain( "uint light_mask = uint( outer_type.z ) | ( uint( outer_type.w ) << 16u );" );
    expect( code ).toContain( "if ( ( light_mask & receive ) == 0u ) continue;" );
} );


test( "the shader reads the slice range of the influence distance from a uniform instead of a define", () => {
    expect( punctual_glsl ).not.toContain( "MAPRAY_PUNCTUAL_INFLUENCE_M" );
    expect( punctual_glsl ).toMatch( /uniform\s+float\s+u_punctual_inv_log_range/ );
} );


// --- セル cap ---------------------------------------------------------

test( "a cell keeps only the nearest lights up to the per-cell cap", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 17 本が同一セル (中央タイル・同一スライス) に届く。距離はすべて異なる
    for ( let k = 0; k < MAX_PER_CELL + 1; ++k ) {
        addPointLight( root, [0, 0, -( 50 + k * 0.1 )], { range: 1 } );
    }
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );

    // 全 17 本が採用されている (セル cap は採用とは別)
    expect( uploadedLightCount( valuesUploads( stub )[0] ) ).toBe( MAX_PER_CELL + 1 );

    // 中央タイル・slice(50) のセルを引く
    const tiles_x = Math.ceil( stage.width / TILE_PX );
    const tiles_y = Math.ceil( stage.height / TILE_PX );
    const tx = Math.floor( stage.width / 2 / TILE_PX );
    const ty = Math.floor( stage.height / 2 / TILE_PX );
    const slice = specSlice( 50 );
    const cell_index = tx + tiles_x * ( ty + tiles_y * slice );

    const cells = cellUploads( stub )[0].args[10];
    const texel = cells[cell_index];
    expect( texel & 0xFF ).toBe( MAX_PER_CELL );
    // 半径 1m の 17 本は画面中心の隅を接する 4 セルにだけ届き、各セルで 1 本あぶれる
    expect( grid.cell_overflow_count ).toBe( 4 );
    expect( scene.errors.map( info => [ info.code, info.feature, info.target, info.level ] ) ).toEqual( [
        [ "exceeded_limit", "lights per cell", undefined, "warning" ],
    ] );

    // リストの中身は近い 16 本 (パック順 = 距離昇順なので番号 0..15)
    const list = listUploads( stub )[0].args[8];
    const offset = texel >>> 8;
    const entries = Array.from( list.slice( offset, offset + MAX_PER_CELL ) ).sort( ( a, b ) => a - b );
    expect( entries ).toEqual( [...Array( MAX_PER_CELL ).keys()] );
} );


// --- 球とセルの交差 ----------------------------------------------------
//
// 640×384 / fovy 45 度の stage: タイルは 20×12、画面中心 (320,192) は
// タイル (10,6) の左下隅。P0 = 1.449 (x), P5 = 2.414 (y)。

/** タイル (tx, ty)・スライス slice のセル索引 texel (最後の build のもの) */
function cellTexel( stub, stage, tx, ty, slice )
{
    const tiles_x = Math.ceil( stage.width / TILE_PX );
    const tiles_y = Math.ceil( stage.height / TILE_PX );
    const cells = cellUploads( stub ).at( -1 ).args[10];
    return cells[tx + tiles_x * ( ty + tiles_y * slice )];
}


/** セルの番号リスト (パック順の番号、最後の build のもの) */
function cellEntries( stub, stage, tx, ty, slice )
{
    const texel = cellTexel( stub, stage, tx, ty, slice );
    const offset = texel >>> 8;
    const list = listUploads( stub ).at( -1 ).args[8];
    return Array.from( list.slice( offset, offset + ( texel & 0xFF ) ) );
}


test( "cells at the corners of the projected rectangle are not registered", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 中心軸上 60m・半径 10m: 投影矩形はタイル x 7..12 / y 3..8
    addPointLight( root, [0, 0, -60], { range: 10 } );
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );

    const slice = specSlice( 60 );
    expect( cellTexel( stub, stage, 10, 6, slice ) & 0xFF ).toBe( 1 );
    expect( cellTexel( stub, stage, 9, 5, slice ) & 0xFF ).toBe( 1 );
    // 4 隅のセルは x, y とも 10.2m 以上離れている (最短距離 14.4m > 10m)
    for ( const [tx, ty] of [[7, 3], [12, 3], [7, 8], [12, 8]] ) {
        expect( cellTexel( stub, stage, tx, ty, slice ) & 0xFF ).toBe( 0 );
    }
} );


test( "a slice the sphere reaches only far from the tile is not registered", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 中心 (20, 0, 30m)・半径 25m: 深度 5..55m でスライス 4..12 に跨る
    addPointLight( root, [20, 0, -30], { range: 25 } );
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );

    // スライス 8 (14.1..19.7m): 中心タイルのセルまで 21.3m → 届く
    expect( cellTexel( stub, stage, 10, 6, 8 ) & 0xFF ).toBe( 1 );
    // スライス 12 (53.2..74.2m): 断面は x 10.6..29.4m の小円で、セルまで 27.5m → 届かない
    expect( cellTexel( stub, stage, 10, 6, 12 ) & 0xFF ).toBe( 0 );
} );


test( "the last slice covers fragments beyond the influence distance that a nearer light reaches", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 左 70m・奥 170m・半径 55m: 影響球は F (200m) の先 225m まで届き、奥ほど画面中央へ寄る。
    // タイル 9 (x/z = -0.069..0) へは 200m より奥の部分だけが届く (200m で切ると x/z = -0.075 止まり)
    addPointLight( root, [-70, 0, -170], { range: 55 } );
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene );

    grid.build( stage, collectLights( root ) );

    expect( cellTexel( stub, stage, 9, 6, N_SLICES - 1 ) & 0xFF ).toBe( 1 );
} );


test( "the shader does not drop fragments beyond the influence distance", () => {
    expect( punctual_glsl ).not.toMatch( /view_depth\s*>=/ );
} );


test( "a far light that reaches its cell survives nearer lights that only cover it on screen", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 届く 1 灯: 中心軸上 70m・半径 10m (パック順は距離昇順なので番号 20)
    addPointLight( root, [0, 0, -70], { range: 10 } );
    // 近い 20 灯: 右上 (20, 20)・奥 60m (距離 66m)・半径 20m。スライス 12 の断面矩形は
    // 中心付近のセルを覆うが、球は対角に 21m 以上離れていて届かない
    for ( let i = 0; i < 20; ++i ) {
        addPointLight( root, [20 + 0.05 * i, 20, -60], { range: 20 } );
    }
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene );
    const lights = collectLights( root );

    // 深度 70m で 1px 相当ずつカメラを横に動かし、届く 1 灯にタイル境界 (320px) を跨がせる
    const P0 = stage._view_to_clip[0];
    const step = 70 / ( P0 * stage.width / 2 );
    for ( let i = 0; i < 32; ++i ) {
        const x_view = ( i - 20 ) * step;
        stage.gocs_to_view[12] = x_view;
        grid.build( stage, lights );

        const pixel_x = ( P0 * x_view / 70 * 0.5 + 0.5 ) * stage.width;
        const tx = Math.floor( pixel_x / TILE_PX );
        expect( cellEntries( stub, stage, tx, 6, specSlice( 70 ) ) ).toEqual( [20] );
    }
} );


// --- リスト容量 -------------------------------------------------------

test( "the number list array is allocated only when a build needs it", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const dir = new DirectionalLight();
    dir.setIlluminance( 1000 );
    root.addChild( dir );
    const { grid } = createGrid();

    // SceneRenderStage はライトの有無を見ずにグリッドを作る。ランプを使わない構成は 0 バイト
    expect( grid._list_data.length ).toBe( 0 );

    // directional 単独はグリッドを組まないので確保しない
    grid.build( createStageMock( scene ), collectLights( root ) );
    expect( grid.enabled ).toBe( true );
    expect( grid._list_data.length ).toBe( 0 );

    // point が入ると、その解像度の上限 (セル数 × セル上限) だけ確保する
    addPointLight( root, [0, 0, -50] );
    grid.build( createStageMock( scene, { width: 1280, height: 720 } ), collectLights( root ) );
    expect( grid._list_data.length ).toBe( 40 * 23 * N_SLICES * MAX_PER_CELL );
} );


test( "list overflow stops appending, counts dropped entries and is reported once", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 全画面 × 全スライスを覆うライト 16 本 (4096×2112 → 128×66×16 = 135168 セル/本)。
    // セル cap ちょうどなのでセルあふれは起きず、リスト容量だけがあふれる
    for ( let k = 0; k < MAX_PER_CELL; ++k ) {
        addPointLight( root, [0, 0, -( 100 + 0.5 * k )] );
    }
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene, { width: 4096, height: 2112 } );

    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    const log = jest.spyOn( console, "log" ).mockImplementation( () => {} );
    try {
        grid.build( stage, collectLights( root ) );

        const cells_per_light = 128 * 66 * 16;
        expect( grid.enabled ).toBe( true );
        expect( grid.cell_overflow_count ).toBe( 0 );
        expect( grid.list_overflow_count ).toBe( MAX_PER_CELL * cells_per_light - LIST_CAPACITY );
        // リストは全行を使い切っている
        expect( listUploads( stub )[0].args[5] ).toBe( LIST_CAPACITY / 2048 );
        expect( warn ).not.toHaveBeenCalled();
        expect( log ).not.toHaveBeenCalled();
        expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [ [ "exceeded_limit", "light grid list" ] ] );

        scene._bumpLightVersion();
        grid.build( stage, collectLights( root ) );
        expect( scene.errors.length ).toBe( 1 );
    }
    finally {
        warn.mockRestore();
        log.mockRestore();
    }
} );


test( "the list texture is allocated for the whole capacity", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    // 容量は行の整数倍で、オフセットはセル索引 texel の上位 24 bit に収まる
    expect( LIST_CAPACITY % 2048 ).toBe( 0 );
    expect( LIST_CAPACITY ).toBeLessThanOrEqual( 1 << 24 );

    const alloc = stub.of( "texStorage2D" ).filter( c => c.args[3] === 2048 );
    expect( alloc ).toHaveLength( 1 );
    expect( alloc[0].args[4] ).toBe( LIST_CAPACITY / 2048 );
} );


test( "the capacity covers the per-cell ceiling up to 2560x1440 but not 4K", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );
    expect( grid.enabled ).toBe( true );

    // 実装が確保したリストテクスチャの行数から容量を読む
    const alloc = stub.of( "texStorage2D" ).filter( c => c.args[3] === 2048 );
    const capacity = alloc[0].args[4] * 2048;

    // 必要なエントリ数の上限は セル数 × セル上限。容量がそれ以上なら灯数によらず打ち切りは起きない
    const ceiling = ( w, h ) =>
        Math.ceil( w / TILE_PX ) * Math.ceil( h / TILE_PX ) * N_SLICES * MAX_PER_CELL;
    expect( ceiling( 1280, 720 ) ).toBeLessThanOrEqual( capacity );
    expect( ceiling( 1920, 1080 ) ).toBeLessThanOrEqual( capacity );
    expect( ceiling( 2560, 1440 ) ).toBeLessThanOrEqual( capacity );
    expect( ceiling( 2322, 1741 ) ).toBeLessThanOrEqual( capacity );  // iPad Pro 12.9" (pixel_ratio 0.85)

    // 4K はこの容量では覆えない (打ち切りが起きる解像度)
    expect( ceiling( 3840, 2160 ) ).toBeGreaterThan( capacity );
} );


test( "a 64 light street grid fills every cell it reaches without list overflow", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 30m 格子・半径 50m の街灯 64 灯を 1280×720 (40×23×16 = 14720 セル) から見る
    for ( let i = 0; i < 8; ++i ) {
        for ( let j = 0; j < 8; ++j ) {
            addPointLight( root, [( i - 3.5 ) * 30, -3, -( 20 + j * 30 )], { range: 50 } );
        }
    }
    const { grid, stub } = createGrid();
    const stage = createStageMock( scene, { width: 1280, height: 720 } );

    grid.build( stage, collectLights( root ) );

    const num_cells = 40 * 23 * 16;
    const cells = cellUploads( stub ).at( -1 ).args[10];
    let total = 0;
    let populated = 0;
    for ( let c = 0; c < num_cells; ++c ) {
        const count = cells[c] & 0xFF;
        total += count;
        if ( count > 0 ) ++populated;
    }

    expect( grid.list_overflow_count ).toBe( 0 );
    expect( grid.cell_overflow_count ).toBe( 0 );
    // このシーンは 65536 では収まらない (容量を戻すと打ち切りが起きる)
    expect( total ).toBeGreaterThan( 65536 );
    expect( total ).toBeLessThanOrEqual( LIST_CAPACITY );
    // 灯りが届くセルはすべて残る (打ち切るとセル索引の後方から count が 0 に落ちる)
    expect( populated ).toBe( 14600 );
} );


// --- dirty skip -------------------------------------------------------

test( "build skips when the light version and view are unchanged and reruns on changes", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const light = addPointLight( root, [0, 0, -50] );
    const { grid } = createGrid();
    const stage = createStageMock( scene );
    const lights = collectLights( root );

    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 1 );

    // 同一入力 → 再構築しない
    grid.build( stage, lights );
    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 1 );

    // ライトの移動は Node 経由で世代番号を進め、再構築される
    light.setLocalPosition( [1, 0, -50] );
    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 2 );

    // view 行列の変化でも再構築される
    stage.gocs_to_view[12] += 1;
    grid.build( stage, lights );
    expect( grid.build_count ).toBe( 3 );
} );


// --- >256 の近傍選択 --------------------------------------------------

test( "when there are more lights than the limit the nearest 256 are kept", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    // 逆順 (遠い順) に追加してもソートで近い順になる
    for ( let k = 299; k >= 0; --k ) {
        addPointLight( root, [0, 0, -( 5 + k * 0.2 )], { range: 1 } );
    }
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );

    const upload = valuesUploads( stub )[0];
    expect( uploadedLightCount( upload ) ).toBe( MAX_LIGHTS );
    const values = upload.args[2];
    // 先頭は最も近いライト、最終行は 256 番目に近いライト
    expect( values[2] ).toBeCloseTo( -5, 4 );
    expect( values[( MAX_LIGHTS - 1 ) * 16 + 2] ).toBeCloseTo( -( 5 + 255 * 0.2 ), 4 );
    // 集まった 256 本はセルの上限も超える
    expect( scene.errors.map( info => [ info.code, info.feature ] ) ).toEqual( [
        [ "exceeded_limit", "point and spot lights" ], [ "exceeded_limit", "lights per cell" ],
    ] );
} );


// --- directional ------------------------------------------------------

test( "the first directional light is adopted and a second one is reported once as ignored", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const dir1 = new DirectionalLight();
    dir1.setIlluminance( 3000 );
    dir1.setColor( [1, 0.5, 0.25] );
    root.addChild( dir1 );
    const dir2 = new DirectionalLight();
    root.addChild( dir2 );
    addPointLight( root, [0, 0, -50] );
    const { grid } = createGrid();
    const stage = createStageMock( scene );

    {
        grid.build( stage, collectLights( root ) );
        expect( scene.errors.map( info => [ info.code, info.feature, info.target, info.level ] ) ).toEqual( [
            [ "exceeded_limit", "DirectionalLight", dir2, "warning" ],
        ] );

        // 既定姿勢の -Z 軸が進行方向 (view = GOCS)
        expect( grid.directional_dir[0] ).toBeCloseTo( 0, 6 );
        expect( grid.directional_dir[1] ).toBeCloseTo( 0, 6 );
        expect( grid.directional_dir[2] ).toBeCloseTo( -1, 6 );
        expect( grid.directional_lux ).toBe( 3000 );
        expect( grid.directional_color[0] ).toBeCloseTo( 1, 5 );
        expect( grid.directional_color[1] ).toBeCloseTo( 0.5, 5 );
        expect( grid.directional_color[2] ).toBeCloseTo( 0.25, 5 );

        // 再構築しても通知は一度だけ
        scene._bumpLightVersion();
        grid.build( stage, collectLights( root ) );
        expect( scene.errors.length ).toBe( 1 );
    }

    // 別のグリッド (別の Viewer) では、同じライトをまた知らせる
    const { grid: other } = createGrid();
    other.build( stage, collectLights( root ) );
    expect( scene.errors.map( info => [ info.code, info.target ] ) ).toEqual( [
        [ "exceeded_limit", dir2 ], [ "exceeded_limit", dir2 ],
    ] );
} );


// --- ライト世代番号 (Node/Light 側) ------------------------------------

test( "light changes bump the scene light version and unrelated changes do not", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const group = new Node();
    root.addChild( group );
    const light = new SpotLight();

    const v0 = scene.light_version;
    group.addChild( light );                       // 接続
    expect( scene.light_version ).toBe( v0 + 1 );
    expect( scene.num_attached ).toBe( 1 );

    light.setColor( [1, 0, 0] );                   // パラメータ
    light.setLuminousIntensity( 2 );
    light.setRange( 30 );
    light.setInnerConeAngle( 10 );
    light.setOuterConeAngle( 40 );
    expect( scene.light_version ).toBe( v0 + 6 );

    group.setLocalPosition( [5, 0, 0] );           // ライトを含む部分木の移動
    expect( scene.light_version ).toBe( v0 + 7 );

    group.setVisible( false );                     // 実効的な追加/削除
    expect( scene.light_version ).toBe( v0 + 8 );

    const plain = new Node();
    root.addChild( plain );
    plain.setLocalPosition( [1, 2, 3] );           // ライトの無い部分木は影響しない
    expect( scene.light_version ).toBe( v0 + 8 );

    group.removeChild( light );                    // 切断
    expect( scene.light_version ).toBe( v0 + 9 );
    expect( scene.num_attached ).toBe( 0 );

    light.setColor( [0, 1, 0] );                   // 切断後の変更は影響しない
    expect( scene.light_version ).toBe( v0 + 9 );
} );


// ライトの値は lux / cd の絶対測光量のまま格納するので、シーン単位 (E_sun = 1) への換算は
// 返り値の 1 か所で掛ける。早期 return を含む全ての出口で掛かっていること。
test( "mapray_evaluate_punctual returns scene units through u_photometric_to_scene", () => {
    const code = punctual_glsl.replace( /\/\/[^\n]*/g, "" );
    const body = code.slice( code.indexOf( "vec3 mapray_evaluate_punctual(" ) );
    const returns = body.match( /return [^;]*;/g );
    expect( returns.length ).toBeGreaterThan( 0 );
    expect( new Set( returns ) ).toEqual( new Set( [ "return sum * u_photometric_to_scene;" ] ) );
    // 宣言と値は atmosphere_ground.glsl / AtmosphereLighting.atmosphereValues の 1 か所
    expect( code ).not.toMatch( /uniform\s+float\s+u_photometric_to_scene/ );
} );


test( "dispose deletes the textures and the buffer the grid created, not the device fallbacks", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    const point = addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();

    grid.build( createStageMock( scene ), collectLights( root ) );
    const own = stub.of( "createTexture" ).map( c => c.result );
    expect( own.length ).toBe( 2 );
    // 空のグリッド (directional 単独) へ作り直しても、持ち物は最初の 2 枚のまま
    root.removeChild( point );
    const dir = new DirectionalLight();
    dir.setIlluminance( 1000 );
    root.addChild( dir );
    grid.build( createStageMock( scene ), collectLights( root ) );

    grid.dispose();

    const deleted = stub.of( "deleteTexture" ).map( c => c.args[0] );
    expect( new Set( deleted ) ).toEqual( new Set( own ) );
    // ライト値の uniform block バッファも 1 本削除する
    expect( stub.of( "deleteBuffer" ).length ).toBe( 1 );
} );


test( "dispose of a grid that created nothing deletes nothing", () => {
    const { grid, stub } = createGrid();
    grid.dispose();
    expect( stub.of( "deleteTexture" ).length ).toBe( 0 );
} );


test( "the grid registers its own textures and recreates only the cells texture when the tile count changes", () => {
    const scene = createFakeScene();
    const root = createRoot( scene );
    addPointLight( root, [0, 0, -50] );
    const { grid, stub } = createGrid();
    const frame = new FrameTextures();

    grid.build( createStageMock( scene, { width: 640, height: 384 } ), collectLights( root ) );
    grid.registerTo( frame );
    const cells = frame.get( "punctual_cells" );
    const list  = frame.get( "punctual_list" );
    expect( [ cells.width, cells.height, cells.depth ] ).toEqual( [ 640 / TILE_PX, 384 / TILE_PX, N_SLICES ] );
    expect( [ list.width, list.height ] ).toEqual( [ 2048, LIST_CAPACITY / 2048 ] );

    // 同じタイル数なら作り直さない
    scene._bumpLightVersion();
    grid.build( createStageMock( scene, { width: 640, height: 384 } ), collectLights( root ) );
    grid.registerTo( frame );
    expect( frame.get( "punctual_cells" ) ).toBe( cells );
    expect( stub.of( "deleteTexture" ) ).toEqual( [] );

    grid.build( createStageMock( scene, { width: 320, height: 192 } ), collectLights( root ) );
    grid.registerTo( frame );
    const resized = frame.get( "punctual_cells" );
    expect( resized ).not.toBe( cells );
    expect( [ resized.width, resized.height, resized.depth ] ).toEqual( [ 320 / TILE_PX, 192 / TILE_PX, N_SLICES ] );
    expect( frame.get( "punctual_list" ) ).toBe( list );
    expect( stub.of( "deleteTexture" ).map( c => c.args[0] ) ).toEqual( [ cells.handle ] );
} );


test( "the punctual lights format is as large as the lights buffer and as long as the GLSL array", () => {
    const grid = new PunctualGrid( createGLEnvStub( createGLStub() ) );
    grid._ensureLightsBuffer();
    expect( PUNCTUAL_LIGHTS_FORMAT.byte_size ).toBe( grid.lights_gpu_buffer.byte_size );

    // punctual.glsl は u_punctual_lights[MAPRAY_PUNCTUAL_MAX_LIGHTS * MAPRAY_PUNCTUAL_LIGHT_VEC4S] を宣言する
    const define = name => Number( punctualShaderDefines()[name] );
    const [ lights ] = PUNCTUAL_LIGHTS_FORMAT.uniforms;
    expect( lights.name ).toBe( "u_punctual_lights" );
    expect( lights.count ).toBe( define( "MAPRAY_PUNCTUAL_MAX_LIGHTS" ) * define( "MAPRAY_PUNCTUAL_LIGHT_VEC4S" ) );
    expect( punctual_glsl ).toContain( "vec4 u_punctual_lights[MAPRAY_PUNCTUAL_MAX_LIGHTS * MAPRAY_PUNCTUAL_LIGHT_VEC4S];" );
} );
