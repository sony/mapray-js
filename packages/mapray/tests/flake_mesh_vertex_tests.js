import FlakeMesh from "../dist/es/FlakeMesh";
import SurfacePipeline from "../dist/es/SurfacePipeline";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";


// --- 法線の量子化 (INT_2_10_10_10_REV) ------------------------------------
//
// FlakeMesh は smooth 法線を 12 byte の float3 ではなく 4 byte の
// INT_2_10_10_10_REV 1 語で持つ。packNormal は GL の signed normalized 逆変換
// (max( c / 511, -1 )) と往復しなければならない。

// GL ES 3.0 の signed normalized 逆変換をそのまま書いた参照実装。
// unpackNormal の実装とは独立に、ビット取り出しを別の式で行う。
function referenceDecode( packed )
{
    const field = shift => {
        const raw = ( packed >>> shift ) & 0x3ff;
        return raw >= 0x200 ? raw - 0x400 : raw;   // 10 bit 二の補数
    };
    return [
        Math.max( field( 0 )  / 511, -1 ),
        Math.max( field( 10 ) / 511, -1 ),
        Math.max( field( 20 ) / 511, -1 ),
    ];
}


function angleErrorDeg( a, b )
{
    const la = Math.hypot( a[0], a[1], a[2] );
    const lb = Math.hypot( b[0], b[1], b[2] );
    const dot = ( a[0]*b[0] + a[1]*b[1] + a[2]*b[2] ) / ( la * lb );
    return Math.acos( Math.min( 1, Math.max( -1, dot ) ) ) * 180 / Math.PI;
}


test( "FlakeMesh.packNormal fits components in 10 bits and leaves the w bits unused", () => {
    // 各成分は 10 bit、w (bit 30-31) は常に 0。
    for ( const v of [ [1,0,0], [-1,0,0], [0,1,0], [0,-1,0], [0,0,1], [0,0,-1] ] ) {
        const packed = FlakeMesh.packNormal( v[0], v[1], v[2] );
        expect( Number.isInteger( packed ) ).toBe( true );
        expect( packed >>> 30 ).toBe( 0 );
        // 軸に平行な単位ベクトルは量子化誤差なしで往復する。
        expect( referenceDecode( packed ) ).toEqual( v );
    }
} );


test( "FlakeMesh.unpackNormal matches GL signed normalized decoding", () => {
    const dst = [ 0, 0, 0 ];
    for ( let i = 0; i < 2000; ++i ) {
        // 10 bit 3 成分を総当たりせずに広く踏む決定的な擬似乱数。
        const packed = ( ( i * 2654435761 ) & 0x3fffffff ) | 0;
        expect( Array.from( FlakeMesh.unpackNormal( packed, dst ) ) )
            .toEqual( referenceDecode( packed ) );
    }
    // 下限 (-512) は -1 へクランプされる (GL の max( c/511, -1 ))。
    expect( FlakeMesh.unpackNormal( 0x200, dst )[0] ).toBe( -1 );
} );


test( "FlakeMesh normal quantization round-trip angle error is within 0.11 degrees", () => {
    const dst = [ 0, 0, 0 ];
    let max_error = 0;

    // 単位球を決定的に一様サンプリング (黄金角スパイラル)。
    const N = 20000;
    const golden = Math.PI * ( 3 - Math.sqrt( 5 ) );
    for ( let i = 0; i < N; ++i ) {
        const z = 1 - ( 2 * i + 1 ) / N;
        const r = Math.sqrt( Math.max( 0, 1 - z * z ) );
        const theta = golden * i;
        const src = [ r * Math.cos( theta ), r * Math.sin( theta ), z ];

        FlakeMesh.unpackNormal( FlakeMesh.packNormal( src[0], src[1], src[2] ), dst );
        max_error = Math.max( max_error, angleErrorDeg( src, dst ) );
    }

    expect( max_error ).toBeLessThan( 0.11 );
    // 量子化が実際に効いている (誤差 0 = 素通し ではない) ことも押さえる。
    expect( max_error ).toBeGreaterThan( 0.01 );
} );


test( "FlakeMesh.packNormal clamps out-of-range input", () => {
    const dst = [ 0, 0, 0 ];
    FlakeMesh.unpackNormal( FlakeMesh.packNormal( 3.5, -2.0, 0 ), dst );
    expect( Array.from( dst ) ).toEqual( [ 1, -1, 0 ] );
} );


// --- 頂点レイアウト -------------------------------------------------------

// 地表のパイプラインが宣言する FlakeMesh の頂点レイアウト。法線を読むバリアントの宣言が、シェーダが読む属性を全部持つ
function getVertexLayout()
{
    const [ buffer ] = SurfacePipeline.SMOOTH_NORMAL_VERTEX_BUFFERS;
    const layout = {};
    for ( const attribute of buffer.attributes ) {
        layout[attribute.name] = { ...attribute, byte_stride: buffer.byte_stride };
    }
    return layout;
}


test( "FlakeMesh vertex layout has a 28-byte stride", () => {
    const layout = getVertexLayout();

    expect( Object.keys( layout ).sort() ).toEqual( [ "a_normal", "a_position", "a_uv" ] );

    for ( const name of Object.keys( layout ) ) {
        expect( layout[name].byte_stride ).toBe( 28 );
    }
    expect( FlakeMesh.VERTEX_SIZE * 4 ).toBe( 28 );

    expect( layout.a_position ).toMatchObject( { format: "float32x3", byte_offset: 0 } );
    expect( layout.a_uv ).toMatchObject( { format: "float32x2", byte_offset: 12 } );
    // INT_2_10_10_10_REV (正規化) は GLSL で vec4 として読み、WebGPU には対応する頂点フォーマットが無いので uint32 で渡す
    expect( layout.a_normal ).toMatchObject( { format: "uint32", gl_format: "snorm10_10_10_2", byte_offset: 24 } );

    // 法線を読まないバリアントは同じ stride の位置と UV だけを読む
    const [ plain ] = SurfacePipeline.VERTEX_BUFFERS;
    expect( plain.byte_stride ).toBe( 28 );
    expect( plain.attributes ).toEqual( [ layout.a_position, layout.a_uv ].map( ( { byte_stride, ...attribute } ) => attribute ) );
} );


// --- シェーダバリアント × レイアウトの対応 --------------------------------
//
// Material.bindVertexAttribs は「マテリアルが要求する属性がメッシュに無い」場合に
// 例外を出さず、その属性を無効化する (既定値 0 が入り normalize(0) = NaN になる)。
// バリアントが宣言する属性が常に FlakeMesh のレイアウトの部分集合であることを
// ここで固定する。

// #ifdef / #ifndef / #elif defined() / #else / #endif / #define だけを解釈する
// 最小のプリプロセッサ。surface.* が使う指令はこれで全部。
function preprocess( source )
{
    const defined = new Set();
    const stack = [];    // { taken: これまでの分岐で採用済み, active: 現在の分岐が有効 }
    const out = [];

    const isActive = () => stack.every( s => s.active );

    for ( const line of source.split( "\n" ) ) {
        const directive = /^\s*#\s*(\w+)(.*)$/.exec( line );
        if ( directive ) {
            const [ , keyword, rest ] = directive;
            const name = ( /^\s*\(?\s*(?:defined\s*\(\s*)?(\w+)/.exec( rest ) || [] )[1];

            switch ( keyword ) {
            case "ifdef":
            case "if":
                stack.push( { taken: defined.has( name ), active: defined.has( name ) } );
                continue;
            case "ifndef":
                stack.push( { taken: !defined.has( name ), active: !defined.has( name ) } );
                continue;
            case "elif": {
                const top = stack[stack.length - 1];
                top.active = !top.taken && defined.has( name );
                top.taken = top.taken || top.active;
                continue;
            }
            case "else": {
                const top = stack[stack.length - 1];
                top.active = !top.taken;
                top.taken = true;
                continue;
            }
            case "endif":
                stack.pop();
                continue;
            case "define":
                if ( isActive() ) defined.add( name );
                continue;
            default:
                continue;   // #version など
            }
        }
        if ( isActive() ) out.push( line );
    }

    expect( stack.length ).toBe( 0 );   // #endif の対応漏れ検出
    return out.join( "\n" );
}


// 有効行から `in` / `out` 宣言を集める。戻り値は { 名前: 型 }。
function collectDeclarations( source, qualifier )
{
    const result = {};
    const re = new RegExp( `^\\s*${qualifier}\\s+(\\w+)\\s+(\\w+)\\s*;`, "gm" );
    let m;
    while ( ( m = re.exec( source ) ) !== null ) {
        result[m[2]] = m[1];
    }
    return result;
}


// SurfaceMaterial のパイプラインのディスクリプタが WebGL2 でコンパイルするソース
function buildSources( options )
{
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ] } );
    const shader = SurfacePipeline.option( pass, new RenderState( {} ), SurfacePipeline.fromMaterialOption( options ) ).shader;
    return {
        vs: preprocess( shader.vertex_glsl ),
        fs: preprocess( shader.fragment_glsl ),
    };
}


const VARIANTS = [
    // 物理ライティングへ到達しうる = 法線を読む
    { name: "ground",                     options: {},                                      smooth_normal: true  },
    { name: "ground-from-space",          options: { atmosphereFromSpaceMaterial: true },   smooth_normal: true  },
    { name: "ground-in-atmosphere",       options: { atmosphereMaterial: true },            smooth_normal: true  },
    { name: "ground-opacity-by-distance", options: { groundOpacityByDistanceMaterial: true }, smooth_normal: true },
    { name: "ground-punctual",            options: { punctualMaterial: true },              smooth_normal: true  },
    // apply_physical_lighting を通らない = 法線を読まない
    { name: "night-image",                options: { nightMaterial: true },                 smooth_normal: false },
    { name: "rid-pick",                   options: { ridMaterial: true },                   smooth_normal: false },
];


test.each( VARIANTS )( "SurfaceMaterial $name attributes all exist in the FlakeMesh layout", ( { options } ) => {
    const layout_names = Object.keys( getVertexLayout() );
    const attribs = collectDeclarations( buildSources( options ).vs, "in" );

    expect( Object.keys( attribs ).length ).toBeGreaterThan( 0 );
    for ( const name of Object.keys( attribs ) ) {
        expect( layout_names ).toContain( name );
    }
} );


test.each( VARIANTS )( "SurfaceMaterial $name normal declarations match its smooth_normal variant", ( { options, smooth_normal } ) => {
    const { vs, fs } = buildSources( options );
    const attribs   = collectDeclarations( vs, "in" );
    const vs_out    = collectDeclarations( vs, "out" );
    const fs_in     = collectDeclarations( fs, "in" );

    expect( "a_normal" in attribs ).toBe( smooth_normal );
    expect( "v_gocs_normal" in vs_out ).toBe( smooth_normal );
    expect( "v_gocs_normal" in fs_in ).toBe( smooth_normal );

    if ( smooth_normal ) {
        // 属性は INT_2_10_10_10_REV (4 成分) で供給されるので vec4 で受ける。
        expect( attribs.a_normal ).toBe( "vec4" );
        // 法線を読むバリアントだけが apply_physical_lighting を持つ。
        expect( fs ).toContain( "apply_physical_lighting" );
    }
    else {
        expect( fs ).not.toContain( "apply_physical_lighting" );
    }
} );


test.each( VARIANTS )( "SurfaceMaterial $name fragment varyings match vertex shader outputs", ( { options } ) => {
    const { vs, fs } = buildSources( options );
    const vs_out = collectDeclarations( vs, "out" );
    const fs_in  = collectDeclarations( fs, "in" );

    // フラグメント入力に対応する頂点出力が無いとリンクエラーになる。
    for ( const name of Object.keys( fs_in ) ) {
        expect( vs_out[name] ).toBe( fs_in[name] );
    }
} );


test( "preprocessor stub actually switches shader branches", () => {
    // 上のテスト群が「常に同じ文字列」を見ていないことの担保 (mutation check の足場)。
    const ground = buildSources( {} ).vs;
    const night  = buildSources( { nightMaterial: true } ).vs;

    expect( ground ).not.toEqual( night );
    expect( ground ).toContain( "a_normal" );
    expect( night ).not.toContain( "a_normal" );
    expect( night ).toContain( "v_opacity" );
} );


// sample(mx,my) = (mx - mx_min) / mx_step は各頂点列を段の番号に写すので、座標が float64 の
// 精度のまま渡っていれば高さは整数の格子にちょうど乗る。
// data.array は Float32Array なので、バイト単位の OFFSET_HEIGHT を 4 で割って要素単位に直す。
const PRECISION_HEIGHT_WORD_OFFSET = FlakeMesh.OFFSET_HEIGHT / 4;
const PRECISION_VERTEX_WORDS = FlakeMesh.VERTEX_SIZE;

test( "FlakeMesh samples the DEM at float64 coordinate precision", () => {
    const z = 22, dpows = [ 3, 3 ];
    const u_count      = 1 << dpows[0];
    const u_step_count = u_count + 2;
    const v_step_count = ( 1 << dpows[1] ) + 2;
    const grid_w       = u_step_count + 1;

    // float32 の刻みが最も粗くなる π 付近に mx が来るタイル (z=22 で mx_min は約 2.40)
    const x = 3_700_000, y = 1_000_000;
    const msize   = Math.pow( 2, 1 - z ) * Math.PI;
    const mx_min  = x * msize - Math.PI;
    const mx_step = msize / u_count;

    const sampler_provider = { newSampler: () => ( { sample: ( mx, _my ) => ( mx - mx_min ) / mx_step } ) };
    const data = FlakeMesh.prototype._createVerticesData.call(
        { _center: [ 0, 0, 0 ] }, { z, x, y }, dpows, sampler_provider );

    const iv = v_step_count >> 1;
    let max_off = 0;
    for ( let iu = 0; iu <= u_step_count; ++iu ) {
        const v = data.array[ ( iv * grid_w + iu ) * PRECISION_VERTEX_WORDS + PRECISION_HEIGHT_WORD_OFFSET ];
        max_off = Math.max( max_off, Math.abs( v - Math.round( v ) ) );
    }

    expect( max_off ).toBeLessThan( 0.02 );
} );


test( "FlakeMesh reports height 0 for a flake whose DEM samples are all NaN", () => {
    const sampler_provider = { newSampler: () => ( { sample: () => NaN } ) };
    const data = FlakeMesh.prototype._createVerticesData.call(
        { _center: [ 0, 0, 0 ] }, { z: 2, x: 0, y: 3 }, [ 2, 2 ], sampler_provider );

    expect( [ data.base_height, data.height_min, data.height_max ] ).toEqual( [ 0, 0, 0 ] );
} );


test( "FlakeMesh averages only the DEM samples that are not NaN", () => {
    // 左半分を NaN、右半分を 50 m にする (z=2, x=1 は mx が 0 より負の側にある)
    const sampler_provider = { newSampler: () => ( { sample: mx => ( mx < -Math.PI / 4 ) ? NaN : 50 } ) };
    const data = FlakeMesh.prototype._createVerticesData.call(
        { _center: [ 0, 0, 0 ] }, { z: 2, x: 1, y: 1 }, [ 2, 2 ], sampler_provider );

    expect( [ data.base_height, data.height_min, data.height_max ] ).toEqual( [ 50, 50, 50 ] );
} );


// --- エンコーダへの記録 -----------------------------------------------------

function createRecordingEncoder()
{
    const calls = [];
    return {
        calls,
        setVertexBuffer: ( slot, buffer ) => calls.push( [ "setVertexBuffer", slot, buffer ] ),
        setIndexBuffer:  ( buffer, format ) => calls.push( [ "setIndexBuffer", buffer, format ] ),
        drawIndexed:     ( count ) => calls.push( [ "drawIndexed", count ] ),
    };
}


function createEncodableMesh( index_format )
{
    const mesh = Object.create( FlakeMesh.prototype );
    Object.assign( mesh, {
        _vertices: { marker: "vbo" },
        _index_format: index_format,
        _indices: { marker: "ibo" }, _num_indices: 600, _num_indices_no_edge: 384,
        _wire_indices: { marker: "wire" }, _num_wire_indices: 440,
    } );
    return mesh;
}


test.each( [
    [ "triangles", false, false, { marker: "ibo" },  600 ],
    [ "triangles without the edge", false, true, { marker: "ibo" }, 384 ],
    [ "lines", true, false, { marker: "wire" }, 440 ],
    [ "lines ignoring no_edge", true, true, { marker: "wire" }, 440 ],
] )( "encode records the vertex buffer, the %s indices and their count", ( _name, is_wire, no_edge, indices, count ) => {
    const encoder = createRecordingEncoder();
    createEncodableMesh( "@@_IF_UINT32" ).encode( encoder, is_wire, no_edge );

    expect( encoder.calls ).toEqual( [
        [ "setVertexBuffer", 0, { marker: "vbo" } ],
        [ "setIndexBuffer", indices, "@@_IF_UINT32" ],
        [ "drawIndexed", count ],
    ] );
} );


test( "encode passes the index format the mesh holds", () => {
    const encoder = createRecordingEncoder();
    createEncodableMesh( "@@_IF_UINT16" ).encode( encoder, false, false );

    expect( encoder.calls[1][2] ).toBe( "@@_IF_UINT16" );
} );


test.each( [
    [ 1, "@@_IF_UINT16" ],
    [ 65535, "@@_IF_UINT16" ],
    [ 65536, "@@_IF_UINT32" ],
] )( "a mesh with %i vertices uses the %s index format", ( num_vertices, format ) => {
    expect( FlakeMesh.indexFormatFor( num_vertices ) ).toBe( format );
} );
