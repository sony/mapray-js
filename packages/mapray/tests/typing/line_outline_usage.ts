// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。

import mapray from "../../dist/es/@types/mapray";


export function outline( line: mapray.PathEntity ): Readonly<mapray.Vector3>
{
    line.setOutlineColor( [ 0, 0, 0 ] );
    line.setOutlineWidth( 2 );
    const width: number = line.outline_width;
    if ( width > 1 ) {
        line.setOutlineColor( [ 1, 1, 1 ] );
    }
    return line.outline_color;
}
