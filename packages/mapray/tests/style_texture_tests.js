import { styleTexLayout, buildStyleTexelData, styleTexel, featureStyleTexel, maxStyleFeatureCount, isTranslucentAlpha } from "../dist/es/3dtiles/style/StyleTexture";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";

// ---- レイアウト ----

test( "styleTexLayout keeps a single row while count fits the max width", () => {
    expect( styleTexLayout( 10, 2048 ) ).toEqual( { width: 10, height: 1, usable_count: 10, dropped: 0 } );
    expect( styleTexLayout( 2048, 2048 ) ).toEqual( { width: 2048, height: 1, usable_count: 2048, dropped: 0 } );
    // count 0 でも 1x1 (空テクスチャ) に落ちる (0 幅テクスチャを作らない)
    expect( styleTexLayout( 0, 2048 ) ).toEqual( { width: 1, height: 1, usable_count: 0, dropped: 0 } );
} );


test( "styleTexLayout wraps into 2D when count exceeds the max width", () => {
    // 5000 > 2048 → 幅 2048、高さ ceil(5000/2048)=3、全件収まる
    expect( styleTexLayout( 5000, 2048 ) ).toEqual( { width: 2048, height: 3, usable_count: 5000, dropped: 0 } );
} );


test( "styleTexLayout caps and reports dropped features beyond max area", () => {
    // max_size=4 → 幅 4、高さ ceil(100/4)=25 は 4 を超える → 高さ 4 に打ち切り
    // 収容 16、残り 84 を dropped として報告 (無言で切り捨てない)
    expect( styleTexLayout( 100, 4 ) ).toEqual( { width: 4, height: 4, usable_count: 16, dropped: 84 } );
} );


// ---- feature 数の上限 ----

// feature ID は第三者データで、頂点 1 個の 0xFFFFFFFF だけで feature 数が 42 億になる。上限が max_size² のままだと
// 16384x16384 テクスチャ (1 GiB) の確保と 2.68 億回の式評価が描画ループ内で走る。
test( "maxStyleFeatureCount caps the style texture well below the max texture area", () => {
    // 実 GPU の典型値。max_size² = 268435456 ではなく、高さ 64 行までに抑える
    expect( maxStyleFeatureCount( 16384 ) ).toBe( 16384 * 64 );
    expect( maxStyleFeatureCount( 2048 ) ).toBe( 2048 * 64 );
    // 上限のレイアウトは確保可能な大きさに収まる (RGBA8 で 4 MiB)
    const layout = styleTexLayout( maxStyleFeatureCount( 16384 ), 16384 );
    expect( layout.dropped ).toBe( 0 );
    expect( layout.width * layout.height * 4 ).toBe( 4 * 1024 * 1024 );
} );


test( "maxStyleFeatureCount never exceeds the representable texture area", () => {
    // max_size が 64 行より小さい環境 (テストシーム含む) でも面積を超えない
    expect( maxStyleFeatureCount( 4 ) ).toBe( 16 );
    expect( maxStyleFeatureCount( 64 ) ).toBe( 64 * 64 );
    expect( maxStyleFeatureCount( 1 ) ).toBe( 1 );
    expect( styleTexLayout( maxStyleFeatureCount( 4 ), 4 ).dropped ).toBe( 0 );
} );


// ---- データ生成 ----

const HEIGHT_STYLE = Tiles3DStyle.fromJson( {
    color: "(${Height} >= 80) ? color('red') : color('blue')",
} );
// 偶数 fid = 高い(赤) / 奇数 fid = 低い(青)
const getProps = ( fid ) => ( { Height: fid % 2 === 0 ? 90 : 10 } );

test( "buildStyleTexelData writes RGBA per feature at row-major offset", () => {
    const { data, layout } = buildStyleTexelData( 4, getProps, HEIGHT_STYLE, 2048 );
    expect( layout ).toEqual( { width: 4, height: 1, usable_count: 4, dropped: 0 } );
    expect( data.length ).toBe( 4 * 1 * 4 );
    // fid=0 → 赤, fid=1 → 青
    expect( Array.from( data.slice( 0, 4 ) ) ).toEqual( [ 255, 0, 0, 255 ] );
    expect( Array.from( data.slice( 4, 8 ) ) ).toEqual( [ 0, 0, 255, 255 ] );
} );


test( "buildStyleTexelData places wrapped features at the shader-matching texel", () => {
    // 5000 features、幅 2048 で折り返す。シェーダは ivec2(fid % 2048, fid / 2048) を引く。
    // data は row-major なので data[fid*4] がその texel に一致する。
    const { data, layout } = buildStyleTexelData( 5000, getProps, HEIGHT_STYLE, 2048 );
    expect( layout ).toEqual( { width: 2048, height: 3, usable_count: 5000, dropped: 0 } );
    expect( data.length ).toBe( 2048 * 3 * 4 );
    // fid=2049 は 2 行目 (x=1,y=1) の texel。奇数なので青。
    const base = 2049 * 4;
    expect( Array.from( data.slice( base, base + 4 ) ) ).toEqual( [ 0, 0, 255, 255 ] );
} );


test( "buildStyleTexelData encodes show=false as alpha 0 (discarded by shader)", () => {
    const style = Tiles3DStyle.fromJson( { color: "color('red')", show: "${Height} >= 80" } );
    const { data } = buildStyleTexelData( 2, ( fid ) => ( { Height: fid === 0 ? 90 : 10 } ), style, 2048 );
    expect( data[3] ).toBe( 255 );   // fid=0: show=true
    expect( data[7] ).toBe( 0 );     // fid=1: show=false → alpha 0
} );


// ---- 半透明合成の要否 ----

// alpha<1 の feature が 1 つでもあればタイルの描画に半透明合成が必要。show=false (alpha 0) は discard するので不要。
test( "buildStyleTexelData reports whether any feature needs alpha blending", () => {
    const opaque = Tiles3DStyle.fromJson( { color: "color('red')" } );
    expect( buildStyleTexelData( 3, () => ( {} ), opaque, 2048 ).has_translucent ).toBe( false );

    // show=false の alpha 0 は discard 経路。合成は要らない
    const hidden = Tiles3DStyle.fromJson( { color: "color('red')", show: "false" } );
    const hidden_build = buildStyleTexelData( 3, () => ( {} ), hidden, 2048 );
    expect( hidden_build.data[3] ).toBe( 0 );
    expect( hidden_build.has_translucent ).toBe( false );

    // alpha<1 が 1 件でもあれば true (ここは fid=1 のみ半透明)
    const mixed = Tiles3DStyle.fromJson( {
        color: "(${Height} >= 80) ? rgba(255, 0, 0, 0.35) : color('blue')",
    } );
    const mixed_build = buildStyleTexelData( 2, ( fid ) => ( { Height: fid === 1 ? 90 : 10 } ), mixed, 2048 );
    expect( mixed_build.data[3] ).toBe( 255 );
    expect( mixed_build.data[7] ).toBe( 89 );   // round(0.35 * 255)
    expect( mixed_build.has_translucent ).toBe( true );
} );


test( "isTranslucentAlpha treats only the strictly interior alphas as blended", () => {
    expect( isTranslucentAlpha( 0 ) ).toBe( false );     // show=false → discard
    expect( isTranslucentAlpha( 255 ) ).toBe( false );   // 不透明
    expect( isTranslucentAlpha( 1 ) ).toBe( true );
    expect( isTranslucentAlpha( 89 ) ).toBe( true );
    expect( isTranslucentAlpha( 254 ) ).toBe( true );
} );


// ---- feature-state (hover/select) ----

test( "styleTexel applies feature-state to a single texel", () => {
    const style = Tiles3DStyle.fromJson( { color: "${state.hover} === true ? color('yellow') : color('blue')" } );
    expect( styleTexel( style, {} ) ).toEqual( [ 0, 0, 255, 255 ] );                     // state 無し → 青
    expect( styleTexel( style, {}, { hover: true } ) ).toEqual( [ 255, 255, 0, 255 ] );  // hover → 黄
    // show=false は alpha 0
    const s2 = Tiles3DStyle.fromJson( { color: "color('red')", show: "!${state.hidden}" } );
    expect( styleTexel( s2, {}, { hidden: true } )[3] ).toBe( 0 );
    expect( styleTexel( s2, {}, { hidden: false } )[3] ).toBe( 255 );
} );


test( "buildStyleTexelData applies per-feature state via get_state", () => {
    const style = Tiles3DStyle.fromJson( { color: "${state.sel} === true ? color('yellow') : color('blue')" } );
    // fid=1 だけ selected
    const { data } = buildStyleTexelData( 3, () => ( {} ), style, 2048, ( fid ) => ( fid === 1 ? { sel: true } : undefined ) );
    expect( Array.from( data.slice( 0, 4 ) ) ).toEqual( [ 0, 0, 255, 255 ] );     // fid0 青
    expect( Array.from( data.slice( 4, 8 ) ) ).toEqual( [ 255, 255, 0, 255 ] );   // fid1 黄 (selected)
    expect( Array.from( data.slice( 8, 12 ) ) ).toEqual( [ 0, 0, 255, 255 ] );    // fid2 青
} );


// ---- 評価に失敗した feature だけを既定値にする ----

// Styling の既定値は show: true、color: color('#FFFFFF') (style.schema.json)
const DEFAULT_TEXEL = [ 255, 255, 255, 255 ];

const texelsOf = ( data, count ) => Array.from( { length: count }, ( _, fid ) => Array.from( data.slice( fid * 4, fid * 4 + 4 ) ) );

// color(${c}) は未知の色名で throw する。h は show 用 (color が失敗しても show の結果は使う)
const NAMED_STYLE = Tiles3DStyle.fromJson( { show: "${h} > 5", color: "color(${c})" } );

test( "buildStyleTexelData defaults only the features whose evaluation throws", () => {
    const props = [
        { h: 10, c: "red" },
        { h: 0,  c: "no-such-color" },
        { h: 10, c: "blue" },
        { h: 0,  c: "red" },
        { h: 10, c: "\u{1F3E0}" },
    ];
    const errors = [];
    const { data } = buildStyleTexelData( props.length, ( fid ) => props[fid], NAMED_STYLE, 2048, undefined,
        ( kind, detail ) => errors.push( [ kind, detail instanceof Error ] ) );
    expect( texelsOf( data, props.length ) ).toEqual( [
        [ 255, 0, 0, 255 ],
        [ 255, 255, 255, 0 ],       // color は失敗しても show=false は保つ
        [ 0, 0, 255, 255 ],
        [ 255, 0, 0, 0 ],           // 例外を出さない feature の show=false はそのまま
        DEFAULT_TEXEL,
    ] );
    expect( errors ).toEqual( [ [ "evaluation", true ], [ "evaluation", true ] ] );
} );


// Styling「Operator rules」に合わない型の演算は評価のエラーになり、その feature だけが既定値になる
test( "buildStyleTexelData defaults the features whose operands break the operator rules", () => {
    const style = Tiles3DStyle.fromJson( {
        show: "${h} !== undefined && ${h} > 0",
        color: { conditions: [
            [ "${usage} =~ regExp('^4')", "color('red')" ],
            [ "${flag}",                 "color('blue')" ],
        ] },
    } );
    const props = [
        { h: 10, usage: "402", flag: false },
        { h: 10, usage: [ "402" ], flag: false },   // =~ に配列
        { h: "10", usage: "402", flag: false },     // > に文字列
        { h: 10, usage: "999", flag: 1 },           // 条件が数値
        { usage: "999", flag: true },               // h が無い: && で短絡して show=false
        { h: 10, usage: "999", flag: false },       // どの条件にも当たらない: 既定の白
    ];
    const errors = [];
    const { data } = buildStyleTexelData( props.length, ( fid ) => props[fid], style, 2048, undefined,
        ( kind ) => errors.push( kind ) );
    expect( texelsOf( data, props.length ) ).toEqual( [
        [ 255, 0, 0, 255 ],
        DEFAULT_TEXEL,
        DEFAULT_TEXEL,
        DEFAULT_TEXEL,
        [ 0, 0, 255, 0 ],
        DEFAULT_TEXEL,
    ] );
    expect( errors ).toEqual( [ "evaluation", "evaluation", "evaluation" ] );
} );


test( "buildStyleTexelData paints every feature white and keeps show when every color evaluation throws", () => {
    const errors = [];
    const props = [ { h: 0, c: "" }, { h: 10, c: "" }, { h: 0, c: "" } ];
    const { data, has_translucent } = buildStyleTexelData( 3, ( fid ) => props[fid], NAMED_STYLE, 2048, undefined,
        ( kind ) => errors.push( kind ) );
    expect( texelsOf( data, 3 ) ).toEqual( [ [ 255, 255, 255, 0 ], DEFAULT_TEXEL, [ 255, 255, 255, 0 ] ] );
    expect( has_translucent ).toBe( false );
    expect( errors ).toEqual( [ "evaluation", "evaluation", "evaluation" ] );
} );


test( "buildStyleTexelData defaults a feature whose properties cannot be read", () => {
    const errors = [];
    const get = ( fid ) => {
        if ( fid === 1 ) {
            throw new RangeError( "corrupt batch table" );
        }
        return { h: 10, c: "red" };
    };
    const { data } = buildStyleTexelData( 2, get, NAMED_STYLE, 2048, undefined, ( kind ) => errors.push( kind ) );
    expect( texelsOf( data, 2 ) ).toEqual( [ [ 255, 0, 0, 255 ], DEFAULT_TEXEL ] );
    expect( errors ).toEqual( [ "evaluation" ] );
    expect( () => featureStyleTexel( NAMED_STYLE, get, 1 ) ).not.toThrow();
} );


test( "styleTexel does not throw without an error handler", () => {
    expect( styleTexel( NAMED_STYLE, { h: 10, c: "no-such-color" } ) ).toEqual( DEFAULT_TEXEL );
} );


// 色でない値は [NaN,NaN,NaN,NaN] → Uint8ClampedArray で 0 → alpha 0 となり黙って消えるので、既定値へ落とす
test.each( [
    [ "a string",                 "'red'",   {} ],
    [ "a number",                 "${h}",    { h: 3 } ],
    [ "an array of length 2",     "${v}",    { v: [ 1, 0 ] } ],
    [ "an array of length 5",     "${v}",    { v: [ 1, 0, 0, 1, 1 ] } ],
    [ "an array of strings",      "${v}",    { v: [ "1", "0", "0", "1" ] } ],
    [ "an array containing NaN",  "${v}",    { v: [ 1, 0, 0, Number.NaN ] } ],
    [ "an object",                "${v}",    { v: { r: 1 } } ],
    [ "a boolean",                "true",    {} ],
] )( "styleTexel paints white when color evaluates to %s", ( _label, color, props ) => {
    const errors = [];
    const style = Tiles3DStyle.fromJson( { color } );
    expect( styleTexel( style, props, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( DEFAULT_TEXEL );
    expect( errors ).toEqual( [ "color" ] );
} );


// 失敗したプロパティだけが既定値になる。show が失敗したときだけ表示・白
test.each( [
    [ "show is false and color throws",            { show: "false", color: "color('no-such-color')" },      [ 255, 255, 255, 0 ] ],
    [ "show is true and color throws",             { show: "true", color: "color('no-such-color')" },       DEFAULT_TEXEL ],
    [ "a define used only by color throws",        { defines: { c: "color('no-such-color')" }, show: "false", color: "${c}" }, [ 255, 255, 255, 0 ] ],
    [ "show throws even though color is valid",    { show: "${s} > 0", color: "color('red')" },             DEFAULT_TEXEL ],
    [ "pointSize throws",                          { show: "true", color: "color('red')", pointSize: "'a' * 1" }, [ 255, 0, 0, 255 ] ],
    [ "pointSize throws on a hidden feature",      { show: "false", color: "color('red')", pointSize: "'a' * 1" }, [ 255, 0, 0, 0 ] ],
    [ "a meta value throws",                       { color: "color('blue')", meta: { m: "'a' * 1" } },     [ 0, 0, 255, 255 ] ],
] )( "styleTexel keeps the other properties when %s", ( _label, json, expected ) => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const style = Tiles3DStyle.fromJson( json );
        const errors = [];
        expect( styleTexel( style, { s: "x" }, undefined, ( kind, detail ) => errors.push( [ kind, detail instanceof Error ] ) ) ).toEqual( expected );
        expect( errors ).toEqual( [ [ "evaluation", true ] ] );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "Tiles3DStyle.evaluate still throws when any property fails", () => {
    const style = Tiles3DStyle.fromJson( { show: "false", color: "color('no-such-color')" } );
    expect( () => style.evaluate( {} ) ).toThrow( /unknown color/ );
} );


test( "styleTexel keeps the evaluated show when only the color is not a color", () => {
    const errors = [];
    const style = Tiles3DStyle.fromJson( { show: "false", color: "'red'" } );
    expect( styleTexel( style, {}, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( [ 255, 255, 255, 0 ] );
    expect( errors ).toEqual( [ "color" ] );
} );


// undefined は「どの条件にも当たらない」と同じで、仕様の既定 (白) へ落ちる。警告はしない
test( "styleTexel paints white without an error when color evaluates to undefined", () => {
    const errors = [];
    const on_error = ( kind ) => errors.push( kind );
    expect( styleTexel( Tiles3DStyle.fromJson( { color: "${missing}" } ), {}, undefined, on_error ) ).toEqual( DEFAULT_TEXEL );
    expect( errors ).toEqual( [] );
} );


// 長さ 4 でない配列は、印付きでも素でも色ではない
test.each( [
    [ "a vec3",                             "vec3( 1, 0, 0 )",      {} ],
    [ "a vec2",                             "vec2( 1 )",            {} ],
    [ "a property array of 3 numbers",      "${v}",                 { v: [ 1, 0, 0 ] } ],
] )( "styleTexel rejects %s as a color", ( _label, color, props ) => {
    const errors = [];
    const style = Tiles3DStyle.fromJson( { show: "true", color } );
    expect( styleTexel( style, props, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( DEFAULT_TEXEL );
    expect( errors ).toEqual( [ "color" ] );
} );


test.each( [
    [ "vec4 with four numbers",    "vec4( 1, 0, 0, 0.5 )",           {}, [ 255, 0, 0, 128 ] ],
    [ "a vec4 from a vec3",        "vec4( vec3( 0, 1, 0 ), 1 )",     {}, [ 0, 255, 0, 255 ] ],
    [ "a color keyword",           "color( 'blue' )",                {}, [ 0, 0, 255, 255 ] ],
    [ "arithmetic on colors",      "color( 'red' ) * vec4( 0.5 )",   {}, [ 128, 0, 0, 128 ] ],
    [ "a conditional",             "${t} ? color( 'red' ) : color( 'blue' )", { t: true }, [ 255, 0, 0, 255 ] ],
    [ "a clamped vec4",            "clamp( vec4( 2, -1, 0.5, 1 ), 0, 1 )", {}, [ 255, 0, 128, 255 ] ],
    [ "mix of two colors",         "mix( color( 'red' ), color( 'blue' ), 0.5 )", {}, [ 128, 0, 128, 255 ] ],
    [ "a vec4 built from a property", "vec4( ${v} )",              { v: 1 }, [ 255, 255, 255, 255 ] ],
] )( "styleTexel accepts %s as a color", ( _label, color, props, expected ) => {
    const errors = [];
    const style = Tiles3DStyle.fromJson( { color } );
    expect( styleTexel( style, props, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( expected );
    expect( errors ).toEqual( [] );
} );


// Tiles3DStyle.Result.color is a Vector4, so a plain array of 4 finite numbers is a color like a vec4 is
test.each( [
    [ "a vec4",                              "vec4( 1, 0, 0, 0.5 )",   {},                          [ 255, 0, 0, 128 ] ],
    [ "a property array of 4 numbers",       "${v}",                   { v: [ 1, 0, 0, 0.5 ] },     [ 255, 0, 0, 128 ] ],
    [ "an array literal of 4 numbers",       "[ 1, 0, 0, 0.5 ]",       {},                          [ 255, 0, 0, 128 ] ],
    [ "an element of an array of arrays",    "${v}[0]",                { v: [ [ 0, 1, 0, 1 ] ] },   [ 0, 255, 0, 255 ] ],
    [ "a sub-property array of 4 numbers",   "${a.rgba}",              { a: { rgba: [ 0, 0, 1, 1 ] } }, [ 0, 0, 255, 255 ] ],
] )( "styleTexel and featureStyleTexel give the same texel for %s", ( _label, color, props, expected ) => {
    const style = Tiles3DStyle.fromJson( { color } );
    const errors = [];
    expect( styleTexel( style, props, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( expected );
    expect( featureStyleTexel( style, () => props, 0, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( expected );
    expect( errors ).toEqual( [] );
} );


test.each( [
    [ "an array of length 3",                 [ 1, 0, 0 ] ],
    [ "an array of length 5",                 [ 1, 0, 0, 1, 1 ] ],
    [ "an array containing NaN",              [ 1, 0, 0, Number.NaN ] ],
    [ "an array containing Infinity",         [ 1, 0, 0, Number.POSITIVE_INFINITY ] ],
    [ "an array containing -Infinity",        [ 1, 0, 0, Number.NEGATIVE_INFINITY ] ],
    [ "an array of strings",                  [ "1", "0", "0", "1" ] ],
    [ "a non-array",                          { r: 1 } ],
] )( "styleTexel and featureStyleTexel paint white with a warning for %s", ( _label, v ) => {
    const style = Tiles3DStyle.fromJson( { color: "${v}" } );
    for ( const run of [
        ( on_error ) => styleTexel( style, { v }, undefined, on_error ),
        ( on_error ) => featureStyleTexel( style, () => ( { v } ), 0, undefined, on_error ),
    ] ) {
        const errors = [];
        expect( run( ( kind ) => errors.push( kind ) ) ).toEqual( DEFAULT_TEXEL );
        expect( errors ).toEqual( [ "color" ] );
    }
} );


test( "Tiles3DStyle.evaluate returns a plain length-4 numeric array as the color unchanged", () => {
    expect( Tiles3DStyle.fromJson( { color: "${v}" } ).evaluate( { v: [ 1, 0, 0, 0.5 ] } ).color ).toEqual( [ 1, 0, 0, 0.5 ] );
} );


// 公開の evaluate は色でない値を投げる。描画の経路 (styleTexel) はそれまでどおり "color" として報告して白にする
test( "Tiles3DStyle.evaluate throws on a non-color array that styleTexel paints white", () => {
    const style = Tiles3DStyle.fromJson( { color: "${v}" } );
    expect( () => style.evaluate( { v: [ 1, 0 ] } ) ).toThrow( /not a vec4/ );
    const errors = [];
    expect( styleTexel( style, { v: [ 1, 0 ] }, undefined, ( kind ) => errors.push( kind ) ) ).toEqual( DEFAULT_TEXEL );
    expect( errors ).toEqual( [ "color" ] );
} );


test( "buildStyleTexelData reports a non-color once per feature and keeps the other features", () => {
    const errors = [];
    const style = Tiles3DStyle.fromJson( { color: { conditions: [ [ "${c} === 1", "${rgba}" ], [ "true", "color( 'red' )" ] ] } } );
    const props = [ { c: 1, rgba: [ 0, 1, 0 ] }, { c: 2 } ];
    const { data } = buildStyleTexelData( 2, ( fid ) => props[fid], style, 2048, undefined, ( kind ) => errors.push( kind ) );
    expect( texelsOf( data, 2 ) ).toEqual( [ DEFAULT_TEXEL, [ 255, 0, 0, 255 ] ] );
    expect( errors ).toEqual( [ "color" ] );
} );


// 既定の白 (color が無い・どの条件にも当たらない) は色として受理され、警告も出さない
test( "styleTexel treats the default color as a color without reporting", () => {
    const errors = [];
    const on_error = ( kind ) => errors.push( kind );
    expect( styleTexel( Tiles3DStyle.fromJson( {} ), {}, undefined, on_error ) ).toEqual( DEFAULT_TEXEL );
    expect( styleTexel( Tiles3DStyle.fromJson( { show: "false" } ), {}, undefined, on_error ) ).toEqual( [ 255, 255, 255, 0 ] );
    expect( styleTexel( Tiles3DStyle.fromJson( { color: { conditions: [ [ "false", "color('red')" ] ] } } ), {}, undefined, on_error ) ).toEqual( DEFAULT_TEXEL );
    expect( errors ).toEqual( [] );
} );
