import CullViews from "../dist/es/CullViews";
import GeoMath from "../dist/es/GeoMath";
import { DIGITS_TRIG } from "./helpers/numeric";


/** ビュー 0 に平面 x >= 0 (内向き単位法線 (1, 0, 0)) だけを持つ視錐台セット */
function halfSpaceXPositive()
{
    const views = CullViews.create();
    CullViews.setMainView( views, [ [ 1, 0, 0, 0 ] ] );
    views.count = 1;
    return views;
}


/** p の座標系から src の座標系へ、x を 2 倍して x 方向に 4 移す行列 (q.x = 2 p.x + 4) */
function scaleXByTwoThenShift()
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[0] = 2;
    m[12] = 4;
    return m;
}


test( "transform writes a unit-normal plane in the target frame when the matrix scales one axis", () => {
    const dst = CullViews.create();
    CullViews.transform( halfSpaceXPositive(), scaleXByTwoThenShift(), dst );

    // 2 p.x + 4 >= 0 を単位法線で表すと p.x + 2 >= 0
    expect( dst.counts[0] ).toBe( 1 );
    expect( dst.planes[0] ).toBeCloseTo( 1, DIGITS_TRIG );
    expect( dst.planes[1] ).toBeCloseTo( 0, DIGITS_TRIG );
    expect( dst.planes[2] ).toBeCloseTo( 0, DIGITS_TRIG );
    expect( dst.planes[3] ).toBeCloseTo( 2, DIGITS_TRIG );
} );


test.each( [
    // 平面 p.x = -2 からの距離 -0.6 は半径 1 の内側
    [ "keeps", -2.6, true ],
    // 平面 p.x = -2 からの距離 -1.2 は半径 1 の外側
    [ "culls", -3.2, false ],
] )( "sphereInView %s a radius-1 sphere at x = %f in the frame of a non-uniformly scaled transform", ( _verb, x, expected ) => {
    const dst = CullViews.create();
    CullViews.transform( halfSpaceXPositive(), scaleXByTwoThenShift(), dst );

    expect( CullViews.sphereInView( dst, 0, x, 3, 5, 1, CullViews.ALL_PLANES ) ).toBe( expected );
} );
