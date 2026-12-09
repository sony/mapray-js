// b3dtile と 3D Tiles は別カテゴリ・別プロパティで返す。カテゴリを共有すると宣言型の合わないシーンを同じプロパティへ入れ、可視性も道連れになる。
import Viewer from "../dist/es/Viewer";
import B3dCollection from "../dist/es/B3dCollection";
import B3dScene from "../dist/es/B3dScene";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import RenderStage from "../dist/es/RenderStage";
import DrawPass from "../dist/es/DrawPass";
import { RESERVED_RID } from "../dist/es/PickFeatureId";


/** 交点を返すだけのシーン。呼ばれたかどうかを記録する */
function createFakeScene( pick_category, intersection )
{
    return {
        pick_category,
        calls: 0,
        getRayIntersection() {
            ++this.calls;
            return intersection;
        },
        draw() { ++this.calls; },
    };
}


/** 実装の走査ロジック (述語による絞り込み) を使うため、実体の prototype に載せる */
function createCollection( scenes )
{
    const collection = Object.create( B3dCollection.prototype );
    collection._b3d_scenes = new Set( scenes );
    return collection;
}


/** pickWithRay が使うのは b3d_collection と globe だけ。公開 API では観測できない配線を見るため private フィールドを直接置く */
function createViewerStub( collection )
{
    const viewer = Object.create( Viewer.prototype );
    viewer._b3d_collection = collection;
    // 地表は判定しない (READY 以外)
    viewer._globe = { status: "NOT_LOADED" };
    return viewer;
}


const RAY = { position: [ 0, 0, 0 ], direction: [ 1, 0, 0 ] };

const B3D_HIT = { distance: 10, feature_id: [ 7, 0 ] };
const TILES3D_HIT = { distance: 20, tile_feature_id: 3, tile_content: { name: "content" } };


// ---- 予約 RID ----

test( "the fallback RIDs of the two formats are distinct reserved values", () => {
    // 同じ値だと「タイルを登録できなかった」ピックでカテゴリを取り違える
    expect( RESERVED_RID.B3D_SCENE ).not.toBe( RESERVED_RID.TILES_3D );
    // 動的な rid は予約値の後から採番する
    expect( RESERVED_RID.NUM_RESERVED ).toBeGreaterThan( RESERVED_RID.TILES_3D );
    expect( RESERVED_RID.NUM_RESERVED ).toBeGreaterThan( RESERVED_RID.GROUND );
    expect( RESERVED_RID.NONE ).toBe( 0 );
    expect( Object.isFrozen( RESERVED_RID ) ).toBe( true );
} );


// ---- シーンのカテゴリ ----

test( "each scene format declares its own pick category", () => {
    const b3d = Object.getOwnPropertyDescriptor( B3dScene.prototype, "pick_category" );
    const tiles3d = Object.getOwnPropertyDescriptor( Tiles3DScene.prototype, "pick_category" );

    expect( b3d.get.call( {} ) ).toBe( Viewer.Category.B3D_SCENE );
    expect( tiles3d.get.call( {} ) ).toBe( Viewer.Category.TILES_3D );
} );


// ---- ピック結果の排他 ----

test( "a b3dtile hit fills only the b3dtile properties", () => {
    const scene = createFakeScene( Viewer.Category.B3D_SCENE, B3D_HIT );
    const viewer = createViewerStub( createCollection( [ scene ] ) );

    const result = viewer.pickWithRay( RAY );

    expect( result.category ).toBe( Viewer.Category.B3D_SCENE );
    expect( result.b3d_scene ).toBe( scene );
    expect( result.feature_id ).toEqual( [ 7, 0 ] );
    // 3D Tiles 用のプロパティは入らない
    expect( result.tiles3d_scene ).toBeUndefined();
    expect( result.tile_feature_id ).toBeUndefined();
    expect( result.tile_content ).toBeUndefined();
} );


test( "a 3D Tiles hit fills only the 3D Tiles properties", () => {
    const scene = createFakeScene( Viewer.Category.TILES_3D, TILES3D_HIT );
    const viewer = createViewerStub( createCollection( [ scene ] ) );

    const result = viewer.pickWithRay( RAY );

    expect( result.category ).toBe( Viewer.Category.TILES_3D );
    expect( result.tiles3d_scene ).toBe( scene );
    expect( result.tile_feature_id ).toBe( 3 );
    expect( result.tile_content ).toEqual( { name: "content" } );
    // b3dtile 用のプロパティは入らない (宣言型が B3dScene なので嘘になる)
    expect( result.b3d_scene ).toBeUndefined();
    expect( result.feature_id ).toBeUndefined();
} );


test( "the nearest scene wins and decides the category", () => {
    // 3D Tiles を先に置いても、近い b3dtile が勝つ
    const b3d = createFakeScene( Viewer.Category.B3D_SCENE, { distance: 5, feature_id: [ 1, 0 ] } );
    const tiles3d = createFakeScene( Viewer.Category.TILES_3D, TILES3D_HIT );
    const viewer = createViewerStub( createCollection( [ tiles3d, b3d ] ) );

    const result = viewer.pickWithRay( RAY );

    expect( result.category ).toBe( Viewer.Category.B3D_SCENE );
    expect( result.distance ).toBe( 5 );
    expect( result.tiles3d_scene ).toBeUndefined();
} );


// ---- exclude_category ----

test( "excluding B3D_SCENE leaves 3D Tiles pickable", () => {
    const b3d = createFakeScene( Viewer.Category.B3D_SCENE, B3D_HIT );
    const tiles3d = createFakeScene( Viewer.Category.TILES_3D, TILES3D_HIT );
    const viewer = createViewerStub( createCollection( [ b3d, tiles3d ] ) );

    const result = viewer.pickWithRay( RAY, { exclude_category: [ Viewer.Category.B3D_SCENE ] } );

    expect( result.category ).toBe( Viewer.Category.TILES_3D );
    // 除外したシーンは交差判定にも掛けない
    expect( b3d.calls ).toBe( 0 );
    expect( tiles3d.calls ).toBe( 1 );
} );


test( "excluding TILES_3D leaves b3dtile pickable", () => {
    const b3d = createFakeScene( Viewer.Category.B3D_SCENE, B3D_HIT );
    const tiles3d = createFakeScene( Viewer.Category.TILES_3D, TILES3D_HIT );
    const viewer = createViewerStub( createCollection( [ b3d, tiles3d ] ) );

    const result = viewer.pickWithRay( RAY, { exclude_category: [ Viewer.Category.TILES_3D ] } );

    expect( result.category ).toBe( Viewer.Category.B3D_SCENE );
    expect( tiles3d.calls ).toBe( 0 );
    expect( b3d.calls ).toBe( 1 );
} );


test( "excluding both formats finds nothing", () => {
    const b3d = createFakeScene( Viewer.Category.B3D_SCENE, B3D_HIT );
    const tiles3d = createFakeScene( Viewer.Category.TILES_3D, TILES3D_HIT );
    const viewer = createViewerStub( createCollection( [ b3d, tiles3d ] ) );

    const result = viewer.pickWithRay( RAY, {
        exclude_category: [ Viewer.Category.B3D_SCENE, Viewer.Category.TILES_3D ],
    } );

    expect( result ).toBeUndefined();
    expect( b3d.calls ).toBe( 0 );
    expect( tiles3d.calls ).toBe( 0 );
} );


// ---- 可視性 ----

test( "the visibility of the two formats is independent", () => {
    const viewer = Object.create( Viewer.prototype );
    viewer._b3d_scene_visibility = true;
    viewer._tiles3d_scene_visibility = true;

    // b3dtile を消しても 3D Tiles は残る (可視性フラグが別であること)
    viewer.setVisibility( Viewer.Category.B3D_SCENE, false );
    expect( viewer.getVisibility( Viewer.Category.B3D_SCENE ) ).toBe( false );
    expect( viewer.getVisibility( Viewer.Category.TILES_3D ) ).toBe( true );

    viewer.setVisibility( Viewer.Category.TILES_3D, false );
    viewer.setVisibility( Viewer.Category.B3D_SCENE, true );
    expect( viewer.getVisibility( Viewer.Category.B3D_SCENE ) ).toBe( true );
    expect( viewer.getVisibility( Viewer.Category.TILES_3D ) ).toBe( false );
} );


test( "the collection draws only the accepted scenes", () => {
    // pick の RID パスは除外カテゴリのシーンを描かない (描くと誤ピックになる)
    const b3d = createFakeScene( Viewer.Category.B3D_SCENE, null );
    const tiles3d = createFakeScene( Viewer.Category.TILES_3D, null );
    const collection = createCollection( [ b3d, tiles3d ] );

    collection.draw( {}, scene => scene.pick_category === Viewer.Category.TILES_3D );
    expect( b3d.calls ).toBe( 0 );
    expect( tiles3d.calls ).toBe( 1 );

    // 述語なしなら全シーン
    collection.draw( {} );
    expect( b3d.calls ).toBe( 1 );
    expect( tiles3d.calls ).toBe( 2 );
} );


test( "the pick stage excludes nodes and entities independently", () => {
    const draws = [];
    const stage = Object.create( RenderStage.PickRenderStage.prototype );
    stage._glenv = { backend: "webgl2" };
    stage._entity_pass = new DrawPass( stage._glenv );
    stage._scene = { draw: ( st, func, skip, entity_visible, node_visible ) => { draws.push( [ entity_visible, node_visible ] ); } };
    let entity_shown = true;
    stage._viewer = { getVisibility: category => category !== Viewer.Category.ENTITY || entity_shown };

    for ( const exclude_category of [ undefined, [ Viewer.Category.ENTITY ], [ Viewer.Category.NODE ],
                                      [ Viewer.Category.NODE, Viewer.Category.ENTITY ] ] ) {
        stage._pickOption = { exclude_category };
        stage._draw_entity();
    }
    expect( draws ).toEqual( [ [ true, true ], [ false, true ], [ true, false ], [ false, false ] ] );

    // 表示から外したエンティティは当たらないが、ノードは当たる
    entity_shown = false;
    stage._pickOption = {};
    stage._draw_entity();
    expect( draws[4] ).toEqual( [ false, true ] );
} );
