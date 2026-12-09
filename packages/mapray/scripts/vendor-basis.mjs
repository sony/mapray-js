import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { computeVendorFiles, requireExactVersion } from "./vendor-basis-core.js";


const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const PACKAGE_DIR = path.resolve( HERE, ".." );
const REPO_ROOT = path.resolve( PACKAGE_DIR, "../.." );
// Basis Universal の変換器は npm に単体のパッケージが無いので three の同梱物から取る。
// package.json は exports に無いので、公開されている入口から辿る
const BASIS_DIR = path.dirname( createRequire( import.meta.url ).resolve( "three/examples/jsm/libs/basis/basis_transcoder.js" ) );
const THREE_DIR = path.resolve( BASIS_DIR, "../../../.." );

const args = process.argv.slice( 2 );
const unknown = args.filter( arg => arg !== "--check" );
if ( unknown.length > 0 ) {
    console.error( `usage: node scripts/vendor-basis.mjs [--check]  (不明な引数: ${unknown.join( " " )})` );
    process.exit( 2 );
}
const check_only = args.includes( "--check" );

const readJson = file => JSON.parse( fs.readFileSync( file, "utf8" ) );

const version = requireExactVersion(
    readJson( path.join( PACKAGE_DIR, "package.json" ) ).devDependencies.three,
    readJson( path.join( THREE_DIR, "package.json" ) ).version );

const result = computeVendorFiles( {
    upstream_glue: fs.readFileSync( path.join( BASIS_DIR, "basis_transcoder.js" ), "utf8" ),
    upstream_wasm: fs.readFileSync( path.join( BASIS_DIR, "basis_transcoder.wasm" ) ),
} );

const outputs = [
    { file: path.join( PACKAGE_DIR, "src", "wasm", "basis_transcoder.wasm" ), content: result.wasm },
    { file: path.join( PACKAGE_DIR, "src", "wasm", "basis_transcoder.js" ), content: Buffer.from( result.glue, "utf8" ) },
];

const stale = outputs.filter(
    ( { file, content } ) => !fs.existsSync( file ) || !fs.readFileSync( file ).equals( content ) );

const rel = file => path.relative( REPO_ROOT, file );

console.log( `three@${version} (${rel( BASIS_DIR )})` );
console.log( `  basis_transcoder.wasm sha256 ${result.wasm_sha256}` );
console.log( `  basis_transcoder.js   sha256 ${result.glue_sha256}` );
console.log( "third_party/LICENSES.md の Basis Universal の節は手で更新すること。" );

if ( check_only ) {
    if ( stale.length === 0 ) {
        console.log( "同梱物は最新 (差分なし)" );
        process.exit( 0 );
    }
    console.error( "同梱物が古い。yarn vendor:basis を実行すること:" );
    stale.forEach( ( { file } ) => console.error( `  ${rel( file )}` ) );
    process.exit( 1 );
}

if ( stale.length === 0 ) {
    console.log( "変更なし (すでに最新)" );
}
else {
    for ( const { file, content } of outputs ) {
        fs.writeFileSync( file, content );
        console.log( `書き出し: ${rel( file )}` );
    }
}
