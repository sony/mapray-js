// stripInternal は @internal の宣言を消すだけで、それを参照する公開の宣言は残す。
// ビルドは消す前のソースを検査するので、壊れた参照は生成済みの d.ts に tsc をかけないと見えない
import fs from "fs";
import path from "path";
import { BASELINE_FILE, collectDtsErrors, diffErrors, formatDiff, parseBaseline } from "../scripts/dts-typecheck-core.js";

const ROOT = path.resolve( __dirname, ".." );


describe( "type errors in the generated type definitions", () => {

    test( "match the baseline exactly", () => {
        const expected = parseBaseline( fs.readFileSync( path.join( ROOT, BASELINE_FILE ), "utf8" ) );
        const actual = collectDtsErrors( ROOT );
        expect( formatDiff( diffErrors( expected, actual ) ) ).toBe( "" );
    }, 120000 );


    test( "are compared as a multiset, not by count", () => {
        const diff = diffErrors( [ "a.d.ts TS2304: x", "a.d.ts TS2304: x", "b.d.ts TS2307: y" ],
                                 [ "a.d.ts TS2304: x", "b.d.ts TS2307: y", "c.d.ts TS2305: z" ] );
        expect( diff ).toEqual( { added: [ "c.d.ts TS2305: z" ], removed: [ "a.d.ts TS2304: x" ] } );
    } );

} );
