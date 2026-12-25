// uniform は common/*.glsl が宣言し取り込む側は宣言しないので、宣言側から消すと未宣言参照の壊れたシェーダーになる。
// GLSL を実際にコンパイルするのはブラウザなので yarn build も test:unit も素通りする。
import fs from "fs";
import path from "path";


const SRC_DIR    = path.resolve( __dirname, "../src" );
const SHADER_DIR = path.join( SRC_DIR, "shader" );


/** 拡張子が re に合うファイルを再帰的に集める (ビルド出力は除く) */
function collectFiles( dir, re )
{
    const out = [];
    for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
        const full = path.join( dir, entry.name );
        if ( entry.isDirectory() ) {
            if ( entry.name !== "dist" ) out.push( ...collectFiles( full, re ) );
        }
        else if ( re.test( entry.name ) ) out.push( full );
    }
    return out;
}


/** コメントを落とす。コメント内の識別子を参照と数えないため。 */
function stripComments( source )
{
    return source.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/.*/g, "" );
}


const DECLARATION   = /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?\w+\s+(u_\w+)/gm;
// uniform block の中身 (`layout(std140) uniform Name { vec4 u_x[N]; };`) は型 名前 の並びで宣言とみなす
const BLOCK         = /uniform\s+\w+\s*\{([^}]*)\}/g;
const BLOCK_MEMBER  = /\b\w+\s+(u_\w+)/g;
const REFERENCE     = /\bu_\w+/g;
const SHADER_IMPORT = /import\s+\w+\s+from\s+["']([^"']+\.(?:vert|frag|glsl))["']/g;
// shader/ 内の TS モジュール (複数の GLSL を連結して 1 つにする。例 shader/LdrOutputGlsl.ts)
const CHUNK_IMPORT  = /import\s+\w+\s+from\s+["']([^"']*shader\/\w+)["']/g;
// 本文の後に連結し、本文の宣言を使う部分と、その本文
const APPENDED_TO_BODY = {
    "line2_arrow.vert.glsl": "line2.vert",
    "line2_arrow.frag.glsl": "line2.frag",
};


/** ファイル名が示すステージ ("vert" か "frag")。両方のステージが取り込む .glsl は null */
function stageOf( file )
{
    const m = /\.(vert|frag)(?:\.glsl)?$/.exec( path.basename( file ) );
    return m ? m[1] : null;
}


/** シェーダーを取り込むモジュールごとに、取り込むシェーダーのファイルを集める */
function collectShaderGroups()
{
    const groups = [];
    for ( const module of collectFiles( SRC_DIR, /\.(ts|js)$/ ) ) {
        const source = fs.readFileSync( module, "utf8" );
        const files = [ ...source.matchAll( SHADER_IMPORT ) ].map( ( m ) => path.resolve( path.dirname( module ), m[1] ) );
        for ( const m of source.matchAll( CHUNK_IMPORT ) ) {
            const chunk = path.resolve( path.dirname( module ), m[1] ) + ".ts";
            if ( !fs.existsSync( chunk ) ) continue;
            const chunk_src = fs.readFileSync( chunk, "utf8" );
            files.push( ...[ ...chunk_src.matchAll( SHADER_IMPORT ) ].map( ( c ) => path.resolve( path.dirname( chunk ), c[1] ) ) );
        }
        if ( files.length > 0 ) groups.push( { module: path.relative( SRC_DIR, module ), files } );
    }
    return groups;
}


// 宣言は「そのシェーダー自身と、同じモジュールが取り込む .glsl のうち同じステージか両ステージ共通のもの」の中で探す。
// 頂点シェーダーとフラグメントシェーダーの宣言をまとめると、片方の宣言を消しても他方の宣言で通ってしまう。
// 本文の後に連結する部分は無い描画もあるので、その宣言は本文の宣言に数えない。
test( "no shader references a uniform that neither it nor its module's common sources declare", () => {
    const groups = collectShaderGroups();
    expect( groups.length ).toBeGreaterThan( 0 );

    // uniform ブロックのメンバーも宣言に数える
    const declarations = ( source ) => [
        ...[ ...source.matchAll( DECLARATION ) ].map( ( m ) => m[1] ),
        ...[ ...source.matchAll( BLOCK ) ].flatMap( ( block ) => [ ...block[1].matchAll( BLOCK_MEMBER ) ].map( ( m ) => m[1] ) ),
    ];
    const undeclared = [];
    for ( const group of groups ) {
        const sources = group.files.map( ( file ) => [ file, stripComments( fs.readFileSync( file, "utf8" ) ) ] );
        const shared = sources.filter( ( [ file ] ) => file.endsWith( ".glsl" ) && !( path.basename( file ) in APPENDED_TO_BODY ) );
        for ( const [ file, source ] of sources ) {
            const stage = stageOf( file );
            const common = shared.filter( ( [ other ] ) => stage === null || stageOf( other ) === null || stageOf( other ) === stage )
                                 .flatMap( ( [ , other ] ) => declarations( other ) );
            const body_name = APPENDED_TO_BODY[path.basename( file )];
            const body = sources.filter( ( [ other ] ) => path.basename( other ) === body_name ).flatMap( ( [ , other ] ) => declarations( other ) );
            const declared = new Set( [ ...common, ...body, ...declarations( source ) ] );
            for ( const name of new Set( [ ...source.matchAll( REFERENCE ) ].map( ( m ) => m[0] ) ) ) {
                if ( !declared.has( name ) ) undeclared.push( `${group.module}: ${name} (${path.basename( file )})` );
            }
        }
    }

    expect( undeclared.sort() ).toEqual( [] );
} );


test( "every shader file is imported by some module", () => {
    const imported = new Set( collectShaderGroups().flatMap( ( group ) => group.files ) );
    const orphans = collectFiles( SHADER_DIR, /\.(vert|frag|glsl)$/ )
        .filter( ( file ) => !imported.has( file ) )
        .map( ( file ) => path.relative( SHADER_DIR, file ) );

    expect( orphans ).toEqual( [] );
} );
