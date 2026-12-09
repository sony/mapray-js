import { RenderState } from "../dist/es/gpu/index";
import { WebGPURenderState } from "../dist/es/gpu/webgpu/index";
import { WebGL2RenderState } from "../dist/es/gpu/webgl2/index";
import { compareFuncTable } from "../dist/es/gpu/webgl2/WebGL2RenderState";
import { COMPARE_FUNC } from "../dist/es/gpu/webgpu/WebGPURenderState";
import GL_CONSTANTS from "./mocks/webgl2-constants.cjs";


// 呼び出しを記録するだけの WebGL2 コンテキスト。定数は互いに重ならない値にして、
// どの引数が渡ったかを見分けられるようにする。
function fakeGL()
{
    const names = [
        "ZERO", "ONE", "SRC_COLOR", "ONE_MINUS_SRC_COLOR", "SRC_ALPHA", "ONE_MINUS_SRC_ALPHA",
        "DST_COLOR", "ONE_MINUS_DST_COLOR", "DST_ALPHA", "ONE_MINUS_DST_ALPHA", "SRC_ALPHA_SATURATE",
        "NEVER", "LESS", "EQUAL", "LEQUAL", "GREATER", "NOTEQUAL", "GEQUAL", "ALWAYS",
        "KEEP", "REPLACE", "INVERT", "INCR", "DECR", "INCR_WRAP", "DECR_WRAP",
        "BLEND", "DEPTH_TEST", "STENCIL_TEST", "CULL_FACE", "POLYGON_OFFSET_FILL",
        "FRONT", "BACK", "CW", "CCW", "FUNC_ADD",
    ];
    const gl = { calls: [] };
    names.forEach( ( name, i ) => { gl[name] = 1000 + i; } );
    // ZERO は定数としてもステンシル操作としても使われる (GL と同じ)
    for ( const fn of [ "enable", "disable", "blendEquation", "blendFuncSeparate", "depthFunc", "depthMask",
                        "stencilFuncSeparate", "stencilOpSeparate", "stencilMask", "cullFace", "frontFace",
                        "colorMask", "polygonOffset", "useProgram" ] ) {
        gl[fn] = ( ...args ) => gl.calls.push( [ fn, ...args ] );
    }
    gl.name = value => names.find( n => gl[n] === value ) ?? value;
    return gl;
}


function callsOf( gl, fn )
{
    return gl.calls.filter( c => c[0] === fn ).map( c => [ c[0], ...c.slice( 1 ).map( v => gl.name( v ) ) ] );
}


test( "the defaults match the current drawing (depth LEQUAL / back-face culling / no blending)", () => {
    const state = new RenderState();
    expect( state.blend ).toBeNull();
    expect( state.depth_test ).toBe( true );
    expect( state.depth_write ).toBe( true );
    expect( state.depth_func ).toBe( RenderState.CompareFunc.LESS_EQUAL );
    expect( state.stencil ).toBeNull();
    expect( state.cull ).toBe( RenderState.CullMode.BACK );
    expect( state.front_face ).toBe( RenderState.FrontFace.CCW );
    expect( state.color_write ).toBe( true );
    expect( state.depth_bias ).toBe( 0 );
} );


test( "the same option gives the same key and a different one gives a different key", () => {
    const a = new RenderState( { blend: RenderState.ALPHA_BLEND } );
    const b = new RenderState( { blend: { ...RenderState.ALPHA_BLEND } } );
    expect( a.key ).toBe( b.key );

    const c = new RenderState( { blend: RenderState.PREMULTIPLIED_BLEND } );
    expect( a.key ).not.toBe( c.key );

    // 1 エントリだけ違えばキーも違う
    for ( const option of [
        { depth_test: false }, { depth_write: false }, { color_write: false },
        { depth_func: RenderState.CompareFunc.ALWAYS },
        { cull: RenderState.CullMode.NONE },
        { front_face: RenderState.FrontFace.CW },
        { depth_bias: -8 }, { depth_bias_slope_scale: -8 },
    ] ) {
        expect( new RenderState( option ).key ).not.toBe( new RenderState().key );
    }
} );


test( "with replaces only the given fields", () => {
    const base = new RenderState( { blend: RenderState.ALPHA_BLEND, cull: RenderState.CullMode.NONE } );
    const derived = base.with( { depth_write: false } );

    expect( derived.blend ).toBe( RenderState.ALPHA_BLEND );
    expect( derived.cull ).toBe( RenderState.CullMode.NONE );
    expect( derived.depth_write ).toBe( false );
    expect( base.depth_write ).toBe( true );          // 元は変わらない

    // null を明示すれば消せる
    expect( base.with( { blend: null } ).blend ).toBeNull();
} );


test.each( [
    [ "color_write",            false ],
    [ "depth_bias",             -4 ],
    [ "depth_bias_slope_scale", -2 ],
] )( "with replaces %s and keeps the other items", ( field, value ) => {
    const base = new RenderState( { cull: RenderState.CullMode.NONE } );
    const derived = base.with( { [field]: value } );
    expect( derived[field] ).toBe( value );
    expect( derived[field] ).not.toBe( base[field] );
    expect( derived.cull ).toBe( RenderState.CullMode.NONE );
} );


test( "every enum value has an entry in the tables of both backends", () => {
    const gl = fakeGL();
    const applier = new WebGL2RenderState( gl );

    for ( const factor of Object.values( RenderState.BlendFactor ) ) {
        const state = new RenderState( { blend: {
            src_color: factor, dst_color: factor, src_alpha: factor, dst_alpha: factor,
        } } );
        expect( WebGPURenderState.toBlendState( state ).color.srcFactor ).toBeTruthy();
        applier.invalidate();
        expect( () => applier.apply( state ) ).not.toThrow();
    }

    for ( const func of Object.values( RenderState.CompareFunc ) ) {
        const state = new RenderState( { depth_func: func } );
        expect( WebGPURenderState.toDepthStencilState( state, "depth24plus" ).depthCompare ).toBeTruthy();
        applier.invalidate();
        expect( () => applier.apply( state ) ).not.toThrow();
    }

    for ( const op of Object.values( RenderState.StencilOp ) ) {
        const face = { compare: RenderState.CompareFunc.ALWAYS, fail_op: op, depth_fail_op: op, pass_op: op };
        const state = new RenderState( { stencil: { front: face, back: face, reference: 0, read_mask: 0xff } } );
        expect( WebGPURenderState.toDepthStencilState( state, "depth24plus" ).stencilFront.failOp ).toBeTruthy();
        applier.invalidate();
        expect( () => applier.apply( state ) ).not.toThrow();
    }

    for ( const mode of Object.values( RenderState.CullMode ) ) {
        expect( WebGPURenderState.toPrimitiveState( new RenderState( { cull: mode } ), "triangle-list" ).cullMode ).toBeTruthy();
    }
    for ( const face of Object.values( RenderState.FrontFace ) ) {
        expect( WebGPURenderState.toPrimitiveState( new RenderState( { front_face: face } ), "triangle-list" ).frontFace ).toBeTruthy();
    }
} );


test( "WebGPU: no blending gives undefined, and no depth format gives an undefined depth-stencil state", () => {
    const plain = new RenderState();
    expect( WebGPURenderState.toBlendState( plain ) ).toBeUndefined();
    expect( WebGPURenderState.toDepthStencilState( plain, null ) ).toBeUndefined();
    expect( WebGPURenderState.toDepthStencilState( plain, "depth24plus" ).format ).toBe( "depth24plus" );
} );


test( "WebGPU: a disabled depth test is depthCompare = always", () => {
    // WebGPU に「深度テストを無効にする」設定は無い。
    const state = new RenderState( { depth_test: false, depth_write: false } );
    const ds = WebGPURenderState.toDepthStencilState( state, "depth24plus" );
    expect( ds.depthCompare ).toBe( "always" );
    expect( ds.depthWriteEnabled ).toBe( false );
} );


test( "WebGPU: a disabled depth test does not write depth even when depth_write is on, the same as WebGL2", () => {
    // GL は DEPTH_TEST を無効にすると深度バッファを更新しない。
    const state = new RenderState( { depth_test: false, depth_write: true } );
    expect( WebGPURenderState.toDepthStencilState( state, "depth24plus" ).depthWriteEnabled ).toBe( false );
} );


test( "WebGPU: the blend settings of the existing code map unchanged", () => {
    // RenderStage が使っている blendFuncSeparate( SRC_ALPHA, ONE_MINUS_SRC_ALPHA, ZERO, ONE )
    const ds = WebGPURenderState.toBlendState( new RenderState( { blend: RenderState.ALPHA_BLEND } ) );
    expect( ds ).toEqual( {
        color: { operation: "add", srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
        alpha: { operation: "add", srcFactor: "zero", dstFactor: "one" },
    } );
} );


test( "WebGPU: the stencil read mask goes to the depth stencil state", () => {
    const face = {
        compare: RenderState.CompareFunc.ALWAYS,
        fail_op: RenderState.StencilOp.KEEP,
        depth_fail_op: RenderState.StencilOp.INCREMENT_WRAP,
        pass_op: RenderState.StencilOp.KEEP,
    };
    const state = new RenderState( { stencil: { front: face, back: face, reference: 0x80, read_mask: 0x80 } } );
    expect( WebGPURenderState.toDepthStencilState( state, "depth24plus" ).stencilReadMask ).toBe( 0x80 );
} );


test( "WebGL2: applying the defaults matches the current calls", () => {
    const gl = fakeGL();
    new WebGL2RenderState( gl ).apply( new RenderState() );

    expect( callsOf( gl, "disable" ) ).toEqual( [ [ "disable", "BLEND" ], [ "disable", "STENCIL_TEST" ],
                                                  [ "disable", "POLYGON_OFFSET_FILL" ] ] );
    expect( callsOf( gl, "enable" ) ).toEqual( [ [ "enable", "DEPTH_TEST" ], [ "enable", "CULL_FACE" ] ] );
    expect( callsOf( gl, "depthFunc" ) ).toEqual( [ [ "depthFunc", "LEQUAL" ] ] );
    expect( callsOf( gl, "cullFace" ) ).toEqual( [ [ "cullFace", "BACK" ] ] );
    expect( callsOf( gl, "frontFace" ) ).toEqual( [ [ "frontFace", "CCW" ] ] );
    expect( gl.calls.filter( c => c[0] === "depthMask" ) ).toEqual( [ [ "depthMask", true ] ] );
} );


test( "WebGL2: alpha blending matches the current blendFuncSeparate", () => {
    const gl = fakeGL();
    new WebGL2RenderState( gl ).apply( new RenderState( { blend: RenderState.ALPHA_BLEND } ) );

    expect( callsOf( gl, "blendFuncSeparate" ) ).toEqual( [
        [ "blendFuncSeparate", "SRC_ALPHA", "ONE_MINUS_SRC_ALPHA", "ZERO", "ONE" ],
    ] );
    expect( callsOf( gl, "enable" ) ).toContainEqual( [ "enable", "BLEND" ] );
} );


test( "WebGL2: polygonOffset gets (factor, units) in this order", () => {
    // 既存コードの polygonOffset( -8, -8 )。WebGPU の slope scale が factor に当たる。
    const gl = fakeGL();
    new WebGL2RenderState( gl ).apply(
        new RenderState( { depth_bias: -8, depth_bias_slope_scale: -8 } ) );

    expect( callsOf( gl, "polygonOffset" ) ).toEqual( [ [ "polygonOffset", -8, -8 ] ] );
    expect( callsOf( gl, "enable" ) ).toContainEqual( [ "enable", "POLYGON_OFFSET_FILL" ] );
} );


test( "WebGL2: the BAKE stencil settings match the current calls", () => {
    // Scene.ts の front: KEEP/DECR_WRAP/KEEP、back: KEEP/INCR_WRAP/KEEP、ALWAYS(0x80,0x80)
    const gl = fakeGL();
    new WebGL2RenderState( gl ).apply( new RenderState( {
        color_write: false,
        depth_write: false,
        cull: RenderState.CullMode.NONE,
        stencil: {
            front: { compare: RenderState.CompareFunc.ALWAYS, fail_op: RenderState.StencilOp.KEEP,
                     depth_fail_op: RenderState.StencilOp.DECREMENT_WRAP, pass_op: RenderState.StencilOp.KEEP },
            back:  { compare: RenderState.CompareFunc.ALWAYS, fail_op: RenderState.StencilOp.KEEP,
                     depth_fail_op: RenderState.StencilOp.INCREMENT_WRAP, pass_op: RenderState.StencilOp.KEEP },
            reference: 0x80,
            read_mask: 0x80,
        },
    } ) );

    expect( callsOf( gl, "stencilFuncSeparate" ) ).toEqual( [
        [ "stencilFuncSeparate", "FRONT", "ALWAYS", 0x80, 0x80 ],
        [ "stencilFuncSeparate", "BACK",  "ALWAYS", 0x80, 0x80 ],
    ] );
    expect( callsOf( gl, "stencilOpSeparate" ) ).toEqual( [
        [ "stencilOpSeparate", "FRONT", "KEEP", "DECR_WRAP", "KEEP" ],
        [ "stencilOpSeparate", "BACK",  "KEEP", "INCR_WRAP", "KEEP" ],
    ] );
    expect( gl.calls.filter( c => c[0] === "colorMask" ) ).toEqual( [ [ "colorMask", false, false, false, false ] ] );
    expect( callsOf( gl, "disable" ) ).toContainEqual( [ "disable", "CULL_FACE" ] );
} );


test( "WebGL2: the stencil write_mask goes to stencilMask and defaults to 0xff", () => {
    const face = { compare: RenderState.CompareFunc.ALWAYS, fail_op: RenderState.StencilOp.KEEP,
                   depth_fail_op: RenderState.StencilOp.KEEP, pass_op: RenderState.StencilOp.REPLACE };

    const gl = fakeGL();
    new WebGL2RenderState( gl ).apply( new RenderState( {
        stencil: { front: face, back: face, reference: 0x40, read_mask: 0xff, write_mask: 0x40 },
    } ) );
    expect( callsOf( gl, "stencilMask" ) ).toEqual( [ [ "stencilMask", 0x40 ] ] );

    const gl2 = fakeGL();
    new WebGL2RenderState( gl2 ).apply( new RenderState( {
        stencil: { front: face, back: face, reference: 0x40, read_mask: 0xff },
    } ) );
    expect( callsOf( gl2, "stencilMask" ) ).toEqual( [ [ "stencilMask", 0xff ] ] );
} );


test( "WebGPU: the stencil write_mask maps to stencilWriteMask and defaults to 0xff", () => {
    const face = { compare: RenderState.CompareFunc.ALWAYS, fail_op: RenderState.StencilOp.KEEP,
                   depth_fail_op: RenderState.StencilOp.KEEP, pass_op: RenderState.StencilOp.REPLACE };
    const masked = new RenderState( { stencil: { front: face, back: face, reference: 0x40, read_mask: 0xff, write_mask: 0x40 } } );
    const plain  = new RenderState( { stencil: { front: face, back: face, reference: 0x40, read_mask: 0xff } } );
    expect( WebGPURenderState.toDepthStencilState( masked, "depth24plus-stencil8" ).stencilWriteMask ).toBe( 0x40 );
    expect( WebGPURenderState.toDepthStencilState( plain,  "depth24plus-stencil8" ).stencilWriteMask ).toBe( 0xff );
    expect( masked.key ).not.toBe( plain.key );
} );


test( "WebGL2: applying the same state again makes no calls", () => {
    const gl = fakeGL();
    const applier = new WebGL2RenderState( gl );
    const state = new RenderState( { blend: RenderState.ALPHA_BLEND } );

    applier.apply( state );
    const first = gl.calls.length;
    expect( first ).toBeGreaterThan( 0 );

    applier.apply( state );
    applier.apply( new RenderState( { blend: { ...RenderState.ALPHA_BLEND } } ) );   // 内容が同じなら同じ
    expect( gl.calls.length ).toBe( first );
} );


test( "WebGL2: only the changed fields make calls", () => {
    const gl = fakeGL();
    const applier = new WebGL2RenderState( gl );

    applier.apply( new RenderState() );
    gl.calls.length = 0;

    applier.apply( new RenderState( { depth_write: false } ) );
    expect( gl.calls ).toEqual( [ [ "depthMask", false ] ] );
} );


const BF = RenderState.BlendFactor;
const SOP = RenderState.StencilOp;
const KEEP_FACE = { compare: RenderState.CompareFunc.ALWAYS, fail_op: SOP.KEEP, depth_fail_op: SOP.KEEP, pass_op: SOP.KEEP };
const STENCIL = { front: KEEP_FACE, back: KEEP_FACE, reference: 0x80, read_mask: 0xff };
const BIASED = { depth_bias: -8, depth_bias_slope_scale: -8 };

// 期待値は OpenGL ES 3.0 の各関数 (blendFuncSeparate・stencilFuncSeparate・stencilOpSeparate・stencilMask・
// cullFace・frontFace・polygonOffset) が、変わったエントリのどれを引数に持つかから書いたもの
const STATE_CHANGES = [
    [ "the source color factor", { blend: RenderState.ALPHA_BLEND }, { blend: { ...RenderState.ALPHA_BLEND, src_color: BF.ONE } },
      [ [ "blendFuncSeparate", "ONE", "ONE_MINUS_SRC_ALPHA", "ZERO", "ONE" ] ] ],
    [ "the destination color factor", { blend: RenderState.ALPHA_BLEND }, { blend: { ...RenderState.ALPHA_BLEND, dst_color: BF.ONE } },
      [ [ "blendFuncSeparate", "SRC_ALPHA", "ONE", "ZERO", "ONE" ] ] ],
    [ "the source alpha factor", { blend: RenderState.ALPHA_BLEND }, { blend: { ...RenderState.ALPHA_BLEND, src_alpha: BF.DST_ALPHA } },
      [ [ "blendFuncSeparate", "SRC_ALPHA", "ONE_MINUS_SRC_ALPHA", "DST_ALPHA", "ONE" ] ] ],
    [ "the destination alpha factor", { blend: RenderState.ALPHA_BLEND }, { blend: { ...RenderState.ALPHA_BLEND, dst_alpha: BF.ONE_MINUS_DST_ALPHA } },
      [ [ "blendFuncSeparate", "SRC_ALPHA", "ONE_MINUS_SRC_ALPHA", "ZERO", "ONE_MINUS_DST_ALPHA" ] ] ],
    [ "the depth write under the same blend", { blend: RenderState.ALPHA_BLEND }, { blend: RenderState.ALPHA_BLEND, depth_write: false },
      [ [ "depthMask", false ] ] ],
    [ "the stencil reference", { stencil: STENCIL }, { stencil: { ...STENCIL, reference: 0x40 } },
      [ [ "stencilFuncSeparate", "FRONT", "ALWAYS", 0x40, 0xff ], [ "stencilFuncSeparate", "BACK", "ALWAYS", 0x40, 0xff ] ] ],
    [ "the stencil read mask", { stencil: STENCIL }, { stencil: { ...STENCIL, read_mask: 0x0f } },
      [ [ "stencilFuncSeparate", "FRONT", "ALWAYS", 0x80, 0x0f ], [ "stencilFuncSeparate", "BACK", "ALWAYS", 0x80, 0x0f ] ] ],
    [ "the stencil write mask", { stencil: STENCIL }, { stencil: { ...STENCIL, write_mask: 0x0f } },
      [ [ "stencilMask", 0x0f ] ] ],
    [ "the stencil write mask back to the default", { stencil: { ...STENCIL, write_mask: 0x0f } }, { stencil: STENCIL },
      [ [ "stencilMask", 0xff ] ] ],
    [ "the front stencil compare", { stencil: STENCIL }, { stencil: { ...STENCIL, front: { ...KEEP_FACE, compare: RenderState.CompareFunc.EQUAL } } },
      [ [ "stencilFuncSeparate", "FRONT", "EQUAL", 0x80, 0xff ] ] ],
    [ "the back stencil fail op", { stencil: STENCIL }, { stencil: { ...STENCIL, back: { ...KEEP_FACE, fail_op: SOP.REPLACE } } },
      [ [ "stencilOpSeparate", "BACK", "REPLACE", "KEEP", "KEEP" ] ] ],
    [ "the back stencil depth fail op", { stencil: STENCIL }, { stencil: { ...STENCIL, back: { ...KEEP_FACE, depth_fail_op: SOP.INVERT } } },
      [ [ "stencilOpSeparate", "BACK", "KEEP", "INVERT", "KEEP" ] ] ],
    [ "the back stencil pass op", { stencil: STENCIL }, { stencil: { ...STENCIL, back: { ...KEEP_FACE, pass_op: SOP.INCREMENT_WRAP } } },
      [ [ "stencilOpSeparate", "BACK", "KEEP", "KEEP", "INCR_WRAP" ] ] ],
    [ "culling of front faces", {}, { cull: RenderState.CullMode.FRONT },
      [ [ "enable", "CULL_FACE" ], [ "cullFace", "FRONT" ] ] ],
    [ "the clockwise front face", {}, { front_face: RenderState.FrontFace.CW },
      [ [ "frontFace", "CW" ] ] ],
    [ "the depth bias", BIASED, { ...BIASED, depth_bias: -4 },
      [ [ "polygonOffset", -8, -4 ] ] ],
    [ "the depth bias slope scale", BIASED, { ...BIASED, depth_bias_slope_scale: -2 },
      [ [ "polygonOffset", -2, -8 ] ] ],
];


test.each( STATE_CHANGES )( "WebGL2: changing only %s sends only the GL calls that carry it", ( _what, from, to, expected ) => {
    const gl = fakeGL();
    const applier = new WebGL2RenderState( gl );

    applier.apply( new RenderState( from ) );
    gl.calls.length = 0;

    applier.apply( new RenderState( to ) );
    expect( gl.calls.map( c => [ c[0], ...c.slice( 1 ).map( v => gl.name( v ) ) ] ) ).toEqual( expected );
} );


test( "WebGL2: after invalidate the next apply sets everything again", () => {
    const gl = fakeGL();
    const applier = new WebGL2RenderState( gl );
    const state = new RenderState();

    applier.apply( state );
    const first = gl.calls.length;
    gl.calls.length = 0;

    applier.apply( state );
    expect( gl.calls.length ).toBe( 0 );

    applier.invalidate();
    applier.apply( state );
    expect( gl.calls.length ).toBe( first );
} );


test( "useProgram is skipped for the same program and called again after invalidate", () => {
    const gl = fakeGL();
    const states = new WebGL2RenderState( gl );
    const a = { name: "a" }, b = { name: "b" };

    states.useProgram( a );
    states.useProgram( a );
    expect( callsOf( gl, "useProgram" ) ).toEqual( [ [ "useProgram", a ] ] );

    states.useProgram( b );
    expect( callsOf( gl, "useProgram" ).length ).toBe( 2 );

    // 別の経路でバインドした後は記憶を捨てる
    states.invalidate();
    states.useProgram( b );
    expect( callsOf( gl, "useProgram" ).length ).toBe( 3 );
} );


// 比較関数の名前は OpenGL ES 3.0 の DepthFunc と、WebGPU の GPUCompareFunction から
const COMPARE_FUNCS = [
    // func,                                  GL name,     WebGPU name
    [ RenderState.CompareFunc.NEVER,          "NEVER",     "never" ],
    [ RenderState.CompareFunc.LESS,           "LESS",      "less" ],
    [ RenderState.CompareFunc.EQUAL,          "EQUAL",     "equal" ],
    [ RenderState.CompareFunc.LESS_EQUAL,     "LEQUAL",    "less-equal" ],
    [ RenderState.CompareFunc.GREATER,        "GREATER",   "greater" ],
    [ RenderState.CompareFunc.NOT_EQUAL,      "NOTEQUAL",  "not-equal" ],
    [ RenderState.CompareFunc.ALWAYS,         "ALWAYS",    "always" ],
];


test( "each compare function maps to the same comparison on both backends", () => {
    expect( COMPARE_FUNCS.map( row => row[0] ).sort() ).toEqual( Object.values( RenderState.CompareFunc ).sort() );

    const gl_table = compareFuncTable( GL_CONSTANTS );
    expect( Object.keys( gl_table ).sort() ).toEqual( COMPARE_FUNCS.map( row => row[0] ).sort() );
    expect( Object.keys( COMPARE_FUNC ).sort() ).toEqual( COMPARE_FUNCS.map( row => row[0] ).sort() );
    for ( const [ func, gl_name, webgpu_name ] of COMPARE_FUNCS ) {
        expect( [ func, gl_table[func] ] ).toEqual( [ func, GL_CONSTANTS[gl_name] ] );
        expect( [ func, COMPARE_FUNC[func] ] ).toEqual( [ func, webgpu_name ] );
    }
} );


test( "WebGPU: color_write gives the color write mask ALL and no color_write gives 0", () => {
    expect( WebGPURenderState.toColorWriteMask( new RenderState( {} ) ) ).toBe( GPUColorWrite.ALL );
    expect( WebGPURenderState.toColorWriteMask( new RenderState( { color_write: false } ) ) ).toBe( 0 );
} );

