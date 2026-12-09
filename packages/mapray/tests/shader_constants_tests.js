// 描画の定数を src/ShaderConstants.ts だけに閉じ込める。
//
// 定数は黙って増える。登録を強制しないと、見た目を合わせるための係数が単位も根拠も無いまま積もる。
// シェーダは MAPRAY_<NAME> マクロ (ビルド時に注入) だけを使い、同じ値を 2 箇所に書かない。
import fs from "fs";
import path from "path";

import ts from "typescript";

import { REGISTERED_LITERALS } from "./helpers/shader_literals";
import { punctualShaderDefines } from "../dist/es/PunctualGrid";
import MaterialHook from "../dist/es/MaterialHook";
import PointCloudComputeConstants from "../dist/es/PointCloudComputeConstants";

const SRC_DIR = path.join( __dirname, "..", "src" );

// シェーダのソースと同じ版の定数で突き合わせるため、dist ではなくソースを読み込む。
const LC = ( () => {
    const source = fs.readFileSync( path.join( SRC_DIR, "ShaderConstants.ts" ), "utf8" );
    const js = ts.transpileModule( source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } } ).outputText;
    const module = { exports: {} };
    new Function( "module", "exports", js )( module, module.exports );
    return module.exports;
} )();
const { SHADER_CONSTANTS, SHADER_INT_CONSTANTS, shaderConstantsPreamble, wgslShaderConstants } = LC;

const readSrc = name => fs.readFileSync( path.join( SRC_DIR, name ), "utf8" );

const listShaderFiles = () => {
    const out = [];
    const walk = dir => {
        for ( const e of fs.readdirSync( dir, { withFileTypes: true } ) ) {
            const p = path.join( dir, e.name );
            if ( e.isDirectory() ) walk( p );
            else if ( /\.(frag|vert|glsl)$/.test( e.name ) ) out.push( path.relative( SRC_DIR, p ) );
        }
    };
    walk( path.join( SRC_DIR, "shader" ) );
    return out.sort();
};

// 行番号を保つため、コメントは改行以外を空白に置き換える。
const blankComments = src => src
    .replace( /\/\*[\s\S]*?\*\//g, m => m.replace( /[^\n]/g, " " ) )
    .replace( /\/\/[^\n]*/g, m => " ".repeat( m.length ) );

// 照明の値を持たない TS/JS。ここに無いファイルは、新しく足したものも含めて全部調べる。
const UNSCANNED_FILES = new Map( [
    [ "3dtiles/style/Tiles3DStyleExpression.ts", "CSS の色名の表 (3D Tiles Styling の仕様の値) と式の評価" ],
    [ "DeviceProfile.ts", "端末ごとの解像度とメモリの予算 (ピクセル・バイト)" ],
    [ "AtmosphereQuality.ts", "品質ごとの LUT の大きさと描き直しのしきい値 (m・度)" ],
    [ "gltf/Accessor.js", "glTF の成分の型番号 (GL の enum)" ],
    [ "util/protobuf.ts", "整数の範囲の検査" ],
] );

// src/ の下の全シェーダと全 TS/JS。dist (ビルドの出力) と wasm は除く。
const listScriptFiles = () => {
    const out = [];
    const walk = dir => {
        for ( const e of fs.readdirSync( dir, { withFileTypes: true } ) ) {
            const p = path.join( dir, e.name );
            if ( e.isDirectory() ) { if ( e.name !== "dist" && e.name !== "wasm" ) walk( p ); }
            else if ( /\.(ts|js)$/.test( e.name ) && !/\.d\.ts$/.test( e.name ) ) out.push( path.relative( SRC_DIR, p ) );
        }
    };
    walk( SRC_DIR );
    return out.sort();
};
const SCANNED_FILES = [
    ...listShaderFiles(),
    ...listScriptFiles().filter( file => !UNSCANNED_FILES.has( file ) ),
];

// PBR のシェーダは、行のキーワードに関係なくすべての行を検査する
const PBR_SHADER_FILES = new Set( [
    "shader/model.frag", "shader/model.vert", "shader/tiles3d_basic.frag", "shader/tiles3d_basic.vert", "shader/b3d_basic.frag",
    "shader/common/punctual.glsl", "shader/common/csm_shadow.glsl", "shader/common/ldr_output.glsl", "shader/common/tonemap_curve.glsl",
    "shader/environment_render.frag", "shader/environment_blur.frag",
    "shader/common/atmosphere_ground.glsl",
] );
// 対象外: util_cubemap.glsl / util_reflection.glsl / environment.vert (キューブ面の番号付けだけで照明の係数を持たない)

const LIGHTING_KEYWORDS = new RegExp(
    "ambient|exposure|illuminance|radiance|gain|shadow|dlit|albedo|intensity|lit\\b|mix\\(|fade|key|threshold|adapt"
    + "|fallback|roughness|sigmoid|light|tint|below",
    "i" );

// 浮動小数点リテラルと、100 以上の整数 (利得など)。識別子の一部 (vec3, u_x2) や添字の小さい整数は拾わない。
const NUMBER = /(?<![\w.])(?:\d+\.\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d{3,})(?![\w.])/g;

// どのライティング式にも現れる汎用の数。ここへ足すのは「ライティングの係数ではない」と言える数だけ。
const GENERIC_EXEMPT = new Map( [
    [ 0, "零" ],
    [ 1, "恒等・正規化の上端" ],
    [ 2, "二乗・半分・二倍" ],
    [ 0.5, "中点・半分" ],
    [ 2.2, "sRGB 近似ガンマ (標準)" ],
    [ 255, "8bit 正規化" ],
    [ 100, "百分率" ],
    [ 180, "度とラジアンの換算" ],
    [ 0.001, "m → km" ],
    [ 1000, "km → m" ],
    [ 3.14159265358979323846, "円周率" ],
    [ 6.28318530717958647692, "2π" ],
] );

// ε (割り算の保護) は仮数 1 のものだけ。係数を指数表記で書いたもの (5.4856e-13 など) は ε ではない
const isEpsilon = text => /^1(?:\.0*)?[eE]-\d+$/.test( text );
const isPiLike  = value => Math.abs( value - Math.PI ) < 1e-4 || Math.abs( value - 2 * Math.PI ) < 1e-4;

const matchRanges = ( text, pattern ) => {
    const flags = pattern.flags.includes( "g" ) ? pattern.flags : pattern.flags + "g";
    return Array.from( text.matchAll( new RegExp( pattern.source, flags ) ), m => [ m.index, m.index + m[0].length ] );
};


describe( "shader constants: registered literals and duplicates", () => {

    test( "every registered literal matches exactly once in its file", () => {
        const failures = [];
        for ( const entry of REGISTERED_LITERALS ) {
            const text = blankComments( readSrc( entry.file ) );
            const count = matchRanges( text, entry.pattern ).length;
            if ( count !== 1 ) failures.push( `"${entry.name}" (${entry.file}) matched ${count} times: ${entry.pattern}` );
        }
        expect( failures ).toEqual( [] );
    } );

    test( "every file left out of the scan exists and has a reason", () => {
        const files = new Set( listScriptFiles() );
        for ( const [ file, reason ] of UNSCANNED_FILES ) {
            expect( { file, exists: files.has( file ), reason: reason.trim() !== "" } ).toEqual( { file, exists: true, reason: true } );
        }
        // 照明の値を持つファイルは調べる側にある
        for ( const file of [ "Atmosphere.ts", "LightShadow.ts", "Viewer.ts", "StarVisualizer.ts", "WaterPainter.ts", "shader/LdrOutputGlsl.ts" ] ) {
            expect( SCANNED_FILES ).toContain( file );
        }
    } );

    test( "every registered literal has a unit, a reason and a calibration", () => {
        for ( const entry of REGISTERED_LITERALS ) {
            for ( const key of [ "unit", "why", "calibration" ] ) {
                expect( { name: entry.name, [key]: typeof entry[key] === "string" && entry[key].trim() !== "" } )
                    .toEqual( { name: entry.name, [key]: true } );
            }
        }
    } );

    test( "no lighting literal is left unregistered", () => {
        const untracked = [];
        for ( const file of SCANNED_FILES ) {
            const raw   = readSrc( file );
            const text  = blankComments( raw );
            const raw_lines = raw.split( "\n" );
            const lines = text.split( "\n" );
            const ranges = REGISTERED_LITERALS.filter( e => e.file === file ).flatMap( e => matchRanges( text, e.pattern ) );

            let offset = 0;
            lines.forEach( ( line, i ) => {
                const line_start = offset;
                offset += line.length + 1;
                if ( !LIGHTING_KEYWORDS.test( line ) && !PBR_SHADER_FILES.has( file ) ) return;

                // ShaderConstants.ts 自身の export const は JSDoc 付きであることで登録済みとする。
                if ( file === "ShaderConstants.ts" && /^export const [A-Z0-9_]+(: [^=]+)? = /.test( line ) ) {
                    const above = raw_lines[i - 1] ?? "";
                    if ( /\*\/\s*$/.test( above ) ) return;
                }

                for ( const m of line.matchAll( NUMBER ) ) {
                    // 符号つきで判定する。-1 / 0 は向きの反転と零で汎用のまま、-2.0 や -0.5 は「二倍・半分」ではない
                    const negative = /-\s*$/.test( line.slice( 0, m.index ) ) && !/[\w)\]]\s*-\s*$/.test( line.slice( 0, m.index ) );
                    const value = Number( m[0] );
                    const exempt = GENERIC_EXEMPT.has( value ) && ( !negative || value <= 1 );
                    if ( exempt || isEpsilon( m[0] ) || isPiLike( value ) ) continue;
                    const pos = line_start + m.index;
                    if ( ranges.some( ( [ a, b ] ) => pos >= a && pos < b ) ) continue;
                    untracked.push( `${file}:${i + 1}: ${m[0]}  ${line.trim()}` );
                }
            } );
        }
        expect( untracked.length === 0
            ? []
            : [ "register it in tests/helpers/shader_literals.js with unit, why and calibration", ...untracked ] ).toEqual( [] );
    } );

} );


describe( "WGSL shader constants", () => {

    const names = [ ...Object.keys( SHADER_CONSTANTS ), ...Object.keys( SHADER_INT_CONSTANTS ) ].map( k => `MAPRAY_${k}` );

    const listWgslFiles = () => {
        const out = [];
        const walk = dir => {
            for ( const e of fs.readdirSync( dir, { withFileTypes: true } ) ) {
                const p = path.join( dir, e.name );
                if ( e.isDirectory() ) walk( p );
                else if ( /\.wgsl$/.test( e.name ) ) out.push( path.relative( SRC_DIR, p ) );
            }
        };
        walk( path.join( SRC_DIR, "shader", "wgsl" ) );
        return out.sort();
    };

    test( "every line is a const with an f32, vector, matrix or integer literal, one per constant", () => {
        const lines = wgslShaderConstants().trim().split( "\n" );
        expect( lines.map( line => line.match( /^const (MAPRAY_[A-Z0-9_]+)/ )?.[1] ) ).toEqual( names );
        const float = "-?\\d+\\.\\d+(e-?\\d+)?";
        const pattern = new RegExp( `^const MAPRAY_[A-Z0-9_]+ (: f32 = ${float}|= -?\\d+|= (vec[234]<f32>|mat3x3<f32>)\\( (${float}(, )?)+ \\));$` );
        for ( const line of lines ) expect( line ).toMatch( pattern );
    } );

    test( "integer constants have no type so that both i32 and u32 can compare with them", () => {
        for ( const key of Object.keys( SHADER_INT_CONSTANTS ) ) {
            expect( wgslShaderConstants() ).toContain( `const MAPRAY_${key} = ${Math.trunc( SHADER_INT_CONSTANTS[key] )};` );
        }
    } );

    test( "no WGSL file declares a name that the pipelines append", () => {
        const generated = new Set( names );
        const found = [];
        for ( const file of listWgslFiles() ) {
            for ( const m of blankComments( readSrc( file ) ).matchAll( /\bconst\s+(MAPRAY_[A-Z0-9_]+)/g ) ) {
                if ( generated.has( m[1] ) ) found.push( `${file}: ${m[1]}` );
            }
        }
        expect( found ).toEqual( [] );
    } );

    test( "every MAPRAY_ name a WGSL file uses is appended by the pipelines or declared in WGSL", () => {
        // 前処理の行 (`#ifdef MAPRAY_USE_SKY_VIEW` など) は値ではないので数えない。定義の無い名前は WebGPU でシェーダの組み立てが落ちる
        const sources = listWgslFiles().map( file => [ file, blankComments( readSrc( file ) ) ] );
        // 同じファイルの #define で定義したマクロと、パイプラインが前処理へ渡すライトグリッドの定数・フックのブロックのマクロも、前処理が展開するので定義として数える。
        // 点群のラスタの定数は、ディスクリプタが WGSL の前に宣言を置く
        const hook = new MaterialHook( { vertex_wgsl: "", fragment_wgsl: "fn materialFinal( f : ptr<function, FinalInputs> ) {}" } );
        const hook_block = hook.vertexShaderBlock( "wgsl" ) + hook.fragmentShaderBlock( "wgsl" );
        const point_cloud_raster = [ ...PointCloudComputeConstants.wgsl().matchAll( /\bconst\s+(MAPRAY_[A-Za-z0-9_]+)/g ) ].map( m => m[1] );
        const declared = new Set( [ ...names, ...Object.keys( punctualShaderDefines() ), ...point_cloud_raster, ...[ hook_block ].flatMap( src =>
            [ ...src.matchAll( /^\s*#define\s+(MAPRAY_[A-Za-z0-9_]+)/gm ) ].map( m => m[1] ) ), ...sources.flatMap( ( [ , src ] ) =>
            [ ...src.matchAll( /\b(?:const|fn|override)\s+(MAPRAY_[A-Za-z0-9_]+)/g ),
              ...src.matchAll( /^\s*#define\s+(MAPRAY_[A-Za-z0-9_]+)/gm ) ].map( m => m[1] ) ) ] );
        const missing = [];
        for ( const [ file, src ] of sources ) {
            const code = src.split( "\n" ).filter( line => !/^\s*#/.test( line ) ).join( "\n" );
            for ( const m of new Set( [ ...code.matchAll( /\bMAPRAY_[A-Za-z0-9_]+/g ) ].map( m => m[0] ) ) ) {
                if ( !declared.has( m ) ) missing.push( `${file}: ${m}` );
            }
        }
        expect( missing ).toEqual( [] );
    } );

} );


describe( "shader constants preamble", () => {

    const preamble_names = new Set( [ ...Object.keys( SHADER_CONSTANTS ), ...Object.keys( SHADER_INT_CONSTANTS ) ].map( k => `MAPRAY_${k}` ) );

    test( "every preamble line is a #define with a GLSL float or vector literal", () => {
        const lines = shaderConstantsPreamble().trimEnd().split( "\n" );
        expect( lines.length ).toBe( preamble_names.size );
        for ( const line of lines ) {
            expect( line ).toMatch( /^#define MAPRAY_[A-Z0-9_]+ (-?\d+\.\d+(e-?\d+)?|-?\d+|(vec[234]|mat3)\( -?\d+\.\d+(e-?\d+)?(, -?\d+\.\d+(e-?\d+)?)* \))$/ );
        }
    } );

    test( "every MAPRAY_ macro used by a shader is defined exactly once: in the preamble, in GLSL, or as a feature flag", () => {
        const defined_in_glsl = new Map();   // name -> files
        const used = new Map();              // name -> files
        const flags = new Set();
        for ( const file of listShaderFiles() ) {
            const text = blankComments( readSrc( file ) );
            for ( const m of text.matchAll( /(?:#define\s+|const\s+\w+\s+)(MAPRAY_[A-Z0-9_]+)/g ) ) {
                defined_in_glsl.set( m[1], [ ...( defined_in_glsl.get( m[1] ) ?? [] ), file ] );
            }
            for ( const m of text.matchAll( /#\s*(?:ifdef|ifndef|if\s+defined|elif\s+defined)\s*\(?\s*(MAPRAY_[A-Z0-9_]+)/g ) ) flags.add( m[1] );
            // 条件コンパイル行以外での使用 = 値としての使用
            const value_lines = text.split( "\n" ).filter( l => !/^\s*#\s*(ifdef|ifndef|if|elif)\b/.test( l ) ).join( "\n" );
            for ( const m of value_lines.matchAll( /\b(MAPRAY_[A-Z0-9_]+)\b/g ) ) {
                used.set( m[1], [ ...( used.get( m[1] ) ?? [] ), file ] );
            }
        }
        // material 側が variant ごとに前文で立てる旗や値 (TS/JS が文字列で組み立てる #define)
        const ts_defined = new Set();
        const walkTs = dir => {
            for ( const e of fs.readdirSync( dir, { withFileTypes: true } ) ) {
                const p = path.join( dir, e.name );
                if ( e.isDirectory() ) { if ( e.name !== "shader" && e.name !== "wasm" ) walkTs( p ); }
                else if ( /\.(ts|js)$/.test( e.name ) ) {
                    // 前文を組み立てるコード (文字列) の中の #define。コメントは除く。
                    for ( const m of blankComments( fs.readFileSync( p, "utf8" ) ).matchAll( /#define\s+(MAPRAY_[A-Z0-9_]+)/g ) ) ts_defined.add( m[1] );
                }
            }
        };
        walkTs( SRC_DIR );
        // ライトグリッドの定数は名前と値の表からプリアンブルを組むので、文字列の #define に名前が現れない
        for ( const name of Object.keys( punctualShaderDefines() ) ) ts_defined.add( name );
        // 値として使われる名前は、旗 (#ifdef だけに現れる) としては免除しない
        const value_used = new Set( used.keys() );
        for ( const name of [ ...flags ] ) if ( value_used.has( name ) && !ts_defined.has( name ) ) flags.delete( name );
        for ( const name of ts_defined ) flags.add( name );

        const failures = [];
        for ( const name of preamble_names ) {
            if ( defined_in_glsl.has( name ) ) failures.push( `${name} is in the preamble and also defined in ${defined_in_glsl.get( name ).join( ", " )}` );
            if ( !used.has( name ) ) failures.push( `${name} is in the preamble but no shader uses it` );
        }
        for ( const [ name, files ] of used ) {
            if ( preamble_names.has( name ) || flags.has( name ) ) continue;
            const defs = defined_in_glsl.get( name );
            if ( !defs ) failures.push( `${name} used in ${[ ...new Set( files ) ].join( ", " )} is defined nowhere` );
            else if ( new Set( defs ).size > 1 ) failures.push( `${name} is defined in more than one GLSL file: ${[ ...new Set( defs ) ].join( ", " )}` );
        }
        expect( failures ).toEqual( [] );
    } );

    test( "no constant is defined in more than one shader file (move it to ShaderConstants.ts)", () => {
        // 同じ名前 (MAPRAY_ を除く) か、同じベクトル・行列の値を 2 つのファイルに書くと片方だけ直す事故になる。
        // スカラーの値の一致は偶然 (タップ数 4 とカスケード数 4) が多いので名前で見る。
        const byName = new Map(), byVector = new Map();
        for ( const file of listShaderFiles() ) {
            const text = blankComments( readSrc( file ) );
            const defs = [
                ...[ ...text.matchAll( /const\s+(?:float|int|vec[234]|mat[234])\s+(\w+)\s*=\s*([^;]+);/g ) ].map( m => [ m[1], m[2] ] ),
                ...[ ...text.matchAll( /#define\s+(\w+)[ \t]+([^\n]+)/g ) ].map( m => [ m[1], m[2] ] ),
            ];
            for ( const [ name, raw ] of defs ) {
                const value = raw.replace( /\s+/g, " " ).trim();
                if ( !/^[-+\d.eE ,()]+$|^(vec[234]|mat[234])\(/.test( value ) || !/\d/.test( value ) ) continue;
                const key = name.replace( /^MAPRAY_/, "" ).toUpperCase();
                byName.set( key, [ ...( byName.get( key ) ?? [] ), file ] );
                if ( /^(vec[234]|mat[234])\(/.test( value ) && !/^vec[234]\( ?(0\.0|1\.0) ?\)$/.test( value ) ) {
                    byVector.set( value, [ ...( byVector.get( value ) ?? [] ), `${file}:${name}` ] );
                }
            }
        }
        const many = ( sites, f ) => new Set( sites.map( f ) ).size > 1;
        const duplicated = [
            ...[ ...byName ].filter( ( [ , files ] ) => many( files, x => x ) ).map( ( [ n, files ] ) => `${n}: ${[ ...new Set( files ) ].join( ", " )}` ),
            ...[ ...byVector ].filter( ( [ , sites ] ) => many( sites, s => s.split( ":" )[0] ) ).map( ( [ v, sites ] ) => `${v}: ${sites.join( ", " )}` ),
        ];
        expect( duplicated ).toEqual( [] );
    } );

    test( "well-known shared values appear as numbers only in ShaderConstants.ts", () => {
        // TS とシェーダの間の重複はファイルを跨ぐので、値そのものを探す。見つかったら定数を import / MAPRAY_ マクロにする。
        const KNOWN = [
            [ /\b65504(\.0*)?\b/, "FP16_MAX" ],
            [ /\b32768\.0\b/, "HDR_FP16_SAFE_MAX" ],
            [ /\b6378137\b|\b6378\.137\b|\b6\.378137\b/, "EARTH_RADIUS_M" ],
            [ /\b3\.14159\d*/, "PI" ],
            [ /\b6\.28318\d*/, "TWO_PI" ],
            [ /\b0\.31830\d*/, "1 / PI" ],
            [ /\b0\.15915\d*/, "1 / TWO_PI" ],
            [ /\b0\.78539\d*/, "PI / 4" ],
            [ /\b149597\d*/, "ASTRONOMICAL_UNIT_M" ],
            [ /\b30856775\d*/, "PARSEC_M" ],
            [ /\b0\.2126\b/, "LUMA_WEIGHTS" ],
        ];
        const sources = [];
        const walk = dir => {
            for ( const e of fs.readdirSync( dir, { withFileTypes: true } ) ) {
                const p = path.join( dir, e.name );
                if ( e.isDirectory() ) { if ( ![ "wasm", "dist" ].includes( e.name ) ) walk( p ); }
                else if ( /\.(ts|js|frag|vert|glsl)$/.test( e.name ) && !/\.d\.ts$/.test( e.name ) ) sources.push( path.relative( SRC_DIR, p ) );
            }
        };
        walk( SRC_DIR );
        const found = [];
        for ( const file of sources ) {
            if ( file === "ShaderConstants.ts" ) continue;
            blankComments( readSrc( file ) ).split( "\n" ).forEach( ( line, i ) => {
                for ( const [ re, name ] of KNOWN ) if ( re.test( line ) ) found.push( `${file}:${i + 1}: ${name}  ${line.trim()}` );
            } );
        }
        expect( found ).toEqual( [] );
    } );

    test( "the quality presets never ask for more LUT steps than the shader loop bound", () => {
        const quality = readSrc( "AtmosphereQuality.ts" );
        const counts = [ ...quality.matchAll( /(?:skyview|aerial)_step_count: (\w+),/g ) ].map( m => m[1] );
        expect( counts.length ).toBeGreaterThan( 0 );
        for ( const c of counts ) {
            const value = c === "LUT_MAX_STEP_COUNT" ? LC.LUT_MAX_STEP_COUNT : Number( c );
            expect( value ).toBeLessThanOrEqual( LC.LUT_MAX_STEP_COUNT );
        }
    } );

    test( "derived constants keep their relations", () => {
        expect( LC.OFF_LIGHT_SHARE + LC.OFF_AMBIENT_SHARE ).toBe( 1.0 );
        expect( LC.AE_MIN_MULT * LC.AE_MAX_MULT ).toBe( 1.0 );
        expect( LC.MOON_NIGHT_ADAPTATION_GAIN ).toBe( LC.DAY_ADAPTATION_LUMINANCE_CD / LC.NIGHT_SKY_LUMINANCE_AT_FULL_GAIN_CD );
        expect( LC.TERMINATOR_FADE_END_COS - LC.TERMINATOR_FADE_BEGIN_COS ).toBeCloseTo( 2 * LC.TERMINATOR_FADE_HALF_WIDTH_COS, 12 );
        // PBR Neutral の暗部: 境目 TOE で x − c·x² が OFFSET に一致し、傾きが 0 になる
        expect( LC.PBR_NEUTRAL_TOE - LC.PBR_NEUTRAL_TOE_CURVE * LC.PBR_NEUTRAL_TOE ** 2 ).toBeCloseTo( LC.PBR_NEUTRAL_OFFSET, 12 );
        expect( 1 - 2 * LC.PBR_NEUTRAL_TOE_CURVE * LC.PBR_NEUTRAL_TOE ).toBeCloseTo( 0, 12 );
        // 誘電体の F0 は ior 1.5 から 0.04 ちょうど、分散の半幅は 1/40
        expect( LC.DIELECTRIC_F0 ).toBeCloseTo( 0.04, 12 );
        expect( LC.DISPERSION_HALF_SPREAD * 40 ).toBe( 1 );
        // 粗さ → 段番号の折れ点は粗さが単調減少、段番号が単調増加
        for ( let i = 1; i < LC.PMREM_ROUGHNESS_MIP_KNOTS.length; ++i ) {
            expect( LC.PMREM_ROUGHNESS_MIP_KNOTS[i][0] ).toBeLessThan( LC.PMREM_ROUGHNESS_MIP_KNOTS[i - 1][0] );
            expect( LC.PMREM_ROUGHNESS_MIP_KNOTS[i][1] ).toBeGreaterThan( LC.PMREM_ROUGHNESS_MIP_KNOTS[i - 1][1] );
        }
        // ACES の逆行列は順行列の逆
        const mul = ( a, b ) => [ 0, 1, 2 ].flatMap( c => [ 0, 1, 2 ].map( r => [ 0, 1, 2 ].reduce( ( s, k ) => s + a[k * 3 + r] * b[c * 3 + k], 0 ) ) );
        for ( const [ m, mi ] of [ [ LC.ACES_INPUT_MAT, LC.ACES_INPUT_MAT_INV ], [ LC.ACES_OUTPUT_MAT, LC.ACES_OUTPUT_MAT_INV ] ] ) {
            mul( m, mi ).forEach( ( v, i ) => expect( v ).toBeCloseTo( i % 4 === 0 ? 1 : 0, 10 ) );
        }
    } );

} );
