import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { computeVendorFiles, requireExactVersion } from "./vendor-draco-core.js";


const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const PACKAGE_DIR = path.resolve( HERE, ".." );
const REPO_ROOT = path.resolve( PACKAGE_DIR, "../.." );
const DRACO3D_DIR = path.dirname( createRequire( import.meta.url ).resolve( "draco3d/package.json" ) );

const args = process.argv.slice( 2 );
const unknown = args.filter( arg => arg !== "--check" );
if ( unknown.length > 0 ) {
    console.error( `usage: node scripts/vendor-draco.mjs [--check]  (不明な引数: ${unknown.join( " " )})` );
    process.exit( 2 );
}
const check_only = args.includes( "--check" );

const readJson = file => JSON.parse( fs.readFileSync( file, "utf8" ) );

const version = requireExactVersion(
    readJson( path.join( PACKAGE_DIR, "package.json" ) ).devDependencies.draco3d,
    readJson( path.join( DRACO3D_DIR, "package.json" ) ).version );

const result = computeVendorFiles( {
    upstream_glue: fs.readFileSync( path.join( DRACO3D_DIR, "draco_decoder_nodejs.js" ), "utf8" ),
    upstream_wasm: fs.readFileSync( path.join( DRACO3D_DIR, "draco_decoder.wasm" ) ),
} );

const outputs = [
    { file: path.join( PACKAGE_DIR, "src", "wasm", "draco_decoder.wasm" ), content: result.wasm },
    { file: path.join( PACKAGE_DIR, "src", "wasm", "draco_decoder.js" ), content: Buffer.from( result.glue, "utf8" ) },
];

const stale = outputs.filter(
    ( { file, content } ) => !fs.existsSync( file ) || !fs.readFileSync( file ).equals( content ) );

const rel = file => path.relative( REPO_ROOT, file );

console.log( `draco3d@${version} (${rel( DRACO3D_DIR )})` );
console.log( `  draco_decoder.wasm      sha256 ${result.wasm_sha256}` );
console.log( `  draco_decoder_nodejs.js sha256 ${result.glue_sha256}` );
console.log( "third_party/LICENSES.md の Draco の節は手で更新すること。" );

if ( check_only ) {
    if ( stale.length === 0 ) {
        console.log( "同梱物は最新 (差分なし)" );
        process.exit( 0 );
    }
    console.error( "同梱物が古い。yarn vendor:draco を実行すること:" );
    stale.forEach( ( { file } ) => console.error( `  ${rel( file )}` ) );
    process.exit( 1 );
}

if ( stale.length === 0 ) {
    console.log( "変更なし (すでに最新)" );
}
else {
    stale.forEach( ( { file, content } ) => {
        fs.writeFileSync( file, content );
        console.log( `更新: ${rel( file )}` );
    } );
}
