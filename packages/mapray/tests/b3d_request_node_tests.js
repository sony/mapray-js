import { selectRequestNode } from "../dist/es/B3dScene";


// 世代順のノード配列 (loaded_node, this]。中身は同一性だけ見るので名前だけ持たせる。
const routes = () => [ { name: "n1" }, { name: "n2" }, { name: "n3" }, { name: "n4" } ];


describe( "B3D tile request: which node to request around a failed tile", () => {

    test( "keeps the candidate when no tile has failed", () => {
        const r = routes();
        expect( selectRequestNode( r, r[3], null ) ).toBe( r[3] );
    } );


    test( "requests nothing when the first node on the route has failed", () => {
        const r = routes();
        expect( selectRequestNode( r, r[3], r[0] ) ).toBeNull();
    } );


    // 失敗したタイルの子孫を取りに行くと、存在しないタイルへの要求が毎フレーム繰り返され、
    // その範囲の建物も欠けたままになる。
    test.each( [ [ "2", 1 ], [ "3", 2 ], [ "4", 3 ] ] )( "requests the parent when node %s on the route to the candidate has failed", ( _nth, failed ) => {
        const r = routes();
        expect( selectRequestNode( r, r[3], r[failed] ) ).toBe( r[failed - 1] );
    } );


    test( "keeps the candidate when the failed node lies beyond it", () => {
        const r = routes();
        expect( selectRequestNode( r, r[1], r[3] ) ).toBe( r[1] );
    } );

} );
