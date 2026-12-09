// スタイルの適用 (style テクスチャ / 合成方法 / feature-state / 半透明)

import GeoMath from "../dist/es/GeoMath";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import StyleApplier from "../dist/es/3dtiles/style/StyleApplier";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import RenderStage from "../dist/es/RenderStage";
import RenderState from "../dist/es/gpu/RenderState";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { createBoxVolumeAt, createContentNodeMock, createStyleSceneStub } from "./helpers/tiles3d";
import { collectLogs } from "./helpers/logs";


/** style テクスチャの代役。Texture.updateSubImage と同じ GL 呼び出しをシーンの GL スタブへ出す */
function fakeStyleTexture( scene )
{
    return {
        handle: {},
        updateSubImage( x, y, width, height, data ) {
            const gl = scene._owner.viewer.glenv.context;
            gl.texSubImage2D( gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data );
        },
    };
}



/** 最後に texSubImage2D へ渡した style テクスチャの texel を feature ごとに返す */
function lastStyleTexels( stub, count )
{
    const data = stub.of( "texSubImage2D" ).at( -1 ).args[8];
    return Array.from( { length: count }, ( _, fid ) => Array.from( data.slice( fid * 4, fid * 4 + 4 ) ) );
}


test( "Tiles3DScene defaults only the features whose style evaluation throws, warning once per style", () => {
    // color(${c}) は未知の色名で throw する (Tiles3DStyleExpression._colorFromName)
    const style = Tiles3DStyle.fromJson( { color: "color(${c})" } );
    const { scene, stub } = createStyleSceneStub( style );
    const colors = [ "red", "blue", "no-such-color", "red" ];
    const tile = {
        feature_count: 4,
        get_feature_properties: ( fid ) => ( { c: colors[fid] } ),
    };
    const expected = [ [ 255, 0, 0, 255 ], [ 0, 0, 255, 255 ], [ 255, 255, 255, 255 ], [ 255, 0, 0, 255 ] ];

    const logs = collectLogs( scene._owner.viewer );
    // 描画ループへ例外を返さず、例外を出した feature だけが既定値 (表示・白) になる
    expect( () => scene._style_applier.ensureStyleTexture( tile ) ).not.toThrow();
    expect( tile.style_texture_version ).toBe( 1 );
    expect( lastStyleTexels( stub, 4 ) ).toEqual( expected );
    expect( logs ).toHaveLength( 1 );
    expect( [ logs[0].code, logs[0].level, logs[0].source ] ).toEqual( [ "invalid_value", "warning", "tiles_3d" ] );
    expect( logs[0].target ).toBe( scene );
    // show の失敗は特例で、他のプロパティを評価せず表示・白になることを警告で伝える
    expect( logs[0].message ).toMatch( /evaluation failed/ );
    expect( logs[0].message ).toMatch( /If show failed, the other properties are not evaluated and the feature is shown in white/ );

    // 後から作るタイルも同じスタイルで評価する (既定スタイルに固定しない)。再警告はしない
    const tile2 = { feature_count: 2, get_feature_properties: ( fid ) => ( { c: fid === 0 ? "no-such-color" : "blue" } ) };
    scene._style_applier.ensureStyleTexture( tile2 );
    expect( lastStyleTexels( stub, 2 ) ).toEqual( [ [ 255, 255, 255, 255 ], [ 0, 0, 255, 255 ] ] );

    // 全 feature が例外を出すタイル
    const tile3 = { feature_count: 3, get_feature_properties: () => ( { c: "no-such-color" } ) };
    scene._style_applier.ensureStyleTexture( tile3 );
    expect( lastStyleTexels( stub, 3 ) ).toEqual( Array( 3 ).fill( [ 255, 255, 255, 255 ] ) );
    expect( logs ).toHaveLength( 1 );

    // 版が古くなったテクスチャの作り直し (予算付きの再構築の経路) でも同じ texel になる
    scene._style_applier._style_version = 2;
    scene._frame_count = 1;
    scene._style_applier._style_rebuild_frame = -1;
    scene._style_applier.ensureStyleTexture( tile );
    expect( tile.style_texture_version ).toBe( 2 );
    expect( lastStyleTexels( stub, 4 ) ).toEqual( expected );
    expect( logs ).toHaveLength( 1 );

    // 色でない値の警告は評価の失敗とは別に 1 回
    scene._style_applier._style = Tiles3DStyle.fromJson( { color: "${c} === 'red' ? color('red') : ${c}" } );
    scene._style_applier._style_version = 3;
    scene._frame_count = 2;
    scene._style_applier.ensureStyleTexture( tile );
    expect( lastStyleTexels( stub, 4 ) ).toEqual(
        [ [ 255, 0, 0, 255 ], [ 255, 255, 255, 255 ], [ 255, 255, 255, 255 ], [ 255, 0, 0, 255 ] ] );
    expect( logs ).toHaveLength( 2 );
    expect( logs[1].message ).toMatch( /did not evaluate to a color \(string "blue"\)/ );
    // 色でない値のときは show の結果を保つことを警告で伝える
    expect( logs[1].message ).toMatch( /keep the result of show/ );

    // 新しい style を設定したら再び警告する
    scene.setStyle( { color: "color(${c})" } );
    scene._frame_count = 3;
    scene._style_applier.ensureStyleTexture( tile );
    expect( lastStyleTexels( stub, 4 ) ).toEqual( expected );
    expect( logs ).toHaveLength( 3 );
} );


test( "setFeatureState defaults only the updated feature when its style evaluation throws", () => {
    const style = Tiles3DStyle.fromJson( { color: "${state.hover} === true ? color(${c}) : color('blue')" } );
    const { scene, stub } = createStyleSceneStub( style );
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    content.setLoadedMeshData( [ {
        mesh: { dispose() {} },
        mesh_buffers: [],
        feature_count: 2,
        get_feature_properties: ( fid ) => ( { c: fid === 0 ? "no-such-color" : "red" } ),
        style_texture: fakeStyleTexture( scene ),
        style_texture_version: scene._style_applier._style_version,
    } ] );
    node.getScene = () => scene;

    const logs = collectLogs( scene._owner.viewer );
    expect( () => scene.setFeatureState( content, 0, { hover: true } ) ).not.toThrow();
    scene.setFeatureState( content, 1, { hover: true } );
    const texels = stub.of( "texSubImage2D" ).map( ( c ) => Array.from( c.args[8] ) );
    expect( texels ).toEqual( [ [ 255, 255, 255, 255 ], [ 255, 0, 0, 255 ] ] );
    expect( logs ).toHaveLength( 1 );
} );


// Styling: "A style may be applied to a tile that doesn't contain features, in which case
// the tile is treated as an implicit single feature without properties."
test.each( [
    [ "highlight", true,  "styledTextureUnlit" ],
    [ "replace",   true,  "styledUnlit" ],
    [ "highlight", false, "textureUnlit" ],
] )( "a tile without feature IDs takes the styled variant (blend %s, style %s)", ( blend, has_style, category ) => {
    const renderer = Object.create( TileRenderer.prototype );
    renderer._style_applier = new StyleApplier( {} );
    renderer._style_applier._style = has_style ? Tiles3DStyle.fromJson( { color: "color('red')" } ) : undefined;
    renderer._style_applier._style_color_blend = blend;
    expect( renderer._tileCategory( { texture: {}, has_normals: false } ) ).toBe( category );
} );


test( "a tile whose feature count exceeds the limit stays unstyled", () => {
    // feature ID はあるが上限超過で feature_count が undefined (TileMeshBuilder.__featureCountFromIds)
    const renderer = Object.create( TileRenderer.prototype );
    renderer._style_applier = new StyleApplier( {} );
    renderer._style_applier._style = Tiles3DStyle.fromJson( { color: "color('red')" } );
    renderer._style_applier._style_color_blend = "highlight";
    const tile = { texture: {}, has_normals: false, feature_ids: { buffer: new ArrayBuffer( 4 ), component_type: 5125 } };
    expect( renderer._tileCategory( tile ) ).toBe( "textureUnlit" );
    expect( renderer._style_applier.ensureStyleTexture( tile ) ).toBeUndefined();
} );


test( "the implicit feature of a tile without feature IDs does not read feature-state", () => {
    const style = Tiles3DStyle.fromJson( { color: "${state.hover} === true ? color('yellow') : color('blue')" } );
    const { scene, stub } = createStyleSceneStub( style );
    const content = {};
    scene._style_applier._feature_states.set( content, new Map( [ [ 0, { hover: true } ] ] ) );
    scene._style_applier.ensureStyleTexture( { content } );
    expect( Array.from( stub.of( "texSubImage2D" ).at( -1 ).args[8] ) ).toEqual( [ 0, 0, 255, 255 ] );
} );


// 3D Tiles Style の alpha<1 は glTF の alphaMode とは独立に半透明合成を要求する。
// alphaMode だけで判定すると fragment の alpha が合成に使われず、フレームバッファの alpha へ書き捨てられる。

/** blend / depthMask / blend 関数を実際に保持する GL。draw の瞬間の状態で assert する */
/** _drawTileGroup を単体で動かす renderer / material / stage の最小組。エンコーダへ積む描画の状態を stage.draws に残す */
function createDrawGroupFixture()
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const renderer = Object.create( TileRenderer.prototype );
    renderer._viewer = { glenv: {}, light_shadow: null };
    renderer._scene = { material_hook: null };
    renderer._white_texture = { handle: "white" };
    renderer._createGocsMatrix = () => identity;
    renderer._style_applier = new StyleApplier( {}, renderer._viewer.glenv );

    const material = {
        setMeshContents: () => {},
        bindHookValues: () => {},
        setParameters: () => {},
        setTexture: () => {},
        setPrimitiveMaterial: () => {},
        setFeatureStyleTexture: () => {},
        setStyleBlendAmount: () => {},
        setStyleAlphaPass: () => {},
    };

    const draws = [];
    const stage = {
        view_to_gocs: identity, gocs_to_view: identity, _view_to_clip: identity, ldr_output: true,
        draws,
        entity_pass: { encodeMesh: ( _material, _mesh, state, send ) => { send(); draws.push( state ); return true; } },
    };

    return { renderer, material, stage, draws };
}


test( "_drawTileGroup reverses the front-face convention for mirrored tiles and culls nothing on double-sided ones", () => {
    const { renderer, material, stage, draws } = createDrawGroupFixture();
    const tile = { front_face_reversed: true, material: { double_sided: true }, mesh: {} };

    renderer._drawTileGroup( stage, material, [ tile ], false, false, false );

    expect( draws ).toHaveLength( 1 );
    expect( draws[0].front_face ).toBe( RenderState.FrontFace.CW );
    expect( draws[0].cull ).toBe( RenderState.CullMode.NONE );
} );


test( "Tiles3DScene draws a translucent style in two passes split by the feature alpha", () => {
    const { renderer, material, stage, draws } = createDrawGroupFixture();
    renderer._style_applier.ensureStyleTexture = ( tile ) => {
        tile.style_has_translucent = true;
        return { handle: "style" };
    };
    const passes = [];
    material.setStyleAlphaPass = ( pass ) => passes.push( pass );
    const tile = { material: { alpha_mode: "OPAQUE", double_sided: false }, mesh: {} };

    // 不透明の段: alpha 1 の feature だけを、合成せず深度を書いて描く (後続のタイルを遮蔽する)
    renderer._drawTileGroup( stage, material, [ tile ], true, false, false );
    // 半透明の段: alpha < 1 の feature だけを、合成して深度を書かずに描く
    renderer._drawTileGroup( stage, material, [ tile ], true, true, false );

    expect( passes ).toEqual( [ 1, 2 ] );
    expect( draws ).toHaveLength( 2 );
    expect( draws[0].blend ).toBeNull();
    expect( draws[0].depth_write ).toBe( true );
    // FB の alpha を変えない Separate 形。非 Separate だと canvas の alpha が下がり、
    // ブラウザのコンポジタがページ背景と二重に合成して陰影が飛ぶ。
    expect( draws[1].blend ).toBe( RenderState.ALPHA_BLEND );
    expect( draws[1].depth_write ).toBe( false );
} );


// MASK のピクセルを合成すると、残したピクセルがその alpha で背景と混ざり、透けて見える。
test( "_drawTileGroup draws the opaque pass of a MASK primitive without blending", () => {
    const { renderer, material, stage, draws } = createDrawGroupFixture();
    const tile = { material: { alpha_mode: "MASK", alpha_cutoff: 0.3, double_sided: false }, mesh: {} };

    renderer._drawTileGroup( stage, material, [ tile ], false, false, false );

    expect( draws ).toHaveLength( 1 );
    expect( draws[0].blend ).toBeNull();
    expect( draws[0].depth_write ).toBe( true );
} );


// 半透明のタイルを先に描くと、奥の不透明のタイルが深度で消える。走査順に関わらず不透明の段を先に描き、
// 半透明の段は遠い順に並べる (Scene の半透明プリミティブと同じ)。
test( "_drawTile draws translucent tiles after every opaque tile, farthest first", () => {
    const style = Tiles3DStyle.fromJson( { color: "color('red', 0.5)" } );
    const { scene } = createStyleSceneStub( style );
    const renderer = Object.create( TileRenderer.prototype );
    renderer._scene = scene;
    renderer._style_applier = scene._style_applier;
    renderer._ensureMaterialsForCurrentMode = () => {};
    scene._style_applier._style_color_blend = Tiles3DScene.StyleColorBlendMode.REPLACE;
    scene._style_applier.ensureStyleTexture = ( tile ) => {
        tile.style_has_translucent = tile.translucent_style;
        return { handle: "style" };
    };
    // 視点座標系 = GOCS。z が大きいほど手前
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const stage = { getRenderTarget: () => RenderStage.RenderTarget.SCENE, gocs_to_view: identity };

    const draws = [];
    renderer._categoryMaterial = ( category ) => category;
    renderer._drawTileGroup = ( _stage, material, tiles, is_styled, translucent ) => {
        draws.push( { material, names: tiles.map( t => t.name ), is_styled, translucent } );
    };

    const box = ( z ) => ( { getBoundingBox: () => ( { getCenter: () => [ 0, 0, z ] } ) } );
    const tile = ( name, z, props ) => ( { name, node: box( z ), has_normals: true, ...props } );
    const tiles = [
        tile( "near_style", -10, { feature_count: 1, translucent_style: true, material: { alpha_mode: "OPAQUE" } } ),
        tile( "near_blend", -20, { material: { alpha_mode: "BLEND" } } ),
        tile( "opaque", -100, { material: { alpha_mode: "OPAQUE" } } ),
        tile( "far_style", -50, { feature_count: 1, translucent_style: true, material: { alpha_mode: "OPAQUE" } } ),
        tile( "opaque_style", -30, { feature_count: 1, translucent_style: false, material: { alpha_mode: "OPAQUE" } } ),
    ];
    // feature を持たないタイルにもスタイルが掛かるので、全タイルが styled の variant になる
    renderer._drawTile( stage, tiles );

    expect( draws ).toEqual( [
        // 不透明の段: BLEND の primitive 以外を走査順に。半透明スタイルのタイルは alpha 1 の feature だけ描かれる
        { material: "styled", names: [ "near_style", "opaque", "far_style", "opaque_style" ], is_styled: true, translucent: false },
        // 半透明の段: 遠い順。同じ variant が続く間は 1 回にまとめる
        { material: "styled", names: [ "far_style", "near_blend", "near_style" ], is_styled: true, translucent: true },
    ] );
} );


test( "Tiles3DScene sends the MIX blend amount to a styled group", () => {
    const { renderer, material, stage } = createDrawGroupFixture();
    renderer._style_applier._style_color_blend_amount = 0.3;
    renderer._style_applier.ensureStyleTexture = () => ( { handle: "style" } );
    material.setStyleBlendAmount = jest.fn();
    const tile = { material: { alpha_mode: "OPAQUE", double_sided: false }, mesh: {} };

    renderer._drawTileGroup( stage, material, [ tile ], true, false, false );

    expect( material.setStyleBlendAmount.mock.calls ).toEqual( [ [ 0.3 ] ] );
} );


test( "Tiles3DScene leaves blending off for an opaque style", () => {
    const { renderer, material, stage, draws } = createDrawGroupFixture();
    renderer._style_applier.ensureStyleTexture = () => ( { handle: "style" } );   // 半透明フラグを立てない
    const passes = [];
    material.setStyleAlphaPass = ( pass ) => passes.push( pass );
    const tile = { material: { alpha_mode: "OPAQUE", double_sided: false }, mesh: {} };

    renderer._drawTileGroup( stage, material, [ tile ], true, false, false );

    expect( draws ).toHaveLength( 1 );
    expect( draws[0].blend ).toBeNull();
    expect( draws[0].depth_write ).toBe( true );
    expect( passes ).toEqual( [ 0 ] );
} );


// style テクスチャの生成結果から半透明フラグが立つ配線 (build.has_translucent →
// tile.style_has_translucent)。ここが切れると blend 判定が常に false になる。
test( "StyleApplier.ensureStyleTexture records whether the built style texture is translucent", () => {
    const translucent = Tiles3DStyle.fromJson( { color: "rgba(255, 0, 0, 0.35)" } );
    const { scene } = createStyleSceneStub( translucent );
    const tile = { feature_count: 2, get_feature_properties: () => ( {} ) };
    scene._style_applier.ensureStyleTexture( tile );
    expect( tile.style_has_translucent ).toBe( true );

    const opaque = Tiles3DStyle.fromJson( { color: "color('red')" } );
    const { scene: scene2 } = createStyleSceneStub( opaque );
    const tile2 = { feature_count: 2, get_feature_properties: () => ( {} ) };
    scene2._style_applier.ensureStyleTexture( tile2 );
    expect( tile2.style_has_translucent ).toBe( false );
} );


test( "StyleApplier.ensureStyleTexture reports exceeded_limit when features exceed the style texture area", () => {
    const style = Tiles3DStyle.fromJson( { color: "color('red')" } );
    const { scene } = createStyleSceneStub( style, 4 );   // 4x4 = 16 texels
    const load_errors = collectLogs( scene._owner.viewer );

    const tile = { feature_count: 100, get_feature_properties: () => ( {} ) };   // 16 texels を大きく超える
    expect( () => scene._style_applier.ensureStyleTexture( tile ) ).not.toThrow();

    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0].code ).toBe( "exceeded_limit" );
    expect( load_errors[0].level ).toBe( "warning" );
    expect( load_errors[0].target ).toBe( scene );
} );


// setFeatureState で初めて alpha<1 になる場合も合成の要否を更新する。
test( "_updateFeatureTexel turns on blending when a state makes a feature translucent", () => {
    const style = Tiles3DStyle.fromJson( { color: "${state.sel} === true ? rgba(255, 0, 0, 0.5) : color('blue')" } );
    const { scene } = createStyleSceneStub( style );
    const mesh = {
        feature_count: 2,
        get_feature_properties: () => ( {} ),
        style_texture: fakeStyleTexture( scene ),
        style_texture_version: 1,
        style_has_translucent: false,
    };
    const content = { getLoadedMeshData: () => [ mesh ] };

    scene._style_applier._feature_states.set( content, new Map( [ [ 1, { sel: true } ] ] ) );
    scene._style_applier._updateFeatureTexel( content, 1 );

    expect( mesh.style_has_translucent ).toBe( true );
} );


// alphaMode は primitive 全体の属性なので「全 fragment が半透明」が保証される。
// スタイルの alpha が 1 の feature も半透明の段でまとめて描く (style の feature 単位 alpha とは扱いが違う)。
test( "Tiles3DScene draws every feature of a glTF alphaMode BLEND primitive in the translucent pass", () => {
    const { renderer, material, stage, draws } = createDrawGroupFixture();
    renderer._style_applier.ensureStyleTexture = ( tile ) => {
        tile.style_has_translucent = true;
        return { handle: "style" };
    };
    const passes = [];
    material.setStyleAlphaPass = ( pass ) => passes.push( pass );
    const tile = { material: { alpha_mode: "BLEND", double_sided: false }, mesh: {} };

    renderer._drawTileGroup( stage, material, [ tile ], true, true, false );

    expect( passes ).toEqual( [ 0 ] );
    expect( draws ).toHaveLength( 1 );
    expect( draws[0].blend ).toBe( RenderState.ALPHA_BLEND );
    expect( draws[0].depth_write ).toBe( false );
} );


// feature-state は content をキーに持つ。キャッシュ削除で木から外れた content の state を残すと、その content とデコード済み行 (PLATEAU で数 MB 級) が
// GC できずナビゲーションで単調増加する (JSDoc が勧める hover 実装 = {hover:false} を書いて回る形でそのまま起きる)。
test( "clearChildNode drops the feature states of the discarded subtree", () => {
    const { scene } = createStyleSceneStub( Tiles3DStyle.fromJson( { color: "color('red')" } ) );
    scene.getSceneTransform = ( dst ) => GeoMath.setIdentity( dst );

    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 100,
            content: { uri: "root.glb" },
            children: [ {
                boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                geometricError: 0,
                content: { uri: "child.glb" },
                children: [ {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 25 ),
                    geometricError: 0,
                    content: { uri: "grandchild.glb" },
                } ],
            } ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root,
                                       undefined, { relative_content_path: true } );

    const root_content = root.contents[0];
    const child_content = root.children[0].contents[0];
    const grandchild_content = root.children[0].children[0].contents[0];

    // メッシュ未ロードでも state だけは積める (_updateFeatureTexel は何もしない)
    for ( const content of [ root_content, child_content, grandchild_content ] ) {
        scene.setFeatureState( content, 0, { hover: false } );
    }
    expect( scene._style_applier._feature_states.size ).toBe( 3 );

    // 捨てられるのは読み直せる部分木だけ。JSON が children に書いた子は木に残るので
    // state も残す (アンロード後の再ロードで同じ content に戻る)。
    root.clearChildNode();
    expect( scene._style_applier._feature_states.size ).toBe( 3 );

    // 別読みしたタイルセットの根は捨てられるので、その部分木の state だけが消える
    const outer = root.children[0];
    const loaded = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root,
                                    outer, { relative_content_path: true } );
    loaded.markAsLoadedTilesetRoot();
    outer.children.push( loaded );
    const loaded_content = loaded.contents[0];
    scene.setFeatureState( loaded_content, 0, { hover: false } );
    expect( scene._style_applier._feature_states.size ).toBe( 4 );

    outer.clearChildNode();
    expect( scene._style_applier._feature_states.has( loaded_content ) ).toBe( false );
    expect( scene._style_applier._feature_states.has( child_content ) ).toBe( true );
    expect( scene._style_applier._feature_states.has( grandchild_content ) ).toBe( true );
    expect( scene._style_applier._feature_states.has( root_content ) ).toBe( true );
} );


test( "setFeatureState throws on a content that is not a tile content of this engine", () => {
    // 公開シグネチャは interface (pick が返す型) なので、実体でない値も渡ってくる。
    const { scene } = createStyleSceneStub( Tiles3DStyle.fromJson( { color: "color('red')" } ) );
    const foreign = { getFeatureProperties: () => ( {} ) };
    expect( () => scene.setFeatureState( foreign, 0, { hover: true } ) ).toThrow( "setFeatureState: content must be the tile_content of a pick result" );
    expect( scene._style_applier._feature_states.size ).toBe( 0 );
} );


test( "setFeatureState throws on a content of another Tiles3DScene and leaves its style texture alone", () => {
    const style = Tiles3DStyle.fromJson( { color: "${state.hover} === true ? color('red') : color('blue')" } );
    const { scene, stub } = createStyleSceneStub( style );
    const { scene: other } = createStyleSceneStub( style );
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    content.setLoadedMeshData( [ {
        mesh: { dispose() {} },
        mesh_buffers: [],
        feature_count: 1,
        get_feature_properties: () => ( {} ),
        style_texture: fakeStyleTexture( scene ),
        style_texture_version: scene._style_applier._style_version,
    } ] );
    node.getScene = () => other;

    expect( () => scene.setFeatureState( content, 0, { hover: true } ) ).toThrow( "setFeatureState: content belongs to another Tiles3DScene" );
    expect( scene._style_applier._feature_states.size ).toBe( 0 );
    expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );
} );



test.each( [ [ "a negative", -1 ], [ "a fractional", 0.5 ], [ "a NaN", NaN ] ] )( "setFeatureState throws on %s feature_id and leaves the state and the style texture alone", ( _label, feature_id ) => {
    const style = Tiles3DStyle.fromJson( { color: "${state.hover} === true ? color('red') : color('blue')" } );
    const { scene, stub } = createStyleSceneStub( style );
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    content.setLoadedMeshData( [ {
        mesh: { dispose() {} },
        mesh_buffers: [],
        feature_count: 1,
        get_feature_properties: () => ( {} ),
        style_texture: fakeStyleTexture( scene ),
        style_texture_version: scene._style_applier._style_version,
    } ] );
    node.getScene = () => scene;

    expect( () => scene.setFeatureState( content, feature_id, { hover: true } ) ).toThrow( "setFeatureState: feature_id must be a non-negative integer" );
    expect( scene._style_applier._feature_states.size ).toBe( 0 );
    expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );
} );

/** _ensureMaterialsForCurrentMode を単体で動かす scene 最小組 (実 Tiles3DMaterial を生成する) */
function createMaterialModeFixture()
{
    const stub = createGLStub();
    const scene = Object.create( Tiles3DScene.prototype );
    scene._owner = { viewer: { glenv: createGLEnvStub( stub ), atmosphere: undefined } };
    scene._style_applier = new StyleApplier( scene, scene._owner.viewer.glenv );
    scene._style_applier._style_color_blend = "replace";
    scene._style_applier._style_color_blend_amount = 0.5;
    scene._renderer = Object.create( TileRenderer.prototype );
    scene._renderer._viewer = scene._owner.viewer;
    scene._renderer._shader_cache = {};
    scene._renderer._atm_mode = AtmosphereLightingMode.INHERIT;
    scene._renderer._style_applier = scene._style_applier;
    scene._renderer._scene = scene;
    return scene;
}


test( "Tiles3DScene.StyleColorBlendMode lists REPLACE, HIGHLIGHT and MIX", () => {
    expect( Tiles3DScene.StyleColorBlendMode ).toEqual( { REPLACE: "replace", HIGHLIGHT: "highlight", MIX: "mix" } );
} );


// style.schema.json: color は "the color blended with the feature's intrinsic color"、既定 color('#FFFFFF') で元の色のまま
test( "Tiles3DScene.style_color_blend_mode defaults to HIGHLIGHT", () => {
    // 既定値はコンストラクタで入るので、Object.create の fixture ではなく実際に生成する
    const stub = createGLStub();
    const viewer = { glenv: createGLEnvStub( stub ), atmosphere: undefined, attribution_controller: {}, scene: { punctual_ready: false } };
    const owner = { viewer, shader_cache: {} };
    const provider = { init: () => new Promise( () => {} ) };
    const scene = new Tiles3DScene( owner, provider, { getThreadCount: () => 1 } );
    expect( scene.style_color_blend_mode ).toBe( Tiles3DScene.StyleColorBlendMode.HIGHLIGHT );
} );


test( "Tiles3DScene.setStyleColorBlendMode rejects an unknown mode", () => {
    const scene = createMaterialModeFixture();
    expect( () => scene.setStyleColorBlendMode( "multiply" ) ).toThrow( /Unknown 3D Tiles style color blend mode/ );
} );


test.each( [
    [ 1.5,  1 ],
    [ -0.2, 0 ],
    [ 0.25, 0.25 ],
] )( "Tiles3DScene.setStyleColorBlendAmount( %f ) stores %f", ( value, expected ) => {
    const scene = createMaterialModeFixture();
    scene.setStyleColorBlendAmount( value );
    expect( scene.style_color_blend_amount ).toBe( expected );
} );


test( "Tiles3DScene.setStyleColorBlendAmount ignores a non-finite value", () => {
    const scene = createMaterialModeFixture();
    scene.setStyleColorBlendAmount( 0.25 );
    scene.setStyleColorBlendAmount( Number.NaN );
    expect( scene.style_color_blend_amount ).toBe( 0.25 );
} );


// variant の選び方は描画の直前に決まる内部状態で、公開 API からは観測できないので private を見る
test( "REPLACE builds no styled texture variant", () => {
    const scene = createMaterialModeFixture();
    scene._renderer._ensureMaterialsForCurrentMode( false );
    expect( scene._renderer._styled_texture_material ).toBeUndefined();
} );


test( "HIGHLIGHT builds a styled texture variant that samples the texture", () => {
    const scene = createMaterialModeFixture();
    scene.setStyleColorBlendMode( Tiles3DScene.StyleColorBlendMode.HIGHLIGHT );
    scene._renderer._ensureMaterialsForCurrentMode( false );
    const options = scene._renderer._styled_texture_material._options;
    expect( [ options.use_texture, options.style_color_blend ] ).toEqual( [ true, "highlight" ] );
} );


test( "switching back to REPLACE returns to the original styled variant", () => {
    const scene = createMaterialModeFixture();
    scene._renderer._ensureMaterialsForCurrentMode( false );
    const replace = scene._renderer._styled_material;

    scene.setStyleColorBlendMode( Tiles3DScene.StyleColorBlendMode.HIGHLIGHT );
    scene._renderer._ensureMaterialsForCurrentMode( false );
    scene.setStyleColorBlendMode( Tiles3DScene.StyleColorBlendMode.REPLACE );
    scene._renderer._ensureMaterialsForCurrentMode( false );

    expect( scene._renderer._styled_material ).toBe( replace );
} );


// rendering_lost 後は pick() と同じ形で何もしない (texSubImage2D を呼ばず、state も積まない)
test( "setFeatureState does nothing once rendering is lost", () => {
    const style = Tiles3DStyle.fromJson( { color: "color('red')" } );
    const { scene, stub } = createStyleSceneStub( style );
    scene._owner.viewer.rendering_lost = true;

    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );
    content.setLoadedMeshData( [ {
        mesh: { dispose() {} },
        mesh_buffers: [],
        feature_count: 4,
        get_feature_properties: () => ( { c: "red" } ),
        style_texture: fakeStyleTexture( scene ),
        style_texture_version: scene._style_applier._style_version,
    } ] );
    node.getScene = () => scene;

    scene.setFeatureState( content, 0, { hover: true } );

    expect( scene._style_applier._feature_states.size ).toBe( 0 );
    expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );
} );


// setStyle( null ) で外した後、描画に来たタイルの style テクスチャを解放する。
test( "_drawTile releases the style texture of a tile once the style is cleared", () => {
    const { scene } = createStyleSceneStub( undefined );
    const renderer = Object.create( TileRenderer.prototype );
    renderer._scene = scene;
    renderer._style_applier = scene._style_applier;
    renderer._ensureMaterialsForCurrentMode = () => {};
    renderer._drawTileGroup = () => {};
    const disposed = [];
    const tile = {
        feature_count: 2,
        get_feature_properties: () => ( {} ),
        style_texture: { dispose: () => disposed.push( "style" ) },
        style_texture_version: 1,
        style_has_translucent: true,
    };
    const stage = { getRenderTarget: () => RenderStage.RenderTarget.SCENE };

    renderer._drawTile( stage, [ tile ] );

    expect( disposed ).toEqual( [ "style" ] );
    expect( tile.style_texture ).toBeUndefined();
    expect( tile.style_texture_version ).toBeUndefined();
    expect( tile.style_has_translucent ).toBeUndefined();
} );


// テクスチャが max_size x max_size で打ち切られたとき、収まらない feature の texel は書かない。
test( "_updateFeatureTexel skips features beyond the usable texel count of the style texture", () => {
    const style = Tiles3DStyle.fromJson( { color: "color('red')" } );
    const { scene, stub } = createStyleSceneStub( style, 4 );   // 4x4 = 16 texels
    const content = {
        getLoadedMeshData: () => [ {
            feature_count: 100,
            get_feature_properties: () => ( {} ),
            style_texture: fakeStyleTexture( scene ),
            style_texture_version: 1,
        } ],
    };

    scene._style_applier._updateFeatureTexel( content, 50 );
    expect( stub.of( "texSubImage2D" ).length ).toBe( 0 );

    scene._style_applier._updateFeatureTexel( content, 15 );
    expect( stub.of( "texSubImage2D" ).length ).toBe( 1 );
} );


test( "Tiles3DScene.style returns the current style or null", () => {
    const { scene } = createStyleSceneStub( undefined );
    expect( scene.style ).toBeNull();

    scene.setStyle( { color: "color('red')" } );
    expect( scene.style ).toBeInstanceOf( Tiles3DStyle );

    const style = Tiles3DStyle.fromJson( {} );
    scene.setStyle( style );
    expect( scene.style ).toBe( style );

    scene.setStyle( null );
    expect( scene.style ).toBeNull();
} );
