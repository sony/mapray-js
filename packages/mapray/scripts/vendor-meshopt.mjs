import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { requireExactVersion, sha256 } from "./vendor-draco-core.js";


const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const PACKAGE_DIR = path.resolve( HERE, ".." );
const REPO_ROOT = path.resolve( PACKAGE_DIR, "../.." );
// package.json は exports に無いので、公開されている入口から辿る
const MESHOPT_DIR = path.dirname( createRequire( import.meta.url ).resolve( "meshoptimizer" ) );

const args = process.argv.slice( 2 );
const unknown = args.filter( arg => arg !== "--check" );
if ( unknown.length > 0 ) {
    console.error( `usage: node scripts/vendor-meshopt.mjs [--check]  (不明な引数: ${unknown.join( " " )})` );
    process.exit( 2 );
}
const check_only = args.includes( "--check" );

const readJson = file => JSON.parse( fs.readFileSync( file, "utf8" ) );

const version = requireExactVersion(
    readJson( path.join( PACKAGE_DIR, "package.json" ) ).devDependencies.meshoptimizer,
    readJson( path.join( MESHOPT_DIR, "package.json" ) ).version );

// wasm 内蔵の単一 ES モジュールで加工が要らないので、そのまま写す
const upstream = fs.readFileSync( path.join( MESHOPT_DIR, "meshopt_decoder.mjs" ) );
const output = path.join( PACKAGE_DIR, "src", "wasm", "meshopt_decoder.js" );
const stale = !fs.existsSync( output ) || !fs.readFileSync( output ).equals( upstream );

console.log( `meshoptimizer@${version} (${path.relative( REPO_ROOT, MESHOPT_DIR )})` );
console.log( `  meshopt_decoder.mjs sha256 ${sha256( upstream )}` );
console.log( "third_party/LICENSES.md の meshoptimizer の節は手で更新すること。" );

if ( check_only ) {
    if ( !stale ) {
        console.log( "同梱物は最新 (差分なし)" );
        process.exit( 0 );
    }
    console.error( `同梱物が古い。yarn vendor:meshopt を実行すること: ${path.relative( REPO_ROOT, output )}` );
    process.exit( 1 );
}

if ( !stale ) {
    console.log( "変更なし (すでに最新)" );
}
else {
    fs.writeFileSync( output, upstream );
    console.log( `書き出し: ${path.relative( REPO_ROOT, output )}` );
}
