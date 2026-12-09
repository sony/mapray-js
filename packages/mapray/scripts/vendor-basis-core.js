// jest からも import するので import.meta とファイル入出力は置かない
// (babel が CommonJS へ変換するため import.meta が使えない)。

import { sha256 } from "./vendor-draco-core.js";


// Emscripten の短縮名を含むため、three の版が上がると壊れうる。
const GLUE_EDITS = [
    [ 'var ENVIRONMENT_IS_NODE=typeof process=="object"&&typeof process.versions=="object"&&typeof process.versions.node=="string";', "var ENVIRONMENT_IS_NODE=false;" ],
    [ 'var fs=require("fs");var nodePath=require("path");scriptDirectory=__dirname+"/";', 'var fs=null;var nodePath=null;scriptDirectory="";' ],
];

const UMD_FOOTER = "if (typeof exports === 'object' && typeof module === 'object')\n  module.exports = BASIS;\nelse if (typeof define === 'function' && define['amd'])\n  define([], () => BASIS);\n";


export { sha256 };


/**
 * @param  {string} upstream three/examples/jsm/libs/basis/basis_transcoder.js の中身
 * @return {string} src/wasm/basis_transcoder.js の内容
 */
export function vendorGlueFromUpstream( upstream )
{
    if ( !upstream.endsWith( UMD_FOOTER ) ) {
        throw new Error( "上流グルーの末尾が UMD フッタではない" );
    }
    let body = upstream.slice( 0, upstream.length - UMD_FOOTER.length );

    for ( const [ from, to ] of GLUE_EDITS ) {
        const count = body.split( from ).length - 1;
        if ( count !== 1 ) {
            throw new Error( `上流グルーの置換対象が ${count} 箇所 (1 箇所であるべき): ${from}` );
        }
        body = body.replace( from, to );
    }

    return body + "export default BASIS;\n";
}


/**
 * @param  {string} declared  package.json の devDependencies.three
 * @param  {string} installed node_modules/three/package.json の version
 * @return {string} 使用する版
 */
export function requireExactVersion( declared, installed )
{
    if ( !/^\d+\.\d+\.\d+$/.test( declared ) ) {
        throw new Error( `devDependencies.three は版を厳密に固定すること (現在: ${declared})` );
    }
    if ( declared !== installed ) {
        throw new Error( `宣言 ${declared} と node_modules の ${installed} が食い違っている (yarn install が必要)` );
    }
    return declared;
}


/**
 * @param  {string} options.upstream_glue three の basis_transcoder.js
 * @param  {Buffer} options.upstream_wasm three の basis_transcoder.wasm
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
