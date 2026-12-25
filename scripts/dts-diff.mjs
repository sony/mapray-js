// base と head の公開 d.ts を比べ、PR コメント用の Markdown と全体の unified diff を書き出す。
// 各ディレクトリの下に packages/{mapray,ui}/dist/es/@types があればよい (作業ツリーでも、そこだけを取り出したものでもよい)。
// 作業ツリーでビルドして使うときは、ビルドが dist を消さないので、消えたファイルの d.ts が残らないよう先に clean する。
//
// TSDoc の変更で型の変更が埋もれないよう、Markdown の diff と行数はコメントを取り除いた d.ts で比べたものにする。
// コメントだけが変わったファイルは、@deprecated などの変更に気付けるよう Markdown に一覧だけを出す。
//
//   node scripts/dts-diff.mjs <base_dir> <head_dir> --markdown <file> --full-diff <file> [--code-diff <file>]
//                             [--base-label <text>] [--head-label <text>] [--run-url <url>]
//
// --full-diff にはコメント込みの diff を、--code-diff にはコメントを取り除いた diff を書く。
// コメントも含めて d.ts に差分が無いとき、--full-diff のファイルは空になる。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";


const MARKER = "<!-- dts-diff -->";

const PACKAGES = [
    { name: "@mapray/mapray-js", types_dir: "packages/mapray/dist/es/@types" },
    { name: "@mapray/ui",        types_dir: "packages/ui/dist/es/@types" },
];

// GitHub のコメント本文の上限 65536 が文字数かバイト数かは確かめられないので、文字数を下回らない UTF-8 のバイト数で測り、余裕も持たせる。
const COMMENT_BUDGET_BYTES = 60000;


function parseArgs( argv )
{
    const positional = [];
    const options = {};
    for ( let i = 0; i < argv.length; ++i ) {
        const arg = argv[i];
        if ( arg.startsWith( "--" ) ) {
            const value = argv[++i];
            if ( value === undefined ) throw new Error( `missing value for ${arg}` );
            options[arg.slice( 2 )] = value;
        }
        else {
            positional.push( arg );
        }
    }
    const known = ["markdown", "full-diff", "code-diff", "base-label", "head-label", "run-url"];
    const unknown = Object.keys( options ).filter( key => !known.includes( key ) );
    if ( positional.length !== 2 || unknown.length > 0 || !options["markdown"] || !options["full-diff"] ) {
        throw new Error( "usage: node scripts/dts-diff.mjs <base_dir> <head_dir> --markdown <file> --full-diff <file> [--code-diff <file>] [--base-label <text>] [--head-label <text>] [--run-url <url>]" );
    }
    return { base_dir: positional[0], head_dir: positional[1], options };
}


function listDts( root )
{
    if ( !fs.existsSync( root ) ) {
        throw new Error( `${root} does not exist. Build the packages with build-min --only-es first.` );
    }
    const files = [];
    const walk = rel => {
        for ( const entry of fs.readdirSync( path.join( root, rel ), { withFileTypes: true } ) ) {
            const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if ( entry.isDirectory() ) {
                walk( child );
            }
            else if ( entry.name.endsWith( ".d.ts" ) ) {
                files.push( child );
            }
        }
    };
    walk( "" );
    return files.sort();
}


// コメントだけの編集で diff が出ないよう、コメントを取り除いて空白だけになった行は消し、コメントを取り除いた行のリテラルの外にある行末の空白も落とす。
// d.ts に正規表現リテラルは現れないので、/ はコメントの開始か演算子とみなす。
function stripComments( text )
{
    const lines = [];
    let line = "";
    let touched = false;
    // 行のうち文字列・テンプレートリテラルが終わる位置。これより前の空白はリテラルの中身なので落とさない
    let literal_end = 0;
    const emit = ( ch, in_literal = false ) => {
        if ( ch === "\n" ) {
            lines.push( { line, touched, literal_end } );
            line = "";
            touched = false;
            literal_end = 0;
        }
        else {
            line += ch;
            if ( in_literal ) literal_end = line.length;
        }
    };
    const triple_slash_directive = /\/\/\/[ \t]*</y;

    // テンプレートリテラル型の ${ ごとに、その中で開いている { の数を積む
    const brace_depths = [];
    let in_template = false;
    let i = 0;
    while ( i < text.length ) {
        const ch = text[i];
        const next = text[i + 1];
        if ( in_template ) {
            if ( ch === "\\" ) {
                emit( ch, true );
                if ( next !== undefined ) emit( next, true );
                i += 2;
            }
            else if ( ch === "`" ) {
                emit( ch, true );
                in_template = false;
                ++i;
            }
            else if ( ch === "$" && next === "{" ) {
                emit( ch, true );
                emit( next, true );
                brace_depths.push( 0 );
                in_template = false;
                i += 2;
            }
            else {
                emit( ch, true );
                ++i;
            }
        }
        else if ( ch === "/" && next === "/" ) {
            let end = text.indexOf( "\n", i );
            if ( end === -1 ) end = text.length;
            // /// <reference ... /> などの triple-slash directive は型の解決に効くので残す
            triple_slash_directive.lastIndex = i;
            if ( triple_slash_directive.test( text ) ) {
                for ( ; i < end; ++i ) emit( text[i] );
            }
            else {
                touched = true;
                i = end;
            }
        }
        else if ( ch === "/" && next === "*" ) {
            const end = text.indexOf( "*/", i + 2 );
            if ( end === -1 ) throw new Error( "unterminated block comment" );
            touched = true;
            for ( let j = i; j < end; ++j ) {
                if ( text[j] === "\n" ) {
                    emit( "\n" );
                    touched = true;
                }
            }
            i = end + 2;
        }
        else if ( ch === "'" || ch === '"' ) {
            emit( ch, true );
            ++i;
            while ( i < text.length && text[i] !== ch ) {
                if ( text[i] === "\\" && i + 1 < text.length ) {
                    emit( text[i++], true );
                }
                emit( text[i++], true );
            }
            if ( i >= text.length ) throw new Error( "unterminated string literal" );
            emit( ch, true );
            ++i;
        }
        else if ( ch === "`" ) {
            emit( ch, true );
            in_template = true;
            ++i;
        }
        else {
            if ( brace_depths.length > 0 ) {
                const top = brace_depths.length - 1;
                if ( ch === "{" ) {
                    ++brace_depths[top];
                }
                else if ( ch === "}" ) {
                    if ( brace_depths[top] === 0 ) {
                        brace_depths.pop();
                        in_template = true;
                    }
                    else {
                        --brace_depths[top];
                    }
                }
            }
            emit( ch );
            ++i;
        }
    }
    if ( in_template || brace_depths.length > 0 ) throw new Error( "unterminated template literal" );
    lines.push( { line, touched, literal_end } );

    const stripped = lines
        .filter( ( { line, touched, literal_end } ) => !( touched && literal_end === 0 && line.trim() === "" ) )
        .map( ( { line, touched, literal_end } ) => touched ? line.slice( 0, literal_end ) + line.slice( literal_end ).trimEnd() : line )
        .join( "\n" );
    // tsc は末尾の sourceMappingURL のコメントの後に改行を付けないので、改行で終わらせないと diff に "\ No newline at end of file" が出る
    return stripped === "" || stripped.endsWith( "\n" ) ? stripped : stripped + "\n";
}


function unifiedDiff( base_file, head_file, label )
{
    const result = spawnSync( "diff", [
        "-u",
        "--label", `a/${label}`,
        "--label", `b/${label}`,
        base_file ?? "/dev/null",
        head_file ?? "/dev/null",
    ], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 } );
    // diff は差分ありで 1、エラーで 2 を返す
    if ( result.status !== 0 && result.status !== 1 ) {
        throw new Error( `diff failed for ${label}: ${result.stderr || result.error}` );
    }
    return result.stdout;
}


function countChanges( diff_text )
{
    let added = 0;
    let removed = 0;
    for ( const line of diff_text.split( "\n" ) ) {
        if ( line.startsWith( "+++ " ) || line.startsWith( "--- " ) ) continue;
        if ( line.startsWith( "+" ) ) ++added;
        else if ( line.startsWith( "-" ) ) ++removed;
    }
    return { added, removed };
}


function comparePackage( base_dir, head_dir, pkg, work_dir )
{
    const base_root = path.join( base_dir, pkg.types_dir );
    const head_root = path.join( head_dir, pkg.types_dir );
    const base_files = new Set( listDts( base_root ) );
    const head_files = new Set( listDts( head_root ) );
    const all = [...new Set( [...base_files, ...head_files] )].sort();

    const entries = [];
    for ( const rel of all ) {
        const in_base = base_files.has( rel );
        const in_head = head_files.has( rel );
        const base_file = in_base ? path.join( base_root, rel ) : null;
        const head_file = in_head ? path.join( head_root, rel ) : null;
        const base_text = in_base ? fs.readFileSync( base_file, "utf8" ) : null;
        const head_text = in_head ? fs.readFileSync( head_file, "utf8" ) : null;
        if ( base_text === head_text ) continue;
        const label = `${pkg.types_dir}/${rel}`;
        const diff = unifiedDiff( base_file, head_file, label );
        if ( diff === "" ) continue;

        const stripped_file = ( side, text ) => {
            if ( text === null ) return null;
            const file = path.join( work_dir, side, pkg.types_dir, rel );
            fs.mkdirSync( path.dirname( file ), { recursive: true } );
            fs.writeFileSync( file, stripComments( text ) );
            return file;
        };
        const code_diff = unifiedDiff( stripped_file( "base", base_text ), stripped_file( "head", head_text ), label );
        const kind = !in_base ? "added" : !in_head ? "removed" : code_diff === "" ? "comment_only" : "modified";
        entries.push( { rel, kind, diff, code_diff, ...countChanges( code_diff ) } );
    }
    return { pkg, entries };
}


function byteLength( text )
{
    return Buffer.byteLength( text, "utf8" );
}


function takeLinesWithin( text, max_bytes )
{
    let bytes = 0;
    let end = 0;
    while ( end < text.length ) {
        const newline = text.indexOf( "\n", end );
        const next = newline === -1 ? text.length : newline + 1;
        bytes += byteLength( text.slice( end, next ) );
        if ( bytes > max_bytes ) break;
        end = next;
    }
    return text.slice( 0, end );
}


function fence( text )
{
    const longest = Math.max( 0, ...( text.match( /`+/g ) ?? [] ).map( run => run.length ) );
    return "`".repeat( Math.max( 3, longest + 1 ) );
}


function diffBlock( diff_text )
{
    const body = diff_text.endsWith( "\n" ) ? diff_text : diff_text + "\n";
    const f = fence( body );
    return `${f}diff\n${body}${f}\n`;
}


function summaryLines( changed )
{
    const lines = [];
    const groups = [
        ["added",    "追加されたファイル"],
        ["removed",  "削除されたファイル"],
        ["modified", "変更されたファイル"],
        ["comment_only", "コメントだけが変わったファイル"],
    ];
    for ( const { pkg, entries } of changed ) {
        lines.push( { text: `### \`${pkg.name}\`` } );
        lines.push( { text: "" } );
        for ( const [kind, title] of groups ) {
            const items = entries.filter( entry => entry.kind === kind );
            if ( items.length === 0 ) continue;
            lines.push( { text: `**${title} (${items.length})**` } );
            lines.push( { text: "" } );
            for ( const item of items ) {
                const counts = kind === "comment_only" ? "" : ` (+${item.added} -${item.removed})`;
                lines.push( { text: `- \`${item.rel}\`${counts}`, is_item: true } );
            }
            lines.push( { text: "" } );
        }
    }
    lines.pop();
    return lines;
}


function buildSummary( changed, budget )
{
    const lines = summaryLines( changed );
    const full = lines.map( line => line.text + "\n" ).join( "" );
    if ( byteLength( full ) <= budget ) {
        return { text: full, truncated: false };
    }

    const omission = count => `\n- 以降の ${count} ファイルは省略しています\n`;
    const limit = budget - byteLength( omission( Number.MAX_SAFE_INTEGER ) );
    let text = "";
    let bytes = 0;
    let index = 0;
    for ( ; index < lines.length; ++index ) {
        const next = lines[index].text + "\n";
        bytes += byteLength( next );
        if ( bytes > limit ) break;
        text += next;
    }
    const omitted = lines.slice( index ).filter( line => line.is_item ).length;
    return { text: text + omission( omitted ), truncated: true };
}


function header( options )
{
    const base = options["base-label"] ?? "base";
    const head = options["head-label"] ?? "head";
    return [
        MARKER,
        "## 公開型定義 (d.ts) の差分",
        "",
        `\`${base}\` → \`${head}\` で、npm に載る \`dist/es/@types\` の d.ts を比べた結果です。`,
        "コメント (TSDoc を含む) は取り除いてから比べています。"
        + ( options["run-url"] ? `コメント込みの diff は [ワークフローの実行結果](${options["run-url"]}) の Artifact \`dts-diff\` の \`${path.basename( options["full-diff"] )}\` にあります。` : "" ),
        "",
        "",
    ].join( "\n" );
}


function buildMarkdown( results, options )
{
    const changed = results.filter( result => result.entries.length > 0 );
    if ( changed.length === 0 ) {
        return header( options ) + "d.ts の変更はありません。\n";
    }

    const truncation_note = [
        "",
        "> [!WARNING]",
        "> PR コメントの長さの上限を超えるため、途中で切っています。"
        + ( options["run-url"] ? `全体は [ワークフローの実行結果](${options["run-url"]}) の Artifact \`dts-diff\` の \`${path.basename( options["code-diff"] ?? options["full-diff"] )}\` にあります。` : "" ),
        "",
    ].join( "\n" );

    const has_code_change = changed.some( result => result.entries.some( entry => entry.kind !== "comment_only" ) );
    const head_text = header( options ) + ( has_code_change ? "" : "コメント以外の変更はありません。\n\n" );
    const list = buildSummary( changed, COMMENT_BUDGET_BYTES - byteLength( head_text ) - byteLength( truncation_note ) );
    const summary = head_text + list.text;

    let budget = COMMENT_BUDGET_BYTES - byteLength( summary ) - byteLength( truncation_note );
    let truncated = list.truncated;
    const sections = [];
    for ( const { pkg, entries } of truncated ? [] : changed ) {
        const code_entries = entries.filter( entry => entry.code_diff !== "" );
        if ( code_entries.length === 0 ) continue;
        const open = `\n<details><summary><code>${pkg.name}</code> の diff</summary>\n\n`;
        const close = "\n</details>\n";
        const diff_text = code_entries.map( entry => entry.code_diff ).join( "" );
        // fence の長さは切り詰めの前後で変わりうるので、全文に対して決めた長さで見積もる
        const overhead = byteLength( open ) + byteLength( close ) + 2 * fence( diff_text ).length + "diff\n\n\n".length;
        if ( budget - overhead <= 0 ) {
            truncated = true;
            break;
        }
        let shown = diff_text;
        if ( byteLength( shown ) > budget - overhead ) {
            shown = takeLinesWithin( shown, budget - overhead );
            truncated = true;
        }
        if ( shown === "" ) break;
        const section = open + diffBlock( shown ) + close;
        sections.push( section );
        budget -= byteLength( section );
        if ( truncated ) break;
    }

    return summary + sections.join( "" ) + ( truncated ? truncation_note : "" );
}


function main()
{
    const { base_dir, head_dir, options } = parseArgs( process.argv.slice( 2 ) );
    const work_dir = fs.mkdtempSync( path.join( os.tmpdir(), "dts-diff-" ) );
    let results;
    try {
        results = PACKAGES.map( pkg => comparePackage( base_dir, head_dir, pkg, work_dir ) );
    }
    finally {
        fs.rmSync( work_dir, { recursive: true, force: true } );
    }

    const entries = results.flatMap( result => result.entries );
    fs.writeFileSync( options["full-diff"], entries.map( entry => entry.diff ).join( "" ) );
    if ( options["code-diff"] ) {
        fs.writeFileSync( options["code-diff"], entries.map( entry => entry.code_diff ).join( "" ) );
    }
    fs.writeFileSync( options["markdown"], buildMarkdown( results, options ) );

    const comment_only = entries.filter( entry => entry.kind === "comment_only" ).length;
    console.log( entries.length > 0 ? `${entries.length} d.ts file(s) differ (${comment_only} in comments only)` : "No d.ts differences" );
}


main();
