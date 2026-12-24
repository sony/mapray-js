import StandardTraverseTask from "../dist/es/3dtiles/StandardTraverseTask";


// --- ヘルパー ---------------------------------------------------------

function buildNode( spec, log, parent )
{
    const contents = ( spec.contents ?? [] ).map( ( c ) => ( {
        getType: () => c[0],
        getStatus: () => c[1],
        uri: `${spec.name}.${c[0] === "TILE" ? "json" : "glb"}`,
    } ) );

    const children = [];
    const visible = spec.visible ?? true;
    // 垂直オフセットで子が画面に入りうる祖先は、自身が絵に出なくても走査の対象になる
    const traversal_visible = spec.traversal_visible ?? visible;

    const node = {
        name: spec.name,
        sse: spec.sse ?? 0,
        traversal_visible,

        get children() {
            log.children_calls[spec.name] = ( log.children_calls[spec.name] ?? 0 ) + 1;
            return children;
        },
        contents,
        getBoundingBox: () => ( { isVisible: () => visible } ),
        hasJsonContent: () => contents.some( ( c ) => c.getType() === "TILE" ),
        hasMeshContent: () => contents.some( ( c ) => c.getType() === "MESH" ),
        hasUnresolvedContent: () => contents.some( ( c ) => c.getType() === "UNKNOWN" ),
        hasValidContent: () => contents.length > 0,
        allContentLoaded: () => contents.every( ( c ) => c.getStatus() === "LOADED" ),
        allContentSettled: () => contents.every( ( c ) => c.getStatus() === "LOADED" || c.getStatus() === "FAILED" ),
        hasOnlyFailedContent: () => contents.length > 0 && contents.every( ( c ) => c.getStatus() === "FAILED" ),
        hasLoadedSplat: () => false,
        touchNode: ( frame_count ) => { log.touches.push( [spec.name, frame_count] ); },
        getTouchNodeIndex: () => 0,
        parent,
        getRefine: () => spec.refine ?? "REPLACE",
    };

    for ( const child_spec of spec.children ?? [] ) {
        children.push( buildNode( child_spec, log, node ) );
    }

    return node;
}


function buildTree( spec )
{
    const log = { children_calls: {}, touches: [] };
    return { root: buildNode( spec, log, undefined ), log };
}


const FRAME_COUNT = 7;
const SSE_THRESHOLD = 10;


/** FrameState の最小モック (SSE は擬似ノードが持つ値をそのまま返す) */
function createFrameStateMock()
{
    return {
        getFrameCount: () => FRAME_COUNT,
        getFrustumPlanes: () => [],
        isNodeVisible: ( node ) => node.getBoundingBox().isVisible( [] ),
        isNodeVisibleForTraversal: ( node ) => node.traversal_visible,
        getScreenSpaceError: ( node ) => node.sse,
        sse_threshold: SSE_THRESHOLD,
        getCacheDeleteInterval: () => 600,
    };
}


function traverse( spec )
{
    const { root, log } = buildTree( spec );
    const task = new StandardTraverseTask( root, createFrameStateMock() );
    task.traverse();

    return {
        root,
        log,
        rendered: task.getRenderNodes().map( ( n ) => n.name ),
        requested: task.getRequestContents().map( ( c ) => c.uri ),
        // 親を描くのは、届いていない子の箱の中だけ
        filled_by: task.getPostRenderNodes().map( ( n ) => n.name ),
        filled_boxes: task.getEmptyNodes().map( ( e ) => e.node.name ),
    };
}


// --- 走査回数 ---------------------------------------------------------

// 1 回の訪問で、各ノードの子を辿るのは 1 回だけ。
test( "StandardTraverseTask walks a subtree once per node visit", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["TILE", "LOADED"], ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            {
                name: "group",   // content 無し = _getMeshNodes が素通りして再帰する枝
                children: [
                    { name: "leaf", contents: [ ["MESH", "LOADED"] ], sse: 0 },
                ],
            },
        ],
    } );

    // root: 走査 1 回。group: root の走査から辿られて 1 回。
    // leaf: 自身の _findRenderMeshNode の SSE 判定 (子の有無) で 1 回。
    expect( result.log.children_calls ).toEqual( { root: 1, group: 1, leaf: 1 } );
    expect( result.rendered ).toEqual( ["leaf"] );
} );


// touchNode は frame_count の代入なので、同一フレーム内で何回呼んでも観測値は同じ
test( "StandardTraverseTask touches every visited node with the current frame count", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["TILE", "LOADED"], ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            {
                name: "group",
                children: [
                    { name: "leaf", contents: [ ["MESH", "LOADED"] ], sse: 0 },
                ],
            },
        ],
    } );

    const touched = new Set( result.log.touches.map( ( t ) => t[0] ) );
    expect( Array.from( touched ).sort() ).toEqual( ["group", "leaf", "root"] );
    for ( const [, frame_count] of result.log.touches ) {
        expect( frame_count ).toBe( FRAME_COUNT );
    }
} );


// --- 選択されるノード -------------------------------------------------

test( "StandardTraverseTask selects a loaded leaf itself", () => {
    // 子が無ければ SSE が閾値を超えていても自身を描画する。
    // (探索の起点は _selectNodes が描画に戻すので、葉は再帰で辿り着く位置に置く)
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "leaf", contents: [ ["MESH", "LOADED"] ], sse: 100 },
        ],
    } );

    expect( result.rendered ).toEqual( ["leaf"] );
    expect( result.requested ).toEqual( [] );
} );


// 親だけに戻すと、パンや回転で未ロードの子が 1 枚入るたびに、読み込み済みの兄弟ごと粗い絵へ戻る
test( "StandardTraverseTask draws a loaded child and fills the place of its unloaded sibling with the parent", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "loaded_child", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "empty_child", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["loaded_child"] );
    expect( result.requested ).toEqual( ["empty_child.glb"] );
    expect( result.filled_by ).toEqual( ["root"] );
    expect( result.filled_boxes ).toEqual( ["empty_child"] );
} );


test( "StandardTraverseTask keeps the loaded grandchildren while an uncle is still loading", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            {
                name: "loaded_child", contents: [ ["MESH", "LOADED"] ], sse: 100,
                children: [
                    { name: "grandchild_a", contents: [ ["MESH", "LOADED"] ], sse: 0 },
                    { name: "grandchild_b", contents: [ ["MESH", "LOADED"] ], sse: 0 },
                ],
            },
            { name: "empty_child", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["grandchild_a", "grandchild_b"] );
    expect( result.filled_by ).toEqual( ["root"] );
    expect( result.filled_boxes ).toEqual( ["empty_child"] );
} );


test( "StandardTraverseTask draws the parent alone while none of its children are loaded", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "child_a", contents: [ ["MESH", "NONE"] ], sse: 0 },
            { name: "child_b", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["root"] );
    expect( result.requested ).toEqual( ["child_a.glb", "child_b.glb"] );
    expect( result.filled_by ).toEqual( [] );
    expect( result.filled_boxes ).toEqual( [] );
} );


test( "StandardTraverseTask does not fill with a parent that is traversed but not visible itself", () => {
    const result = traverse( {
        name: "root",
        visible: false, traversal_visible: true,
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "loaded_child", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "empty_child", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["loaded_child"] );
    expect( result.requested ).toEqual( ["empty_child.glb"] );
    expect( result.filled_by ).toEqual( [] );
    expect( result.filled_boxes ).toEqual( [] );
} );


test( "StandardTraverseTask draws nothing for a parent that is not visible itself while none of its children are loaded", () => {
    const result = traverse( {
        name: "root",
        visible: false, traversal_visible: true,
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "child_a", contents: [ ["MESH", "NONE"] ], sse: 0 },
            { name: "child_b", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( [] );
    expect( result.requested ).toEqual( ["child_a.glb", "child_b.glb"] );
} );


test( "StandardTraverseTask requests an unloaded child that is traversed but not visible and does not fill its box", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "loaded_child", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "hidden_child", visible: false, traversal_visible: true, contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["loaded_child"] );
    expect( result.requested ).toEqual( ["hidden_child.glb"] );
    expect( result.filled_boxes ).toEqual( [] );
} );


test( "StandardTraverseTask descends when all child meshes are loaded", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "child_a", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "child_b", contents: [ ["MESH", "LOADED"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["child_a", "child_b"] );
    expect( result.requested ).toEqual( [] );
} );


// json content を持つノードは SSE 判定を通さない (自身は絵を持たないため)。
// sse が閾値未満でも子へ降りる。
test( "StandardTraverseTask descends through a node with JSON content regardless of its SSE", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["TILE", "LOADED"], ["MESH", "LOADED"] ],
        sse: 0,
        children: [
            { name: "leaf", contents: [ ["MESH", "LOADED"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["leaf"] );
} );


test( "StandardTraverseTask holds a node with JSON content while its children load", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["TILE", "LOADED"], ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "leaf", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["root"] );
    expect( result.requested ).toEqual( ["leaf.glb"] );
} );


// 読込に失敗した content は再要求されない。自身が失敗したノードでも子へは降りる。
// 子が失敗したときは、その子の場所を親で埋め続ける (穴にしない)。
test( "StandardTraverseTask requests the children of a node whose content failed", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "FAILED"] ],
        sse: 100,
        children: [
            { name: "leaf", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.requested ).toEqual( ["leaf.glb"] );
    expect( result.rendered ).toEqual( [] );
} );


test( "StandardTraverseTask draws the loaded children of a node whose content failed", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "FAILED"] ],
        sse: 100,
        children: [
            { name: "leaf", contents: [ ["MESH", "LOADED"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["leaf"] );
} );


test( "StandardTraverseTask fills the place of a child whose content failed with the parent", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "a", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "b", contents: [ ["MESH", "FAILED"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["a"] );
    expect( result.requested ).toEqual( [] );
    expect( result.filled_by ).toEqual( ["root"] );
    expect( result.filled_boxes ).toEqual( ["b"] );
} );


// SSE が閾値未満でも、自身の content がすべて失敗したノードは描くものが無いので子で埋める
test( "StandardTraverseTask requests the children of a failed node whose SSE is below the threshold", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "FAILED"] ],
        sse: 0,
        children: [
            { name: "leaf", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( result.requested ).toEqual( ["leaf.glb"] );
} );


test( "StandardTraverseTask draws the loaded children of a failed node whose SSE is below the threshold", () => {
    const result = traverse( {
        name: "root",
        contents: [ ["MESH", "FAILED"] ],
        sse: 0,
        children: [
            { name: "leaf", contents: [ ["MESH", "LOADED"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["leaf"] );
} );


// ADD の子は親に足す中身なので、失敗した兄弟があってもロード済みの子は出す
test( "StandardTraverseTask draws the loaded ADD children beside a failed sibling", () => {
    const result = traverse( {
        name: "root",
        refine: "ADD",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "a", refine: "ADD", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "b", refine: "ADD", contents: [ ["MESH", "FAILED"] ], sse: 0 },
        ],
    } );

    expect( result.rendered ).toEqual( ["a", "root"] );
} );


test( "StandardTraverseTask draws the loaded ADD children and requests the unloaded sibling", () => {
    const result = traverse( {
        name: "root",
        refine: "ADD",
        contents: [ ["MESH", "LOADED"] ],
        sse: 100,
        children: [
            { name: "a", refine: "ADD", contents: [ ["MESH", "LOADED"] ], sse: 0 },
            { name: "b", refine: "ADD", contents: [ ["MESH", "NONE"] ], sse: 0 },
        ],
    } );

    expect( [ result.rendered, result.requested ] ).toEqual( [ ["a", "root"], ["b.glb"] ] );
} );
