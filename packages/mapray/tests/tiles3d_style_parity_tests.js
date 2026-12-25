// 期待値は外部リファレンス由来の定数 (hsl() は CSS Color Module Level 4、条件・比較は OGC 3D Tiles 1.1 Styling の式例)。
import Tiles3DStyleExpression from "../dist/es/3dtiles/style/Tiles3DStyleExpression";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";


function srgb8( r, g, b, a = 1 )
{
    return [ r / 255, g / 255, b / 255, a ];
}


function expectColor( actual, expected )
{
    expect( Array.isArray( actual ) ).toBe( true );
    expect( actual.length ).toBe( 4 );
    for ( let i = 0; i < 4; ++i ) {
        // 8bit に焼く前の値なので、1/255 より細かく比べる
        expect( actual[i] ).toBeCloseTo( expected[i], 5 );
    }
}


// ---- 色関数: 期待値は CSS Color Module Level 4 の定義値 ----

// hsl の期待値は CSS Color 4 のリファレンス変換の厳密値。
test( "hsl() / hsla() follow the CSS Color 4 hue-to-rgb conversion", () => {
    const table = [
        // h(0..1), s, l                   期待 (厳密値)               CSS 表記
        [ "hsl(0, 1, 0.5)",                [ 1, 0, 0, 1 ] ],          // hsl(0deg 100% 50%)   = #ff0000
        [ "hsl(0.1, 1, 0.5)",              [ 1, 0.6, 0, 1 ] ],        // hsl(36deg 100% 50%)  = #ff9900
        [ "hsl(0.16666666666666666, 1, 0.5)", [ 1, 1, 0, 1 ] ],       // hsl(60deg 100% 50%)  = #ffff00
        [ "hsl(0.3333333333333333, 1, 0.5)",  [ 0, 1, 0, 1 ] ],       // hsl(120deg 100% 50%) = #00ff00
        [ "hsl(0.5, 1, 0.5)",              [ 0, 1, 1, 1 ] ],          // hsl(180deg 100% 50%) = #00ffff
        [ "hsl(0.6666666666666666, 1, 0.5)",  [ 0, 0, 1, 1 ] ],       // hsl(240deg 100% 50%) = #0000ff
        [ "hsl(0.8333333333333334, 1, 0.5)",  [ 1, 0, 1, 1 ] ],       // hsl(300deg 100% 50%) = #ff00ff
        // 彩度 0 は無彩色 (明度そのまま)
        [ "hsl(0.42, 0, 0.25)",            [ 0.25, 0.25, 0.25, 1 ] ],
        // 明度 0 / 1 は黒 / 白
        [ "hsl(0.42, 1, 0)",               [ 0, 0, 0, 1 ] ],
        [ "hsl(0.42, 1, 1)",               [ 1, 1, 1, 1 ] ],
        // 明度 25% (l < 0.5 の枝)
        [ "hsl(0.5, 1, 0.25)",             [ 0, 0.5, 0.5, 1 ] ],      // hsl(180deg 100% 25%) = #008080
        // 明度 75% (l >= 0.5 の枝)
        [ "hsl(0, 1, 0.75)",               [ 1, 0.5, 0.5, 1 ] ],      // hsl(0deg 100% 75%)   = #ff8080
        // hsla は alpha が第 4 引数
        [ "hsla(0.1, 1, 0.5, 0.25)",       [ 1, 0.6, 0, 0.25 ] ],
    ];
    for ( const [ source, expected ] of table ) {
        expectColor( Tiles3DStyleExpression.parse( source ).evaluate( {} ), expected );
    }
} );


test.each( [
    // 色相 2.5 と -1.5 は 1 周ずつ折り返して 0.5 (180deg) = #00ffff
    [ "hsl(2.5, 1, 0.5)" ],
    [ "hsl(-1.5, 1, 0.5)" ],
] )( "%s wraps the hue by whole turns to hsl(0.5, 1, 0.5)", ( source ) => {
    expectColor( Tiles3DStyleExpression.parse( source ).evaluate( {} ), [ 0, 1, 1, 1 ] );
} );


// ---- style JSON 全体: OGC Styling の式例に対する結果を定数で固定 ----

// 各行は style JSON と props から、期待する show と color を出す。
// color の期待値は 8bit sRGB の定数。
const STYLE_CASES = [
    {
        name: "Height >= 80 is red, otherwise blue",
        style: { color: "(${Height} >= 80.0) ? color('red') : color('blue')", show: "${Height} > 0" },
        rows: [
            { props: { Height: 79.999 }, show: true,  color: srgb8( 0, 0, 255 ) },
            { props: { Height: 80 },     show: true,  color: srgb8( 255, 0, 0 ) },
            { props: { Height: 200 },    show: true,  color: srgb8( 255, 0, 0 ) },
            { props: { Height: 0 },      show: false, color: srgb8( 0, 0, 255 ) },
        ],
    },
];


test( "Tiles3DStyle matches the constants taken from the Styling specification examples", () => {
    for ( const style_case of STYLE_CASES ) {
        const style = Tiles3DStyle.fromJson( style_case.style );
        for ( const row of style_case.rows ) {
            const result = style.evaluate( row.props );
            expect( result.show ).toBe( row.show );
            expectColor( result.color, row.color );
        }
    }
} );
