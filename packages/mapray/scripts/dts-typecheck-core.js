// jest からも import するので import.meta は置かない
// (babel が CommonJS へ変換するため import.meta が使えない)。

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";


/** 基準の一覧。1 行 1 エラーで、並べ替えた多重集合として比べる */
export const BASELINE_FILE = "tests/dts-typecheck-baseline.txt";

export const UPDATE_COMMAND = "yarn workspace @mapray/mapray-js dts:check --update";

// tests/typing/tsconfig.json と同じ環境で、d.ts そのものを検査する (skipLibCheck を外す)。
// types を空にしないと node_modules/@types の型も読まれ、環境によって結果が変わる。
const COMPILER_OPTIONS = {
    target: "es2017",
    lib: [ "es2017", "dom" ],
    module: "esnext",
    moduleResolution: "node",
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: [],
};


/**
 * package.json の types が指す d.ts を型検査し、エラーを基準の一覧と同じ形の行で返す。
 *
 * 行は「d.ts のファイル名 TSコード: メッセージ」。行番号・列番号は含めない
 * (関係ない変更で行がずれただけで一覧と食い違わないようにする)。
 *
 * @param  {string}   package_dir packages/mapray の絶対パス
 * @return {string[]} 並べ替えたエラー行 (同じ行は重複のまま残す)
 */
export function collectDtsErrors( package_dir )
{
    const pkg = JSON.parse( fs.readFileSync( path.join( package_dir, "package.json" ), "utf8" ) );
    const entry = path.resolve( package_dir, pkg.types );
    if ( !fs.existsSync( entry ) ) {
        throw new Error( `${entry} does not exist. Build the package first (yarn workspace @mapray/mapray-js build-devel --only-es).` );
    }

    const { options, errors } = ts.convertCompilerOptionsFromJson( COMPILER_OPTIONS, package_dir );
    if ( errors.length > 0 ) {
        throw new Error( errors.map( e => ts.flattenDiagnosticMessageText( e.messageText, " " ) ).join( "\n" ) );
    }

    const program = ts.createProgram( [ entry ], options );
    const types_dir = path.dirname( entry );
    // メッセージに入る絶対パスは作業ツリーごとに違うので、d.ts のディレクトリからの相対にする
    const types_dir_prefix = types_dir.split( path.sep ).join( "/" ) + "/";

    return ts.getPreEmitDiagnostics( program ).map( d => {
        const file = d.file ? path.relative( types_dir, d.file.fileName ).split( path.sep ).join( "/" ) : "(global)";
        const message = ts.flattenDiagnosticMessageText( d.messageText, " " ).split( types_dir_prefix ).join( "" );
        return `${file} TS${d.code}: ${message}`;
    } ).sort();
}


/**
 * @param  {string} text 基準の一覧の中身
 * @return {string[]} 並べ替えたエラー行
 */
export function parseBaseline( text )
{
    return text.split( /\r?\n/ ).filter( line => line !== "" ).sort();
}


/**
 * @param  {string[]} lines collectDtsErrors() の戻り値
 * @return {string} 基準の一覧に書く中身
 */
export function formatBaseline( lines )
{
    return lines.map( line => line + "\n" ).join( "" );
}


/**
 * 多重集合として比べる。件数だけで比べると、1 件直して 1 件壊したときに差が出ない。
 *
 * @param  {string[]} expected 基準の一覧の行
 * @param  {string[]} actual   今のエラー行
 * @return {{ added: string[], removed: string[] }}
 */
export function diffErrors( expected, actual )
{
    const remaining = new Map();
    for ( const line of expected ) {
        remaining.set( line, ( remaining.get( line ) ?? 0 ) + 1 );
    }

    const added = [];
    for ( const line of actual ) {
        const count = remaining.get( line ) ?? 0;
        if ( count > 0 ) {
            remaining.set( line, count - 1 );
        }
        else {
            added.push( line );
        }
    }

    const removed = [];
    for ( const [ line, count ] of remaining ) {
        for ( let i = 0; i < count; ++i ) {
            removed.push( line );
        }
    }

    return { added, removed: removed.sort() };
}


/**
 * @param  {{ added: string[], removed: string[] }} diff diffErrors() の戻り値
 * @return {string} 一覧と食い違ったときのメッセージ (食い違いが無ければ空文字列)
 */
export function formatDiff( { added, removed } )
{
    if ( added.length === 0 && removed.length === 0 ) {
        return "";
    }

    const out = [ `The type errors in the generated .d.ts files differ from ${BASELINE_FILE}.` ];
    if ( added.length > 0 ) {
        out.push( "", `New errors (${added.length}):`, ...added.map( line => `  + ${line}` ) );
        out.push( "A public declaration probably refers to a declaration that @internal strips from the .d.ts. " +
                  "Make the referenced declaration public, or mark the referring member @internal as well." );
    }
    if ( removed.length > 0 ) {
        out.push( "", `Errors no longer reported (${removed.length}):`, ...removed.map( line => `  - ${line}` ) );
        out.push( `If you fixed them, update the baseline: ${UPDATE_COMMAND}` );
    }
    return out.join( "\n" );
}
