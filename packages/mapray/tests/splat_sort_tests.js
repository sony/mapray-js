import SplatPipeline from "../dist/es/splat/SplatPipeline";
import { keyRange } from "../dist/es/splat/SplatRenderer";
import { DIGITS_SPLAT_SORT_KEY } from "./helpers/numeric";


const KEY_MAX = 2 ** SplatPipeline.KEY_BITS - 1;


/** ソートの鍵。クリップの w が遠いほど小さい */
function keyOf( range, w )
{
    return Math.min( KEY_MAX, Math.max( 0, ( range.log_far - Math.log2( w ) ) * range.scale ) );
}


describe( "keyRange", () => {

    function perspective( near, far )
    {
        const m = new Float64Array( 16 );
        m[0] = 1; m[5] = 1; m[11] = -1;
        m[10] = ( far + near ) / ( near - far );
        m[14] = 2 * far * near / ( near - far );
        return m;
    }

    test( "spans the keys from near to far", () => {
        const range = { ...keyRange( perspective( 0.5, 2000 ) ) };
        expect( keyOf( range, 0.5 ) ).toBeCloseTo( KEY_MAX, DIGITS_SPLAT_SORT_KEY );
        expect( keyOf( range, 2000 ) ).toBeCloseTo( 0, DIGITS_SPLAT_SORT_KEY );
        // log の目盛なので、near と far の幾何平均で半分
        expect( keyOf( range, Math.sqrt( 0.5 * 2000 ) ) ).toBeCloseTo( KEY_MAX / 2, DIGITS_SPLAT_SORT_KEY );
    } );

    test( "falls back to finite values for a matrix that is not a perspective projection", () => {
        const identity = new Float64Array( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ] );
        const range = { ...keyRange( identity ) };
        expect( Number.isFinite( range.log_far ) ).toBe( true );
        expect( Number.isFinite( range.scale ) ).toBe( true );
    } );

} );


describe( "scanLevels", () => {

    // 段 0 は 16 (1 桁が取る値の数) × ブロック数 (256 個ずつ)。256 以下の段まで 256 分の 1 にしていく
    test.each( [
        [ 1,                            [ 16 ] ],
        [ 256 * 16,                     [ 256 ] ],
        [ 256 * 16 + 1,                 [ 272, 2 ] ],
        // MAX_DRAW_COUNT は 65535 ブロック分 (1 回の dispatch の上限)
        [ SplatPipeline.MAX_DRAW_COUNT, [ 16 * 65535, 4096, 16 ] ],
    ] )( "makes the levels for a capacity of %i", ( capacity, levels ) => {
        expect( SplatPipeline.scanLevels( capacity ) ).toEqual( levels );
    } );

} );
