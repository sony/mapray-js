// jest からも import するので import.meta とファイル入出力は置かない
// (babel が CommonJS へ変換するため import.meta が使えない)。

import crypto from "node:crypto";


// Apache-2.0 notice for the modified glue. third_party/LICENSES.md states the same.
const GLUE_HEADER =
    "// Copyright 2016 The Draco Authors. Apache-2.0; see third_party/LICENSES.md.\n" +
    "// Modified from draco3d: Node.js loading removed, exported as an ES module.\n\n";

// closure-compiler の短縮名を含むため、draco3d の版が上がると壊れうる。
const GLUE_EDITS = [
    [ 'Ya="object"==typeof process&&"object"==typeof process.versions&&"string"==typeof process.versions.node', "Ya=!1" ],
    [ 'var Za=require("fs"),qa=require("path");', "var Za=null,qa=null;" ],
    [ '__dirname+"/"', '""' ],
];


export const sha256 = data => crypto.createHash( "sha256" ).update( data ).digest( "hex" );


/**
 * @param  {string} upstream draco_decoder_nodejs.js の中身
 * @return {string} src/wasm/draco_decoder.js の内容
 */
export function vendorGlueFromUpstream( upstream )
{
    const lines = upstream.split( "\n" );
    if ( lines[lines.length - 1] !== "" ) {
        throw new Error( "上流グルーが改行で終わっていない" );
    }

    const footer = lines[lines.length - 2];
    if ( !footer.startsWith( '"object"===typeof exports' ) ) {
        throw new Error( `上流グルーの末尾が UMD フッタではない: ${footer.slice( 0, 40 )}` );
    }
    let body = upstream.slice( 0, upstream.length - footer.length - 1 );

    for ( const [ from, to ] of GLUE_EDITS ) {
        const count = body.split( from ).length - 1;
        if ( count !== 1 ) {
            throw new Error( `上流グルーの置換対象が ${count} 箇所 (1 箇所であるべき): ${from}` );
        }
        body = body.replace( from, to );
    }

    return GLUE_HEADER + body + "export default DracoDecoderModule;\n";
}


/**
 * @param  {string} declared  package.json の devDependencies.draco3d
 * @param  {string} installed node_modules/draco3d/package.json の version
 * @return {string} 使用する版
 */
export function requireExactVersion( declared, installed )
{
    if ( !/^\d+\.\d+\.\d+$/.test( declared ) ) {
        throw new Error( `devDependencies.draco3d は版を厳密に固定すること (現在: ${declared})` );
    }
    if ( declared !== installed ) {
        throw new Error( `宣言 ${declared} と node_modules の ${installed} が食い違っている (yarn install が必要)` );
    }
    return declared;
}


/**
 * @param  {string} options.upstream_glue draco3d の draco_decoder_nodejs.js
 * @param  {Buffer} options.upstream_wasm draco3d の draco_decoder.wasm
 */
export function computeVendorFiles( { upstream_glue, upstream_wasm } )
{
    return {
        glue_sha256: sha256( Buffer.from( upstream_glue, "utf8" ) ),
        wasm_sha256: sha256( upstream_wasm ),
        glue: vendorGlueFromUpstream( upstream_glue ),
        wasm: upstream_wasm,
    };
}
