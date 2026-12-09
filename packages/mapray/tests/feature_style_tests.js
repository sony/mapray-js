import Tiles3DStyleExpression, { styleVector, isStyleVector } from "../dist/es/3dtiles/style/Tiles3DStyleExpression";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";

// ---- Tiles3DStyleExpression: リテラル / 演算子 ----

test( "Tiles3DStyleExpression evaluates literals and arithmetic", () => {
    expect( Tiles3DStyleExpression.parse( "1 + 2 * 3" ).evaluate( {} ) ).toBe( 7 );
    expect( Tiles3DStyleExpression.parse( "(1 + 2) * 3" ).evaluate( {} ) ).toBe( 9 );
    expect( Tiles3DStyleExpression.parse( "10 % 3" ).evaluate( {} ) ).toBe( 1 );
    expect( Tiles3DStyleExpression.parse( "-5 + 2" ).evaluate( {} ) ).toBe( -3 );
    expect( Tiles3DStyleExpression.parse( "true && false" ).evaluate( {} ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "true || false" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "!false" ).evaluate( {} ) ).toBe( true );
} );


test( "Tiles3DStyleExpression evaluates comparisons with strict equality", () => {
    expect( Tiles3DStyleExpression.parse( "3 > 2" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "2 >= 2" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "'a' === 'a'" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "'a' !== 'b'" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "1 === '1'" ).evaluate( {} ) ).toBe( false );
} );


// Styling「Operators」: 二項演算子は `===` `!==` だけで、`==` `!=` は一覧に無い
test( "Tiles3DStyleExpression rejects == and != at parse time and points to === and !==", () => {
    for ( const [ src, hint ] of [
        [ "1 == '1'", /use '==='/ ],
        [ "1 != 2", /use '!=='/ ],
        [ "${a} == undefined", /use '==='/ ],
        [ "[\"id1\",\"id2\"] == ${gml_id}", /use '==='/ ],
        [ "true ? ${a} != 1 : false", /use '!=='/ ],
        [ "(${a} == 1) || false", /use '==='/ ],
    ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow( hint );
    }
    // スタイル全体でも fromJson の時点で失敗する (conditions の条件の中も)
    expect( () => Tiles3DStyle.fromJson( { color: { conditions: [ [ "${a} == 1", "color('red')" ] ] } } ) ).toThrow( /use '==='/ );
    // `===` / `!==` は読める (トークン分割の確認)
    expect( Tiles3DStyleExpression.parse( "1 !== 2 && 1 === 1" ).evaluate( {} ) ).toBe( true );
} );


// Styling「Operator rules」: 単項 + - は数値とベクトルだけ、! は真偽値だけ
test( "Tiles3DStyleExpression applies unary + and - only to numbers and ! only to booleans", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "-${n}", { n: 3 } ) ).toBe( -3 );
    expect( ev( "+${n}", { n: 3 } ) ).toBe( 3 );
    expect( ev( "+-${n}", { n: 3 } ) ).toBe( -3 );
    expect( ev( "-${n}", { n: NaN } ) ).toBeNaN();
    expect( ev( "- -${n}", { n: -Infinity } ) ).toBe( -Infinity );
    expect( ev( "!${b}", { b: true } ) ).toBe( false );
    expect( ev( "!!${b}", { b: false } ) ).toBe( false );
    for ( const [ op, value, type ] of [
        [ "-", "5", "string" ], [ "+", "5", "string" ], [ "-", "", "string" ], [ "+", true, "boolean" ],
        [ "-", undefined, "undefined" ], [ "-", null, "null" ], [ "+", /a/, "RegExp" ],
        [ "!", 0, "number" ], [ "!", NaN, "number" ], [ "!", "", "string" ], [ "!", "false", "string" ],
        [ "!", undefined, "undefined" ], [ "!", null, "null" ], [ "!", [], "array" ], [ "!", [ 1, 0, 0, 1 ], "array" ],
        [ "-", [ 1, 2 ], "array" ], [ "+", [ 1, 2, 3 ], "array" ], [ "-", [ 1, 0, 0, 1 ], "array" ],
    ] ) {
        expect( () => ev( `${op}\${v}`, { v: value } ) ).toThrow( `'${op}' does not accept ${type}` );
    }
    expect( () => ev( "!color('red')" ) ).toThrow( "'!' does not accept vec4" );
    // ベクトルは「Vectors support the following unary operators: -, +」
    expect( ev( "-vec2(1, -2)" ) ).toEqual( [ -1, 2 ] );
    expect( ev( "+vec3(1, 2, 3)" ) ).toEqual( [ 1, 2, 3 ] );
    expect( ev( "-color('red')" ) ).toEqual( [ -1, -0, -0, -1 ] );
} );


// Styling「Operator rules」: || && は真偽値だけ。「Operators」: 左辺で決まれば右辺を評価しない
test( "Tiles3DStyleExpression applies || and && only to booleans and short-circuits", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    for ( const [ a, b ] of [ [ true, true ], [ true, false ], [ false, true ], [ false, false ] ] ) {
        expect( ev( "${a} && ${b}", { a, b } ) ).toBe( a && b );
        expect( ev( "${a} || ${b}", { a, b } ) ).toBe( a || b );
    }
    for ( const [ value, type ] of [
        [ undefined, "undefined" ], [ null, "null" ], [ 0, "number" ], [ 1, "number" ], [ NaN, "number" ],
        [ "", "string" ], [ "true", "string" ], [ [], "array" ], [ [ 1, 2 ], "array" ], [ /a/, "RegExp" ],
    ] ) {
        for ( const op of [ "&&", "||" ] ) {
            expect( () => ev( `\${v} ${op} true`, { v: value } ) ).toThrow( `'${op}' does not accept ${type}` );
            expect( () => ev( `\${v} ${op} false`, { v: value } ) ).toThrow( `'${op}' does not accept ${type}` );
        }
        // 右辺は評価されたときだけ型を問う
        expect( () => ev( "true && ${v}", { v: value } ) ).toThrow( `'&&' does not accept ${type}` );
        expect( () => ev( "false || ${v}", { v: value } ) ).toThrow( `'||' does not accept ${type}` );
        expect( ev( "false && ${v}", { v: value } ) ).toBe( false );
        expect( ev( "true || ${v}", { v: value } ) ).toBe( true );
    }
    // 短絡した右辺は評価しない: 型の合わない比較も、未知の色も、プロパティの読み出しも起きない
    expect( ev( "false && ${h} >= 30" ) ).toBe( false );
    expect( ev( "true || color('notacolor') === color('red')" ) ).toBe( true );
    const read = [];
    const resolver = ( name ) => { read.push( name ); return name === "a" ? false : true; };
    expect( Tiles3DStyleExpression.parse( "${a} && ${b}" ).evaluate( resolver ) ).toBe( false );
    expect( read ).toEqual( [ "a" ] );
    // undefined を先に除けば欠けた属性の比較が書ける
    expect( ev( "${h} !== undefined && ${h} >= 30" ) ).toBe( false );
    expect( ev( "${h} !== undefined && ${h} >= 30", { h: 31 } ) ).toBe( true );
    expect( ev( "${h} === undefined || ${h} < 30" ) ).toBe( true );
} );


// Styling「Operator rules」: + は数値同士、または片方が文字列なら String Conversions で連結
test( "Tiles3DStyleExpression adds numbers and concatenates when either operand of + is a string", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${a} + ${b}", { a: 1.5, b: 2 } ) ).toBe( 3.5 );
    expect( ev( "${a} + ${b}", { a: NaN, b: 2 } ) ).toBeNaN();
    expect( ev( "${a} + ${b}", { a: Infinity, b: -Infinity } ) ).toBeNaN();
    // Operator rules の例
    expect( ev( "\"name\" + 10" ) ).toBe( "name10" );
    // String conversions の表 (配列以外)
    for ( const [ value, text ] of [
        [ true, "true" ], [ false, "false" ], [ null, "null" ], [ undefined, "undefined" ], [ 5.0, "5" ],
        [ NaN, "NaN" ], [ Infinity, "Infinity" ], [ "name", "name" ], [ "", "" ], [ "🏠", "🏠" ],
    ] ) {
        expect( ev( "'<' + ${v}", { v: value } ) ).toBe( `<${text}` );
        expect( ev( "${v} + '>'", { v: value } ) ).toBe( `${text}>` );
    }
    expect( ev( "'' + regExp('a')" ) ).toBe( "/a/" );
    expect( ev( "'' + ''" ) ).toBe( "" );
    for ( const [ a, b, types ] of [
        [ 1, true, "number and boolean" ], [ true, true, "boolean and boolean" ], [ 1, undefined, "number and undefined" ],
        [ null, 1, "null and number" ], [ undefined, undefined, "undefined and undefined" ], [ /a/, 1, "RegExp and number" ],
    ] ) {
        expect( () => ev( "${a} + ${b}", { a, b } ) ).toThrow( `'+' does not accept ${types}` );
    }
    // Array 同士の + は無い。文字列との連結は JavaScript の規則 (String conversions 本文)
    expect( () => ev( "${v} + ${v}", { v: [ 1, 2 ] } ) ).toThrow( "'+' does not accept array and array" );
    expect( () => ev( "${v} + 1", { v: [ 1, 2 ] } ) ).toThrow( "'+' does not accept array and number" );
    expect( ev( "'a' + ${v}", { v: [ 1, 2 ] } ) ).toBe( "a1,2" );
    expect( ev( "${v} + ''", { v: [ 0, 1, 2 ] } ) ).toBe( "0,1,2" );
    expect( ev( "'' + ${v}", { v: [] } ) ).toBe( "" );
    expect( ev( "'' + ${v}", { v: [ "x", null, [ 1 ] ] } ) ).toBe( "x,,1" );
} );


// Styling「Operator rules」: - * / % は数値同士 (とベクトル)。文字列を数値に変換しない
test( "Tiles3DStyleExpression applies - * / % only to numbers", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${a} - ${b}", { a: 7, b: 2 } ) ).toBe( 5 );
    expect( ev( "${a} * ${b}", { a: 7, b: 2 } ) ).toBe( 14 );
    expect( ev( "${a} / ${b}", { a: 7, b: 2 } ) ).toBe( 3.5 );
    expect( ev( "${a} % ${b}", { a: 7, b: 2 } ) ).toBe( 1 );
    expect( ev( "${a} / ${b}", { a: 1, b: 0 } ) ).toBe( Infinity );
    expect( ev( "${a} % ${b}", { a: 1, b: 0 } ) ).toBeNaN();
    expect( ev( "${a} * ${b}", { a: NaN, b: 0 } ) ).toBeNaN();
    for ( const op of [ "-", "*", "/", "%" ] ) {
        for ( const [ a, b, types ] of [
            [ "6", 2, "string and number" ], [ 6, "2", "number and string" ], [ "", "", "string and string" ],
            [ undefined, 2, "undefined and number" ], [ 6, null, "number and null" ], [ true, 1, "boolean and number" ],
            [ /a/, 1, "RegExp and number" ],
        ] ) {
            expect( () => ev( `\${a} ${op} \${b}`, { a, b } ) ).toThrow( `'${op}' does not accept ${types}` );
        }
        expect( () => ev( `\${v} ${op} 2`, { v: [ 1, 2 ] } ) ).toThrow( `'${op}' does not accept array and number` );
        expect( () => ev( `2 ${op} \${v}`, { v: [ 1, 0, 0, 1 ] } ) ).toThrow( `'${op}' does not accept number and array` );
        expect( () => ev( `\${v} ${op} \${v}`, { v: [ 1, 2 ] } ) ).toThrow( `'${op}' does not accept array and array` );
    }
} );


// Styling「Operator rules」: ? : の条件は真偽値だけ。「Operators」: 選ばれなかった枝は評価しない
test( "Tiles3DStyleExpression requires a boolean condition for ? : and evaluates only the chosen branch", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${c} ? 1 : 2", { c: true } ) ).toBe( 1 );
    expect( ev( "${c} ? 1 : 2", { c: false } ) ).toBe( 2 );
    expect( ev( "${c} ? ${c} ? 1 : 2 : 3", { c: true } ) ).toBe( 1 );
    for ( const [ value, type ] of [
        [ undefined, "undefined" ], [ null, "null" ], [ 0, "number" ], [ 1, "number" ], [ NaN, "number" ],
        [ "", "string" ], [ "false", "string" ], [ [], "array" ], [ [ 1, 0, 0, 1 ], "array" ], [ /a/, "RegExp" ],
    ] ) {
        expect( () => ev( "${c} ? 1 : 2", { c: value } ) ).toThrow( `'? :' does not accept ${type}` );
    }
    expect( () => ev( "color('red') ? 1 : 2" ) ).toThrow( "'? :' does not accept vec4" );
    // 選ばれなかった枝の型の誤りや未知の色は問わない
    expect( ev( "true ? 1 : ${h} >= 30" ) ).toBe( 1 );
    expect( ev( "false ? color('notacolor') : 2" ) ).toBe( 2 );
    expect( () => ev( "false ? 1 : ${h} >= 30" ) ).toThrow( /'>=' does not accept undefined/ );
} );


// ---- Tiles3DStyleExpression: プロパティ参照 ${...} ----

test( "Tiles3DStyleExpression reads feature properties via ${name} and ${['name']}", () => {
    const props = { Area: 42, "bldg:usage": "商業施設" };
    expect( Tiles3DStyleExpression.parse( "${Area} > 0" ).evaluate( props ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "${Area} * 2" ).evaluate( props ) ).toBe( 84 );
    // 特殊文字を含む名前はブラケット形式
    expect( Tiles3DStyleExpression.parse( "${['bldg:usage']} === '商業施設'" ).evaluate( props ) ).toBe( true );
    // 未定義プロパティは undefined
    expect( Tiles3DStyleExpression.parse( "${Missing}" ).evaluate( props ) ).toBeUndefined();
} );


// ---- Tiles3DStyleExpression: 三項 / color() / rgba() ----

// Styling「Types」: "Colors derive from CSS3 Colors"。「Color」: 色名は大文字小文字を区別しない。
// 期待値は CSS3 Color 4.1 (基本色 16) と 4.3 (拡張色 147、grey 綴りを含む) の表の値。
test( "Tiles3DStyleExpression resolves the CSS3 color keywords", () => {
    const ev = ( src ) => Tiles3DStyleExpression.parse( src ).evaluate( {} );
    // 4.1 の基本色
    expect( ev( "color('red')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('teal')" ) ).toEqual( [ 0, 128 / 255, 128 / 255, 1 ] );
    expect( ev( "color('white')" ) ).toEqual( [ 1, 1, 1, 1 ] );
    // 4.3 の拡張色
    expect( ev( "color('cornflowerblue')" ) ).toEqual( [ 100 / 255, 149 / 255, 237 / 255, 1 ] );
    expect( ev( "color('darkslategray')" ) ).toEqual( [ 47 / 255, 79 / 255, 79 / 255, 1 ] );
    expect( ev( "color('darkslategrey')" ) ).toEqual( [ 47 / 255, 79 / 255, 79 / 255, 1 ] );
    expect( ev( "color('lightgrey', 0.5)" ) ).toEqual( [ 211 / 255, 211 / 255, 211 / 255, 0.5 ] );
    // 大文字小文字を区別しない (Color: "case-insensitive keyword")
    expect( ev( "color('Cyan')" ) ).toEqual( [ 0, 1, 1, 1 ] );
    expect( ev( "color('CYAN')" ) ).toEqual( ev( "color('cyan')" ) );
    // rebeccapurple は CSS3 の表に無い (CSS Color Level 4 で追加)。この SDK は色名として受理する
    expect( ev( "color('rebeccapurple')" ) ).toEqual( [ 102 / 255, 51 / 255, 153 / 255, 1 ] );
    // 未知の名前は無視せずエラー
    expect( () => ev( "color('notacolor')" ) ).toThrow();
} );


test( "Tiles3DStyleExpression builds colors from color()/rgba()/hex", () => {
    expect( Tiles3DStyleExpression.parse( "color('#ff0000')" ).evaluate( {} ) ).toEqual( [1, 0, 0, 1] );
    expect( Tiles3DStyleExpression.parse( "color('#00ff00', 0.5)" ).evaluate( {} ) ).toEqual( [0, 1, 0, 0.5] );
    expect( Tiles3DStyleExpression.parse( "color('#8fb7d6')" ).evaluate( {} ) )
        .toEqual( [0x8f / 255, 0xb7 / 255, 0xd6 / 255, 1] );
    // rgba: RGB は 0..255、alpha は式
    const rgba = Tiles3DStyleExpression.parse( "rgba(${red}, ${green}, ${blue}, (${volume} > 100 ? 0.5 : 1.0))" );
    expect( rgba.evaluate( { red: 255, green: 0, blue: 0, volume: 150 } ) ).toEqual( [1, 0, 0, 0.5] );
    expect( rgba.evaluate( { red: 0, green: 255, blue: 0, volume: 50 } ) ).toEqual( [0, 1, 0, 1] );
} );


// ---- Tiles3DStyleExpression: regExp ----

test( "Tiles3DStyleExpression supports regExp().test() and =~ operator", () => {
    const expr = Tiles3DStyleExpression.parse( "(regExp('^Chest').test(${County})) && (${YearBuilt} >= 1970)" );
    expect( expr.evaluate( { County: "Chester", YearBuilt: 1980 } ) ).toBe( true );
    expect( expr.evaluate( { County: "Delaware", YearBuilt: 1980 } ) ).toBe( false );
    expect( expr.evaluate( { County: "Chester", YearBuilt: 1960 } ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "${County} =~ regExp('^Chest')" ).evaluate( { County: "Chester" } ) ).toBe( true );
} );


test( "Tiles3DStyleExpression supports the !~ operator (negated regExp match)", () => {
    // `!~` は `=~` の否定。両方の結果を確かめる
    expect( Tiles3DStyleExpression.parse( "${County} !~ regExp('^Chest')" ).evaluate( { County: "Chester" } ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "${County} !~ regExp('^Chest')" ).evaluate( { County: "Delaware" } ) ).toBe( true );
    // 左右どちらが RegExp でも同じ
    expect( Tiles3DStyleExpression.parse( "regExp('^Chest') !~ ${County}" ).evaluate( { County: "Delaware" } ) ).toBe( true );
    // RegExp オペランドが無ければエラー (静かに false を返さない)
    expect( () => Tiles3DStyleExpression.parse( "'a' !~ 'a'" ).evaluate( {} ) ).toThrow( /RegExp/ );
    expect( () => Tiles3DStyleExpression.parse( "'a' =~ 'a'" ).evaluate( {} ) ).toThrow( /RegExp/ );
} );


test( "Tiles3DStyleExpression supports regExp flags and .exec()", () => {
    // flags 引数 (第 2 引数) が無視されると大文字小文字の判定が変わる
    expect( Tiles3DStyleExpression.parse( "regExp('a').test('A')" ).evaluate( {} ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "regExp('a', 'i').test('A')" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "${n} =~ regExp('^a', 'i')" ).evaluate( { n: "Abc" } ) ).toBe( true );

    // .exec(): 最初の捕獲グループ (Styling「RegExp」)。捕獲が無い・任意の群が一致しないときは undefined、不一致は null
    expect( Tiles3DStyleExpression.parse( "regExp('a(\\\\d+)').exec('a123')" ).evaluate( {} ) ).toBe( "123" );
    expect( Tiles3DStyleExpression.parse( "regExp('a\\\\d+').exec('a123')" ).evaluate( {} ) ).toBeUndefined();
    expect( Tiles3DStyleExpression.parse( "regExp('a(b)?').exec('a')" ).evaluate( {} ) ).toBeUndefined();
    expect( Tiles3DStyleExpression.parse( "regExp('z').exec('a123')" ).evaluate( {} ) ).toBeNull();
    // 引数なしの regExp() は「常にマッチする空パターン」
    expect( Tiles3DStyleExpression.parse( "regExp().test('anything')" ).evaluate( {} ) ).toBe( true );

    // RegExp 以外への .test / .exec、および未対応メソッドはエラー
    expect( () => Tiles3DStyleExpression.parse( "'abc'.exec('a')" ).evaluate( {} ) ).toThrow( /unsupported method/ );
    expect( () => Tiles3DStyleExpression.parse( "regExp('a').match('a')" ).evaluate( {} ) ).toThrow( /unsupported method/ );
} );


test( "Tiles3DStyleExpression supports the Boolean / Number / String conversions", () => {
    expect( Tiles3DStyleExpression.parse( "Boolean(0)" ).evaluate( {} ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "Boolean(1)" ).evaluate( {} ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "Boolean('')" ).evaluate( {} ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "Boolean(${missing})" ).evaluate( {} ) ).toBe( false );

    expect( Tiles3DStyleExpression.parse( "Number('12.5')" ).evaluate( {} ) ).toBe( 12.5 );
    expect( Tiles3DStyleExpression.parse( "Number(${h}) + 1" ).evaluate( { h: "41" } ) ).toBe( 42 );
    expect( Tiles3DStyleExpression.parse( "Number('abc')" ).evaluate( {} ) ).toBeNaN();

    expect( Tiles3DStyleExpression.parse( "String(12)" ).evaluate( {} ) ).toBe( "12" );
    expect( Tiles3DStyleExpression.parse( "String(${h}) + ' m'" ).evaluate( { h: 12 } ) ).toBe( "12 m" );
    // Type conversions: String は String conversions に従う (true → "true")
    expect( Tiles3DStyleExpression.parse( "String(true)" ).evaluate( {} ) ).toBe( "true" );

    // 引数はちょうど 1 個。数は式から分かるので数学関数と同じくパース時 (スタイル作成時) のエラー
    for ( const name of [ "Boolean", "Number", "String" ] ) {
        for ( const args of [ "", "1, 2", "'a', 'b', 'c'" ] ) {
            expect( () => Tiles3DStyleExpression.parse( `${name}(${args})` ) ).toThrow( new RegExp( `'${name}' takes 1 argument\\(s\\)` ) );
        }
    }
    expect( () => Tiles3DStyle.fromJson( { show: "Number() > 0" } ) ).toThrow( /'Number' takes 1 argument\(s\) but got 0/ );
    expect( () => Tiles3DStyle.fromJson( { color: { conditions: [ [ "Number(1, 2) > 0", "color('red')" ] ] } } ) )
        .toThrow( /'Number' takes 1 argument\(s\) but got 2/ );
} );


// 未対応の演算子・関数・構文はパース時にエラーにする (undefined や NaN で評価しない)
test( "Tiles3DStyleExpression rejects unsupported functions and syntax at parse time", () => {
    const unsupported = [
        // 未対応の演算子
        "${a} ~ 1",
        // 構文エラー
        "${abc", "'abc", "1 +", "(1", "1 ? 2", "${a} ===", ".test(1)", "foo",
    ];
    const accepted = unsupported.filter( source => {
        try { Tiles3DStyleExpression.parse( source ); return true; }
        catch ( e ) { return false; }
    } );
    expect( accepted ).toEqual( [] );

    // 対応している構文は throw しない (上の一覧が広すぎないことの確認)
    const rejected = [ "1 + 2", "color('red')", "regExp('a').test('a')", "!${a}", "${a} ? 1 : 2", "abs(-1)", "clamp(0, 1, 2)",
                       "vec2(1, 1)", "vec3(1, 1, 1)", "vec4(1, 1, 1, 1)", "color('red') * 0.5", "NaN", "Infinity", "Math.PI", "Math.E" ]
        .filter( source => {
            try { Tiles3DStyleExpression.parse( source ); return false; }
            catch ( e ) { return true; }
        } );
    expect( rejected ).toEqual( [] );
} );


// `${POSITION}` などの組込セマンティクスは未対応。パースエラーではなくプロパティ参照として undefined になることを固定する
test( "Tiles3DStyleExpression treats built-in semantics like ${POSITION} as an ordinary property", () => {
    expect( Tiles3DStyleExpression.parse( "${POSITION}" ).evaluate( {} ) ).toBeUndefined();
    // 同名のプロパティがあればその値を返す
    expect( Tiles3DStyleExpression.parse( "${POSITION}" ).evaluate( { POSITION: 7 } ) ).toBe( 7 );
} );


// PLATEAU の実データは名前に `:` を含み、多値の属性 (usage) を配列に持ち、feature ごとに属性が欠ける。

test( "Tiles3DStyleExpression reads a colon-prefixed property name both bare and in brackets", () => {
    const props = { "bldg:usage": "402" };
    // Styling「Variables」: `:` を含む名前は ${feature['…']} で書くべき (should)。素の形も読む
    expect( Tiles3DStyleExpression.parse( "${['bldg:usage']} === '402'" ).evaluate( props ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "${bldg:usage} === '402'" ).evaluate( props ) ).toBe( true );
} );


// Styling「Operator rules」: =~ / !~ は片方が文字列、もう片方が RegExp
test( "Tiles3DStyleExpression: =~ on an array-valued property is an evaluation error (PLATEAU usage is multi-valued)", () => {
    // nusamai は多値属性 (bldg:usage 等) を配列にエンコードする → ${usage} は ["402"]
    const props = { usage: [ "402" ] };
    expect( () => Tiles3DStyleExpression.parse( "${usage} =~ regExp('402')" ).evaluate( props ) )
        .toThrow( "'=~' does not accept array and RegExp; it requires a string and a RegExp" );
    expect( () => Tiles3DStyleExpression.parse( "${usage} !~ regExp('999')" ).evaluate( props ) ).toThrow( /requires a string and a RegExp/ );
    // 要素を取り出せば照合できる
    expect( Tiles3DStyleExpression.parse( "${usage[0]} =~ regExp('402')" ).evaluate( props ) ).toBe( true );
    expect( Tiles3DStyleExpression.parse( "${usage[0]} === '402'" ).evaluate( props ) ).toBe( true );
} );


test( "Tiles3DStyleExpression requires a string and a RegExp for =~ and !~", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${s} =~ regExp('^a')", { s: "abc" } ) ).toBe( true );
    expect( ev( "regExp('^a') =~ ${s}", { s: "abc" } ) ).toBe( true );
    expect( ev( "${s} !~ regExp('^a')", { s: "" } ) ).toBe( true );
    expect( ev( "${s} =~ regExp()", { s: "" } ) ).toBe( true );
    expect( ev( "${s} =~ regExp('🏠')", { s: "家🏠" } ) ).toBe( true );
    for ( const [ value, type ] of [
        [ undefined, "undefined" ], [ null, "null" ], [ 402, "number" ], [ NaN, "number" ], [ true, "boolean" ],
        [ [], "array" ], [ [ "402", "411" ], "array" ], [ [ 1, 2, 3 ], "array" ],
    ] ) {
        expect( () => ev( "${v} =~ regExp('4')", { v: value } ) ).toThrow( `'=~' does not accept ${type} and RegExp` );
        expect( () => ev( "regExp('4') !~ ${v}", { v: value } ) ).toThrow( `'!~' does not accept RegExp and ${type}` );
    }
    expect( () => ev( "regExp('a') =~ regExp('a')" ) ).toThrow( "'=~' does not accept RegExp and RegExp" );
    expect( () => ev( "'a' =~ 'a'" ) ).toThrow( "'=~' does not accept string and string" );
    expect( () => ev( "vec3(1, 2, 3) =~ regExp('1')" ) ).toThrow( "'=~' does not accept vec3 and RegExp" );
} );


// Styling「Operator rules」: < <= > >= は数値だけ。「Type conversions」: 暗黙の型変換はしない
test( "Tiles3DStyleExpression: comparison with a missing property is an evaluation error", () => {
    expect( () => Tiles3DStyleExpression.parse( "${measuredHeight} >= 12" ).evaluate( {} ) )
        .toThrow( "'>=' does not accept undefined and number" );
    const style = Tiles3DStyle.fromJson( { color: { conditions: [
        [ "${measuredHeight} >= 12", "color('red')" ],
        [ "true",                     "color('#8fb7d6')" ],
    ] } } );
    expect( () => style.evaluate( {} ) ).toThrow( /'>=' does not accept undefined/ );
    expect( style.evaluate( { measuredHeight: 20 } ).color ).toEqual( [ 1, 0, 0, 1 ] );
    // 欠けうる属性は先に undefined を除く
    const guarded = Tiles3DStyle.fromJson( { color: { conditions: [
        [ "${measuredHeight} !== undefined && ${measuredHeight} >= 12", "color('red')" ],
        [ "true", "color('#8fb7d6')" ],
    ] } } );
    expect( guarded.evaluate( {} ).color ).toEqual( [ 0x8f / 255, 0xb7 / 255, 0xd6 / 255, 1 ] );
    expect( guarded.evaluate( { measuredHeight: 20 } ).color ).toEqual( [ 1, 0, 0, 1 ] );
} );


// Styling「Operator rules」: < <= > >= は数値だけ (Type conversions の例: "5" < 6 は不正)
test( "Tiles3DStyleExpression compares only numbers with < <= > >=", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    for ( const op of [ "<", "<=", ">", ">=" ] ) {
        expect( ev( `\${a} ${op} \${b}`, { a: 1, b: 2 } ) ).toBe( op === "<" || op === "<=" );
        expect( ev( `\${a} ${op} \${b}`, { a: 2, b: 2 } ) ).toBe( op === "<=" || op === ">=" );
        // NaN は Number なので比べられる (常に false)
        expect( ev( `\${a} ${op} \${b}`, { a: NaN, b: 2 } ) ).toBe( false );
        expect( ev( `\${a} ${op} \${b}`, { a: -Infinity, b: Infinity } ) ).toBe( op === "<" || op === "<=" );
    }
    for ( const [ a, b, types ] of [
        [ "5", 6, "string and number" ], [ "a", "b", "string and string" ], [ "", 0, "string and number" ],
        [ undefined, 30, "undefined and number" ], [ 30, null, "number and null" ], [ true, 0, "boolean and number" ],
        [ [ 1 ], 0, "array and number" ], [ /a/, 1, "RegExp and number" ],
    ] ) {
        for ( const op of [ "<", "<=", ">", ">=" ] ) {
            expect( () => ev( `\${a} ${op} \${b}`, { a, b } ) ).toThrow( `'${op}' does not accept ${types}` );
        }
    }
    expect( () => ev( "${v} < ${v}", { v: [ 1, 2 ] } ) ).toThrow( "'<' does not accept array and array" );
    expect( () => ev( "vec2(1, 2) < vec2(1, 2)" ) ).toThrow( "'<' does not accept vec2 and vec2" );
    expect( () => ev( "color('red') >= 1" ) ).toThrow( "'>=' does not accept vec4 and number" );
} );


// ---- Tiles3DStyle: show / color / conditions / defines / meta ----

test( "Tiles3DStyle evaluates show and color string expressions", () => {
    const style = Tiles3DStyle.fromJson( {
        show: "${Area} > 0",
        color: "(${Temperature} > 90) ? color('red') : color('white')",
    } );
    const on = style.evaluate( { Area: 10, Temperature: 95 } );
    expect( on.show ).toBe( true );
    expect( on.color ).toEqual( [1, 0, 0, 1] );

    const off = style.evaluate( { Area: 0, Temperature: 10 } );
    expect( off.show ).toBe( false );
    expect( off.color ).toEqual( [1, 1, 1, 1] );
} );


test( "Tiles3DStyle evaluates color conditions in order", () => {
    // spec の conditions 形式。上から評価し最初に真の分岐を採用
    const style = Tiles3DStyle.fromJson( {
        color: {
            conditions: [
                [ "${h} >= 60", "color('red')" ],
                [ "${h} >= 30", "color('yellow')" ],
                [ "true", "color('#8fb7d6')" ],
            ],
        },
    } );
    expect( style.evaluate( { h: 70 } ).color ).toEqual( [1, 0, 0, 1] );
    expect( style.evaluate( { h: 40 } ).color ).toEqual( [1, 1, 0, 1] );
    expect( style.evaluate( { h: 10 } ).color ).toEqual( [0x8f / 255, 0xb7 / 255, 0xd6 / 255, 1] );
} );


// style.conditions.schema.json: "A series of boolean conditions evaluated in order"
test( "Tiles3DStyle requires each evaluated condition to be a boolean", () => {
    const style = Tiles3DStyle.fromJson( { color: { conditions: [
        [ "${flag}",   "color('red')" ],
        [ "${h} >= 5", "color('yellow')" ],
        [ "true",      "color('blue')" ],
    ] } } );
    expect( style.evaluate( { flag: true } ).color ).toEqual( [ 1, 0, 0, 1 ] );
    expect( style.evaluate( { flag: false, h: 9 } ).color ).toEqual( [ 1, 1, 0, 1 ] );
    expect( style.evaluate( { flag: false, h: 1 } ).color ).toEqual( [ 0, 0, 1, 1 ] );
    for ( const [ value, type ] of [
        [ undefined, "undefined" ], [ null, "null" ], [ 1, "number" ], [ 0, "number" ], [ NaN, "number" ],
        [ "", "string" ], [ "true", "string" ], [ [], "an array" ], [ [ 1, 0, 0, 1 ], "an array" ],
    ] ) {
        expect( () => style.evaluate( { flag: value, h: 9 } ) ).toThrow( `a condition evaluated to ${type}, not a boolean` );
    }
    // 真になった条件より後ろは評価しない (h が無くても比較のエラーにならない)
    expect( style.evaluate( { flag: true } ).color ).toEqual( [ 1, 0, 0, 1 ] );
    // show の conditions も同じ
    const show = Tiles3DStyle.fromJson( { show: { conditions: [ [ "${n}", "false" ] ] } } );
    expect( show.evaluate( { n: false } ).show ).toBe( true );
    expect( () => show.evaluate( { n: 1 } ) ).toThrow( "a condition evaluated to number, not a boolean" );
} );


// Styling「Styling features」: show は真偽値に評価される。「Type conversions」: 暗黙の型変換はしない
test( "Tiles3DStyle requires show to evaluate to a boolean", () => {
    const style = Tiles3DStyle.fromJson( { show: "${v}" } );
    expect( style.evaluate( { v: true } ).show ).toBe( true );
    expect( style.evaluate( { v: false } ).show ).toBe( false );
    for ( const [ value, type ] of [
        [ undefined, "undefined" ], [ null, "null" ], [ 0, "number" ], [ 1, "number" ], [ NaN, "number" ],
        [ "", "string" ], [ "false", "string" ], [ [], "an array" ], [ [ 1, 0, 0, 1 ], "an array" ],
    ] ) {
        expect( () => style.evaluate( { v: value } ) ).toThrow( `show evaluated to ${type}, not a boolean` );
    }
    // JSON の真偽値と、当たった conditions の値も同じ
    expect( Tiles3DStyle.fromJson( { show: false } ).evaluate( {} ).show ).toBe( false );
    const cond = Tiles3DStyle.fromJson( { show: { conditions: [ [ "${a} === 1", "'yes'" ] ] } } );
    expect( () => cond.evaluate( { a: 1 } ) ).toThrow( "show evaluated to string, not a boolean" );
    expect( cond.evaluate( { a: 2 } ).show ).toBe( true );
} );


test( "Tiles3DStyle resolves defines (may reference same-named property)", () => {
    // spec: define は他の define を参照できないが、同名のプロパティは参照できる
    const style = Tiles3DStyle.fromJson( {
        defines: { "NewHeight": "${Height} / 2" },
        color: "(${NewHeight} >= 75) ? color('red') : color('blue')",
    } );
    expect( style.evaluate( { Height: 150 } ).color ).toEqual( [1, 0, 0, 1] );  // 150/2=75
    expect( style.evaluate( { Height: 100 } ).color ).toEqual( [0, 0, 1, 1] );  // 100/2=50
} );


test( "Tiles3DStyle show conditions with no match show the feature (schema default true)", () => {
    // Styling/README.adoc: 条件が全て外れると値は undefined。show の既定は "true" (style.schema.json)
    const style = Tiles3DStyle.fromJson( { show: { conditions: [ [ "${h} !== undefined && ${h} > 100", "true" ] ] } } );
    expect( style.evaluate( { h: 50 } ).show ).toBe( true );
    expect( style.evaluate( {} ).show ).toBe( true );
    expect( style.evaluate( { h: 200 } ).show ).toBe( true );
    const hide = Tiles3DStyle.fromJson( { show: { conditions: [ [ "${h} > 100", "false" ] ] } } );
    expect( hide.evaluate( { h: 200 } ).show ).toBe( false );
    expect( hide.evaluate( { h: 50 } ).show ).toBe( true );
} );


test( "Tiles3DStyle reads feature-state via ${state.NAME} (hover/select highlight)", () => {
    // state は予約名前空間。動的ハイライトを 1 つの style-json で表現できる (mapray 拡張)。
    const style = Tiles3DStyle.fromJson( {
        color: "${state.selected} === true ? color('yellow') : (${h} >= 12 ? color('red') : color('blue'))",
    } );
    // state 無しなら通常のプロパティ評価
    expect( style.evaluate( { h: 20 } ).color ).toEqual( [1, 0, 0, 1] );
    expect( style.evaluate( { h: 5 } ).color ).toEqual( [0, 0, 1, 1] );
    // state.selected が true ならハイライト (プロパティより優先)
    expect( style.evaluate( { h: 20 }, { selected: true } ).color ).toEqual( [1, 1, 0, 1] );
    // === なので true 以外 (数値の 1 も) はハイライトしない
    expect( style.evaluate( { h: 5 },  { selected: 1 } ).color ).toEqual( [0, 0, 1, 1] );
    expect( style.evaluate( { h: 20 }, { selected: false } ).color ).toEqual( [1, 0, 0, 1] );
    // ? : の条件は真偽値だけ (Operator rules)。state 無しの ${state.selected} は undefined
    const bare = Tiles3DStyle.fromJson( { color: "${state.selected} ? color('yellow') : color('blue')" } );
    expect( bare.evaluate( {}, { selected: true } ).color ).toEqual( [1, 1, 0, 1] );
    expect( () => bare.evaluate( {} ) ).toThrow( "'? :' does not accept undefined" );
    expect( () => bare.evaluate( {}, { selected: 1 } ) ).toThrow( "'? :' does not accept number" );

    // show でも使える。state 無しでは undefined なので === で比べる (! は真偽値だけ: Operator rules)
    const s2 = Tiles3DStyle.fromJson( { show: "${state.hidden} !== true", color: "color('red')" } );
    expect( s2.evaluate( {}, { hidden: true } ).show ).toBe( false );
    expect( s2.evaluate( {}, { hidden: false } ).show ).toBe( true );
    expect( s2.evaluate( {} ).show ).toBe( true );
    expect( () => Tiles3DStyle.fromJson( { show: "!${state.hidden}" } ).evaluate( {} ) ).toThrow( /'!' does not accept undefined/ );
} );


// ---- Tiles3DStyleExpression: ${...} の "feature" 接頭辞 ----

// 接頭辞は `feature` の直後が `.` か `[` のときだけ。`${featureType}` はそのままの名前
test( "Tiles3DStyleExpression keeps bare identifiers that merely start with 'feature'", () => {
    const props = {
        featureType: "Building",
        feature_id: 7,
        features: 3,
        feature: "self",
        Type: "WRONG",
        _id: 99,
        s: 1,
    };
    expect( Tiles3DStyleExpression.parse( "${featureType}" ).evaluate( props ) ).toBe( "Building" );
    expect( Tiles3DStyleExpression.parse( "${feature_id}" ).evaluate( props ) ).toBe( 7 );
    expect( Tiles3DStyleExpression.parse( "${features}" ).evaluate( props ) ).toBe( 3 );
    expect( Tiles3DStyleExpression.parse( "${feature}" ).evaluate( props ) ).toBe( "self" );
    expect( Tiles3DStyleExpression.parse( "${featureType} === 'Building'" ).evaluate( props ) ).toBe( true );
} );


test( "Tiles3DStyleExpression strips the feature prefix only for feature.name / feature['name']", () => {
    const props = { name: "Tower", "bldg:usage": "商業施設", featureType: "Building" };
    // 仕様: ${feature.name} ≡ ${name}
    expect( Tiles3DStyleExpression.parse( "${feature.name}" ).evaluate( props ) ).toBe( "Tower" );
    expect( Tiles3DStyleExpression.parse( "${feature['bldg:usage']}" ).evaluate( props ) ).toBe( "商業施設" );
    expect( Tiles3DStyleExpression.parse( '${feature["name"]}' ).evaluate( props ) ).toBe( "Tower" );
    // 接頭辞なしのブラケット形式も読める
    expect( Tiles3DStyleExpression.parse( "${['name']}" ).evaluate( props ) ).toBe( "Tower" );
    // defines 名にも同じ解決が効く
    const style = Tiles3DStyle.fromJson( {
        defines: { featureType: "'ignored'" },
        show: "${feature.name} === 'Tower'",
    } );
    expect( style.evaluate( props ).show ).toBe( true );
} );


// ---- 描画に適用されないプロパティの警告 ----

// 描画は color と show だけ。pointSize / meta があればパース時に 1 度だけ警告する
test( "Tiles3DStyle warns once that pointSize / meta are not applied to rendering", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        Tiles3DStyle.fromJson( { color: "color('red')", pointSize: "4" } );
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "pointSize" );

        warn.mockClear();
        Tiles3DStyle.fromJson( { meta: { label: "'x'" } } );
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "meta" );

        // 両方あっても 1 回だけ、両方の名前を含む
        warn.mockClear();
        Tiles3DStyle.fromJson( { pointSize: 4, meta: { label: "'x'" } } );
        expect( warn ).toHaveBeenCalledTimes( 1 );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "pointSize" );
        expect( String( warn.mock.calls[0][0] ) ).toContain( "meta" );

        // 対応しているプロパティだけなら警告しない
        warn.mockClear();
        Tiles3DStyle.fromJson( { color: "color('red')", show: "true", defines: { a: "1" } } );
        expect( warn ).not.toHaveBeenCalled();
    }
    finally {
        warn.mockRestore();
    }
} );


// 仕様はベクトルと Array を別の型とする。プロパティ由来の数値配列は Array のままで、ベクトルの算術・成分名・`(x, y)` の文字列化は掛からない。

test( "Tiles3DStyleExpression constructs vec2 / vec3 / vec4 with the GLSL rules of the Vector section", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // vec2
    expect( ev( "vec2(1.0)" ) ).toEqual( [ 1, 1 ] );
    expect( ev( "vec2(1.0, 2.0)" ) ).toEqual( [ 1, 2 ] );
    expect( ev( "vec2(vec2(1, 2))" ) ).toEqual( [ 1, 2 ] );
    expect( ev( "vec2(vec3(1, 2, 3))" ) ).toEqual( [ 1, 2 ] );
    expect( ev( "vec2(vec4(1, 2, 3, 4))" ) ).toEqual( [ 1, 2 ] );
    // vec3
    expect( ev( "vec3(1.0)" ) ).toEqual( [ 1, 1, 1 ] );
    expect( ev( "vec3(1.0, 2.0, 3.0)" ) ).toEqual( [ 1, 2, 3 ] );
    expect( ev( "vec3(vec3(1, 2, 3))" ) ).toEqual( [ 1, 2, 3 ] );
    expect( ev( "vec3(vec4(1, 2, 3, 4))" ) ).toEqual( [ 1, 2, 3 ] );
    expect( ev( "vec3(vec2(1, 2), 3)" ) ).toEqual( [ 1, 2, 3 ] );
    expect( ev( "vec3(1, vec2(2, 3))" ) ).toEqual( [ 1, 2, 3 ] );
    // vec4
    expect( ev( "vec4(1.0)" ) ).toEqual( [ 1, 1, 1, 1 ] );
    expect( ev( "vec4(1.0, 2.0, 3.0, 4.0)" ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( ev( "vec4(vec4(1, 2, 3, 4))" ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( ev( "vec4(vec2(1, 2), 3, 4)" ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( ev( "vec4(1, vec2(2, 3), 4)" ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( ev( "vec4(1, 2, vec2(3, 4))" ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( ev( "vec4(vec3(1, 2, 3), 4)" ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( ev( "vec4(1, vec3(2, 3, 4))" ) ).toEqual( [ 1, 2, 3, 4 ] );
    // 色は vec4 なので引数にできる (Color: "Colors are equivalent to the vec4 type")
    expect( ev( "vec3(color('red'))" ) ).toEqual( [ 1, 0, 0 ] );
    expect( ev( "vec4(vec3(color('red')), 0.5)" ) ).toEqual( [ 1, 0, 0, 0.5 ] );
    // Variables の例 vec4(${temperature})、NaN / Infinity も Number
    expect( ev( "vec4(${temperature})", { temperature: 0.25 } ) ).toEqual( [ 0.25, 0.25, 0.25, 0.25 ] );
    expect( ev( "vec2(${n}, 1)", { n: NaN } ) ).toEqual( [ NaN, 1 ] );
    expect( ev( "vec2(${n})", { n: -Infinity } ) ).toEqual( [ -Infinity, -Infinity ] );
    // 結果は評価のたびに新しい
    const expr = Tiles3DStyleExpression.parse( "vec2(1, 2)" );
    expect( expr.evaluate( {} ) ).not.toBe( expr.evaluate( {} ) );

    // 引数の数は 1 〜 成分数 (パース時)
    for ( const src of [ "vec2()", "vec2(1, 2, 3)", "vec3(1, 2, 3, 4)", "vec4()", "vec4(1, 2, 3, 4, 5)" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow( /argument/ );
    }
    // 仕様の一覧に無い組み合わせは評価時にエラー (成分の過不足、小さいベクトル、Array、数値以外)
    for ( const [ src, props ] of [
        [ "vec2(1, vec2(2, 3))", {} ], [ "vec3(1, 2)", {} ], [ "vec3(vec2(1, 2))", {} ], [ "vec3(vec2(1, 2), vec2(3, 4))", {} ],
        [ "vec4(1, 2, 3)", {} ], [ "vec4(vec3(1, 2, 3))", {} ], [ "vec4(vec3(1, 2, 3), vec2(4, 5))", {} ],
        [ "vec2(${a})", { a: [ 1, 2 ] } ], [ "vec3(${a})", { a: [ 1, 2, 3 ] } ], [ "vec4(${a})", { a: [ 1, 0, 0, 1 ] } ],
        [ "vec3(${a}, 3)", { a: [ 1, 2 ] } ],
        [ "vec2(${s})", { s: "1" } ], [ "vec2(${s})", { s: undefined } ], [ "vec3(1, 2, ${s})", { s: null } ],
        [ "vec2(${s})", { s: true } ], [ "vec4(${s})", { s: "🏠" } ], [ "vec2(regExp('a'))", {} ],
    ] ) {
        expect( () => ev( src, props ) ).toThrow( /invalid arguments to 'vec[234]'/ );
    }
} );


test( "Tiles3DStyleExpression reads vector components with .xyzw .rgba and [i], and not from Arrays", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // Vector usage
    expect( ev( "vec2(1, 2).x" ) ).toBe( 1 );
    expect( ev( "vec2(1, 2).y" ) ).toBe( 2 );
    expect( ev( "vec2(1, 2).g" ) ).toBe( 2 );
    expect( ev( "vec2(1, 2)[1]" ) ).toBe( 2 );
    expect( ev( "vec3(1, 2, 3).z" ) ).toBe( 3 );
    expect( ev( "vec3(1, 2, 3).b" ) ).toBe( 3 );
    expect( ev( "vec3(1, 2, 3)[2]" ) ).toBe( 3 );
    expect( ev( "vec4(1, 2, 3, 4).w" ) ).toBe( 4 );
    expect( ev( "vec4(1, 2, 3, 4).a" ) ).toBe( 4 );
    expect( ev( "vec4(1, 2, 3, 4)[3]" ) ).toBe( 4 );
    expect( ev( "vec4(1, 2, 3, 4)['2']" ) ).toBe( 3 );
    // 成分数を超える名前・添字、swizzle は無い (undefined。"vec3(1.0).xy is not supported")
    expect( ev( "vec2(1, 2).z" ) ).toBeUndefined();
    expect( ev( "vec3(1, 2, 3).w" ) ).toBeUndefined();
    expect( ev( "vec3(1, 2, 3)[3]" ) ).toBeUndefined();
    expect( ev( "vec3(1.0).xy" ) ).toBeUndefined();
    expect( ev( "vec3(1.0).length" ) ).toBeUndefined();
    expect( ev( "vec3(1.0).toString" ) ).toBeUndefined();
    // Array は JavaScript と同じく添字と length を持ち (Styling「Types」)、成分名は持たない
    expect( ev( "${a}[1]", { a: [ 1, 2 ] } ) ).toBe( 2 );
    expect( ev( "${a}.length", { a: [ 1, 2 ] } ) ).toBe( 2 );
    expect( ev( "${a}.x", { a: [ 1, 2 ] } ) ).toBeUndefined();
    expect( ev( "${a}.r", { a: [ 1, 0, 0, 1 ] } ) ).toBeUndefined();
    expect( ev( "[1, 2, 3].z" ) ).toBeUndefined();
    expect( ev( "[1, 2, 3][2]" ) ).toBe( 3 );
} );


test( "Tiles3DStyleExpression applies + - * / % to vectors as the Operator rules list", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // 同じ型同士は成分ごと
    expect( ev( "vec2(1, 2) + vec2(10, 20)" ) ).toEqual( [ 11, 22 ] );
    expect( ev( "vec3(1, 2, 3) - vec3(3, 2, 1)" ) ).toEqual( [ -2, 0, 2 ] );
    expect( ev( "vec4(1, 2, 3, 4) * vec4(2, 2, 2, 2)" ) ).toEqual( [ 2, 4, 6, 8 ] );
    expect( ev( "vec2(1, 2) / vec2(2, 4)" ) ).toEqual( [ 0.5, 0.5 ] );
    expect( ev( "vec2(7, 8) % vec2(2, 3)" ) ).toEqual( [ 1, 2 ] );
    // Operator rules の例: 3 * vec3(1.0)、vec2(1.0) * 3、vec3(1.0) / 3
    expect( ev( "3 * vec3(1.0)" ) ).toEqual( [ 3, 3, 3 ] );
    expect( ev( "vec2(1.0) * 3" ) ).toEqual( [ 3, 3 ] );
    expect( ev( "vec3(1.0) / 3" ) ).toEqual( [ 1 / 3, 1 / 3, 1 / 3 ] );
    // Color の例: color('red') * vec4(0.5) は vec4(0.5, 0.0, 0.0, 0.5)
    expect( ev( "color('red') * vec4(0.5)" ) ).toEqual( [ 0.5, 0, 0, 0.5 ] );
    expect( ev( "color('red') * vec4(0.5) === vec4(0.5, 0.0, 0.0, 0.5)" ) ).toBe( true );
    expect( ev( "color('red') * 0.5" ) ).toEqual( [ 0.5, 0, 0, 0.5 ] );
    expect( ev( "0.5 * color('red')" ) ).toEqual( [ 0.5, 0, 0, 0.5 ] );
    expect( ev( "color('red') / 2" ) ).toEqual( [ 0.5, 0, 0, 0.5 ] );
    expect( ev( "color('red') + color('blue')" ) ).toEqual( [ 1, 0, 1, 2 ] );
    expect( ev( "rgba(255, 0, 0, 1) - hsl(0, 1, 0.5)" ) ).toEqual( [ 0, 0, 0, 0 ] );
    // 成分の NaN / Infinity は JavaScript のまま
    expect( ev( "vec2(1, 2) / vec2(0, 0)" ) ).toEqual( [ Infinity, Infinity ] );
    expect( ev( "vec2(0, 1) / 0" ) ).toEqual( [ NaN, Infinity ] );
    // 結果は新しいベクトル (define の色を書き換えない)
    const shared = Tiles3DStyle.fromJson( { defines: { c: "color('red')" }, color: "${c} * 0.5", show: "${c} === color('red')" } );
    expect( shared.evaluate( {} ) ).toEqual( { show: true, color: [ 0.5, 0, 0, 0.5 ] } );

    // 成分数の違うベクトル同士、数値 ÷ ベクトル、数値 ± ベクトル、% の混在は無い
    for ( const [ src, types ] of [
        [ "vec2(1, 2) + vec3(1, 2, 3)", "vec2 and vec3" ], [ "vec3(1.0) - vec4(1.0)", "vec3 and vec4" ],
        [ "vec4(1.0) * vec2(1.0)", "vec4 and vec2" ], [ "vec2(1.0) / vec3(1.0)", "vec2 and vec3" ],
        [ "vec2(1.0) % vec4(1.0)", "vec2 and vec4" ], [ "color('red') + vec3(1.0)", "vec4 and vec3" ],
        [ "3 / vec3(1.0)", "number and vec3" ], [ "3 + vec3(1.0)", "number and vec3" ], [ "vec3(1.0) + 3", "vec3 and number" ],
        [ "3 - vec3(1.0)", "number and vec3" ], [ "vec3(1.0) - 3", "vec3 and number" ],
        [ "vec3(1.0) % 3", "vec3 and number" ], [ "3 % vec3(1.0)", "number and vec3" ],
        [ "vec2(1.0) * true", "vec2 and boolean" ], [ "null * vec2(1.0)", "null and vec2" ],
        [ "vec2(1.0) / undefined", "vec2 and undefined" ], [ "vec2(1.0) * regExp('a')", "vec2 and RegExp" ],
    ] ) {
        const op = src.match( / ([-+*/%]) / )[1];
        expect( () => ev( src ) ).toThrow( `'${op}' does not accept ${types}` );
    }
    // Array はベクトルではない (プロパティ・define・リテラル)
    expect( () => ev( "${a} * 0.5", { a: [ 1, 0, 0, 1 ] } ) ).toThrow( "'*' does not accept array and number" );
    expect( () => ev( "vec4(1.0) + ${a}", { a: [ 1, 0, 0, 1 ] } ) ).toThrow( "'+' does not accept vec4 and array" );
    expect( () => ev( "[1, 2] * 2" ) ).toThrow( "'*' does not accept array and number" );
    expect( () => Tiles3DStyle.fromJson( { defines: { c: "[1, 0, 0, 1]" }, color: "${c} * 0.5" } ).evaluate( {} ) )
        .toThrow( "'*' does not accept array and number" );
} );


test( "Tiles3DStyleExpression === compares vectors component-wise and Arrays by reference", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // Vector usage の例: vec4(1.0) === vec4(1.0) は true
    expect( ev( "vec4(1.0) === vec4(1.0)" ) ).toBe( true );
    expect( ev( "vec4(1.0) !== vec4(1.0)" ) ).toBe( false );
    expect( ev( "vec2(1, 2) === vec2(1, 2)" ) ).toBe( true );
    expect( ev( "vec3(1, 2, 3) === vec3(1, 2, 4)" ) ).toBe( false );
    expect( ev( "color('red') === color('red')" ) ).toBe( true );
    expect( ev( "color('red') !== color('red')" ) ).toBe( false );
    expect( ev( "color('red') === color('blue')" ) ).toBe( false );
    expect( ev( "color('red', 0.5) === color('red')" ) ).toBe( false );
    expect( ev( "color('red') === vec4(1, 0, 0, 1)" ) ).toBe( true );
    expect( ev( "color('#FF0000') === rgb(255, 0, 0)" ) ).toBe( true );
    // Type conversions: vec3(1.0) === vec4(1.0) は型が違う → false (Operator rules)
    expect( ev( "vec3(1.0) === vec4(1.0)" ) ).toBe( false );
    expect( ev( "vec3(1.0) !== vec4(1.0)" ) ).toBe( true );
    expect( ev( "vec2(1, 2) === 1" ) ).toBe( false );
    expect( ev( "vec2(1, 2) === '(1, 2)'" ) ).toBe( false );
    // NaN 成分は JavaScript の === と同じく不一致
    expect( ev( "vec2(${n}, 0) === vec2(${n}, 0)", { n: NaN } ) ).toBe( false );
    // Array は参照比較 (JavaScript の規則)。ベクトルとも一致しない
    expect( ev( "${a} === ${a}", { a: [ 1, 2 ] } ) ).toBe( true );
    expect( ev( "${a} === ${b}", { a: [ 1, 2 ], b: [ 1, 2 ] } ) ).toBe( false );
    expect( ev( "[1, 2] === [1, 2]" ) ).toBe( false );
    expect( ev( "${c} === color('#FF0000')", { c: [ 1, 0, 0, 1 ] } ) ).toBe( false );
    expect( ev( "vec2(1, 2) === ${a}", { a: [ 1, 2 ] } ) ).toBe( false );
    expect( ev( "vec2(1, 2) !== ${a}", { a: [ 1, 2 ] } ) ).toBe( true );
    expect( ev( "${a} === ${b}", { a: [], b: [] } ) ).toBe( false );
    // 条件分岐での利用
    const style = Tiles3DStyle.fromJson( {
        defines: { c: "color('red')" },
        color: { conditions: [ [ "${c} === color('red')", "color('lime')" ], [ "true", "color('blue')" ] ] },
    } );
    expect( style.evaluate( {} ).color ).toEqual( [ 0, 1, 0, 1 ] );
} );


// String conversions の表のうち vec2(1, 2) → "(1, 2)" と RegExp('a') → "/a/" は表どおり。他は JavaScript の規則に従う。
// 表の Array 例 [0, 1, 2] → "[0, 1, 2]" は本文 "All other types follow JavaScript conventions" と食い違うので本文を優先し、Array は String() のまま ("0,1,2")
test( "Tiles3DStyleExpression converts vectors to '(x, y, …)' and Arrays by the JavaScript rules", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // .toString()
    expect( ev( "vec2(1, 2).toString()" ) ).toBe( "(1, 2)" );
    expect( ev( "vec3(1, 2, 3).toString()" ) ).toBe( "(1, 2, 3)" );
    expect( ev( "vec4(1, 2, 3, 4).toString()" ) ).toBe( "(1, 2, 3, 4)" );
    expect( ev( "color('red').toString()" ) ).toBe( "(1, 0, 0, 1)" );
    expect( ev( "vec2(0.5, ${n}).toString()", { n: NaN } ) ).toBe( "(0.5, NaN)" );
    expect( ev( "regExp('a').toString()" ) ).toBe( "/a/" );
    expect( ev( "regExp('a', 'i').toString()" ) ).toBe( "/a/i" );
    // 暗黙の変換: + の連結、String()、バッククォートの文字列
    expect( ev( "'v=' + vec2(1, 2)" ) ).toBe( "v=(1, 2)" );
    expect( ev( "color('red') + ''" ) ).toBe( "(1, 0, 0, 1)" );
    expect( ev( "String(vec3(1, 2, 3))" ) ).toBe( "(1, 2, 3)" );
    expect( ev( "String(color('red', 0.5))" ) ).toBe( "(1, 0, 0, 0.5)" );
    expect( ev( "`${c}`", { c: ev( "vec2(1, 2)" ) } ) ).toBe( "(1, 2)" );
    expect( Tiles3DStyle.fromJson( { defines: { c: "vec2(1, 2)" }, show: "`${c}` === '(1, 2)'" } ).evaluate( {} ).show ).toBe( true );
    // Array は JavaScript の String()
    expect( ev( "String(${a})", { a: [ 0, 1, 2 ] } ) ).toBe( "0,1,2" );
    expect( ev( "String([0, 1, 2])" ) ).toBe( "0,1,2" );
    expect( ev( "'' + [1, [2, 3]]" ) ).toBe( "1,2,3" );
    expect( ev( "`${a}`", { a: [ "x", "y" ] } ) ).toBe( "x,y" );
    // toString は引数を取らず、ベクトルと RegExp 以外には無い
    expect( () => ev( "vec2(1, 2).toString(1)" ) ).toThrow( /invalid arguments to 'toString'/ );
    for ( const [ src, props ] of [
        [ "${a}.toString()", { a: [ 1, 2 ] } ], [ "[1, 2].toString()", {} ], [ "'abc'.toString()", {} ],
        [ "${n}.toString()", { n: 5 } ], [ "${o}.toString()", { o: { toString: 1 } } ], [ "${u}.toString()", {} ],
    ] ) {
        expect( () => ev( src, props ) ).toThrow( /unsupported method '.toString\(\)'/ );
    }
} );



// ES 6 では `${ }` の中は式なので `.` / `[` の前後と内側の空白は区切りにすぎず、`${feature . name}` も `${feature.name}` と同じ名前に解決する
test( "Tiles3DStyleExpression allows whitespace between the feature prefix and the accessor", () => {
    const props = { name: "Tower", "feature . name": "spaced", featureType: "Building", feature_id: 7, feature: "self" };

    for ( const src of [ "${feature . name}", "${feature .name}", "${feature. name}",
                         "${feature  .  name}", "${feature\t.\tname}", "${feature ['name']}" ] ) {
        expect( Tiles3DStyleExpression.parse( src ).evaluate( props ) ).toBe( "Tower" );
    }

    // 空白の無い正規形も同じ名前に解決する
    expect( Tiles3DStyleExpression.parse( "${feature['name']}" ).evaluate( props ) ).toBe( "Tower" );

    // `${` `}` の内側の空白
    expect( Tiles3DStyleExpression.parse( "${ feature.name }" ).evaluate( props ) ).toBe( "Tower" );
    expect( Tiles3DStyleExpression.parse( "${ name }" ).evaluate( props ) ).toBe( "Tower" );
} );



// ---- color(): 引数なし / alpha 付き hex ----

test( "Tiles3DStyleExpression color() without arguments is white", () => {
    expect( Tiles3DStyleExpression.parse( "color()" ).evaluate( {} ) ).toEqual( [ 1, 1, 1, 1 ] );
} );


test( "Tiles3DStyleExpression parses alpha in #rgba and #rrggbbaa hex colors", () => {
    expect( Tiles3DStyleExpression.parse( "color('#ff000080')" ).evaluate( {} ) ).toEqual( [ 1, 0, 0, 128 / 255 ] );
    expect( Tiles3DStyleExpression.parse( "color('#f008')" ).evaluate( {} ) ).toEqual( [ 1, 0, 0, 0x88 / 255 ] );
    expect( Tiles3DStyleExpression.parse( "color('#ff0000ff')" ).evaluate( {} ) ).toEqual( [ 1, 0, 0, 1 ] );
    // 第 2 引数の alpha は hex の alpha より優先する
    expect( Tiles3DStyleExpression.parse( "color('#ff000080', 0.25)" ).evaluate( {} ) ).toEqual( [ 1, 0, 0, 0.25 ] );
    expect( () => Tiles3DStyleExpression.parse( "color('#ff00')" ).evaluate( {} ) ).not.toThrow();
    expect( () => Tiles3DStyleExpression.parse( "color('#ff000')" ).evaluate( {} ) ).toThrow();
    expect( () => Tiles3DStyleExpression.parse( "color('#gg0000')" ).evaluate( {} ) ).toThrow();
} );



// Styling「Types」: "Colors derive from CSS3 Colors"。color() の文字列は CSS3 Color 4.2 の関数表記も受ける。
// 期待値は CSS3 Color の表と 4.2.4 の HSL→RGB の式から手で計算した。
test( "Tiles3DStyleExpression color() accepts CSS3 rgb() / rgba() / hsl() / hsla() strings", () => {
    const ev = ( src ) => Tiles3DStyleExpression.parse( src ).evaluate( {} );
    const close = ( actual, expected ) => {
        expect( actual ).toHaveLength( 4 );
        actual.forEach( ( v, i ) => expect( v ).toBeCloseTo( expected[i], 12 ) );
    };
    // 4.2.1 rgb: 整数 0..255、または百分率 0%..100%
    expect( ev( "color('rgb(255,0,0)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('rgb(100%,0%,0%)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('rgb(150,150,150)')" ) ).toEqual( [ 150 / 255, 150 / 255, 150 / 255, 1 ] );
    close( ev( "color('rgb(12.5%, 50%, 0.5%)')" ), [ 0.125, 0.5, 0.005 ] .concat( 1 ) );
    // 4.2.1 の例: 範囲外は切り詰める (rgb(300,0,0) と rgb(255,-10,0) は rgb(255,0,0)、rgb(110%,0%,0%) は rgb(100%,0%,0%))
    expect( ev( "color('rgb(300,0,0)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('rgb(255,-10,0)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('rgb(110%, 0%, 0%)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    // 4.2.2 rgba: 4 つ目は <alphavalue>、0.0..1.0 の外は clamp
    expect( ev( "color('rgba(150,150,150,0.35)')" ) ).toEqual( [ 150 / 255, 150 / 255, 150 / 255, 0.35 ] );
    expect( ev( "color('rgba(255, 0, 0, 0.5)')" ) ).toEqual( [ 1, 0, 0, 0.5 ] );
    expect( ev( "color('rgba(300, -1, 0, 2)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('rgba(0, 0, 0, -0.5)')" ) ).toEqual( [ 0, 0, 0, 0 ] );
    expect( ev( "color('rgba(100%, 50%, 0%, .5)')" ) ).toEqual( [ 1, 0.5, 0, 0.5 ] );
    // 4.2.4 hsl: 色相は度 (360 で折り返す。-120 = 240、480 = 120)、彩度・明度は百分率
    expect( ev( "color('hsl(0, 100%, 50%)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('hsl(120, 100%, 50%)')" ) ).toEqual( [ 0, 1, 0, 1 ] );
    expect( ev( "color('hsl(240, 100%, 50%)')" ) ).toEqual( [ 0, 0, 1, 1 ] );
    expect( ev( "color('hsl(-120, 100%, 50%)')" ) ).toEqual( [ 0, 0, 1, 1 ] );
    expect( ev( "color('hsl(480, 100%, 50%)')" ) ).toEqual( [ 0, 1, 0, 1 ] );
    expect( ev( "color('hsl(0, 0%, 100%)')" ) ).toEqual( [ 1, 1, 1, 1 ] );
    expect( ev( "color('hsl(0, 0%, 50%)')" ) ).toEqual( [ 0.5, 0.5, 0.5, 1 ] );
    // hsl(400, 50%, 50%) = hsl(40, 50%, 50%): m2 = 0.75, m1 = 0.25 → (0.75, 0.25 + 0.5 * 40/60, 0.25)
    close( ev( "color('hsl(400, 50%, 50%)')" ), [ 0.75, 0.25 + 0.5 * 40 / 60, 0.25, 1 ] );
    // 彩度・明度の範囲外は切り詰める (150% → 100%、-10% → 0%)
    expect( ev( "color('hsl(120, 150%, 50%)')" ) ).toEqual( [ 0, 1, 0, 1 ] );
    expect( ev( "color('hsl(120, -10%, 50%)')" ) ).toEqual( [ 0.5, 0.5, 0.5, 1 ] );
    // 4.2.5 hsla
    expect( ev( "color('hsla(120, 100%, 50%, 0.25)')" ) ).toEqual( [ 0, 1, 0, 0.25 ] );
    expect( ev( "color('hsla(120, 100%, 50%, -0.5)')" ) ).toEqual( [ 0, 1, 0, 0 ] );
    // 空白と大文字小文字 (CSS の関数名は大文字小文字を区別しない)
    expect( ev( "color(' rgb( 255 , 0 , 0 ) ')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('RGB(255,0,0)')" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color('HSLA(120,100%,50%,1)')" ) ).toEqual( [ 0, 1, 0, 1 ] );
    // color() の第 2 引数の alpha は文字列の alpha より優先する (hex と同じ)
    expect( ev( "color('rgba(255,0,0,0.5)', 0.25)" ) ).toEqual( [ 1, 0, 0, 0.25 ] );
    expect( ev( "color('rgb(255,0,0)', 0.25)" ) ).toEqual( [ 1, 0, 0, 0.25 ] );
    // 16 進と色名も読める
    expect( ev( "color('#00ff00')" ) ).toEqual( [ 0, 1, 0, 1 ] );
    expect( ev( "color('lime')" ) ).toEqual( [ 0, 1, 0, 1 ] );
    // 4.2.3 transparent は rgba(0,0,0,0)。第 2 引数の alpha は他の色名と同じく優先する
    expect( ev( "color('transparent')" ) ).toEqual( [ 0, 0, 0, 0 ] );
    expect( ev( "color('TRANSPARENT')" ) ).toEqual( [ 0, 0, 0, 0 ] );
    expect( ev( "color(' Transparent ')" ) ).toEqual( [ 0, 0, 0, 0 ] );
    expect( ev( "color('transparent', 0.5)" ) ).toEqual( [ 0, 0, 0, 0.5 ] );

    // 不正な文字列は例外 (feature は既定の色に落ちる)
    for ( const s of [
        "rgb(1,2)", "rgb(1,2,3,4)", "rgba(1,2,3)", "rgba(1,2,3,4,5)", "rgb(1,2,3", "rgb 255,0,0)", "rgb (255,0,0)",
        "rgb(1.5, 0, 0)", "rgb(100%, 0, 0)", "rgb(a, b, c)", "rgb(,,)", "rgb(255 0 0)", "rgb(255 0 0 / 50%)",
        "rgba(255,0,0,50%)", "rgba(255,0,0,)", "hsl(120, 50, 50)", "hsl(120%, 50%, 50%)", "hsl(120, 50%, 50%, 1)",
        "hsla(120, 50%, 50%)", "hsl()", "rgb()", "", " ", "🏠", "rgb(🏠,0,0)", "notacolor",
    ] ) {
        expect( () => Tiles3DStyleExpression.parse( "color(${c})" ).evaluate( { c: s } ) ).toThrow();
    }
    // 建物年代の色分け (築年が欠けた建物は半透明の灰)
    const agemap = Tiles3DStyle.fromJson( { color: { conditions: [
        [ "(${y} === undefined || ${y} === null || Number(${y}) < 1000)", "color('rgba(150,150,150,0.35)')" ],
        [ "Number(${y}) <= 1981", "color('#d7301f')" ],
        [ "true", "color('#4393c3')" ],
    ] } } );
    expect( agemap.evaluate( {} ).color ).toEqual( [ 150 / 255, 150 / 255, 150 / 255, 0.35 ] );
    expect( agemap.evaluate( { y: 1970 } ).color ).toEqual( [ 0xd7 / 255, 0x30 / 255, 0x1f / 255, 1 ] );
    expect( Tiles3DStyle.fromJson( { color: "color('rgba(255, 0, 0, 0.5)')" } ).evaluate( {} ).color ).toEqual( [ 1, 0, 0, 0.5 ] );
} );



// ---- トークナイザ: 数値リテラルと文字列の escape ----

test( "Tiles3DStyleExpression rejects malformed number literals instead of evaluating to NaN", () => {
    expect( () => Tiles3DStyleExpression.parse( "1.2.3" ) ).toThrow();
    expect( () => Tiles3DStyleExpression.parse( "1e" ) ).toThrow();
    expect( Tiles3DStyleExpression.parse( "1.5e2" ).evaluate( {} ) ).toBe( 150 );
    expect( Tiles3DStyleExpression.parse( ".5" ).evaluate( {} ) ).toBe( 0.5 );
} );


test( "Tiles3DStyleExpression turns \\n \\t \\r escapes in string literals into characters", () => {
    expect( Tiles3DStyleExpression.parse( "'a\\nb'" ).evaluate( {} ) ).toBe( "a\nb" );
    expect( Tiles3DStyleExpression.parse( "'a\\tb'" ).evaluate( {} ) ).toBe( "a\tb" );
    expect( Tiles3DStyleExpression.parse( "'a\\rb'" ).evaluate( {} ) ).toBe( "a\rb" );
    // 表にない escape はその文字そのまま (引用符・バックスラッシュ)
    expect( Tiles3DStyleExpression.parse( "'it\\'s'" ).evaluate( {} ) ).toBe( "it's" );
    expect( Tiles3DStyleExpression.parse( "'a\\\\b'" ).evaluate( {} ) ).toBe( "a\\b" );
} );



// ---- regExp(): 同じ pattern の使い回し ----

test( "Tiles3DStyleExpression reuses the RegExp for the same pattern and flags", () => {
    const expr = Tiles3DStyleExpression.parse( "regExp('^a', 'i')" );
    expect( expr.evaluate( {} ) ).toBe( expr.evaluate( {} ) );
    expect( Tiles3DStyleExpression.parse( "regExp('^a')" ).evaluate( {} ) ).toBe( Tiles3DStyleExpression.parse( "regExp('^a')" ).evaluate( {} ) );
    // flags が違えば別のオブジェクト
    expect( Tiles3DStyleExpression.parse( "regExp('^a', 'i')" ).evaluate( {} ) )
        .not.toBe( Tiles3DStyleExpression.parse( "regExp('^a')" ).evaluate( {} ) );
    // g / y は lastIndex を持つので共有しない
    expect( Tiles3DStyleExpression.parse( "regExp('a', 'g')" ).evaluate( {} ) )
        .not.toBe( Tiles3DStyleExpression.parse( "regExp('a', 'g')" ).evaluate( {} ) );
    // 共有しても test() の結果が feature 間で変わらない
    const re = Tiles3DStyleExpression.parse( "regExp('^Chest').test(${c})" );
    expect( [ "Chester", "Chester", "Delaware", "Chester" ].map( c => re.evaluate( { c } ) ) ).toEqual( [ true, true, false, true ] );
} );



// ---- ${name} は own property だけを読む ----

test( "Tiles3DStyleExpression does not read inherited Object.prototype properties via ${name}", () => {
    expect( Tiles3DStyleExpression.parse( "${constructor}" ).evaluate( {} ) ).toBeUndefined();
    expect( Tiles3DStyleExpression.parse( "${toString}" ).evaluate( {} ) ).toBeUndefined();
    expect( Tiles3DStyleExpression.parse( "${constructor}" ).evaluate( { constructor: "own" } ) ).toBe( "own" );
    expect( Tiles3DStyleExpression.parse( "${a}" ).evaluate( Object.assign( Object.create( null ), { a: 1 } ) ) ).toBe( 1 );

    const style = Tiles3DStyle.fromJson( { color: "${constructor} === 1 ? color('red') : color('blue')" } );
    expect( style.evaluate( {} ).color ).toEqual( [ 0, 0, 1, 1 ] );
    expect( style.evaluate( { constructor: 1 } ).color ).toEqual( [ 1, 0, 0, 1 ] );
} );



test( "Tiles3DStyleExpression evaluates isNaN and isFinite (Styling Number)", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // Styling Semantics の例 `isNaN(0.0)`
    expect( ev( "isNaN(0.0)" ) ).toBe( false );
    expect( ev( "isNaN(${h})", { h: NaN } ) ).toBe( true );
    expect( ev( "isFinite(1.5)" ) ).toBe( true );
    expect( ev( "isFinite(${h})", { h: Infinity } ) ).toBe( false );
    expect( ev( "isFinite(${h})", { h: -Infinity } ) ).toBe( false );
    expect( ev( "isFinite(${h})", { h: NaN } ) ).toBe( false );
    // 引数は Number だけ (isNaN(testValue : Number))。暗黙に数値へ変換しない (Type conversions)
    for ( const value of [ undefined, null, "abc", "12", "", true, [ 1, 2 ] ] ) {
        expect( () => ev( "isNaN(${h})", { h: value } ) ).toThrow( "invalid arguments to 'isNaN' (expects a number)" );
        expect( () => ev( "isFinite(${h})", { h: value } ) ).toThrow( "invalid arguments to 'isFinite' (expects a number)" );
    }
    expect( ev( "isNaN(Number(${h}))", { h: "abc" } ) ).toBe( true );
    // PLATEAU VIEW 2.0 の欠損吸収の形
    const src = "((${X} === '' || ${X} === null || isNaN(Number(${X}))) ? 1 : Number(${X}))";
    expect( ev( src, { X: "" } ) ).toBe( 1 );
    expect( ev( src, { X: null } ) ).toBe( 1 );
    expect( ev( src, { X: "abc" } ) ).toBe( 1 );
    expect( ev( src, { X: "7.5" } ) ).toBe( 7.5 );
} );


test( "Tiles3DStyleExpression evaluates the single-argument built-in functions on numbers", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "abs(-2.5)" ) ).toBe( 2.5 );
    expect( ev( "sqrt(9)" ) ).toBe( 3 );
    expect( ev( "sqrt(-1)" ) ).toBeNaN();               // "Returns NaN when x < 0"
    expect( ev( "cos(0)" ) ).toBe( 1 );
    expect( ev( "sin(0)" ) ).toBe( 0 );
    expect( ev( "tan(0)" ) ).toBe( 0 );
    expect( ev( "acos(1)" ) ).toBe( 0 );
    expect( ev( "asin(1)" ) ).toBeCloseTo( 1.5707963267948966, 12 );
    expect( ev( "atan(1)" ) ).toBeCloseTo( 0.7853981633974483, 12 );
    expect( ev( "radians(180)" ) ).toBeCloseTo( 3.141592653589793, 12 );
    expect( ev( "degrees(3.141592653589793)" ) ).toBeCloseTo( 180, 10 );
    expect( ev( "sign(-3)" ) ).toBe( -1 );
    expect( ev( "sign(0)" ) ).toBe( 0 );
    expect( ev( "sign(4)" ) ).toBe( 1 );
    expect( ev( "floor(1.7)" ) ).toBe( 1 );
    expect( ev( "floor(-1.2)" ) ).toBe( -2 );
    expect( ev( "ceil(1.2)" ) ).toBe( 2 );
    expect( ev( "ceil(-1.7)" ) ).toBe( -1 );
    expect( ev( "round(1.4)" ) ).toBe( 1 );
    expect( ev( "round(1.6)" ) ).toBe( 2 );
    expect( ev( "exp(0)" ) ).toBe( 1 );
    expect( ev( "exp(1)" ) ).toBeCloseTo( 2.718281828459045, 12 );
    expect( ev( "log(1)" ) ).toBe( 0 );
    expect( ev( "exp2(3)" ) ).toBe( 8 );
    expect( ev( "log2(8)" ) ).toBe( 3 );
    expect( ev( "fract(2.75)" ) ).toBe( 0.75 );
    expect( ev( "fract(-0.25)" ) ).toBe( 0.75 );         // x - floor(x)
    expect( ev( "length(-3)" ) ).toBe( -3 );             // "If x is a number, length returns x"
    expect( ev( "normalize(-3)" ) ).toBe( 1 );           // "When x is a number, normalize returns 1.0"
} );


test( "Tiles3DStyleExpression evaluates the multi-argument built-in functions on numbers", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "atan2(1, 1)" ) ).toBeCloseTo( 0.7853981633974483, 12 );
    expect( ev( "atan2(1, -1)" ) ).toBeCloseTo( 2.356194490192345, 12 );
    expect( ev( "pow(2, 10)" ) ).toBe( 1024 );
    expect( ev( "min(3, -2)" ) ).toBe( -2 );
    expect( ev( "max(3, -2)" ) ).toBe( 3 );
    expect( ev( "clamp(5, 0, 2)" ) ).toBe( 2 );
    expect( ev( "clamp(-5, 0, 2)" ) ).toBe( 0 );
    expect( ev( "clamp(1.5, 0, 2)" ) ).toBe( 1.5 );
    expect( ev( "mix(20.0, 40.0, 0.25)" ) ).toBe( 25 );
    expect( ev( "distance(1, 3)" ) ).toBe( -2 );         // length(x - y) で、length(Number) は x
    expect( ev( "dot(2, 3)" ) ).toBe( 6 );
    // 入れ子と式の引数
    expect( ev( "max(abs(${a}), sqrt(${b}))", { a: -2, b: 16 } ) ).toBe( 4 );
} );


test( "Tiles3DStyleExpression applies the built-in functions component-wise to vectors and colors", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // "For vector arguments the function is applied component-wise"
    expect( ev( "abs(vec2(-1, 2))" ) ).toEqual( [ 1, 2 ] );
    expect( ev( "floor(vec3(1.5, -1.5, 2.9))" ) ).toEqual( [ 1, -2, 2 ] );
    expect( ev( "fract(vec4(1.25, 2.5, 3.75, -0.5))" ) ).toEqual( [ 0.25, 0.5, 0.75, 0.5 ] );
    expect( ev( "pow(vec2(2, 3), vec2(3, 2))" ) ).toEqual( [ 8, 9 ] );
    expect( ev( "atan2(vec2(0, 1), vec2(1, 0))" ) ).toEqual( [ 0, Math.PI / 2 ] );
    // min / max / clamp / mix は vec と Number の組も受ける
    expect( ev( "min(vec3(1, 5, 3), vec3(4, 2, 3))" ) ).toEqual( [ 1, 2, 3 ] );
    expect( ev( "min(vec3(1, 5, 3), 2)" ) ).toEqual( [ 1, 2, 2 ] );
    expect( ev( "max(vec4(1, 5, 3, 0), 2)" ) ).toEqual( [ 2, 5, 3, 2 ] );
    expect( ev( "clamp(vec3(-1, 0.5, 2), 0, 1)" ) ).toEqual( [ 0, 0.5, 1 ] );
    expect( ev( "clamp(vec2(-1, 5), vec2(0, 1), vec2(1, 3))" ) ).toEqual( [ 0, 3 ] );
    expect( ev( "mix(vec2(0, 10), vec2(10, 20), 0.5)" ) ).toEqual( [ 5, 15 ] );
    expect( ev( "mix(vec2(0, 10), vec2(10, 20), vec2(0, 1))" ) ).toEqual( [ 0, 20 ] );
    // 色は vec4 (Styling Color: "Colors are equivalent to the vec4 type and share the same functions")
    expect( ev( "abs(color('red'))" ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "min(color('white'), 0.5)" ) ).toEqual( [ 0.5, 0.5, 0.5, 0.5 ] );
    expect( ev( "mix(color('red'), color('blue'), 0.5)" ) ).toEqual( [ 0.5, 0, 0.5, 1 ] );
    // 戻り値はベクトル (成分名で読める) で、引数のベクトルを書き換えない
    expect( ev( "abs(vec2(-1, 2)).x" ) ).toBe( 1 );
    const style = Tiles3DStyle.fromJson( { defines: { v: "vec2(-1, -2)" }, show: "abs(${v}) === vec2(1, 2) && ${v} === vec2(-1, -2)" } );
    expect( style.evaluate( {} ).show ).toBe( true );
} );


test( "Tiles3DStyleExpression evaluates length / distance / normalize / dot / cross on vectors", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "length(vec2(3, 4))" ) ).toBe( 5 );
    expect( ev( "length(vec4(1, 2, 2, 4))" ) ).toBe( 5 );
    expect( ev( "distance(vec3(1, 1, 1), vec3(3, 4, 7))" ) ).toBe( 7 );
    expect( ev( "normalize(vec3(0, 3, 4))" ) ).toEqual( [ 0, 0.6, 0.8 ] );
    expect( ev( "normalize(vec3(0, 3, 4)).z" ) ).toBe( 0.8 );
    expect( ev( "dot(vec3(1, 2, 3), vec3(4, 5, 6))" ) ).toBe( 32 );
    expect( ev( "cross(vec3(1, 0, 0), vec3(0, 1, 0))" ) ).toEqual( [ 0, 0, 1 ] );
    expect( ev( "cross(vec3(2, 3, 4), vec3(5, 6, 7))" ) ).toEqual( [ -3, 6, -3 ] );
    expect( ev( "cross(vec3(2, 3, 4), vec3(5, 6, 7)) === vec3(-3, 6, -3)" ) ).toBe( true );
} );


test( "Tiles3DStyleExpression checks the argument count and types of the built-in functions", () => {
    // 引数の数は仕様のシグネチャと一致しなければパース時にエラー
    for ( const src of [ "abs()", "abs(1, 2)", "pow(2)", "min(1)", "clamp(1, 2)", "mix(1, 2)",
                         "cross(${a})", "isNaN()", "isFinite(1, 2)", "atan2(1)" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow( /argument/ );
    }
    // 大文字小文字は区別する (仕様の関数名のみ)
    expect( () => Tiles3DStyleExpression.parse( "Abs(1)" ) ).toThrow( /unsupported function/ );

    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // シグネチャに無い組み合わせのベクトルは評価時にエラー (NaN の色を黙って返さない)
    expect( () => ev( "pow(vec2(1, 2), 2)" ) ).toThrow( /invalid arguments to 'pow'/ );
    expect( () => ev( "min(2, vec2(1, 2))" ) ).toThrow( /invalid arguments to 'min'/ );
    expect( () => ev( "min(vec2(1, 2), vec3(1, 2, 3))" ) ).toThrow( /invalid arguments/ );
    expect( () => ev( "clamp(vec2(1, 2), 0, vec2(1, 2))" ) ).toThrow( /invalid arguments/ );
    expect( () => ev( "dot(vec2(1, 2), 1)" ) ).toThrow( /invalid arguments/ );
    expect( () => ev( "distance(vec2(1, 2), vec3(1, 2, 3))" ) ).toThrow( /invalid arguments/ );
    expect( () => ev( "cross(vec2(1, 2), vec2(1, 2))" ) ).toThrow( /vec3/ );
    expect( () => ev( "cross(color('red'), color('red'))" ) ).toThrow( /vec3/ );
    expect( () => ev( "cross(1, 2)" ) ).toThrow( /vec3/ );
    // Array はベクトルではない (PLATEAU の多値属性、プロパティの数値配列、配列リテラル)
    expect( () => ev( "abs(${usage})", { usage: [ "402" ] } ) ).toThrow( /invalid arguments to 'abs'/ );
    expect( () => ev( "abs(${a})", { a: [ 1 ] } ) ).toThrow( /invalid arguments/ );
    expect( () => ev( "abs(${a})", { a: [ -1, 2 ] } ) ).toThrow( /invalid arguments to 'abs'/ );
    expect( () => ev( "length(${a})", { a: [ 3, 4 ] } ) ).toThrow( /invalid arguments to 'length'/ );
    expect( () => ev( "length([3, 4])" ) ).toThrow( /invalid arguments to 'length'/ );
    expect( () => ev( "length(${a})", { a: [ 1, 2, 3, 4, 5 ] } ) ).toThrow( /invalid arguments/ );
    expect( () => ev( "min(vec2(1, 2), ${a})", { a: [ 1, 2 ] } ) ).toThrow( /invalid arguments to 'min'/ );
    expect( () => ev( "cross(${a}, vec3(1, 0, 0))", { a: [ 0, 1, 0 ] } ) ).toThrow( /vec3/ );
    // Number でも vec でもない値は数値へ変換せずにエラー (Type conversions)
    for ( const value of [ undefined, null, "-3", "", true ] ) {
        expect( () => ev( "abs(${h})", { h: value } ) ).toThrow( /invalid arguments to 'abs'/ );
        expect( () => ev( "max(${h}, 1)", { h: value } ) ).toThrow( /invalid arguments to 'max'/ );
        expect( () => ev( "max(1, ${h})", { h: value } ) ).toThrow( /invalid arguments to 'max'/ );
        expect( () => ev( "min(vec2(1, 2), ${h})", { h: value } ) ).toThrow( /invalid arguments to 'min'/ );
        expect( () => ev( "normalize(${h})", { h: value } ) ).toThrow( /invalid arguments to 'normalize'/ );
        expect( () => ev( "length(${h})", { h: value } ) ).toThrow( /invalid arguments to 'length'/ );
        expect( () => ev( "dot(${h}, 1)", { h: value } ) ).toThrow( /invalid arguments to 'dot'/ );
    }
    expect( ev( "abs(Number(${h}))", { h: "-3" } ) ).toBe( 3 );
    expect( ev( "normalize(${h})", { h: NaN } ) ).toBeNaN();
} );


// Styling「Color」「RegExp」のシグネチャ。数値の文字列などを暗黙に変換しない (Type conversions)
test( "Tiles3DStyleExpression checks the argument types of the color and RegExp functions", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "rgb(${r}, 0, 0)", { r: 255 } ) ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ev( "color(${c}, ${a})", { c: "red", a: 0.5 } ) ).toEqual( [ 1, 0, 0, 0.5 ] );
    expect( ev( "regExp(${p}, ${f}).test(${s})", { p: "^a", f: "i", s: "Abc" } ) ).toBe( true );
    expect( ev( "regExp('(\\\\d+)').exec(${s})", { s: "No. 42" } ) ).toBe( "42" );
    for ( const [ src, props, name ] of [
        [ "rgb(${r}, 0, 0)", { r: "255" }, "rgb" ],
        [ "rgb(${r}, 0, 0)", { r: undefined }, "rgb" ],
        [ "rgb(0, 0)", {}, "rgb" ],
        [ "rgba(0, 0, 0, ${a})", { a: null }, "rgba" ],
        [ "rgba(0, 0, 0)", {}, "rgba" ],
        [ "hsl(${h}, 1, 0.5)", { h: true }, "hsl" ],
        [ "hsla(0, 1, 0.5, ${a})", { a: "0.5" }, "hsla" ],
        [ "color(${c})", { c: undefined }, "color" ],
        [ "color(${c})", { c: [ "red" ] }, "color" ],
        [ "color(${c})", { c: 0xff0000 }, "color" ],
        [ "color('red', ${a})", { a: "0.5" }, "color" ],
        [ "color('red', 0.5, 1)", {}, "color" ],
        [ "regExp(${p})", { p: undefined }, "regExp" ],
        [ "regExp(${p})", { p: 4 }, "regExp" ],
        [ "regExp('a', ${f})", { f: null }, "regExp" ],
        [ "regExp('a').test(${s})", { s: undefined }, "test" ],
        [ "regExp('a').test(${s})", { s: [ "a" ] }, "test" ],
        [ "regExp('a').test()", {}, "test" ],
        [ "regExp('4').exec(${s})", { s: 42 }, "exec" ],
    ] ) {
        expect( () => ev( src, props ) ).toThrow( `invalid arguments to '${name}'` );
    }
} );


test( "Tiles3DStyleExpression reads feature subproperties with dot and bracket notation (spec examples)", () => {
    const ev = ( src, props ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    const address = { address: { street: "Example street", city: "Example city" } };
    expect( ev( "${address.street} === 'Example street'", address ) ).toBe( true );
    expect( ev( "${address['street']} === 'Example street'", address ) ).toBe( true );
    expect( ev( "${address.city} === 'Example city'", address ) ).toBe( true );
    expect( ev( "${address['city']} === 'Example city'", address ) ).toBe( true );

    // 最上位の "address.street" と入れ子の address.street が両方あるとき
    const both = { "address.street": "Maple Street", address: { street: "Oak Street" } };
    expect( ev( "${address.street}", both ) ).toBe( "Oak Street" );
    expect( ev( "${feature.address.street}", both ) ).toBe( "Oak Street" );
    expect( ev( "${feature['address'].street}", both ) ).toBe( "Oak Street" );
    expect( ev( "${feature['address.street']}", both ) ).toBe( "Maple Street" );

    // 名前が feature のプロパティ
    expect( ev( "${feature} === 'building'", { feature: "building" } ) ).toBe( true );
    expect( ev( "${feature.feature} === 'building'", { feature: "building" } ) ).toBe( true );

    // 配列の添字
    const temperatures = { temperatures: { scale: "fahrenheit", values: [ 70, 80, 90 ] } };
    expect( ev( "${temperatures['scale']} === 'fahrenheit'", temperatures ) ).toBe( true );
    expect( ev( "${temperatures.values[0]} === 70", temperatures ) ).toBe( true );
    expect( ev( "${temperatures['values'][0]} === 70", temperatures ) ).toBe( true );
    expect( ev( "${temperatures['values'][2]}", temperatures ) ).toBe( 90 );
} );


test( "Tiles3DStyleExpression applies dot and bracket notation to any expression (Semantics, Vector usage)", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // Styling Color: color('red').x, color('red').r, color('red')[0] はすべて 1.0
    expect( ev( "color('red').x" ) ).toBe( 1.0 );
    expect( ev( "color('red').r" ) ).toBe( 1.0 );
    expect( ev( "color('red')[0]" ) ).toBe( 1.0 );
    expect( ev( "color('red').g" ) ).toBe( 0 );
    expect( ev( "color('red', 0.5).a" ) ).toBe( 0.5 );
    expect( ev( "color('red', 0.5).w" ) ).toBe( 0.5 );
    expect( ev( "color('blue')[2]" ) ).toBe( 1 );
    // Semantics: building.name / building['name'] / temperatures[1]
    expect( ev( "${building}.name", { building: { name: "Tower" } } ) ).toBe( "Tower" );
    expect( ev( "${building}['name']", { building: { name: "Tower" } } ) ).toBe( "Tower" );
    expect( ev( "${temperatures}[1]", { temperatures: [ 70, 80 ] } ) ).toBe( 80 );
    // 添字は式でもよい
    expect( ev( "${a}[${i} + 1]", { a: [ "x", "y", "z" ], i: 1 } ) ).toBe( "z" );
    expect( ev( "${a}[${k}]", { a: { "bldg:x": 5 }, k: "bldg:x" } ) ).toBe( 5 );
    // 変数のアクセスと後置のアクセスは混ぜられる
    expect( ev( "${a.b}[0].c", { a: { b: [ { c: 7 } ] } } ) ).toBe( 7 );
    // 正規表現のメソッド呼び出しも読める
    expect( ev( "regExp('a').test('abc')" ) ).toBe( true );
} );


test( "Tiles3DStyleExpression keeps reading colon names without brackets and with feature['…']", () => {
    const ev = ( src, props ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    const props = { "bldg:measuredHeight": 12, "bldg:x": { "uro:y": [ "a", "b" ] }, attributes: { "gml:id": "G1" } };
    expect( ev( "${bldg:measuredHeight}", props ) ).toBe( 12 );
    expect( ev( "${feature['bldg:measuredHeight']}", props ) ).toBe( 12 );
    expect( ev( "${feature['bldg:x']['uro:y'][1]}", props ) ).toBe( "b" );
    expect( ev( "${bldg:x['uro:y'][0]}", props ) ).toBe( "a" );
    // ドットの後ろのコロン入りの名前もブラケット無しで読む (`${bldg:…}` と同じ寛容さ)
    expect( ev( "${attributes.gml:id}", props ) ).toBe( "G1" );
    // 空白は許容する
    expect( ev( "${ attributes . gml:id }", props ) ).toBe( "G1" );
    expect( ev( "${attributes [ 'gml:id' ] }", props ) ).toBe( "G1" );
} );


test( "Tiles3DStyleExpression evaluates the PLATEAU VIEW 2.0 landslide expression on 1.0 and 1.1 attributes", () => {
    const src = "${attributes['uro:BuildingLandSlideRiskAttribute'][0][\"uro:description_code\"]} === \"1\"";
    const ev = ( props ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // 1.0 b3dm の Batch Table: attributes は入れ子のオブジェクト
    expect( ev( { attributes: { "uro:BuildingLandSlideRiskAttribute": [ { "uro:description_code": "1" } ] } } ) ).toBe( true );
    expect( ev( { attributes: { "uro:BuildingLandSlideRiskAttribute": [ { "uro:description_code": "2" } ] } } ) ).toBe( false );
    expect( ev( { attributes: { "uro:BuildingLandSlideRiskAttribute": [] } } ) ).toBe( false );
    expect( ev( { attributes: {} } ) ).toBe( false );
    expect( ev( {} ) ).toBe( false );
    // 1.1 の attributes は STRING の列 (JSON 文字列)。Styling の変数の型の String なので副プロパティは無い
    const json = JSON.stringify( { "uro:BuildingLandSlideRiskAttribute": [ { "uro:description_code": "1" } ] } );
    expect( ev( { attributes: json } ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "${attributes['uro:BuildingLandSlideRiskAttribute']}" )
        .evaluate( { attributes: json } ) ).toBeUndefined();
} );


test( "Tiles3DStyleExpression resolves missing, null, out-of-range and non-container accesses to undefined", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${a.b}" ) ).toBeUndefined();
    expect( ev( "${a.b.c.d}", { a: { b: null } } ) ).toBeUndefined();
    expect( ev( "${a.b}", { a: null } ) ).toBeUndefined();
    expect( ev( "${a.b}", { a: { b: null } } ) ).toBeNull();     // 明示的な null はそのまま
    expect( ev( "${a[0]}", { a: 5 } ) ).toBeUndefined();
    expect( ev( "${a[4]}", { a: "text" } ) ).toBeUndefined();
    expect( ev( "${a[0]}", { a: true } ) ).toBeUndefined();
    expect( ev( "${a[3]}", { a: [ 1, 2, 3 ] } ) ).toBeUndefined();
    expect( ev( "${a}[-1]", { a: [ 1, 2, 3 ] } ) ).toBeUndefined();
    expect( ev( "${a}[1.5]", { a: [ 1, 2, 3 ] } ) ).toBeUndefined();
    expect( ev( "${a}[${missing}]", { a: [ 1, 2, 3 ] } ) ).toBeUndefined();
    expect( ev( "${a}['1']", { a: [ 1, 2, 3 ] } ) ).toBe( 2 );
    expect( ev( "${a}.size", { a: [ 1, 2, 3 ] } ) ).toBeUndefined();
    // Array は成分名を持たない (ベクトルだけ)
    expect( ev( "${a}.x", { a: [ "p", "q" ] } ) ).toBeUndefined();
    expect( ev( "${a}.x", { a: [ 1, 2 ] } ) ).toBeUndefined();
    expect( ev( "${a}.x", { a: [ 1, 2, 3, 4, 5 ] } ) ).toBeUndefined();
    expect( ev( "regExp('a').source" ) ).toBeUndefined();
    expect( ev( "${a.b} === undefined" ) ).toBe( true );
    // 未定義の副プロパティは undefined を除いてから比べれば既定の分岐へ落ちる
    const style = Tiles3DStyle.fromJson( { color: { conditions: [
        [ "${a.b} !== undefined && ${a.b} >= 10", "color('red')" ], [ "true", "color('blue')" ],
    ] } } );
    expect( style.evaluate( {} ).color ).toEqual( [ 0, 0, 1, 1 ] );
    expect( style.evaluate( { a: { b: 12 } } ).color ).toEqual( [ 1, 0, 0, 1 ] );
} );


// Styling「Types」: Array と String は JavaScript と同じ実行時の振る舞い
test( "Tiles3DStyleExpression reads the length of a plain array but not of a vector", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${a}.length", { a: [ 1, 2, 3 ] } ) ).toBe( 3 );
    expect( ev( "${a.length}", { a: [ "p", "q" ] } ) ).toBe( 2 );
    expect( ev( "${a}['length']", { a: [] } ) ).toBe( 0 );
    expect( ev( "[1, 2, 3, 4, 5].length" ) ).toBe( 5 );
    expect( ev( "vec4(1, 2, 3, 4).length" ) ).toBeUndefined();
} );


test( "Tiles3DStyleExpression reads the length and the characters of a string", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${s}.length", { s: "text" } ) ).toBe( 4 );
    expect( ev( "${s[0]}", { s: "text" } ) ).toBe( "t" );
    expect( ev( "${s}[3]", { s: "text" } ) ).toBe( "t" );
    expect( ev( "'abc'['1']" ) ).toBe( "b" );
    expect( ev( "${s}[4]", { s: "text" } ) ).toBeUndefined();
    expect( ev( "${s}[-1]", { s: "text" } ) ).toBeUndefined();
    // メソッドなど添字と length 以外は読まない
    expect( ev( "${s}.toUpperCase", { s: "text" } ) ).toBeUndefined();
} );


test( "Tiles3DStyleExpression does not follow the prototype chain in nested accesses", () => {
    const ev = ( src, props ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    const props = { a: { b: 1 }, arr: [ 1, 2 ] };
    for ( const src of [ "${a.__proto__}", "${a['__proto__']}", "${a.constructor}", "${a['constructor']}",
                         "${a.toString}", "${a.hasOwnProperty}", "${arr.constructor}", "${arr['__proto__']}",
                         "${a}.constructor", "${a}['__proto__']", "${arr}['constructor']", "${arr}.map",
                         "color('red').constructor", "${a.constructor.prototype}", "${a.__proto__.b}" ] ) {
        expect( ev( src, props ) ).toBeUndefined();
    }
    // Array.prototype に足された添字も読まない
    Object.defineProperty( Array.prototype, "7", { value: "polluted", configurable: true } );
    try {
        expect( ev( "${arr[7]}", props ) ).toBeUndefined();
        expect( ev( "${arr}[7]", props ) ).toBeUndefined();
    }
    finally {
        delete Array.prototype[7];
    }
    // JSON 由来の own property なら名前が __proto__ でも読む
    expect( ev( "${a['__proto__']}", JSON.parse( '{"a": {"__proto__": 3}}' ) ) ).toBe( 3 );
    expect( ev( "${a.constructor}", { a: { constructor: "own" } } ) ).toBe( "own" );
} );


test( "Tiles3DStyleExpression reads emoji names, deep nesting and quotes inside brackets", () => {
    const ev = ( src, props ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "${feature['🏠']}", { "🏠": "house" } ) ).toBe( "house" );
    expect( ev( "${a['🏠'].b}", { a: { "🏠": { b: 1 } } } ) ).toBe( 1 );
    expect( ev( "${🏠.名前}", { "🏠": { "名前": "家" } } ) ).toBe( "家" );
    // 括弧の中の引用符と } と ] とエスケープ
    expect( ev( "${a['}']}", { a: { "}": 1 } } ) ).toBe( 1 );
    expect( ev( "${a[']']}", { a: { "]": 2 } } ) ).toBe( 2 );
    expect( ev( "${a['it\\'s']}", { a: { "it's": 3 } } ) ).toBe( 3 );
    expect( ev( "${a[\"x.y\"]}", { a: { "x.y": 4 } } ) ).toBe( 4 );
    // ブラケットの外の引用符は名前の一部
    expect( ev( "${it's}", { "it's": 5 } ) ).toBe( 5 );
    expect( ev( "${a['x'].it's} === 6", { a: { x: { "it's": 6 } } } ) ).toBe( true );
    // 深い入れ子
    const depth = 200;
    let deep = "leaf";
    for ( let i = 0; i < depth; ++i ) {
        deep = { k: [ deep ] };
    }
    expect( ev( "${root" + ".k[0]".repeat( depth ) + "}", { root: deep } ) ).toBe( "leaf" );
    expect( ev( "${root" + ".k[0]".repeat( depth + 1 ) + "}", { root: deep } ) ).toBeUndefined();
} );


test( "Tiles3DStyleExpression rejects malformed accesses at parse time", () => {
    // Styling Variables: `${foo[${bar}]}` は不可。ブラケットの中は文字列リテラル (と添字の整数)
    for ( const src of [ "${foo[${bar}]}", "${a[b]}", "${a[-1]}", "${a[1.5]}", "${a['b'}", "${a[}",
                         "${a.}", "${a..b}", "${a['b']c}", "${a['b}", "${feature.}",
                         "${a}[", "${a}[0", "${a}.", "${a}.1", "1 ]" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
} );


test( "Tiles3DStyle reads nested defines and feature-state through subproperty access", () => {
    const style = Tiles3DStyle.fromJson( {
        defines: { addr: "${address}" },
        show: "${addr.city} === 'Example city'",
        color: "${state.selected} === true ? color('yellow') : color('blue')",
    } );
    expect( style.evaluate( { address: { city: "Example city" } } ).show ).toBe( true );
    expect( style.evaluate( { address: { city: "Other" } } ).show ).toBe( false );
    expect( style.evaluate( {}, { selected: true } ).color ).toEqual( [ 1, 1, 0, 1 ] );
    expect( style.evaluate( {}, { selected: false } ).color ).toEqual( [ 0, 0, 1, 1 ] );
    expect( style.evaluate( {} ).color ).toEqual( [ 0, 0, 1, 1 ] );
} );


test( "Tiles3DStyleExpression evaluates array literals", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "[0, 1, 2]" ) ).toEqual( [ 0, 1, 2 ] );
    expect( ev( "[]" ) ).toEqual( [] );
    expect( ev( "['a', \"b\", true, null, ${x}, 1 + 2]", { x: 7 } ) ).toEqual( [ "a", "b", true, null, 7, 3 ] );
    expect( ev( "[[1, 2], [3]]" ) ).toEqual( [ [ 1, 2 ], [ 3 ] ] );
    expect( ev( "[color('red'), 5]" ) ).toEqual( [ [ 1, 0, 0, 1 ], 5 ] );
    // 添字 (Semantics の temperatures[1])
    expect( ev( "[70, 80, 90][1]" ) ).toBe( 80 );
    expect( ev( "[70, 80, 90][3]" ) ).toBeUndefined();
    // Array はベクトルではない: 参照比較、組込関数は受けない。ベクトルにするには vecN(…) に渡す
    expect( ev( "${v} === [1, 0, 0, 1]", { v: [ 1, 0, 0, 1 ] } ) ).toBe( false );
    expect( ev( "length(vec2([3, 4][0], [3, 4][1]))" ) ).toBe( 5 );
    // 評価層は長さ 4 の数値配列をそのまま Result.color として返す。styleTexel も同じ配列を色として受ける (style_texture_tests.js)
    expect( Tiles3DStyle.fromJson( { color: "[1, 0, 0, 0.5]" } ).evaluate( {} ).color ).toEqual( [ 1, 0, 0, 0.5 ] );
    // 評価のたびに新しい配列を返す (結果を書き換えても次の評価に響かない)
    const expr = Tiles3DStyleExpression.parse( "[1, 2]" );
    expr.evaluate( {} ).push( 3 );
    expect( expr.evaluate( {} ) ).toEqual( [ 1, 2 ] );
    // 算術は無い (Operator rules に Array は無い)
    expect( () => ev( "[1, 2] + 1" ) ).toThrow( "'+' does not accept array and number" );
} );


test( "Tiles3DStyleExpression compares the PLATEAU VIEW 3.0 array literal with === as an array, not a string", () => {
    // Styling「Operators」に == は無い。=== は型が違えば false (Operator rules)
    const src = "[\"id1\",\"id2\"] === ${gml_id}";
    expect( Tiles3DStyleExpression.parse( src ).evaluate( { gml_id: "id1" } ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( src ).evaluate( { gml_id: "id1,id2" } ) ).toBe( false );
    expect( Tiles3DStyleExpression.parse( "[\"id1\"] === ${gml_id}" ).evaluate( { gml_id: "id1" } ) ).toBe( false );
} );


test( "Tiles3DStyleExpression rejects malformed array literals at parse time", () => {
    for ( const src of [ "[", "[1", "[1,", "[1 2]", "[,]", "[1,,2]", "[1,]", "]" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
} );


// ---- Styling「Types」の NaN / Infinity と「Constants」の Math.PI / Math.E ----

test( "Tiles3DStyleExpression evaluates the NaN / Infinity literals and the Math.PI / Math.E constants", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "NaN" ) ).toBeNaN();
    expect( ev( "Infinity" ) ).toBe( Infinity );
    expect( ev( "-Infinity" ) ).toBe( -Infinity );
    expect( ev( "NaN === NaN" ) ).toBe( false );
    expect( ev( "Infinity > 1e308" ) ).toBe( true );
    expect( ev( "String(NaN) + String(-Infinity)" ) ).toBe( "NaN-Infinity" );
    expect( ev( "Math.PI" ) ).toBe( Math.PI );
    expect( ev( "Math.E" ) ).toBe( Math.E );
    expect( ev( "Math . PI" ) ).toBe( Math.PI );
    // Constants の例
    const color = Tiles3DStyle.fromJson( { color: "color() * pow(Math.E / 2.0, ${Temperature})" } );
    expect( color.evaluate( { Temperature: 0 } ).color ).toEqual( [ 1, 1, 1, 1 ] );
    expect( color.evaluate( { Temperature: 1 } ).color ).toEqual( [ Math.E / 2, Math.E / 2, Math.E / 2, Math.E / 2 ] );
    // 同名のプロパティとは別 (${NaN} はプロパティ)
    expect( ev( "${NaN}", { NaN: 1 } ) ).toBe( 1 );
    expect( ev( "${Infinity}" ) ).toBeUndefined();
    // 仕様に無い定数・識別子はパースエラー
    for ( const src of [ "Math.LN2", "Math.SQRT2", "Math", "Math.", "Math.pi", "Math.e", "Math['PI']", "Math.PI()",
                         "Number.POSITIVE_INFINITY", "Number.NaN", "PI", "E", "nan", "infinity", "Math.max(1, 2)" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
} );


// ---- Styling「Variables」: バッククォートの文字列 ----

test( "Tiles3DStyleExpression substitutes variables inside backtick strings (spec example)", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // Variables 節の例
    expect( ev( "`Name is ${name}, order is ${order}`", { order: 1, name: "Feature name" } ) )
        .toBe( "Name is Feature name, order is 1" );
    // Variables 節の副プロパティの例 (比較の右辺がバッククォートの文字列)
    const address = { address: { street: "Example street", city: "Example city" } };
    expect( ev( "${address.street} === `Example street`", address ) ).toBe( true );
    expect( ev( "${address['city']} === `Example city`", address ) ).toBe( true );
    const both = { "address.street": "Maple Street", address: { street: "Oak Street" } };
    expect( ev( "${feature['address'].street} === `Oak Street`", both ) ).toBe( true );
    expect( ev( "${feature['address.street']} === `Maple Street`", both ) ).toBe( true );
    expect( ev( "${feature} === `building`", { feature: "building" } ) ).toBe( true );

    // 置換の中も副プロパティ・添字・コロン入りの名前を読む
    expect( ev( "`${a.b[1]}-${feature['bldg:usage']}-${bldg:usage}`", { a: { b: [ "x", "y" ] }, "bldg:usage": "住宅" } ) )
        .toBe( "y-住宅-住宅" );
    // 置換が無ければ普通の文字列
    expect( ev( "`plain`" ) ).toBe( "plain" );
    expect( ev( "``" ) ).toBe( "" );
    // 文字列化は String() と同じ (undefined / null / 真偽値 / 数値)
    expect( ev( "`${missing}|${n}|${t}|${x}`", { n: null, t: true, x: 5.0 } ) ).toBe( "undefined|null|true|5" );
    // 引用符・空白・絵文字・エスケープはそのまま
    expect( ev( "`'\"${a} 🏠\\n`", { a: 1 } ) ).toBe( "'\"1 🏠\n" );
    expect( ev( "`\\${a}`", { a: 1 } ) ).toBe( "${a}" );
    // 変数の中の } と `
    expect( ev( "`<${a['}`']}>`", { a: { "}`": "ok" } } ) ).toBe( "<ok>" );
    // 他の式と組み合わせる
    expect( ev( "`${h}` + ' m'", { h: 12 } ) ).toBe( "12 m" );
    expect( ev( "regExp('^Name').test(`Name ${n}`)", { n: 1 } ) ).toBe( true );
    // 評価のたびに置き換える
    const expr = Tiles3DStyleExpression.parse( "`v=${v}`" );
    expect( expr.evaluate( { v: 1 } ) ).toBe( "v=1" );
    expect( expr.evaluate( { v: 2 } ) ).toBe( "v=2" );
    // define も置き換える
    const style = Tiles3DStyle.fromJson( { defines: { label: "`#${id}`" }, show: "${label} === '#7'" } );
    expect( style.evaluate( { id: 7 } ).show ).toBe( true );
} );


test( "Tiles3DStyleExpression rejects malformed backtick strings at parse time", () => {
    for ( const src of [ "`abc", "`${a`", "`${a[b]}`", "`${foo[${bar}]}`", "`${a.}`" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
} );


// ---- Styling「Meta property」: 引用符の文字列の中の ${...} / ECMAScript 5 の字句 ----

// Meta property 節: `"description" : "'Hello, ${featureName}.'"` は feature の名前を含む文字列になる
test( "Tiles3DStyleExpression substitutes variables inside quoted strings (Meta property example)", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "'Hello, ${featureName}.'", { featureName: "Tower" } ) ).toBe( "Hello, Tower." );
    expect( ev( "\"Hello, ${featureName}.\"", { featureName: "Tower" } ) ).toBe( "Hello, Tower." );
    expect( ev( "'${a}${b}'", { a: 1, b: "x" } ) ).toBe( "1x" );
    // 文字列化は String() と同じ
    expect( ev( "'${missing}|${n}|${t}'", { n: null, t: true } ) ).toBe( "undefined|null|true" );
    expect( ev( "'${a.b[1]} ${feature['k y']}'", { a: { b: [ 0, "z" ] }, "k y": "🏠" } ) ).toBe( "z 🏠" );
    // 変数が無い文字列はそのまま。`$` 単独・`{` 単独・エスケープされた `\${` は文字
    expect( ev( "'$ {a} $'" ) ).toBe( "$ {a} $" );
    expect( ev( "'\\${a}'", { a: 1 } ) ).toBe( "${a}" );
    // 変数の中の閉じ引用符・} は変数の一部
    expect( ev( "'<${a['}\\'']}>'", { a: { "}'": "ok" } } ) ).toBe( "<ok>" );
    // 比較や定義にも使える
    expect( ev( "'v${n}' === 'v1'", { n: 1 } ) ).toBe( true );
    // 閉じていない変数・変数の入れ子 (Variables 節: `${foo[${bar}]}` は不可)
    for ( const src of [ "'${a'", "'${foo[${bar}]}'", "'${a.}'", "'${a[b]}'", "\"${a\"" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
} );


// ECMAScript 5 の文字列リテラル: 単一文字の escape / \xHH / \uHHHH / \0 / 行継続
test( "Tiles3DStyleExpression reads ECMAScript 5 string escapes", () => {
    const ev = ( src ) => Tiles3DStyleExpression.parse( src ).evaluate( {} );
    expect( ev( "'a\\bb'" ) ).toBe( "a\bb" );
    expect( ev( "'a\\fb'" ) ).toBe( "a\fb" );
    expect( ev( "'a\\vb'" ) ).toBe( "a\vb" );
    expect( ev( "'\\x41\\x7a'" ) ).toBe( "Az" );
    expect( ev( "'\\u0041\\u3042\\uD83C\\uDFE0'" ) ).toBe( "Aあ🏠" );
    expect( ev( "'\\u{1F3E0}'" ) ).toBe( "🏠" );
    expect( ev( "'a\\0b'" ) ).toBe( "a\u0000b" );
    expect( ev( "'a\\\nb'" ) ).toBe( "ab" );
    expect( ev( "'a\\\r\nb'" ) ).toBe( "ab" );
    expect( ev( "`\\u0041`" ) ).toBe( "A" );
    // 変数名の中 (ブラケットの文字列) でも同じ
    expect( Tiles3DStyleExpression.parse( "${feature['\\u0061b']}" ).evaluate( { ab: 7 } ) ).toBe( 7 );
    // 不正な escape は構文エラー (黙って別の文字にしない)
    for ( const src of [ "'\\x4'", "'\\xZZ'", "'\\u12'", "'\\u{110000}'", "'\\u{}'", "'\\uGGGG'" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow( /invalid escape/ );
    }
    // 末尾のバックスラッシュは閉じていない文字列
    expect( () => Tiles3DStyleExpression.parse( "'abc\\" ) ).toThrow();
} );


// ECMAScript 5 の HexIntegerLiteral と空白
test( "Tiles3DStyleExpression reads hexadecimal number literals and JavaScript whitespace", () => {
    const ev = ( src ) => Tiles3DStyleExpression.parse( src ).evaluate( {} );
    expect( ev( "0x10" ) ).toBe( 16 );
    expect( ev( "0XfF + 1" ) ).toBe( 256 );
    expect( ev( "0x0" ) ).toBe( 0 );
    expect( ev( "-0xA" ) ).toBe( -10 );
    for ( const src of [ "0x", "0xG", "0x1.5", "0x1g" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
    // 改行・全角空白・NBSP・垂直タブも空白
    expect( ev( "1 +　2\f+\v3\n" ) ).toBe( 6 );
} );


// Styling「Notes」: コメントは使えない。「Operators」: ~ | ^ & << >> >>> は使えない
test( "Tiles3DStyleExpression rejects comments and the unsupported operators", () => {
    for ( const src of [ "1 // c", "1 /* c */ + 2", "/* c */ 1", "~1", "1 | 2", "1 ^ 2", "1 & 2", "1 << 2", "1 >> 2", "1 >>> 2",
                         "a = 1", "1;2", "{}", "1 ** 2", "typeof 1", "void 0", "new Date()" ] ) {
        expect( () => Tiles3DStyleExpression.parse( src ) ).toThrow();
    }
    // 演算子に見える文字は文字列の中では文字
    expect( Tiles3DStyleExpression.parse( "'// ~ | <<'" ).evaluate( {} ) ).toBe( "// ~ | <<" );
} );


// ---- Styling「Point Cloud」の ${COLOR}.alpha / 「RegExp」のフラグ ----

// Point Cloud 節: "`${COLOR}.alpha` is 1.0"。vec4 の成分名 (.a) の別名として読む
test( "Tiles3DStyleExpression reads .alpha on a vec4 as its fourth component", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "color( 'red', 0.25 ).alpha" ) ).toBe( 0.25 );
    expect( ev( "color( 'red' )['alpha']" ) ).toBe( 1 );
    expect( ev( "vec4( 1, 2, 3, 4 ).alpha === vec4( 1, 2, 3, 4 ).a" ) ).toBe( true );
    expect( ev( "rgba( 1, 2, 3, ${a} ).alpha", { a: 0.5 } ) ).toBe( 0.5 );
    // vec4 だけ。vec2 / vec3 / Array / オブジェクトの alpha は読まない
    expect( ev( "vec3( 1 ).alpha" ) ).toBeUndefined();
    expect( ev( "vec2( 1 ).alpha" ) ).toBeUndefined();
    expect( ev( "[ 1, 2, 3, 4 ].alpha" ) ).toBeUndefined();
    expect( ev( "${o}.alpha", { o: { alpha: 7 } } ) ).toBe( 7 );
    // swizzle や他の語は引き続き読めない
    expect( ev( "vec4( 1 ).rgba" ) ).toBeUndefined();
    expect( ev( "vec4( 1 ).xy" ) ).toBeUndefined();
    expect( ev( "vec4( 1 ).Alpha" ) ).toBeUndefined();
} );


// RegExp 節: flags は g / i / m / u / y の組み合わせ
test( "Tiles3DStyleExpression accepts only the g i m u y regular expression flags", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    expect( ev( "regExp( 'a', 'gimuy' ).test( 'A' )" ) ).toBe( true );
    expect( ev( "regExp( 'a', 'i' ).test( 'A' )" ) ).toBe( true );
    expect( ev( "regExp( 'a', 'u' ).test( 'a' )" ) ).toBe( true );
    expect( ev( "regExp( '^b', 'm' ).test( 'a\\nb' )" ) ).toBe( true );
    expect( ev( "regExp( 'b', 'y' ).test( 'ab' )" ) ).toBe( false );
    expect( ev( "regExp( 'a', '' ).test( 'a' )" ) ).toBe( true );
    // JavaScript にはあるが仕様に無いフラグ (s d v)・重複・大文字・数字は拒む
    for ( const flags of [ "s", "d", "v", "gg", "I", "G", "1", " ", "i ", "gimuys" ] ) {
        expect( () => ev( `regExp( 'a', '${flags}' )` ) ).toThrow( /invalid regular expression flags/ );
    }
    expect( () => ev( "regExp( 'a', 1 )" ) ).toThrow( /invalid arguments/ );
} );


// ---- Styling「Conditions」「Point Cloud」: conditions の欠落・不正と pointSize の既定値 ----

// style.conditions.schema.json: "If no condition evaluates to true, the result is `undefined`.
// When conditions is `undefined`, `null`, or an empty object, the result is `undefined`."
test( "Tiles3DStyle gives undefined for conditions that are missing, null or an empty object", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        for ( const conditions of [ undefined, null, {}, [] ] ) {
            const json = { show: { conditions }, color: { conditions }, pointSize: { conditions }, meta: { m: "1" } };
            const r = Tiles3DStyle.fromJson( json ).evaluate( {} );
            // 結果が undefined のときは show / color / pointSize の既定値 (true / 白 / 1.0)
            expect( r.show ).toBe( true );
            expect( r.color ).toEqual( [ 1, 1, 1, 1 ] );
            expect( r.point_size ).toBe( 1 );
        }
        // `{}` や null そのものを show / color に書いても同じ
        for ( const value of [ {}, null ] ) {
            const r = Tiles3DStyle.fromJson( { show: value, color: value } ).evaluate( {} );
            expect( r.show ).toBe( true );
            expect( r.color ).toEqual( [ 1, 1, 1, 1 ] );
        }
        // どれにも当たらない conditions も undefined → 既定値 (pointSize は 1.0)
        const none = Tiles3DStyle.fromJson( { pointSize: { conditions: [ [ "${h} > 10", "5" ] ] } } );
        expect( none.evaluate( { h: 1 } ).point_size ).toBe( 1 );
        expect( none.evaluate( { h: 11 } ).point_size ).toBe( 5 );
    }
    finally {
        warn.mockRestore();
    }
} );


// style.conditions.condition.schema.json: 2 つの式の配列 (minItems 2, maxItems 2)
test( "Tiles3DStyle rejects malformed conditions at fromJson", () => {
    for ( const conditions of [
        [ [ "true" ] ], [ [] ], [ [ "true", "color('red')", "color('blue')" ] ], [ "true" ], [ null ], [ [ "true", 1 ] ],
        [ [ 1, "color('red')" ] ], [ [ undefined, "color('red')" ] ], "true", 5, true,
    ] ) {
        expect( () => Tiles3DStyle.fromJson( { color: { conditions } } ) ).toThrow( /conditions/ );
    }
    // 先頭の条件が正しくても、後ろが不正なら失敗する
    expect( () => Tiles3DStyle.fromJson( { color: { conditions: [ [ "true", "color('red')" ], [ "false" ] ] } } ) ).toThrow( /conditions\[1\]/ );
} );


// Point Cloud 節: "The default `pointSize` is `1.0`."、pointSize は数値の式
test( "Tiles3DStyle evaluates pointSize to a number with a default of 1.0", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        // 仕様の例
        const spec = Tiles3DStyle.fromJson( { color: "color('red')", pointSize: "${Temperature} * 0.5" } );
        expect( spec.evaluate( { Temperature: 6 } ).point_size ).toBe( 3 );
        // style を使わなければ point_size は無い
        expect( Tiles3DStyle.fromJson( { color: "color('red')" } ).evaluate( {} ).point_size ).toBeUndefined();
        expect( Tiles3DStyle.fromJson( { pointSize: 2.5 } ).evaluate( {} ).point_size ).toBe( 2.5 );
        // 数値でない値は変換せずエラー (Type conversions)。文字列の数・配列・真偽値・色・null
        for ( const [ src, props ] of [ [ "'2'", {} ], [ "${a}", { a: "2" } ], [ "[ 1 ]", {} ], [ "true", {} ], [ "color('red')", {} ], [ "null", {} ] ] ) {
            expect( () => Tiles3DStyle.fromJson( { pointSize: src } ).evaluate( props ) ).toThrow( /pointSize/ );
        }
        // undefined (無いプロパティ) は結果なしと同じで既定値
        expect( Tiles3DStyle.fromJson( { pointSize: "${missing}" } ).evaluate( {} ).point_size ).toBe( 1 );
        // NaN / Infinity は数値
        expect( Tiles3DStyle.fromJson( { pointSize: "NaN" } ).evaluate( {} ).point_size ).toBeNaN();
    }
    finally {
        warn.mockRestore();
    }
} );


// ---- Styling/README.adoc の例 (JSON スタイルの例は節の順に、期待値は仕様の文から手で求める) ----

test( "Styling README: the style examples in Overview, Styling features and Conditions", () => {
    const style = ( json ) => Tiles3DStyle.fromJson( json );
    // Overview
    const overview = style( {
        show: "${Area} > 0",
        color: { conditions: [
            [ "${Height} < 60", "color('#13293D')" ],
            [ "${Height} < 120", "color('#1B98E0')" ],
            [ "true", "color('#E8F1F2', 0.5)" ],
        ] },
    } );
    expect( overview.evaluate( { Area: 1, Height: 10 } ).color.map( v => Math.round( v * 255 ) ) ).toEqual( [ 0x13, 0x29, 0x3D, 255 ] );
    expect( overview.evaluate( { Area: 1, Height: 60 } ).color.map( v => Math.round( v * 255 ) ) ).toEqual( [ 0x1B, 0x98, 0xE0, 255 ] );
    const top = overview.evaluate( { Area: 1, Height: 120 } );
    expect( top.color.slice( 0, 3 ).map( v => Math.round( v * 255 ) ) ).toEqual( [ 0xE8, 0xF1, 0xF2 ] );
    expect( top.color[3] ).toBe( 0.5 );
    expect( overview.evaluate( { Area: 0, Height: 10 } ).show ).toBe( false );
    // Styling features: 既定の show / color
    const defaults = style( { show: "true", color: "color('#ffffff')" } ).evaluate( {} );
    expect( defaults ).toEqual( { show: true, color: [ 1, 1, 1, 1 ] } );
    expect( style( {} ).evaluate( {} ) ).toEqual( defaults );
    expect( style( { show: "${ZipCode} === '19341'" } ).evaluate( { ZipCode: "19341" } ).show ).toBe( true );
    expect( style( { show: "${ZipCode} === '19341'" } ).evaluate( { ZipCode: 19341 } ).show ).toBe( false );
    const county = style( { show: "(regExp('^Chest').test(${County})) && (${YearBuilt} >= 1970)" } );
    expect( county.evaluate( { County: "Chester", YearBuilt: 1970 } ).show ).toBe( true );
    expect( county.evaluate( { County: "Chester", YearBuilt: 1969 } ).show ).toBe( false );
    expect( county.evaluate( { County: "Bucks", YearBuilt: 2000 } ).show ).toBe( false );
    const temp = style( { color: "(${Temperature} > 90) ? color('red') : color('white')" } );
    expect( temp.evaluate( { Temperature: 91 } ).color ).toEqual( [ 1, 0, 0, 1 ] );
    expect( temp.evaluate( { Temperature: 90 } ).color ).toEqual( [ 1, 1, 1, 1 ] );
    const rgbaStyle = style( { color: "rgba(${red}, ${green}, ${blue}, (${volume} > 100 ? 0.5 : 1.0))" } );
    expect( rgbaStyle.evaluate( { red: 255, green: 0, blue: 51, volume: 101 } ).color ).toEqual( [ 1, 0, 51 / 255, 0.5 ] );
    expect( rgbaStyle.evaluate( { red: 255, green: 0, blue: 51, volume: 100 } ).color[3] ).toBe( 1 );

    // Conditions: 条件は順に評価し、当たらなければ undefined
    const ids = style( { color: { conditions: [
        [ "${id} === '1'", "color('#FF0000')" ], [ "${id} === '2'", "color('#00FF00')" ], [ "true", "color('#FFFFFF')" ] ] } } );
    expect( ids.evaluate( { id: "1" } ).color ).toEqual( [ 1, 0, 0, 1 ] );
    expect( ids.evaluate( { id: "2" } ).color ).toEqual( [ 0, 1, 0, 1 ] );
    expect( ids.evaluate( { id: "3" } ).color ).toEqual( [ 1, 1, 1, 1 ] );
    const hex = ( c ) => c.slice( 0, 3 ).map( v => Math.round( v * 255 ).toString( 16 ).padStart( 2, "0" ) ).join( "" ).toUpperCase();
    const ramp = style( { color: { conditions: [
        [ "(${Height} >= 1.0)  && (${Height} < 10.0)", "color('#FF00FF')" ],
        [ "(${Height} >= 10.0) && (${Height} < 30.0)", "color('#FF0000')" ],
        [ "(${Height} >= 30.0) && (${Height} < 50.0)", "color('#FFFF00')" ],
        [ "(${Height} >= 50.0) && (${Height} < 70.0)", "color('#00FF00')" ],
        [ "(${Height} >= 70.0) && (${Height} < 100.0)", "color('#00FFFF')" ],
        [ "(${Height} >= 100.0)", "color('#0000FF')" ],
    ] } } );
    const concise = style( { color: { conditions: [
        [ "(${Height} >= 100.0)", "color('#0000FF')" ],
        [ "(${Height} >= 70.0)", "color('#00FFFF')" ],
        [ "(${Height} >= 50.0)", "color('#00FF00')" ],
        [ "(${Height} >= 30.0)", "color('#FFFF00')" ],
        [ "(${Height} >= 10.0)", "color('#FF0000')" ],
        [ "(${Height} >= 1.0)", "color('#FF00FF')" ],
    ] } } );
    for ( const [ h, rgb ] of [ [ 1, "FF00FF" ], [ 9.99, "FF00FF" ], [ 10, "FF0000" ], [ 30, "FFFF00" ], [ 50, "00FF00" ], [ 70, "00FFFF" ], [ 99, "00FFFF" ], [ 100, "0000FF" ], [ 1e9, "0000FF" ] ] ) {
        expect( hex( ramp.evaluate( { Height: h } ).color ) ).toBe( rgb );
        expect( hex( concise.evaluate( { Height: h } ).color ) ).toBe( rgb );
    }
    // 0.5 は範囲の外なので undefined → 既定の白
    expect( ramp.evaluate( { Height: 0.5 } ).color ).toEqual( [ 1, 1, 1, 1 ] );
} );


test( "Styling README: the defines and meta examples", () => {
    const defines = Tiles3DStyle.fromJson( {
        defines: {
            NewHeight: "clamp((${Height} - 0.5) / 2.0, 1.0, 255.0)",
            HeightColor: "rgb(${Height}, ${Height}, ${Height})",
        },
        color: { conditions: [
            [ "(${NewHeight} >= 100.0)", "color('#0000FF') * ${HeightColor}" ],
            [ "(${NewHeight} >= 50.0)", "color('#00FF00') * ${HeightColor}" ],
            [ "(${NewHeight} >= 1.0)", "color('#FF0000') * ${HeightColor}" ],
        ] },
        show: "${NewHeight} < 200.0",
    } );
    // Height 150: NewHeight = 74.75 → 緑 * rgb(150, 150, 150)
    const a = defines.evaluate( { Height: 150 } );
    expect( a.show ).toBe( true );
    expect( a.color ).toEqual( [ 0, 150 / 255, 0, 1 ] );
    // Height 300: NewHeight = 149.75 → show は真、青 * rgb(300, 300, 300)
    expect( defines.evaluate( { Height: 300 } ).color ).toEqual( [ 0, 0, 300 / 255, 1 ] );
    // Height 500: NewHeight = 249.5 → clamp 255 以下で 249.5 >= 200 なので非表示
    expect( defines.evaluate( { Height: 500 } ).show ).toBe( false );
    // Height 2: NewHeight = 1.0 (clamp の下限) → 赤
    expect( defines.evaluate( { Height: 2 } ).color ).toEqual( [ 2 / 255, 0, 0, 1 ] );

    // 「define は他の define を参照できず、同名の feature のプロパティは参照できる」: Height = 150 の feature は赤。
    // 仕様の JSON は `"${Height}/2.0}"` と `}` が余っていて式として読めないので、`}` を除いた式で確かめる。
    expect( () => Tiles3DStyle.fromJson( { defines: { Height: "${Height}/2.0}" } } ) ).toThrow();
    const self = Tiles3DStyle.fromJson( {
        defines: { Height: "${Height}/2.0" },
        color: { conditions: [ [ "(${Height} >= 100.0)", "color('#0000FF')" ], [ "(${Height} >= 1.0)", "color('#FF0000')" ] ] },
    } );
    expect( self.evaluate( { Height: 150 } ).color ).toEqual( [ 1, 0, 0, 1 ] );
    expect( self.evaluate( { Height: 250 } ).color ).toEqual( [ 0, 0, 1, 1 ] );
    // define は他の define を参照しない: B の中の ${A} は feature のプロパティ A
    const chain = Tiles3DStyle.fromJson( { defines: { A: "1", B: "${A} + 1" }, show: "${B} === 11" } );
    expect( chain.evaluate( { A: 10 } ).show ).toBe( true );
    // ${A} は undefined (define A は参照されない) なので数値の演算にならず評価は例外
    expect( () => chain.evaluate( {} ) ).toThrow( /does not accept/ );

    // Meta property
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const meta = Tiles3DStyle.fromJson( { meta: {
            description: "'Hello, ${featureName}.'",
            featureColor: "rgb(${red}, ${green}, ${blue})",
            featureVolume: "${height} * ${width} * ${depth}",
        } } );
        expect( meta.evaluate( { featureName: "Tokyo Tower", red: 255, green: 0, blue: 0, height: 2, width: 3, depth: 4 } ).meta ).toEqual( {
            description: "Hello, Tokyo Tower.", featureColor: [ 1, 0, 0, 1 ], featureVolume: 24,
        } );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "Styling README: the Types, Color, RegExp, Operator rules and Type conversions examples", () => {
    const ev = ( src, props = {} ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
    // Types の例の一覧
    expect( [ "true", "false", "null", "undefined", "1.0", "NaN", "Infinity", "'text'", "\"text\"", "[0, 1, 2]",
              "vec2(1.0, 2.0)", "vec3(1.0, 2.0, 3.0)", "vec4(1.0, 2.0, 3.0, 4.0)", "color('#00FFFF')" ].map( s => ev( s ) ) )
        .toEqual( [ true, false, null, undefined, 1, NaN, Infinity, "text", "text", [ 0, 1, 2 ], [ 1, 2 ], [ 1, 2, 3 ], [ 1, 2, 3, 4 ], [ 0, 1, 1, 1 ] ] );
    expect( ev( "regExp('^Chest')" ) ).toEqual( /^Chest/ );
    // Number: isNaN / isFinite
    expect( [ "isNaN(0.0)", "isNaN(NaN)", "isFinite(0.0)", "isFinite(Infinity)", "isFinite(NaN)" ].map( s => ev( s ) ) )
        .toEqual( [ false, true, true, false, false ] );
    // Color
    expect( ev( "color('cyan')" ) ).toEqual( [ 0, 1, 1, 1 ] );
    expect( ev( "color('#0FF')" ) ).toEqual( [ 0, 1, 1, 1 ] );
    expect( ev( "color('CYAN')" ) ).toEqual( [ 0, 1, 1, 1 ] );
    expect( ev( "color('cyan', 0.5)" ) ).toEqual( [ 0, 1, 1, 0.5 ] );
    expect( ev( "rgb(100, 255, 190)" ) ).toEqual( [ 100 / 255, 1, 190 / 255, 1 ] );
    expect( ev( "rgba(100, 255, 190, 0.25)" ) ).toEqual( [ 100 / 255, 1, 190 / 255, 0.25 ] );
    // hsl(1.0, 0.6, 0.7): 色相 1.0 は 1 周で赤。l=0.7 s=0.6 → q = 0.7 + 0.6 - 0.42 = 0.88, p = 0.52
    const hsl = ev( "hsl(1.0, 0.6, 0.7)" );
    expect( hsl[0] ).toBeCloseTo( 0.88, 12 );
    expect( hsl[1] ).toBeCloseTo( 0.52, 12 );
    expect( hsl[2] ).toBeCloseTo( 0.52, 12 );
    expect( hsl[3] ).toBe( 1 );
    expect( ev( "hsla(1.0, 0.6, 0.7, 0.75)" )[3] ).toBe( 0.75 );
    // RegExp
    expect( ev( "regExp('a').test('abc') === true" ) ).toBe( true );
    expect( ev( "regExp('a(.)', 'i').exec('Abc') === 'b'" ) ).toBe( true );
    expect( ev( "regExp('x').exec('abc')" ) ).toBeNull();
    // 仕様の `regExp('Building\s(\d)')` は JavaScript の文字列では `\s` `\d` が `s` `d` になるので、バックスラッシュを重ねて書く
    expect( ev( "regExp('Building\\\\s(\\\\d)').exec(${Name}) === '1'", { Name: "Building 1" } ) ).toBe( true );
    expect( ev( "regExp('a') =~ 'abc'" ) ).toBe( true );
    expect( ev( "'abc' =~ regExp('a')" ) ).toBe( true );
    expect( ev( "regExp('a') !~ 'bcd'" ) ).toBe( true );
    expect( ev( "'bcd' !~ regExp('a')" ) ).toBe( true );
    expect( ev( "regExp('a') !~ 'abc'" ) ).toBe( false );
    // Operator rules
    expect( ev( "10 + \"name\"" ) ).toBe( "10name" );
    expect( () => ev( "'5' < 6" ) ).toThrow();
    // Type conversions
    expect( [ "Boolean(1) === true", "Number('1') === 1", "String(1) === '1'" ].map( s => ev( s ) ) ).toEqual( [ true, true, true ] );
    // String conversions: 表の各行 (Array は本文の JavaScript conventions を優先して "0,1,2")
    expect( [ "String(true)", "String(false)", "String(null)", "String(undefined)", "String(5.0)", "String(NaN)", "String(Infinity)",
              "String('name')", "String(vec2(1, 2))", "String(vec3(1, 2, 3))", "String(vec4(1, 2, 3, 4))", "String(regExp('a'))" ].map( s => ev( s ) ) )
        .toEqual( [ "true", "false", "null", "undefined", "5", "NaN", "Infinity", "name", "(1, 2)", "(1, 2, 3)", "(1, 2, 3, 4)", "/a/" ] );
    expect( ev( "String([0, 1, 2])" ) ).toBe( "0,1,2" );
    // Semantics: 添字・ブラケット
    expect( ev( "[ 10, 20, 30 ][1]" ) ).toBe( 20 );
    expect( ev( "color('cyan', 0.5)[3]" ) ).toBe( 0.5 );
    // Point Cloud の注記: color()['r']
    expect( ev( "color()['r']" ) ).toBe( 1 );
} );


// 組み込み関数の節の JSON の例を、成り立つ値と成り立たない値の両方で評価する
test( "Styling README: the built-in function examples", () => {
    const show = ( src, props ) => Tiles3DStyle.fromJson( { show: src } ).evaluate( props ).show;
    const color = ( src, props ) => Tiles3DStyle.fromJson( { color: src } ).evaluate( props ).color;
    for ( const [ src, yes, no ] of [
        [ "abs(${temperature}) > 20.0", { temperature: -25 }, { temperature: 5 } ],
        [ "cos(${Angle}) > 0.0", { Angle: 0 }, { Angle: Math.PI } ],
        [ "sin(${Angle}) > 0.0", { Angle: Math.PI / 2 }, { Angle: -Math.PI / 2 } ],
        [ "tan(${Angle}) > 0.0", { Angle: 0.5 }, { Angle: -0.5 } ],
        [ "acos(${Angle}) > 0.0", { Angle: 0.5 }, { Angle: 1 } ],
        [ "asin(${Angle}) > 0.0", { Angle: 0.5 }, { Angle: -0.5 } ],
        [ "atan(${Angle}) > 0.0", { Angle: 1 }, { Angle: -1 } ],
        [ "atan2(${GridY}, ${GridX}) > 0.0", { GridY: 1, GridX: -1 }, { GridY: -1, GridX: 1 } ],
        [ "radians(${Angle}) > 0.5", { Angle: 90 }, { Angle: 20 } ],
        [ "degrees(${Angle}) > 45.0", { Angle: 1 }, { Angle: 0.5 } ],
        [ "sign(${Temperature}) * sign(${Velocity}) === 1.0", { Temperature: -2, Velocity: -3 }, { Temperature: 2, Velocity: -3 } ],
        [ "floor(${Position}) === 0", { Position: 0.9 }, { Position: 1.1 } ],
        [ "ceil(${Position}) === 1", { Position: 0.1 }, { Position: 1.1 } ],
        [ "round(${Position}) === 1", { Position: 0.7 }, { Position: 0.2 } ],
        [ "exp(${Density}) > 1.0", { Density: 1 }, { Density: -1 } ],
        [ "log(${Density}) > 1.0", { Density: 3 }, { Density: 2 } ],
        [ "exp2(${Density}) > 1.0", { Density: 1 }, { Density: -1 } ],
        [ "log2(${Density}) > 1.0", { Density: 4 }, { Density: 2 } ],
        [ "pow(${Density}, ${Temperature}) > 1.0", { Density: 2, Temperature: 3 }, { Density: 2, Temperature: -3 } ],
        [ "min(${Width}, ${Height}) > 10.0", { Width: 20, Height: 30 }, { Width: 5, Height: 30 } ],
        [ "max(${Width}, ${Height}) > 10.0", { Width: 5, Height: 11 }, { Width: 5, Height: 6 } ],
        [ "mix(20.0, ${Angle}, 0.5) > 25.0", { Angle: 40 }, { Angle: 30 } ],
        [ "cos(${Angle} + Math.PI) < 0", { Angle: 0 }, { Angle: Math.PI } ],
    ] ) {
        expect( show( src, yes ) ).toBe( true );
        expect( show( src, no ) ).toBe( false );
    }
    // sqrt の conditions の例: 負の数の sqrt は NaN なので、どの条件にも当たらず undefined → 既定の白
    const sqrt = Tiles3DStyle.fromJson( { color: { conditions: [ [ "${temperature} >= 0.5", "color('#00FFFF')" ], [ "${temperature} >= 0.0", "color('#FF00FF')" ] ] } } );
    expect( sqrt.evaluate( { temperature: 0.7 } ).color ).toEqual( [ 0, 1, 1, 1 ] );
    expect( sqrt.evaluate( { temperature: 0.2 } ).color ).toEqual( [ 1, 0, 1, 1 ] );
    expect( sqrt.evaluate( { temperature: -1 } ).color ).toEqual( [ 1, 1, 1, 1 ] );
    expect( Tiles3DStyleExpression.parse( "sqrt(${x})" ).evaluate( { x: -1 } ) ).toBeNaN();
    expect( Tiles3DStyleExpression.parse( "sqrt(${x})" ).evaluate( { x: 9 } ) ).toBe( 3 );
    // Constants の例
    expect( color( "color() * pow(Math.E / 2.0, ${Temperature})", { Temperature: 2 } ) ).toEqual( new Array( 4 ).fill( Math.pow( Math.E / 2, 2 ) ) );
    // fract / clamp の例
    expect( color( "color() * fract(${Density})", { Density: 2.25 } ) ).toEqual( [ 0.25, 0.25, 0.25, 0.25 ] );
    expect( color( "color() * clamp(${temperature}, 0.1, 0.2)", { temperature: 5 } ) ).toEqual( [ 0.2, 0.2, 0.2, 0.2 ] );
    expect( color( "color() * clamp(${temperature}, 0.1, 0.2)", { temperature: -5 } ) ).toEqual( [ 0.1, 0.1, 0.1, 0.1 ] );
    // Variables の例
    expect( color( "rgba(${red}, ${green}, ${blue}, ${alpha})", { red: 255, green: 255, blue: 0, alpha: 0.5 } ) ).toEqual( [ 1, 1, 0, 0.5 ] );
    expect( Tiles3DStyleExpression.parse( "vec4(${temperature})" ).evaluate( { temperature: 2 } ) ).toEqual( [ 2, 2, 2, 2 ] );
    // Point Cloud の例の pointSize
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        expect( Tiles3DStyle.fromJson( { pointSize: "${Temperature} * 0.5" } ).evaluate( { Temperature: 8 } ).point_size ).toBe( 4 );
    }
    finally {
        warn.mockRestore();
    }
} );


// ---- Styling「Variables」「Point Cloud」: ベクトルを値に持つプロパティ ----

// 組み込み関数の節の例のうち、プロパティがベクトルのもの。ベクトルは styleVector() で印を付ける
test( "Styling README: the built-in function examples whose properties are vectors", () => {
    const v = ( ...c ) => styleVector( c );
    const show = ( src, props ) => Tiles3DStyle.fromJson( { show: src } ).evaluate( props ).show;
    for ( const [ src, yes, no ] of [
        [ "length(${Dimensions}) > 10.0", { Dimensions: v( 6, 8, 1 ) }, { Dimensions: v( 3, 4, 0 ) } ],
        [ "distance(${BottomRight}, ${UpperLeft}) > 50.0", { BottomRight: v( 40, 40 ), UpperLeft: v( 0, 0 ) }, { BottomRight: v( 3, 4 ), UpperLeft: v( 0, 0 ) } ],
        [ "dot(${RightVector}, ${UpVector}) > 0.5", { RightVector: v( 1, 1, 0 ), UpVector: v( 1, 0, 0 ) }, { RightVector: v( 1, 0, 0 ), UpVector: v( 0, 1, 0 ) } ],
        [ "floor(${Position}) === vec3(0.0)", { Position: v( 0.1, 0.5, 0.9 ) }, { Position: v( 0.1, 1.5, 0.9 ) } ],
        [ "abs(${temperature}).x > 20.0", { temperature: v( -25, 0 ) }, { temperature: v( 5, 0 ) } ],
    ] ) {
        expect( show( src, yes ) ).toBe( true );
        expect( show( src, no ) ).toBe( false );
    }
    // cross の例: vec4( cross( Right, Up ), 1.0 ) は右手系の外積
    const cross = Tiles3DStyle.fromJson( { color: "vec4(cross(${RightVector}, ${UpVector}), 1.0)" } );
    expect( cross.evaluate( { RightVector: v( 1, 0, 0 ), UpVector: v( 0, 1, 0 ) } ).color ).toEqual( [ 0, 0, 1, 1 ] );
    // 同じ名前の素の配列 (JSON の配列) はベクトルではないので関数は受けない
    expect( () => show( "length(${Dimensions}) > 10.0", { Dimensions: [ 6, 8, 1 ] } ) ).toThrow( /invalid arguments/ );
    // normalize の例は引数が 2 つで、シグネチャ normalize(x) に合わない。ベクトルを > で比べることもできない
    expect( () => Tiles3DStyleExpression.parse( "normalize(${RightVector}, ${UpVector}) > 0.5" ) ).toThrow( /takes 1 argument/ );
    expect( Tiles3DStyleExpression.parse( "length(normalize(${RightVector}))" ).evaluate( { RightVector: v( 3, 4, 12 ) } ) ).toBeCloseTo( 1, 12 );
} );


// Point Cloud 節の組込変数 ${POSITION} ${POSITION_ABSOLUTE} ${COLOR} ${NORMAL} は、プロパティとして渡された値を読む。
// 無ければ undefined (NORMAL は仕様が明記)
test( "Tiles3DStyle reads the Point Cloud built-in variables from the properties and gives undefined when absent", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const v = ( ...c ) => styleVector( c );
        // 仕様の例: color / show / pointSize
        const style = Tiles3DStyle.fromJson( {
            color: "${COLOR} * color('red')",
            show: "${POSITION}.x > 0.5",
            pointSize: "${NORMAL}.x > 0 ? 2 : 1",
        } );
        const r = style.evaluate( { POSITION: v( 1, 2, 3 ), COLOR: v( 0.5, 0.5, 0.5, 1 ), NORMAL: v( 0, 0, 1 ) } );
        expect( r.show ).toBe( true );
        expect( r.color ).toEqual( [ 0.5, 0, 0, 1 ] );
        expect( r.point_size ).toBe( 1 );
        expect( style.evaluate( { POSITION: v( 0, 0, 0 ), COLOR: v( 1, 1, 1, 1 ), NORMAL: v( 1, 0, 0 ) } ) ).toMatchObject( { show: false, point_size: 2 } );

        // 変数の型: POSITION / POSITION_ABSOLUTE / NORMAL は vec3、COLOR は vec4 (.alpha)
        const ev = ( src, props ) => Tiles3DStyleExpression.parse( src ).evaluate( props );
        const pc = { POSITION: v( 1, 2, 3 ), POSITION_ABSOLUTE: v( 10, 20, 30 ), COLOR: v( 0.1, 0.2, 0.3, 1 ), NORMAL: v( 0, 1, 0 ) };
        expect( ev( "${POSITION}.z + ${POSITION_ABSOLUTE}.z", pc ) ).toBe( 33 );
        expect( ev( "${COLOR}.alpha", pc ) ).toBe( 1 );
        expect( ev( "distance(${POSITION}, ${POSITION_ABSOLUTE})", pc ) ).toBeCloseTo( Math.sqrt( 81 + 324 + 729 ), 12 );
        expect( ev( "dot(${NORMAL}, vec3(0.0, 1.0, 0.0))", pc ) ).toBe( 1 );

        // 無いものは undefined: NORMAL の定義が無いときは仕様どおり undefined
        expect( ev( "${NORMAL}", { POSITION: v( 1, 2, 3 ) } ) ).toBeUndefined();
        expect( ev( "${NORMAL} === undefined", {} ) ).toBe( true );
        expect( ev( "${POSITION}.x", {} ) ).toBeUndefined();
        expect( ev( "${COLOR}[0]", {} ) ).toBeUndefined();
        // undefined の NORMAL を数として比べる式は型エラー (暗黙の変換はしない)
        expect( () => style.evaluate( { POSITION: v( 1, 2, 3 ), COLOR: v( 1, 1, 1, 1 ) } ) ).toThrow( /does not accept/ );
        // 同名のメッシュ側のプロパティ (Batch Table の列) とは区別しない: 渡された値がそのまま読まれる
        expect( ev( "${POSITION}", { POSITION: "x" } ) ).toBe( "x" );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "isStyleVector tells a vector from an Array", () => {
    expect( isStyleVector( styleVector( [ 1, 2 ] ) ) ).toBe( true );
    expect( isStyleVector( [ 1, 2 ] ) ).toBe( false );
    expect( isStyleVector( new Float32Array( 2 ) ) ).toBe( false );
    expect( isStyleVector( undefined ) ).toBe( false );
    expect( isStyleVector( null ) ).toBe( false );
    expect( isStyleVector( { length: 2, 0: 1, 1: 2 } ) ).toBe( false );
    // 評価結果のベクトル・色は印が付く。成分を取り出した数や Array 要素は付かない
    expect( isStyleVector( Tiles3DStyleExpression.parse( "vec3( 1 )" ).evaluate( {} ) ) ).toBe( true );
    expect( isStyleVector( Tiles3DStyleExpression.parse( "color( 'red' )" ).evaluate( {} ) ) ).toBe( true );
    expect( isStyleVector( Tiles3DStyleExpression.parse( "[ 1, 2 ]" ).evaluate( {} ) ) ).toBe( false );
} );


// meta の名前はアプリが付ける。JSON の "__proto__" を代入すると setter が働き、値が消えてプロトタイプが変わる
test( "Tiles3DStyle keeps a meta value named __proto__ as an own property", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const style = Tiles3DStyle.fromJson( JSON.parse( '{ "meta": { "__proto__": "${a}", "m": "2" } }' ) );
        const meta = style.evaluate( { a: { x: 1 } } ).meta;
        expect( Object.keys( meta ) ).toEqual( [ "__proto__", "m" ] );
        expect( Object.getPrototypeOf( meta ) ).toBe( Object.prototype );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "Tiles3DStyle.evaluatePerProperty keeps a meta value named __proto__ as an own property", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const style = Tiles3DStyle.fromJson( JSON.parse( '{ "meta": { "__proto__": "${a}" } }' ) );
        const meta = style.evaluatePerProperty( { a: { x: 1 } }, undefined, () => {} ).meta;
        expect( Object.keys( meta ) ).toEqual( [ "__proto__" ] );
        expect( Object.getPrototypeOf( meta ) ).toBe( Object.prototype );
    }
    finally {
        warn.mockRestore();
    }
} );


// Result.color は Vector4。色でない値なら evaluate は例外を投げる
test.each( [
    [ "a boolean",              "true",  {} ],
    [ "a string",               "'red'", {} ],
    [ "an array of length 2",   "${v}",  { v: [ 1, 0 ] } ],
    [ "an array containing NaN", "${v}", { v: [ 1, 0, 0, Number.NaN ] } ],
] )( "Tiles3DStyle.evaluate throws when color evaluates to %s", ( _label, color, props ) => {
    expect( () => Tiles3DStyle.fromJson( { color } ).evaluate( props ) ).toThrow( /not a vec4/ );
} );


// アプリが渡す props は疎配列でありうる。穴は Array.prototype を読まず undefined にする
test( "Tiles3DStyleExpression gives undefined for a hole of a sparse array even if Array.prototype has the index", () => {
    const a = new Array( 8 );
    a[0] = 1;
    Array.prototype[7] = "polluted";
    try {
        expect( Tiles3DStyleExpression.parse( "${a}[7]" ).evaluate( { a } ) ).toBeUndefined();
    }
    finally {
        delete Array.prototype[7];
    }
} );


// 色名はタイルのデータからも来る。継承プロパティの名前を色にすると成分が NaN になる
test.each( [ "constructor", "__proto__" ] )(
    "Tiles3DStyleExpression rejects the inherited property name %s as a color name", ( name ) => {
        expect( () => Tiles3DStyleExpression.parse( "color(${n})" ).evaluate( { n: name } ) ).toThrow( /unknown color/ );
    } );
