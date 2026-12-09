// ビルド済みの d.ts を型検査し、tests/dts-typecheck-baseline.txt と比べる。先に build-devel --only-es などでビルドしておく。
//
//   yarn workspace @mapray/mapray-js dts:check            一覧と食い違えば差分を出して終了コード 1
//   yarn workspace @mapray/mapray-js dts:check --update   今のエラーで一覧を書き直す

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASELINE_FILE, collectDtsErrors, diffErrors, formatBaseline, formatDiff, parseBaseline } from "./dts-typecheck-core.js";


const PACKAGE_DIR = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const BASELINE_PATH = path.join( PACKAGE_DIR, BASELINE_FILE );

const args = process.argv.slice( 2 );
const unknown = args.filter( arg => arg !== "--update" );
if ( unknown.length > 0 ) {
    console.error( `usage: node scripts/dts-typecheck.mjs [--update]  (unknown arguments: ${unknown.join( " " )})` );
    process.exit( 2 );
}

const actual = collectDtsErrors( PACKAGE_DIR );

if ( args.includes( "--update" ) ) {
    fs.writeFileSync( BASELINE_PATH, formatBaseline( actual ) );
    console.log( `Wrote ${actual.length} errors to ${BASELINE_FILE}` );
}
else {
    const message = formatDiff( diffErrors( parseBaseline( fs.readFileSync( BASELINE_PATH, "utf8" ) ), actual ) );
    if ( message !== "" ) {
        console.error( message );
        process.exit( 1 );
    }
    console.log( `The ${actual.length} errors match ${BASELINE_FILE}` );
}
