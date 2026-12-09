import TileRenderer, { groupEmptyNodesByParent } from "../dist/es/3dtiles/TileRenderer";
import RenderState from "../dist/es/gpu/RenderState";


/** 穴埋めが読むのは contents のメッシュだけなので、ノードはそこまでを模す */
function createNodeStub( name, mesh_data = [] )
{
    return { name, contents: [ { getLoadedMeshData: () => mesh_data } ] };
}


// 箱を埋めるのは 1 段上の親。全部を 1 つの領域にまとめると、深い箱にも粗い祖先が描かれる
test( "groupEmptyNodesByParent pairs each box with the parent that fills it", () => {
    const root = createNodeStub( "root", [ { id: "root" } ] );
    const child = createNodeStub( "child", [ { id: "child" } ] );
    const deep_box = createNodeStub( "deep box" );
    const shallow_box = createNodeStub( "shallow box" );

    const groups = groupEmptyNodesByParent( [
        { node: deep_box, post_render_node: child },
        { node: shallow_box, post_render_node: root },
    ] );

    expect( groups.map( ( group ) => [ group.boxes, group.tiles ] ) ).toEqual( [
        [ [ shallow_box ], [ { id: "root" } ] ],
        [ [ deep_box ], [ { id: "child" } ] ],
    ] );
} );


// 箱が重なった所では両方の親を描く。粗い側から描き、同じ深度なら細かい側が残るようにする
test( "groupEmptyNodesByParent puts a deeper parent after a coarser one", () => {
    const root = createNodeStub( "root", [ { id: "root" } ] );
    const child = createNodeStub( "child", [ { id: "child" } ] );
    const grandchild = createNodeStub( "grandchild", [ { id: "grandchild" } ] );

    // 走査は細かい側から積む
    const groups = groupEmptyNodesByParent( [
        { node: createNodeStub( "box under grandchild" ), post_render_node: grandchild },
        { node: createNodeStub( "box under child" ), post_render_node: child },
        { node: createNodeStub( "box under root" ), post_render_node: root },
    ] );

    expect( groups.map( ( group ) => group.tiles[0].id ) ).toEqual( [ "root", "child", "grandchild" ] );
} );


test( "groupEmptyNodesByParent collects the boxes of one parent into a single group", () => {
    const parent = createNodeStub( "parent", [ { id: "parent" } ] );
    const box_a = createNodeStub( "a" );
    const box_b = createNodeStub( "b" );

    const groups = groupEmptyNodesByParent( [
        { node: box_a, post_render_node: parent },
        { node: box_b, post_render_node: parent },
    ] );

    expect( groups.map( ( group ) => group.boxes ) ).toEqual( [ [ box_a, box_b ] ] );
} );


// キャッシュから外れた親では埋めようがない。箱だけ残すとステンシルの値を無駄に使う
test( "groupEmptyNodesByParent drops a box whose parent has no loaded mesh", () => {
    const evicted = createNodeStub( "evicted" );
    const parent = createNodeStub( "parent", [ { id: "parent" } ] );
    const box_a = createNodeStub( "a" );
    const box_b = createNodeStub( "b" );

    const groups = groupEmptyNodesByParent( [
        { node: box_a, post_render_node: evicted },
        { node: box_b, post_render_node: parent },
    ] );

    expect( groups.map( ( group ) => group.boxes ) ).toEqual( [ [ box_b ] ] );
} );


/**
 * _drawFillGroups の出す描画を記録する TileRenderer。
 * レンダーステートは公開 API から見えないので、private の _drawFillGroups を直接呼び、
 * ステンシルの消去は _emitDraw、箱は _drawBoxes を記録に差し替える。親の描画は drawParent で記録する
 */
function createFillRecorder()
{
    const calls = [];
    const renderer = Object.create( TileRenderer.prototype );
    renderer._viewer = { glenv: {} };
    renderer._scene = { vertical_offset: 0 };
    renderer._emitDraw = ( _stage, _material, _mesh, state ) => calls.push( [ "clear", state ] );
    renderer._drawBoxes = ( _stage, _boxes, _mesh, state ) => calls.push( [ "boxes", state ] );
    const drawParent = () => {
        calls.push( [ "tile" ] );
        return [];
    };
    return { renderer, calls, drawParent };
}


// 箱の中にカメラがあると外向きの面が全部裏になる。カリングしたままだとステンシルが立たず、親で埋まらない
test( "TileRenderer marks the boxes with stencil 1 without face culling, draws the parent, then returns them to 0", () => {
    const { renderer, calls, drawParent } = createFillRecorder();

    renderer._drawFillGroups( {}, [ { boxes: [ createNodeStub( "box" ) ], tiles: [ { id: "parent" } ] } ], drawParent );

    expect( calls.map( call => call[0] ) ).toEqual( [ "clear", "boxes", "tile", "boxes" ] );
    const [ clear, mark, , unmark ] = calls.map( call => call[1] );
    for ( const state of [ clear, mark, unmark ] ) {
        expect( state.cull ).toBe( RenderState.CullMode.NONE );
        expect( state.color_write ).toBe( false );
        expect( state.depth_write ).toBe( false );
        expect( state.stencil.front.pass_op ).toBe( RenderState.StencilOp.REPLACE );
        expect( state.stencil.front.compare ).toBe( RenderState.CompareFunc.ALWAYS );
    }
    expect( mark.stencil.reference ).toBe( 1 );
    expect( mark.depth_test ).toBe( true );
    // 親が深度を書いた後なので、戻すときは深度テストを切る。消去も同じ状態で画面全体を描く
    for ( const state of [ clear, unmark ] ) {
        expect( state.stencil.reference ).toBe( 0 );
        expect( state.depth_test ).toBe( false );
    }
} );


// 半透明パスでは、半透明のタイルを残した親だけを、元の箱のステンシルの中で描き直す
test( "TileRenderer keeps the boxes of each parent that left translucent tiles for the translucent pass", () => {
    const { renderer } = createFillRecorder();
    const opaque_box = createNodeStub( "box of an opaque parent" );
    const translucent_box = createNodeStub( "box of a translucent parent" );
    const translucent_tile = { id: "translucent" };

    const deferred = renderer._drawFillGroups( {}, [
        { boxes: [ opaque_box ], tiles: [ { id: "opaque" } ] },
        { boxes: [ translucent_box ], tiles: [ { id: "mixed" } ] },
    ], ( group ) => ( group.boxes[0] === translucent_box ? [ translucent_tile ] : [] ) );

    expect( deferred ).toEqual( [ { boxes: [ translucent_box ], tiles: [ translucent_tile ] } ] );
} );


test( "TileRenderer globally sorts translucent tiles across fill groups", () => {
    const renderer = Object.create( TileRenderer.prototype );
    const drawn = [];
    const tile = ( id, z ) => ( {
        id,
        node: { getBoundingBox: () => ( { getCenter: () => [ 0, 0, z ] } ) },
        gocs_matrix: [ ...Array( 16 ).fill( 0 ) ],
    } );
    const far_tile = tile( "far", -100 );
    const middle_tile = tile( "middle", -50 );
    const near_tile = tile( "near", -10 );
    const far_group = { boxes: [ { id: "far box" } ], tiles: [ far_tile ] };
    const middle_group = { boxes: [ { id: "middle box" } ], tiles: [ middle_tile ] };
    renderer._deferred_tiles = [ near_tile ];
    renderer._deferred_fill_groups = [ middle_group, far_group ];
    renderer._drawTranslucentTiles = ( stage, tiles ) => drawn.push( [ "tiles", ...tiles.map( item => item.id ) ] );
    renderer._drawFillGroups = ( stage, groups, draw_parent ) => {
        drawn.push( [ "mask", groups[0].boxes[0].id ] );
        draw_parent( groups[0] );
        return [];
    };

    const gocs_to_view = Array( 16 ).fill( 0 );
    gocs_to_view[10] = 1;
    renderer._drawDeferredTranslucentTiles( { gocs_to_view } );

    expect( drawn ).toEqual( [
        [ "mask", "far box" ], [ "tiles", "far" ],
        [ "mask", "middle box" ], [ "tiles", "middle" ],
        [ "tiles", "near" ],
    ] );
} );


test( "TileRenderer applies the parent mesh vertical offset to fill-box masks", () => {
    const { renderer } = createFillRecorder();
    renderer._scene = { vertical_offset: 100 };
    const offsets = [];
    renderer._drawBoxes = ( stage, boxes, mesh, state, offset ) => offsets.push( offset && Array.from( offset ) );
    // gocs_matrix の平行移動 (箱の角) とは別の向きにして、箱の中心から向きを決めることを確かめる
    const parent_matrix = Array( 16 ).fill( 0 );
    parent_matrix[13] = 6378137;

    renderer._drawFillGroups( {}, [
        { boxes: [ createNodeStub( "box" ) ], tiles: [ { gocs_matrix: parent_matrix, box_center: [ 6378137, 0, 0 ] } ] },
    ], () => [] );

    expect( offsets ).toHaveLength( 2 );
    for ( const offset of offsets ) {
        expect( offset[0] ).toBeCloseTo( 100 );
        expect( offset.slice( 1 ) ).toEqual( [ 0, 0 ] );
    }
} );
