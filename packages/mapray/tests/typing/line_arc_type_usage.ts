// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// ArcType は Enum() の値と @hidden の型の組なので、d.ts のどちらかが欠けると値か型の一方が使えなくなる。

import mapray from "../../dist/es/@types/mapray";


export function drawGreatCircle( line: mapray.MarkerLineEntity ): mapray.Entity.ArcType
{
    line.setArcType( mapray.Entity.ArcType.GEODESIC );
    return line.arc_type;
}


export function isStraight( line: mapray.AbstractLineEntity ): boolean
{
    const arc_type: mapray.Entity.ArcType = line.arc_type;
    return arc_type === "straight";
}


export function liftArc( line: mapray.PathEntity ): number
{
    line.setArcHeightRatio( 0.5 );
    return line.arc_height_ratio;
}
