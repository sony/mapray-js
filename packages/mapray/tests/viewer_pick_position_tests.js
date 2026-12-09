// Viewer.pick に有限でない座標を渡したとき、ピックの描画に入らずに戻ること。
// 座標が NaN だと地表タイルの検索が終わらずにページが固まる。
import Viewer from "../dist/es/Viewer";
import { withLogger, collectLogs } from "./helpers/logs";


/** ピックの描画に入ったことを示す。invalidateStateCache() から投げて残りを打ち切る */
class PickPathEntered extends Error {}


/** 公開 API では観測できない配線を見るため private フィールドを直接置く */
function createViewerStub()
{
    const viewer = Object.create( Viewer.prototype );
    viewer._rendering_lost = false;
    viewer._glenv = { invalidateStateCache() { throw new PickPathEntered(); } };
    return withLogger( viewer );
}


const INVALID_POSITIONS = [
    [ "an object { x, y }", { x: 300, y: 200 } ],
    [ "NaN x",              [ NaN, 200 ] ],
    [ "infinite y",         [ 300, Infinity ] ],
];


test.each( INVALID_POSITIONS )( "pick with %s returns undefined without rendering", ( _label, position ) => {
    const viewer = createViewerStub();

    expect( viewer.pick( position ) ).toBeUndefined();
} );


test.each( INVALID_POSITIONS )( "pick with %s logs one invalid_value warning", ( _label, position ) => {
    const viewer = createViewerStub();
    const logs = collectLogs( viewer );

    viewer.pick( position );

    expect( logs ).toHaveLength( 1 );
    expect( logs[0] ).toMatchObject( { code: "invalid_value", level: "warning", source: "rendering", feature: "Viewer.pick()" } );
} );


test( "pick with finite numbers proceeds to rendering", () => {
    const viewer = createViewerStub();

    expect( () => viewer.pick( [ 300, 200 ] ) ).toThrow( PickPathEntered );
} );


test( "pick with finite numbers logs nothing", () => {
    const viewer = createViewerStub();
    const logs = collectLogs( viewer );

    expect( () => viewer.pick( [ 300, 200 ] ) ).toThrow( PickPathEntered );
    expect( logs ).toHaveLength( 0 );
} );
