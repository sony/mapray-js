// 内蔵のマテリアルの登録漏れを見つける。
//
// Material.is_builtin が偽のマテリアルは、描画の前後で VAO と divisor の記録まで捨てて送り直す。
// 登録を書き忘れても絵は崩れず遅くなるだけなので、ほかのテストでは見つからない。
import fs from "fs";
import path from "path";

const SRC_DIR = path.join( __dirname, "..", "src" );

// 登録しないクラスと理由。Material 自体は根なので数えない
const NOT_REGISTERED = {
};

const stripComments = src => src.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );

function sourceFiles( dir )
{
    const files = [];
    for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
        const full = path.join( dir, entry.name );
        if ( entry.isDirectory() ) {
            // worker/dist はビルド済みのコピー
            if ( full === path.join( SRC_DIR, "worker", "dist" ) ) continue;
            files.push( ...sourceFiles( full ) );
        }
        else if ( /\.(ts|js)$/.test( entry.name ) && !entry.name.endsWith( ".d.ts" ) ) {
            files.push( full );
        }
    }
    return files;
}

function collectClasses()
{
    const classes = new Map();  // 名前 → { base, file, code }
    for ( const file of sourceFiles( SRC_DIR ) ) {
        const code = stripComments( fs.readFileSync( file, "utf8" ) );
        for ( const m of code.matchAll( /\bclass\s+(\w+)\s+extends\s+([\w.]+)/g ) ) {
            classes.set( m[1], { base: m[2].split( "." ).pop(), file, code } );
        }
    }
    return classes;
}

function materialClasses( classes )
{
    const result = new Set();
    let grown = true;
    while ( grown ) {
        grown = false;
        for ( const [ name, { base } ] of classes ) {
            if ( result.has( name ) ) continue;
            if ( base === "Material" || result.has( base ) ) {
                result.add( name );
                grown = true;
            }
        }
    }
    return result;
}


test( "every material class in src is registered as built-in or listed with a reason", () => {
    const classes = collectClasses();
    const materials = materialClasses( classes );
    // 登録対象の抽出に失敗すると検証を素通りするため、検出数に下限を設ける。
    expect( materials.size ).toBeGreaterThanOrEqual( 34 );

    const missing = [];
    for ( const name of materials ) {
        if ( name in NOT_REGISTERED ) continue;
        const { file, code } = classes.get( name );
        if ( !new RegExp( `registerBuiltinMaterial\\(\\s*${name}\\s*\\)` ).test( code ) ) {
            missing.push( `${name} (${path.relative( SRC_DIR, file )})` );
        }
    }
    expect( missing ).toEqual( [] );
} );


test( "every class listed as not registered is still a material class", () => {
    const materials = materialClasses( collectClasses() );
    for ( const name of Object.keys( NOT_REGISTERED ) ) {
        expect( materials.has( name ) ).toBe( true );
    }
} );
