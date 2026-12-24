// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。

import mapray from "../../dist/es/@types/mapray";


export function dashDot( line: mapray.MarkerLineEntity ): readonly number[]
{
    line.setDash( [ 12, 3, 2, 3 ] );
    return line.dash;
}


export function fillGaps( line: mapray.PathEntity ): Readonly<mapray.Vector3> | null
{
    line.setDashGapColor( [ 0, 0, 0 ] );
    line.setDashGapOpacity( 0.5 );
    const opacity: number = line.dash_gap_opacity;
    if ( opacity < 1 ) {
        line.setDashGapColor( null );
    }
    return line.dash_gap_color;
}
