import GeoMath from "../../dist/es/GeoMath";


/**
 * 影のカスケードの箱のライト VP (GOCS → light clip、列優先)
 *
 * x 範囲 [x0, x1]・y 範囲 [y0, y1] で、光が -z へ進み z_light (光源側) から z_far (受光側) までの箱。
 */
export function lightBox( x0, x1, y0, y1, z_light, z_far )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[0] = 2 / ( x1 - x0 );
    m[5] = 2 / ( y1 - y0 );
    m[10] = -2 / ( z_light - z_far );
    m[12] = -( x0 + x1 ) / ( x1 - x0 );
    m[13] = -( y0 + y1 ) / ( y1 - y0 );
    m[14] = 2 * z_light / ( z_light - z_far ) - 1;
    return m;
}


/** カスケード 0 の箱: x, y ∈ [-10, 10]、z = 40 (光源側) から z = -5 (受光側) */
export const CASCADE_0 = lightBox( -10, 10, -10, 10, 40, -5 );

/** 残りのカスケードの箱: テストの物を何も含まない遠くの箱 */
export const EMPTY_CASCADE = lightBox( 990, 1010, 990, 1010, 40, -5 );
