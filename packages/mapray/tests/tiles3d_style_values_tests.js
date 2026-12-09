// スタイルの式の値を利用者へ渡す形と、第三者のデータから来る式の大きさの上限
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import Tiles3DStyleExpression, { isStyleVector } from "../dist/es/3dtiles/style/Tiles3DStyleExpression";
import BatchTable from "../dist/es/3dtiles/BatchTable";

// 実装 (Tiles3DStyleExpression.ts) の上限値と一致していること。
const MAX_EXPRESSION_LENGTH = 65536;
const MAX_EXPRESSION_NESTING = 128;
const MAX_EXPRESSION_DEPTH = 1024;
const MAX_REGEXP_PATTERN_LENGTH = 1024;
const MAX_REGEXP_INPUT_LENGTH = 4096;
const MAX_REGEXP_BRANCHES = 1024;
// 2 択の分岐をこの数だけ並べると MAX_REGEXP_BRANCHES 通り
const BRANCHES_LOG2 = Math.log2( MAX_REGEXP_BRANCHES );
// 照合の手間の見積もり (分岐の組み合わせ × 長さの e 乗) の上限 MAX_REGEXP_MATCH_COST = 4096² から決まる長さ。
// 先頭に固定されず量指定子が 2 個 (e = 3) なら 4096² の 3 乗根
const MAX_REGEXP_UNANCHORED_INPUT_LENGTH = 256;


let original_warn;

beforeEach( () => {
    // meta を持つスタイルは「描画に使わない」と警告するので黙らせる
    original_warn = console.warn;
    console.warn = jest.fn();
} );

afterEach( () => {
    console.warn = original_warn;
} );


// --- 利用者へ渡す値 ----------------------------------------------------

describe( "Tiles3DStyle.evaluate results", () => {

    test( "the color is a plain array without the vector mark", () => {
        const { color } = Tiles3DStyle.fromJson( { color: "color('#ff0000')" } ).evaluate( {} );

        expect( color ).toEqual( [ 1, 0, 0, 1 ] );
        expect( isStyleVector( color ) ).toBe( false );
    } );


    test( "a vector in meta is a plain array without the vector mark", () => {
        const { meta } = Tiles3DStyle.fromJson( { meta: { v: "vec3( 1.5, 2.5, 3.5 )" } } ).evaluate( {} );

        expect( meta.v ).toEqual( [ 1.5, 2.5, 3.5 ] );
        expect( isStyleVector( meta.v ) ).toBe( false );
    } );


    test( "vectors inside an array in meta are plain arrays too", () => {
        const { meta } = Tiles3DStyle.fromJson( { meta: { a: "[ vec2( 1.5, 2.5 ), 3 ]" } } ).evaluate( {} );

        expect( meta.a ).toEqual( [ [ 1.5, 2.5 ], 3 ] );
        expect( isStyleVector( meta.a[0] ) ).toBe( false );
    } );


    // 返した RegExp の lastIndex を利用者が動かしても、次の評価の照合に混ざらない
    test( "a RegExp in meta is a copy that does not share state with later evaluations", () => {
        const style = Tiles3DStyle.fromJson( { meta: { re: "regExp( 'b' )", hit: "regExp( 'b' ).test( 'abc' )" } } );

        const first = style.evaluate( {} ).meta.re;
        first.lastIndex = 2;
        const second = style.evaluate( {} );

        expect( first ).not.toBe( second.meta.re );
        expect( second.meta.hit ).toBe( true );
    } );

} );


// --- getFeatureProperties の値 -----------------------------------------

/** binary body の VEC3 列 1 本 (feature 1 つ) を持つ Batch Table */
function createBatchTableWithVec3( components )
{
    const binary = new Float64Array( components ).buffer;
    return new BatchTable( { position: { byteOffset: 0, componentType: "DOUBLE", type: "VEC3" } }, binary, 1 );
}


describe( "Feature properties from a Batch Table", () => {

    test( "a VEC3 column comes back as an array of numbers", () => {
        const props = createBatchTableWithVec3( [ 1.5, 2.5, 3.5 ] ).getFeatureProperties( 0 );

        expect( Array.from( props.position ) ).toEqual( [ 1.5, 2.5, 3.5 ] );
    } );


    // getFeatureProperties の戻り値で評価すると、描画と同じく VEC の値はベクトルになる
    test( "passing the properties back to Tiles3DStyle.evaluate treats a VEC3 column as a vector", () => {
        const props = createBatchTableWithVec3( [ 1.5, 2.5, 3.5 ] ).getFeatureProperties( 0 );
        const { meta } = Tiles3DStyle.fromJson( { meta: { doubled: "${position} * 2" } } ).evaluate( props );

        // 1.5 * 2 = 3、2.5 * 2 = 5、3.5 * 2 = 7
        expect( meta.doubled ).toEqual( [ 3, 5, 7 ] );
    } );


    // 利用者が作った配列は、仕様の Types のとおり Array (ベクトルではない) なので掛け算できない
    test( "an array the application builds is an Array, not a vector, in an expression", () => {
        const style = Tiles3DStyle.fromJson( { meta: { doubled: "${position} * 2" } } );

        expect( () => style.evaluate( { position: [ 1.5, 2.5, 3.5 ] } ) ).toThrow();
    } );

} );


// --- 式の大きさの上限 --------------------------------------------------

describe( "Expression size limits", () => {

    test( "an expression longer than MAX_EXPRESSION_LENGTH is rejected", () => {
        const source = "1" + " ".repeat( MAX_EXPRESSION_LENGTH );

        expect( () => Tiles3DStyleExpression.parse( source ) ).toThrow( /longer than/ );
    } );


    test( "parentheses nested deeper than MAX_EXPRESSION_NESTING are rejected", () => {
        const depth = MAX_EXPRESSION_NESTING + 1;
        const source = "(".repeat( depth ) + "1" + ")".repeat( depth );

        expect( () => Tiles3DStyleExpression.parse( source ) ).toThrow( /nests deeper/ );
    } );


    test( "a chain of unary operators longer than MAX_EXPRESSION_NESTING is rejected", () => {
        const source = "!".repeat( MAX_EXPRESSION_NESTING + 1 ) + "true";

        expect( () => Tiles3DStyleExpression.parse( source ) ).toThrow( /nests deeper/ );
    } );


    test( "parentheses nested up to MAX_EXPRESSION_NESTING - 1 levels are accepted", () => {
        // parse の入口の 1 段を数えるので、括弧は上限より 1 つ少ない数まで
        const depth = MAX_EXPRESSION_NESTING - 1;
        const source = "(".repeat( depth ) + "2" + ")".repeat( depth );

        expect( Tiles3DStyleExpression.parse( source ).evaluate( {} ) ).toBe( 2 );
    } );


    // 二項演算子の連なりは入れ子にならないが、木が項の数だけ深くなり、評価の再帰も深くなる
    test( "a chain of binary operators deeper than MAX_EXPRESSION_DEPTH is rejected", () => {
        const source = Array( MAX_EXPRESSION_DEPTH + 1 ).fill( "1" ).join( " + " );

        expect( () => Tiles3DStyleExpression.parse( source ) ).toThrow( /deeper than/ );
    } );


    test( "a chain of 500 equality tests joined by || is accepted", () => {
        // 建物の ID を並べて選ぶような式 (${id} === 'a' || ${id} === 'b' || …)
        const source = Array.from( { length: 500 }, ( _, i ) => `\${id} === 'b${i}'` ).join( " || " );

        expect( Tiles3DStyleExpression.parse( source ).evaluate( { id: "b499" } ) ).toBe( true );
    } );

} );


// --- 正規表現 ----------------------------------------------------------

describe( "regExp() patterns", () => {

    test.each( [
        [ "a repeated group with a quantifier inside",    "(a+)+$" ],
        [ "a repeated group with an alternation inside",  "(a|aa)*$" ],
        [ "a repeated group with a nested optional",      "((a?)b)+" ],
        [ "a group repeated by a counted quantifier",     "(a+){2,}" ],
        [ "three repeating quantifiers",                  "a*a*a*b$" ],
        [ "many repeating quantifiers on the same character", "^" + "a*".repeat( 20 ) + "b$" ],
        [ "a counted quantifier with leading zeros",      "^(a+){" + "0".repeat( 32 ) + "2,}$" ],
        [ "a numbered back-reference",                    "(a)\\1" ],
        [ "a named back-reference",                       "(?<x>a)\\k<x>" ],
        [ "a repeated group after an empty class",       "[](a+)+$" ],
        [ "a repeated group after a negated empty class", "[^](a+)+$" ],
        [ "a repeated alternation after a negated empty class", "[^](a|aa)+$" ],
        [ "a sequence of ambiguous alternations",         "^" + "(?:a|aa)".repeat( BRANCHES_LOG2 + 1 ) + "b$" ],
        [ "a sequence of optional groups",                "^" + "(?:aa)?".repeat( BRANCHES_LOG2 + 1 ) + "a$" ],
        [ "a sequence of optional characters",            "^" + "a?".repeat( BRANCHES_LOG2 + 1 ) + "a".repeat( BRANCHES_LOG2 + 1 ) + "$" ],
        [ "a sequence of counted optional characters",    "^" + "a{0,1}".repeat( BRANCHES_LOG2 + 1 ) + "a".repeat( BRANCHES_LOG2 + 1 ) + "$" ],
        [ "an alternation repeated a fixed number of times", "^(?:a|aa){2}b$" ],
        [ "a quantified group repeated a fixed number of times", "^(a+){2}b$" ],
    ] )( "rejects %s", ( _label, pattern ) => {
        const expr = Tiles3DStyleExpression.parse( `regExp( '${pattern.replace( /\\/g, "\\\\" )}' ).test( 'aaaa' )` );

        expect( () => expr.evaluate( {} ) ).toThrow( /regExp pattern/ );
    } );


    test.each( [
        [ "an alternation that is not repeated", "^(東京都|大阪府)", "東京都台東区" ],
        [ "a quantifier on a single character",  "\\d+丁目",          "蔵前1丁目" ],
        [ "a repeated group without a quantifier or an alternation inside", "^(ab)+$", "abab" ],
        [ "a character class with a quantifier", "^[a-z]+$",           "abc" ],
        [ "a negated empty class",               "^[^]$",             "a" ],
        [ "two repeating quantifiers",           "^\\d+\\.\\d+$",   "12.5" ],
        [ "a group repeated at most once",       "^(a+)?$",            "aaa" ],
        [ "a long list of alternatives",         "^(" + Array.from( { length: 23 }, ( _, i ) => "区" + i ).join( "|" ) + ")$", "区22" ],
        [ "alternations around a quantifier",    "^(東京|大阪).*(駅|ビル)$", "東京中央ビル" ],
        [ "MAX_REGEXP_BRANCHES combinations",    "^" + "(?:a|aa)".repeat( BRANCHES_LOG2 ) + "$", "a".repeat( BRANCHES_LOG2 ) ],
        // 回数の決まった `{n}` は分岐しないので、量指定子に数えない
        [ "fixed counts in a date",              "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "2026-10-26" ],
        [ "fixed counts in a phone number",      "^\\d{3}-\\d{4}-\\d{4}$",    "090-1234-5678" ],
        [ "a repeated group with a fixed count inside", "^(\\d{3}-)+\\d{4}$", "090-123-4567" ],
    ] )( "accepts %s", ( _label, pattern, input ) => {
        const expr = Tiles3DStyleExpression.parse( `regExp( '${pattern.replace( /\\/g, "\\\\" )}' ).test( '${input}' )` );

        expect( expr.evaluate( {} ) ).toBe( true );
    } );


    // u フラグの `\u{...}` の `{...}` は量指定子ではない
    test( "accepts code point escapes with the u flag", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( '^\\\\u{3042}\\\\u{3044}\\\\u{3046}$', 'u' ).test( 'あいう' )" );

        expect( expr.evaluate( {} ) ).toBe( true );
    } );


    // pattern はタイルの属性からも来る
    test( "rejects a dangerous pattern that comes from a property", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( ${pattern} ).test( 'aaaa' )" );

        expect( () => expr.evaluate( { pattern: "(a+)+$" } ) ).toThrow( /regExp pattern/ );
    } );


    test( "rejects a pattern longer than MAX_REGEXP_PATTERN_LENGTH", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( ${pattern} ).test( 'a' )" );

        expect( () => expr.evaluate( { pattern: "a".repeat( MAX_REGEXP_PATTERN_LENGTH + 1 ) } ) ).toThrow( /longer than/ );
    } );


    test.each( [
        [ "test()", "regExp( 'a' ).test( ${s} )" ],
        [ "exec()", "regExp( '(a)' ).exec( ${s} )" ],
        [ "=~",     "${s} =~ regExp( 'a' )" ],
        [ "!~",     "${s} !~ regExp( 'a' )" ],
    ] )( "%s rejects a string longer than MAX_REGEXP_INPUT_LENGTH", ( _label, source ) => {
        const expr = Tiles3DStyleExpression.parse( source );

        expect( () => expr.evaluate( { s: "a".repeat( MAX_REGEXP_INPUT_LENGTH + 1 ) } ) ).toThrow( /longer than/ );
    } );


    test( "test() accepts a string of exactly MAX_REGEXP_INPUT_LENGTH characters", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( 'a$' ).test( ${s} )" );

        expect( expr.evaluate( { s: "a".repeat( MAX_REGEXP_INPUT_LENGTH ) } ) ).toBe( true );
    } );


    // 先頭に固定されないと開始位置ごとに照合をやり直すので、量指定子 2 個で入力の長さの 3 乗の時間が掛かる
    test.each( [
        [ "a pattern without a leading ^",           "regExp( '.*x.*y' )" ],
        [ "a pattern with the m flag",               "regExp( '^.*x.*y', 'm' )" ],
        [ "a pattern with a top-level alternation",  "regExp( '^.*x.*y|z' )" ],
    ] )( "rejects a long string for %s with two repeating quantifiers", ( _label, re ) => {
        const expr = Tiles3DStyleExpression.parse( `${re}.test( \${s} )` );

        // 最上位の `|` は分岐でもあるので、上限は 256 文字以下になる
        expect( () => expr.evaluate( { s: "x".repeat( MAX_REGEXP_UNANCHORED_INPUT_LENGTH + 1 ) } ) ).toThrow( /longer than/ );
    } );


    test( "an unanchored pattern with two repeating quantifiers accepts a string of exactly MAX_REGEXP_UNANCHORED_INPUT_LENGTH characters", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( '.*x.*y' ).test( ${s} )" );

        expect( expr.evaluate( { s: "x".repeat( MAX_REGEXP_UNANCHORED_INPUT_LENGTH ) } ) ).toBe( false );
    } );


    test( "an anchored pattern with two repeating quantifiers accepts a string of MAX_REGEXP_INPUT_LENGTH characters", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( '^.*x.*y' ).test( ${s} )" );

        expect( expr.evaluate( { s: "x".repeat( MAX_REGEXP_INPUT_LENGTH ) } ) ).toBe( false );
    } );


    test( "an unanchored pattern with one repeating quantifier accepts a string of MAX_REGEXP_INPUT_LENGTH characters", () => {
        const expr = Tiles3DStyleExpression.parse( "regExp( '.*y' ).test( ${s} )" );

        expect( expr.evaluate( { s: "x".repeat( MAX_REGEXP_INPUT_LENGTH ) } ) ).toBe( false );
    } );


    // 分岐の組み合わせが 4 なら、先頭に固定され量指定子が 2 個 (e = 2) の上限は √(4096² / 4) = 2048 文字
    test( "a pattern with alternations limits the string to the length that keeps the match cost bounded", () => {
        const limit = Math.sqrt( MAX_REGEXP_INPUT_LENGTH * MAX_REGEXP_INPUT_LENGTH / 4 );
        const expr = Tiles3DStyleExpression.parse( "regExp( '^(?:a|aa)(?:a|aa).*x.*y' ).test( ${s} )" );

        expect( expr.evaluate( { s: "a".repeat( limit ) } ) ).toBe( false );
        expect( () => expr.evaluate( { s: "a".repeat( limit + 1 ) } ) ).toThrow( /longer than 2048/ );
    } );


    // 評価結果の RegExp を別の式に渡し直しても、短い上限を迂回できない
    test( "a RegExp returned in meta keeps the input length limit of its pattern", () => {
        const { meta } = Tiles3DStyle.fromJson( { meta: { re: "regExp( '.*x.*y' )" } } ).evaluate( {} );
        const expr = Tiles3DStyleExpression.parse( "${re}.test( ${s} )" );

        expect( () => expr.evaluate( { re: meta.re, s: "x".repeat( MAX_REGEXP_UNANCHORED_INPUT_LENGTH + 1 ) } ) ).toThrow( /longer than 256/ );
    } );

} );
