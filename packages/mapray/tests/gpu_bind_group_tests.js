import { BindGroupLayout, GpuBuffer, RenderPipeline, RenderState, SamplerState, TextureFormat, UniformBufferFormat,
         UniformBuffer, UniformFormat } from "../dist/es/gpu/index";
import { WebGPUBindGroupCache } from "../dist/es/gpu/webgpu/index";
import { WebGL2BindGroupCache, WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";

const K = BindGroupLayout.Kind;
const TK = BindGroupLayout.TextureKind;
const SK = BindGroupLayout.SamplerKind;
const V = BindGroupLayout.Visibility;
const FB = BindGroupLayout.Fallback;


function createDevice()
{
    const stub = createGLStub();
    return { stub, device: WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } ) };
}


function createSampledTexture( device )
{
    return device.createTexture( { format: TextureFormat.Format.RGBA8, width: 2, height: 2 } );
}


/** 呼び出しを [ 名前, 引数... ] の並びへ直す */
function sequence( stub )
{
    return stub.calls.map( c => [ c.name, ...c.args ] );
}


function fakeGL()
{
    const gl = { calls: [], locations: {} };
    gl.TEXTURE0 = 33984;
    gl.TEXTURE_2D = 3553;
    gl.TEXTURE_2D_ARRAY = 35866;
    gl.TEXTURE_3D = 32879;
    gl.getUniformLocation = ( program, name ) => gl.locations[name] ?? null;
    for ( const fn of [ "uniform1i", "activeTexture", "bindTexture", "bindSampler" ] ) {
        gl[fn] = ( ...args ) => gl.calls.push( [ fn, ...args ] );
    }
    return gl;
}


// 3 枚のテクスチャと 1 本の uniform バッファを持つ、地表マテリアル相当のレイアウト
function surfaceLayout()
{
    return new BindGroupLayout( 1, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true },
        ...BindGroupLayout.texturePair( "u_image_hi", 1 ),
        ...BindGroupLayout.texturePair( "u_image_lo", 3 ),
        ...BindGroupLayout.texturePair( "u_image_mask", 5 ),
    ] );
}


test( "the group index must be in 0-3", () => {
    // 実測で maxBindGroups = 4
    expect( () => new BindGroupLayout( 4, [] ) ).toThrow( new RegExp( "must be 0-3" ) );
    expect( () => new BindGroupLayout( -1, [] ) ).toThrow( new RegExp( "must be 0-3" ) );
    expect( new BindGroupLayout( 3, [] ).group ).toBe( 3 );
} );


test( "a duplicated binding index or name throws", () => {
    expect( () => new BindGroupLayout( 0, [
        { name: "a", binding: 0, kind: K.SAMPLER },
        { name: "b", binding: 0, kind: K.SAMPLER },
    ] ) ).toThrow( new RegExp( "duplicated binding 0" ) );

    expect( () => new BindGroupLayout( 0, [
        { name: "a", binding: 0, kind: K.SAMPLER },
        { name: "a", binding: 1, kind: K.SAMPLER },
    ] ) ).toThrow( new RegExp( "duplicated binding name" ) );
} );


test( "a sampler binding that points at a non-sampler entry throws", () => {
    expect( () => new BindGroupLayout( 0, [
        { name: "t", binding: 0, kind: K.TEXTURE, sampler_binding: 1 },
        { name: "u", binding: 1, kind: K.UNIFORM_BUFFER },
    ] ) ).toThrow( new RegExp( "not a sampler" ) );
} );


test( "texture units are assigned from 0 in ascending binding order", () => {
    // ここが両バックエンドの唯一の出所。推測しない
    const layout = surfaceLayout();
    expect( layout.textureUnitOf( "u_image_hi" ) ).toBe( 0 );
    expect( layout.textureUnitOf( "u_image_lo" ) ).toBe( 1 );
    expect( layout.textureUnitOf( "u_image_mask" ) ).toBe( 2 );
    expect( layout.texture_count ).toBe( 3 );

    // 宣言の順を変えてもバインド番号で決まる
    const shuffled = new BindGroupLayout( 1, [
        ...BindGroupLayout.texturePair( "u_image_mask", 5 ),
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true },
        ...BindGroupLayout.texturePair( "u_image_lo", 3 ),
        ...BindGroupLayout.texturePair( "u_image_hi", 1 ),
    ] );
    expect( shuffled.textureUnitOf( "u_image_hi" ) ).toBe( 0 );
    expect( shuffled.key ).toBe( surfaceLayout().key );
} );


test( "the key keeps layouts apart that differ only in visibility, kind or index", () => {
    // 可視性がキーに入っていなかったとき、「同じバインド番号・同じ種類」で可視性だけ違う
    // レイアウトが 1 つに潰れ、透過率 LUT を頂点ステージでサンプリングする太陽と月のパイプラインが
    // Fragment 可視のレイアウトを渡されて作れなかった
    const base = new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 0, {
        visibility: V.FRAGMENT } ) );

    const different = {
        "visibility":         new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 0, {
                                  visibility: V.VERTEX } ) ),
        "texture kind":       new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 0, {
                                  visibility: V.FRAGMENT, texture: TK.FLOAT_2D_ARRAY } ) ),
        "sampler kind":       new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 0, {
                                  visibility: V.FRAGMENT, sampler: SK.NON_FILTERING } ) ),
        "binding index":      new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 2, {
                                  visibility: V.FRAGMENT } ) ),
        "group index":        new BindGroupLayout( 2, BindGroupLayout.texturePair( "u_lut", 0, {
                                  visibility: V.FRAGMENT } ) ),
    };

    for ( const [ name, layout ] of Object.entries( different ) ) {
        // 失敗時にレイアウトの比較条件を特定できるよう、ケース名もアサーションに含める。
        expect( [ name, layout.key === base.key ] ).toEqual( [ name, false ] );
    }

    // 動的オフセットの有無も別物
    const fixed = new BindGroupLayout( 0, [ { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER } ] );
    const dynamic = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true } ] );
    expect( dynamic.key ).not.toBe( fixed.key );
} );


test( "the fallback enters the key", () => {
    // パイプラインのキャッシュは、最初に作ったレイアウトを持つパイプラインを返す。キーが同じだと、
    // バインドしなかったテクスチャの扱いが、後から来たマテリアルのフォールバックと食い違う
    const strict = new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 0 ) );
    const lenient = new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_lut", 0, {
        fallback: FB.WHITE } ) );
    expect( lenient.key ).not.toBe( strict.key );
} );


test( "an entry that is not a texture has no texture unit", () => {
    expect( () => surfaceLayout().textureUnitOf( "u_draw" ) )
        .toThrow( new RegExp( "is not a texture" ) );
} );


test( "texturePair makes the two bindings that stand for one GLSL sampler2D", () => {
    const [ texture, sampler ] = BindGroupLayout.texturePair( "u_image", 4 );
    expect( texture ).toMatchObject( { name: "u_image", binding: 4, kind: K.TEXTURE, sampler_binding: 5 } );
    expect( sampler ).toMatchObject( { name: "u_image_sampler", binding: 5, kind: K.SAMPLER } );
} );


test( "toWgslDeclarations generates the WGSL declarations without the uniform buffers", () => {
    // uniform バッファの宣言は UniformBufferFormat.toWgslStruct が出す
    const layout = new BindGroupLayout( 1, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER },
        ...BindGroupLayout.texturePair( "u_image", 1 ),
    ] );

    expect( layout.toWgslDeclarations().split( "\n" ) ).toEqual( [
        "@group(1) @binding(1) var u_image : texture_2d<f32>;",
        "@group(1) @binding(2) var u_image_sampler : sampler;",
    ] );
} );


test( "the depth texture array and the comparison sampler of the shadow can be declared", () => {
    // シャドウマップの sampler2DArrayShadow に対応する
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_shadowMapArray", 0, {
        texture: TK.DEPTH_2D_ARRAY, sampler: SK.COMPARISON,
    } ) );

    expect( layout.toWgslDeclarations().split( "\n" ) ).toEqual( [
        "@group(0) @binding(0) var u_shadowMapArray : texture_depth_2d_array;",
        "@group(0) @binding(1) var u_shadowMapArray_sampler : sampler_comparison;",
    ] );
} );


test( "a 3D texture can be declared", () => {
    // Noise3DTexture が使う
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_noise", 0, { texture: TK.FLOAT_3D } ) );
    expect( layout.toWgslDeclarations() ).toContain( "texture_3d<f32>" );
} );


test( "WebGPU: the layout descriptor has the right entry for each kind", () => {
    const layout = new BindGroupLayout( 1, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: V.VERTEX },
        ...BindGroupLayout.texturePair( "u_shadow", 1, {
            texture: TK.DEPTH_2D_ARRAY, sampler: SK.COMPARISON, visibility: V.FRAGMENT } ),
    ] );
    const d = WebGPUBindGroupCache.toLayoutDescriptor( layout );

    expect( d.entries[0] ).toMatchObject( { binding: 0, buffer: { type: "uniform", hasDynamicOffset: true } } );
    expect( d.entries[1] ).toMatchObject( { binding: 1, texture: { sampleType: "depth", viewDimension: "2d-array" } } );
    expect( d.entries[2] ).toMatchObject( { binding: 2, sampler: { type: "comparison" } } );
} );


test( "WebGPU: every texture kind, sampler kind and visibility maps to a layout descriptor entry", () => {
    for ( const kind of Object.values( TK ) ) {
        const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "t", 0, { texture: kind } ) );
        expect( WebGPUBindGroupCache.toLayoutDescriptor( layout ).entries[0].texture.viewDimension ).toBeTruthy();
        expect( layout.toWgslDeclarations() ).toContain( "@binding(0)" );
    }
    for ( const kind of Object.values( SK ) ) {
        const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "t", 0, { sampler: kind } ) );
        expect( WebGPUBindGroupCache.toLayoutDescriptor( layout ).entries[1].sampler.type ).toBeTruthy();
    }
    for ( const v of Object.values( V ) ) {
        const layout = new BindGroupLayout( 0, [ { name: "u", binding: 0, kind: K.UNIFORM_BUFFER, visibility: v } ] );
        expect( WebGPUBindGroupCache.toLayoutDescriptor( layout ).entries[0].visibility ).toBeGreaterThan( 0 );
    }
} );


test( "WebGL2: the sampler uniforms get the texture units of the layout", () => {
    const gl = fakeGL();
    gl.locations = { u_image_hi: "L0", u_image_lo: "L1", u_image_mask: "L2" };

    new WebGL2BindGroupCache( gl ).applyTextureUnits( "prog", surfaceLayout() );

    expect( gl.calls ).toEqual( [
        [ "uniform1i", "L0", 0 ],
        [ "uniform1i", "L1", 1 ],
        [ "uniform1i", "L2", 2 ],
    ] );
} );


test( "WebGL2: an unused uniform is skipped", () => {
    const gl = fakeGL();
    gl.locations = { u_image_hi: "L0" };   // 他はリンクで消えた

    new WebGL2BindGroupCache( gl ).applyTextureUnits( "prog", surfaceLayout() );
    expect( gl.calls ).toEqual( [ [ "uniform1i", "L0", 0 ] ] );
} );


test( "WebGL2: the texture kind selects the bind target", () => {
    // 深度のバインド (`UNFILTERABLE_FLOAT_2D` / `DEPTH_2D_ARRAY`) を落とすと、GL は
    // 0 番のテクスチャをサンプリングするだけでエラーを出さず、影や BAKE がエラーを出さずに消える
    const { stub, device } = createDevice();
    const layout = new BindGroupLayout( 0, [
        ...BindGroupLayout.texturePair( "a", 0, { texture: TK.FLOAT_2D_ARRAY } ),
        ...BindGroupLayout.texturePair( "b", 2, { texture: TK.FLOAT_3D } ),
        ...BindGroupLayout.texturePair( "c", 4, { texture: TK.UNFILTERABLE_FLOAT_2D } ),
        ...BindGroupLayout.texturePair( "d", 6, { texture: TK.DEPTH_2D_ARRAY } ),
    ] );
    // テクスチャの次元はレイアウトに合わせる (合わないとグループの作成で止める)
    const texture = option => device.createTexture( { format: TextureFormat.Format.RGBA8, width: 2, height: 2, ...option } );
    const group = device.createBindGroup( layout, {
        a: texture( { layers: 2 } ), b: texture( { depth: 2 } ),
        c: createSampledTexture( device ),
        d: device.createTexture( { format: TextureFormat.Format.DEPTH32F, width: 2, height: 2, layers: 2,
                                   usage: { render_target: true } } ),
    } );

    stub.clear();
    group.bind( "prog" );

    const gl = stub.gl;
    expect( stub.of( "bindTexture" ).map( c => c.args[0] ) ).toEqual( [
        gl.TEXTURE_2D_ARRAY, gl.TEXTURE_3D, gl.TEXTURE_2D, gl.TEXTURE_2D_ARRAY ] );
} );


test( "integer and multisampled textures can be declared", () => {
    // 汀線マップのインデックス (R16UI) と、水面のコピーが読むマルチサンプルの色・深度
    const layout = new BindGroupLayout( 0, [
        { name: "u_index", binding: 0, kind: K.TEXTURE, texture: TK.UINT_2D },
        { name: "u_color", binding: 1, kind: K.TEXTURE, texture: TK.FLOAT_2D_MULTISAMPLED },
        { name: "u_depth", binding: 2, kind: K.TEXTURE, texture: TK.DEPTH_2D_MULTISAMPLED },
    ] );
    expect( layout.toWgslDeclarations().split( "\n" ) ).toEqual( [
        "@group(0) @binding(0) var u_index : texture_2d<u32>;",
        "@group(0) @binding(1) var u_color : texture_multisampled_2d<f32>;",
        "@group(0) @binding(2) var u_depth : texture_depth_multisampled_2d;",
    ] );
} );


test( "WebGPU: integer and multisampled textures give the sample type and multisampled", () => {
    const layout = new BindGroupLayout( 0, [
        { name: "u_index", binding: 0, kind: K.TEXTURE, texture: TK.UINT_2D },
        { name: "u_color", binding: 1, kind: K.TEXTURE, texture: TK.FLOAT_2D_MULTISAMPLED },
        { name: "u_depth", binding: 2, kind: K.TEXTURE, texture: TK.DEPTH_2D_MULTISAMPLED },
        { name: "u_plain", binding: 3, kind: K.TEXTURE, texture: TK.FLOAT_2D },
    ] );
    const d = WebGPUBindGroupCache.toLayoutDescriptor( layout );
    expect( d.entries[0].texture ).toEqual( { sampleType: "uint", viewDimension: "2d", multisampled: false } );
    // マルチサンプルテクスチャは "float" サンプル型を使えない。
    expect( d.entries[1].texture ).toEqual( { sampleType: "unfilterable-float", viewDimension: "2d", multisampled: true } );
    expect( d.entries[2].texture ).toEqual( { sampleType: "depth", viewDimension: "2d", multisampled: true } );
    expect( d.entries[3].texture.multisampled ).toBe( false );
} );


test( "WebGL2: an integer texture binds to TEXTURE_2D and a multisampled one throws at createBindGroup", () => {
    const { stub, device } = createDevice();
    const index = device.createTexture( { format: TextureFormat.Format.R16UI, width: 2, height: 2 } );
    const group = device.createBindGroup(
        new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_index", 0, {
            texture: TK.UINT_2D, sampler: SK.NON_FILTERING } ) ),
        { u_index: index } );
    stub.clear();
    group.bind( "prog" );
    expect( stub.of( "bindTexture" ).map( c => c.args[0] ) ).toEqual( [ stub.gl.TEXTURE_2D ] );

    // WebGL2 にマルチサンプルテクスチャは無い
    for ( const kind of [ TK.FLOAT_2D_MULTISAMPLED, TK.DEPTH_2D_MULTISAMPLED ] ) {
        expect( () => device.createBindGroup(
            new BindGroupLayout( 0, [ { name: "u_ms", binding: 0, kind: K.TEXTURE, texture: kind } ] ),
            { u_ms: createSampledTexture( device ) } ) ).toThrow( /multisample texture/ );
    }
} );


test( "the fallback textures take the shape of each binding kind", () => {
    // WebGPU はサンプルの型と次元が一致しないとバインドできない
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, [
        ...BindGroupLayout.texturePair( "u_array", 0, { texture: TK.FLOAT_2D_ARRAY, fallback: FB.BLACK } ),
        ...BindGroupLayout.texturePair( "u_noise", 2, { texture: TK.FLOAT_3D,       fallback: FB.BLACK } ),
        ...BindGroupLayout.texturePair( "u_index", 4, { texture: TK.UINT_2D,        fallback: FB.BLACK } ),
        ...BindGroupLayout.texturePair( "u_plain", 6, { fallback: FB.BLACK } ),
    ] );
    const resources = {};
    device.fillBindGroupResources( layout, resources, "FakeMaterial" );

    expect( resources.u_array.is_array ).toBe( true );
    expect( resources.u_noise.depth ).toBeGreaterThan( 1 );
    expect( resources.u_index.format ).toBe( TextureFormat.Format.R16UI );
    expect( resources.u_plain ).toBe( device.fallbackTexture( FB.BLACK ) );
    // 種類ごとに 1 枚を使い回す
    expect( device.fallbackTexture( FB.BLACK, TK.UINT_2D ) ).toBe( resources.u_index );
    // 不透明シーンのコピーの深度
    expect( device.fallbackTexture( FB.BLACK, TK.DEPTH_2D ).format ).toBe( TextureFormat.Format.DEPTH32F );
    expect( () => device.fallbackTexture( FB.BLACK, TK.FLOAT_2D_MULTISAMPLED ) ).toThrow( /no fallback texture/ );
} );


// バインドのフォールバック (Device.fillBindGroupResources)。レイヤーがマテリアル側の代わりに埋める規約。

test( "a missing binding with a fallback gets the fallback texture", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_lut", 0, {
        fallback: FB.WHITE,
    } ) );

    const resources = {};
    // LUT がまだないフレームを想定し、リソースを指定せずに既定のテクスチャで補えることを調べる。
    expect( () => device.fillBindGroupResources( layout, resources, "FakeMaterial" ) )
        .not.toThrow();
    expect( resources.u_lut ).toBe( device.fallbackTexture( FB.WHITE ) );
} );


test( "a missing binding without a fallback throws with the material name", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_image", 0 ) );

    expect( () => device.fillBindGroupResources( layout, {}, "FakeMaterial" ) )
        .toThrow( new RegExp( "FakeMaterial did not bind u_image" ) );
} );


test.each( [
    [ "UINT_2D", "texSubImage2D", [ 0xffff ] ],
    [ "UINT_3D", "texSubImage3D", [ 0xffff, 0xffff ] ],
] )( "the white fallback of a %s texture holds the largest value of its unsigned integer texels", ( kind, upload, texels ) => {
    const { stub, device } = createDevice();
    stub.clear();
    device.fallbackTexture( FB.WHITE, TK[kind] );
    const data = stub.of( upload )[0].args.at( -1 );
    expect( data ).toBeInstanceOf( Uint16Array );
    expect( Array.from( data ) ).toEqual( texels );
} );


test( "fillBindGroupResources names every missing uniform buffer and texture in one error and accepts the bound ones", () => {
    const { device } = createDevice();
    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_a", binding: 0, kind: K.UNIFORM_BUFFER, format },
        { name: "u_b", binding: 1, kind: K.UNIFORM_BUFFER, format },
        { name: "u_c", binding: 2, kind: K.UNIFORM_BUFFER, format },
        ...BindGroupLayout.texturePair( "u_t1", 3 ),
        ...BindGroupLayout.texturePair( "u_t2", 5 ),
    ] );
    const resources = { u_c: device.dynamic_buffers.alloc( format.byte_size ) };
    expect( () => device.fillBindGroupResources( layout, resources, "FakeMaterial" ) )
        .toThrow( "mapray: FakeMaterial did not bind u_a, u_b, u_t1, u_t2" );
} );


test( "wgslHead throws for a uniform buffer entry without a format", () => {
    const layout = new BindGroupLayout( 0, [ { name: "u_x", binding: 0, kind: K.UNIFORM_BUFFER } ] );
    expect( () => RenderPipeline.wgslHead( [ layout ] ) ).toThrow( "uniform buffer 'u_x' has no format" );
} );


test( "textureUnits throws for a texture name declared in two bind groups", () => {
    const layouts = [
        new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) ),
        new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_a", 0 ) ),
    ];
    expect( () => RenderPipeline.textureUnits( layouts ) ).toThrow( "texture 'u_a' is declared in two bind groups" );
} );


test( "textureNameOf finds the name of every unit of the group", () => {
    const layout = new BindGroupLayout( 0, [
        ...BindGroupLayout.texturePair( "u_a", 0 ),
        ...BindGroupLayout.texturePair( "u_b", 2 ),
    ] );
    expect( [ layout.textureNameOf( 0 ), layout.textureNameOf( 1 ) ] ).toEqual( [ "u_a", "u_b" ] );
} );


test( "WebGL2: a texture without a paired sampler binding is bound without touching the sampler of its unit", () => {
    const { stub, device } = createDevice();
    const layout = new BindGroupLayout( 0, [ { name: "u_index", binding: 0, kind: K.TEXTURE, texture: TK.FLOAT_2D } ] );
    const texture = createSampledTexture( device );
    const group = device.createBindGroup( layout, { u_index: texture } );

    stub.clear();
    group.bind( "prog" );
    expect( sequence( stub ) ).toEqual( [
        [ "activeTexture", stub.gl.TEXTURE0 ],
        [ "bindTexture", stub.gl.TEXTURE_2D, texture.handle ],
    ] );
} );


test( "WebGL2: a uniform buffer entry without a format and without whole_buffer throws when the group is created", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, [ { name: "u_x", binding: 0, kind: K.UNIFORM_BUFFER } ] );
    expect( () => device.createBindGroup( layout, { u_x: {} } ) ).toThrow( "'u_x' has no uniform block format" );
} );


// バインドグループのバインド (WebGL2BindGroup)。段取りは構築時に組み、[[bind]] は
// それを回すだけ。GL へ出る呼び出しの並びが変わっていないことを固定する。

test( "WebGL2: bind sets the texture units and samplers in binding order", () => {
    const { stub, device } = createDevice();
    const layout = new BindGroupLayout( 2, [
        ...BindGroupLayout.texturePair( "u_a", 0 ),
        ...BindGroupLayout.texturePair( "u_b", 2 ),
    ] );
    const a = createSampledTexture( device );
    const b = createSampledTexture( device );
    const group = device.createBindGroup( layout, { u_a: a, u_b: b } );

    stub.clear();
    // unit_base はパイプラインが決める。グループ内の番号に足す
    group.bind( "prog", [], 2 );

    const gl = stub.gl;
    expect( sequence( stub ) ).toEqual( [
        [ "activeTexture", gl.TEXTURE0 + 2 ],
        [ "bindTexture", gl.TEXTURE_2D, a.handle ],
        [ "bindSampler", 2, null ],
        [ "activeTexture", gl.TEXTURE0 + 3 ],
        [ "bindTexture", gl.TEXTURE_2D, b.handle ],
        [ "bindSampler", 3, null ],
    ] );
} );


test( "WebGL2: a sampler state binds the shared sampler", () => {
    const { stub, device } = createDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) );
    const group = device.createBindGroup( layout, {
        u_a: createSampledTexture( device ), u_a_sampler: SamplerState.NEAREST_CLAMP } );

    stub.clear();
    group.bind( "prog" );

    const bound = stub.of( "bindSampler" );
    expect( bound ).toHaveLength( 1 );
    expect( bound[0].args ).toEqual( [ 0, device.sampler_cache.get( SamplerState.NEAREST_CLAMP ) ] );
} );


test( "WebGL2: the uniform blocks are bound in binding order before the textures", () => {
    const { stub, device } = createDevice();

    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true, format },
        ...BindGroupLayout.texturePair( "u_a", 1 ),
    ] );

    const allocation = device.dynamic_buffers.alloc( format.byte_size );
    const group = device.createBindGroup( layout, {
        u_draw: allocation, u_a: createSampledTexture( device ) } );

    stub.clear();
    group.bind( {}, [ allocation.byte_offset ] );

    const gl = stub.gl;
    expect( stub.names() ).toEqual( [ "bindBufferRange", "activeTexture", "bindTexture", "bindSampler" ] );
    // グループ 0 の最初のブロックはバインドポイント 1 (0 は点光源のブロック)
    expect( stub.of( "bindBufferRange" )[0].args )
        .toEqual( [ gl.UNIFORM_BUFFER, 1, allocation.page.buffer, allocation.byte_offset, format.byte_size ] );
} );


test( "WebGL2: a uniform without a dynamic offset binds its allocated range", () => {
    const { stub, device } = createDevice();

    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_atmo", binding: 0, kind: K.UNIFORM_BUFFER, format },
    ] );

    // 2 本目を渡す。ページの先頭をバインドしていれば 1 本目の値を読む
    device.dynamic_buffers.alloc( format.byte_size );
    const second = device.dynamic_buffers.alloc( format.byte_size );
    expect( second.byte_offset ).toBeGreaterThan( 0 );

    const group = device.createBindGroup( layout, { u_atmo: second } );

    stub.clear();
    group.bind( {} );
    expect( stub.of( "bindBufferRange" )[0].args.slice( 2 ) ).toEqual( [ second.page.buffer, second.byte_offset, format.byte_size ] );
} );


test( "WebGL2: binding the same range again skips bindBufferRange", () => {
    // 大気ブロックはパスに 1 つで、バインドは描画ごとに走る。値は flush でページごと送るので、バインドし直す必要は無い
    const { stub, device } = createDevice();

    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_atmo", binding: 0, kind: K.UNIFORM_BUFFER, format },
    ] );

    const allocation = device.dynamic_buffers.alloc( format.byte_size );
    const group = device.createBindGroup( layout, { u_atmo: allocation } );
    group.bind( {} );

    stub.clear();
    group.bind( {} );
    expect( stub.of( "bindBufferRange" ) ).toEqual( [] );
} );


test( "WebGL2: a uniform with a dynamic offset binds the range of each draw", () => {
    // 描画ごとの領域は毎回別の位置なので、呼び出し時に渡したオフセットを使う
    const { stub, device } = createDevice();

    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true, format },
    ] );

    const first  = device.dynamic_buffers.alloc( format.byte_size );
    const second = device.dynamic_buffers.alloc( format.byte_size );
    const group = device.createBindGroup( layout, { u_draw: first } );
    group.bind( {}, [ first.byte_offset ] );

    stub.clear();
    group.bind( {}, [ second.byte_offset ] );
    expect( stub.of( "bindBufferRange" ).map( c => c.args[3] ) ).toEqual( [ second.byte_offset ] );
} );


test( "WebGL2: the same bind point and offset is bound again when the block size differs", () => {
    // バインドポイントは (グループ, エントリの順) で決まるので、別のパイプラインの大きいブロックが同じ点と位置を使う。
    // バインドし直さないと、GL は前の小さい範囲のまま読む (GL_INVALID_OPERATION: uniform buffer that is too small)
    const { stub, device } = createDevice();
    const small = new UniformBufferFormat( [ new UniformFormat( "u_a", UniformBufferFormat.UniformType.FLOAT ) ] );
    const large = new UniformBufferFormat( [ new UniformFormat( "u_m", UniformBufferFormat.UniformType.MAT4 ) ] );
    const allocation = device.dynamic_buffers.alloc( large.byte_size );
    const groupOf = format => device.createBindGroup(
        new BindGroupLayout( 0, [ { name: "u_frame", binding: 0, kind: K.UNIFORM_BUFFER, format } ] ), { u_frame: allocation } );

    groupOf( small ).bind( {} );
    stub.clear();
    groupOf( large ).bind( {} );
    expect( stub.of( "bindBufferRange" ).map( c => c.args[4] ) ).toEqual( [ large.byte_size ] );
} );


test( "WebGL2: flush reallocates the page with the written range in one bufferData call", () => {
    // 作り直さずに書くと、前のフレームの描画が読んでいる同じバッファへ書くことになる。
    // ページ全体を確保してから bufferSubData で書くと、ページ全体の確保が毎フレーム走る
    const { stub, device } = createDevice();
    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );

    const first  = device.dynamic_buffers.alloc( format.byte_size );
    first.f32[0] = 7;
    const second = device.dynamic_buffers.alloc( format.byte_size );
    second.f32[0] = 9;

    stub.clear();
    device.dynamic_buffers.flush();

    const gl = stub.gl;
    expect( stub.names() ).toEqual( [ "bindBuffer", "bufferData", "bindBuffer" ] );
    const [ target, src, usage, src_offset, length ] = stub.of( "bufferData" )[0].args;
    expect( [ target, usage, src_offset, length ] ).toEqual( [ gl.UNIFORM_BUFFER, gl.DYNAMIC_DRAW, 0, second.byte_offset + format.byte_size ] );
    expect( src.buffer ).toBe( first.page.data );
    const sent = new Float32Array( src.buffer, 0, length / 4 );
    expect( sent[first.byte_offset / 4] ).toBe( 7 );
    expect( sent[second.byte_offset / 4] ).toBe( 9 );
} );


test( "WebGL2: bind throws without the dynamic offsets", () => {
    // 0 で埋めると他の描画の領域を読む。値が入っているので絵は出るが中身が違う
    const { device } = createDevice();
    const format = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, kind: K.UNIFORM_BUFFER, has_dynamic_offset: true, format },
    ] );

    const group = device.createBindGroup(
        layout, { u_draw: device.dynamic_buffers.alloc( format.byte_size ) } );

    expect( () => group.bind( {}, [] ) ).toThrow( /'u_draw' declares a dynamic offset/ );
} );


test( "WebGL2: a resource that cannot be sampled throws at createBindGroup", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) );
    const attachment = device.createTexture( {
        format: TextureFormat.Format.RGBA16F, width: 2, height: 2, sample_count: 4,
        usage: { sampled: false, render_target: true },
    } );

    expect( () => device.createBindGroup( layout, { u_a: attachment } ) )
        .toThrow( new RegExp( "cannot be sampled" ) );
} );


test( "WebGL2: a missing resource throws at createBindGroup", () => {
    const { device } = createDevice();
    expect( () => device.createBindGroup( new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) ), {} ) )
        .toThrow( new RegExp( "no resource was given for 'u_a'" ) );
} );


// 使い回し (Device.getBindGroup)。辞書は描画ごとに作り直されるので、キーはリソースの同一性

test( "getBindGroup returns the same bind group for the same layout and the same resources", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 1, [
        ...BindGroupLayout.texturePair( "u_a", 0 ),
        ...BindGroupLayout.texturePair( "u_b", 2 ),
    ] );
    const a = createSampledTexture( device );
    const b = createSampledTexture( device );

    const known = device.getBindGroup( layout, { u_a: a, u_b: b } );
    expect( device.getBindGroup( layout, { u_a: a, u_b: b } ) ).toBe( known );

    // 1 枚でも違えば別物
    expect( device.getBindGroup( layout, { u_a: b, u_b: a } ) ).not.toBe( known );
    expect( device.getBindGroup( layout, { u_a: a, u_b: createSampledTexture( device ) } ) )
        .not.toBe( known );

    // 「渡さなかった」と「渡した」も別の枝 (WebGPU だけがサンプラを渡す)
    expect( device.getBindGroup( layout, {
        u_a: a, u_b: b, u_a_sampler: SamplerState.NEAREST_CLAMP } ) ).not.toBe( known );
} );


test( "getBindGroup does not take a null resource for an omitted one", () => {
    // `typeof null` は "object"。ABSENT の枝へ混ぜると、渡さなかったときに
    // 組んだバインドグループをそのまま返してリソース不足を見逃す
    const { device } = createDevice();

    // サンプラは省略できる (テクスチャ側のパラメータを使う) ので、渡さなかった
    // 枝にバインドグループが含まれる
    const optional = new BindGroupLayout( 1, [ { name: "u_s", binding: 0, kind: K.SAMPLER } ] );
    const absent = device.getBindGroup( optional, {} );
    expect( device.getBindGroup( optional, {} ) ).toBe( absent );
    expect( device.getBindGroup( optional, { u_s: null } ) ).not.toBe( absent );

    // リソースが要るバインドでは、渡さなかったときと同じ例外まで届く
    const required = new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_a", 0 ) );
    expect( () => device.getBindGroup( required, { u_a: null } ) )
        .toThrow( new RegExp( "no resource was given for 'u_a'" ) );
} );


test( "getBindGroup rejects a destroyed texture", () => {
    // 枝は弱参照なので、破棄したラッパを渡され続けると古いバインドグループが返る。
    // WebGPU では破棄済みの `GPUTexture` を指す `GPUBindGroup` になる
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_a", 0 ) );
    const texture = createSampledTexture( device );

    expect( device.getBindGroup( layout, { u_a: texture } ) ).toBeTruthy();

    texture.destroy();
    expect( texture.destroyed ).toBe( true );
    expect( () => device.getBindGroup( layout, { u_a: texture } ) )
        .toThrow( /texture bound to 'u_a' was destroyed/ );
} );


// usampler3D (GLSL ES 3.00 の 4.1 節) は TEXTURE_3D、WGSL は texture_3d<u32>、
// WebGPU のバインドの型は sampleType "uint" / viewDimension "3d" (WebGPU の GPUTextureBindingLayout)。
test( "a 3D unsigned integer texture is declared as texture_3d<u32>", () => {
    const layout = new BindGroupLayout( 0, [
        { name: "u_cells", binding: 0, kind: K.TEXTURE, texture: TK.UINT_3D },
    ] );
    expect( layout.toWgslDeclarations() ).toBe( "@group(0) @binding(0) var u_cells : texture_3d<u32>;" );
} );


test( "WebGPU binds a 3D unsigned integer texture with the uint sample type and the 3d dimension", () => {
    const layout = new BindGroupLayout( 0, [
        { name: "u_cells", binding: 0, kind: K.TEXTURE, texture: TK.UINT_3D },
    ] );
    const d = WebGPUBindGroupCache.toLayoutDescriptor( layout );
    expect( d.entries[0].texture ).toEqual( { sampleType: "uint", viewDimension: "3d", multisampled: false } );
} );


test( "WebGL2 binds a 3D unsigned integer texture to TEXTURE_3D", () => {
    const { stub, device } = createDevice();
    const cells = device.createTexture( { format: TextureFormat.Format.R16UI, width: 2, height: 2, depth: 2 } );
    const group = device.createBindGroup(
        new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_cells", 0, {
            texture: TK.UINT_3D, sampler: SK.NON_FILTERING } ) ),
        { u_cells: cells } );
    stub.clear();
    group.bind( "prog" );
    expect( stub.of( "bindTexture" ).map( c => c.args[0] ) ).toEqual( [ stub.gl.TEXTURE_3D ] );
} );


test( "the fallback of a 3D unsigned integer texture is an unsigned integer 3D texture of its own", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0,
        BindGroupLayout.texturePair( "u_cells", 0, { texture: TK.UINT_3D, fallback: FB.BLACK } ) );
    const resources = {};
    device.fillBindGroupResources( layout, resources, "FakeMaterial" );

    expect( resources.u_cells.format ).toBe( TextureFormat.Format.R16UI );
    expect( resources.u_cells.depth ).toBeGreaterThan( 1 );
    expect( resources.u_cells ).not.toBe( device.fallbackTexture( FB.BLACK, TK.UINT_2D ) );
    expect( device.fallbackTexture( FB.BLACK, TK.UINT_3D ) ).toBe( resources.u_cells );
} );


test( "the fallback of a depth texture array is a depth array with a comparison sampler", () => {
    // 影の無いフレームでも、影のマップのバインド (texture_depth_2d_array / sampler2DArrayShadow) を埋める
    const { device } = createDevice();
    const layout = new BindGroupLayout( 0, BindGroupLayout.texturePair( "u_shadowMapArray", 0, {
        texture: TK.DEPTH_2D_ARRAY, sampler: SK.COMPARISON, fallback: FB.BLACK } ) );
    const resources = {};
    device.fillBindGroupResources( layout, resources, "FakeMaterial" );

    expect( resources.u_shadowMapArray.format ).toBe( TextureFormat.Format.DEPTH32F );
    expect( resources.u_shadowMapArray.is_array ).toBe( true );
    expect( resources.u_shadowMapArray.sampler_state.compare ).not.toBeNull();
    expect( device.fallbackTexture( FB.BLACK, TK.DEPTH_2D_ARRAY ) ).toBe( resources.u_shadowMapArray );
} );


test( "on WebGPU a texture's sampler comes from its sampler state unless the caller already gave one", () => {
    const { device } = createDevice();
    const webgpu = Object.create( device, { backend: { value: "webgpu" } } );
    const layout = new BindGroupLayout( 0, [
        ...BindGroupLayout.texturePair( "u_a", 0, {} ),
        ...BindGroupLayout.texturePair( "u_b", 2, {} ),
    ] );
    const texture = { sampler_state: SamplerState.LINEAR_CLAMP };
    const given = new SamplerState( { mip_filter: SamplerState.MipFilter.LINEAR } );
    const resources = { u_a: texture, u_b: texture, u_b_sampler: given };
    webgpu.fillBindGroupResources( layout, resources, "FakeMaterial" );
    expect( resources.u_a_sampler ).toBe( SamplerState.LINEAR_CLAMP );
    expect( resources.u_b_sampler ).toBe( given );
} );


test( "on WebGPU the sampler of a pair with its own sampler name is filled under that name", () => {
    const { device } = createDevice();
    const webgpu = Object.create( device, { backend: { value: "webgpu" } } );
    const layout = new BindGroupLayout( 0, [
        ...BindGroupLayout.texturePair( "u_a", 0, {} ),
        ...BindGroupLayout.texturePair( "albedo", 2, { sampler_name: "u_hook_sampler_albedo" } ),
    ] );
    const texture = { sampler_state: SamplerState.LINEAR_CLAMP };
    const resources = { u_a: texture, albedo: texture };
    webgpu.fillBindGroupResources( layout, resources, "FakeMaterial" );
    expect( Object.keys( resources ).sort() ).toEqual( [ "albedo", "u_a", "u_a_sampler", "u_hook_sampler_albedo" ] );
    expect( resources.u_hook_sampler_albedo ).toBe( SamplerState.LINEAR_CLAMP );
} );


test( "texturePair takes the WGSL variable name of the texture and the name of the sampler", () => {
    const [ texture, sampler ] = BindGroupLayout.texturePair( "albedo", 4, {
        wgsl_name: "u_hook_texture_albedo", sampler_name: "u_hook_sampler_albedo" } );
    expect( texture ).toMatchObject( { name: "albedo", wgsl_name: "u_hook_texture_albedo", binding: 4, kind: K.TEXTURE, sampler_binding: 5 } );
    expect( sampler ).toEqual( { name: "u_hook_sampler_albedo", binding: 5, kind: K.SAMPLER, sampler: undefined, visibility: undefined } );
} );


test( "wgsl_name is the WGSL variable name of every kind while name stays the key of the resource and the unit", () => {
    const format = new UniformBufferFormat( [ new UniformFormat( "value", UniformBufferFormat.UniformType.FLOAT ) ] );
    const layout = new BindGroupLayout( 1, [
        ...BindGroupLayout.texturePair( "albedo", 0, { wgsl_name: "u_hook_texture_albedo", sampler_name: "u_hook_sampler_albedo" } ),
        { name: "cells", wgsl_name: "u_cells", binding: 2, kind: K.STORAGE_BUFFER, wgsl_type: "array<u32>" },
        { name: "block", wgsl_name: "u_block", binding: 3, kind: K.UNIFORM_BUFFER, format },
    ] );
    expect( layout.toWgslDeclarations().split( "\n" ) ).toEqual( [
        "@group(1) @binding(0) var u_hook_texture_albedo : texture_2d<f32>;",
        "@group(1) @binding(1) var u_hook_sampler_albedo : sampler;",
        "@group(1) @binding(2) var<storage, read> u_cells : array<u32>;",
    ] );
    expect( RenderPipeline.wgslHead( [ layout ] ) ).toContain( "@group(1) @binding(3) var<uniform> u_block : Block;" );
    expect( layout.get( "albedo" ).binding ).toBe( 0 );
    expect( layout.textureUnitOf( "albedo" ) ).toBe( 0 );
    expect( layout.get( "u_hook_texture_albedo" ) ).toBeUndefined();
} );


test( "two entries with the same WGSL variable name are rejected even when their names differ", () => {
    expect( () => new BindGroupLayout( 0, [
        { name: "a", wgsl_name: "b", binding: 0, kind: K.SAMPLER },
        { name: "b", binding: 1, kind: K.SAMPLER },
    ] ) ).toThrow( new RegExp( "duplicated WGSL variable name 'b'" ) );
} );


test( "pairedSampler finds the sampler by sampler_binding, not by the name", () => {
    const layout = new BindGroupLayout( 0, [
        { name: "t", binding: 0, kind: K.TEXTURE, sampler_binding: 3 },
        { name: "t_sampler", binding: 1, kind: K.SAMPLER },
        { name: "lone", binding: 2, kind: K.TEXTURE },
        { name: "s", binding: 3, kind: K.SAMPLER },
    ] );
    expect( layout.pairedSampler( layout.get( "t" ) ) ).toBe( layout.get( "s" ) );
    expect( layout.pairedSampler( layout.get( "lone" ) ) ).toBeUndefined();
    expect( layout.pairedSampler( layout.get( "s" ) ) ).toBeUndefined();
} );


test( "an entry whose struct name would equal its own name gets a distinct struct name, and every u_-prefixed entry keeps its name", () => {
    // WGSL は構造体と変数を同じ名前空間で持つので、同じ名前だと宣言の重複になる
    expect( BindGroupLayout.structNameOf( "MaprayPunctualLights" ) ).toBe( "MaprayPunctualLightsBlock" );
    expect( BindGroupLayout.structNameOf( "Post" ) ).toBe( "PostBlock" );

    // u_ で始まるエントリは u_ を落として先頭を大文字にするだけ
    for ( const [ name, struct_name ] of [ [ "u_draw", "Draw" ], [ "u_atmo", "Atmo" ], [ "u_frame", "Frame" ],
                                           [ "u_post", "Post" ], [ "u_atmosphere", "Atmosphere" ], [ "u_ldr", "Ldr" ],
                                           [ "u_sky_view", "Sky_view" ] ] ) {
        expect( BindGroupLayout.structNameOf( name ) ).toBe( struct_name );
    }
    // u_ を落とすと名前が変わるので、u_ で始まるエントリに接尾辞は付かない
    expect( BindGroupLayout.structNameOf( "u_Block" ) ).toBe( "Block" );
} );


// WebGPU のバインドグループ。リソースの種類ごとに GPUBindGroupEntry の resource の形が違う (WebGPU 仕様の GPUBindingResource)

const BLOCK = () => new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.FLOAT ) ] );


test( "WebGPU: a bind group gives each kind of resource in the shape of a GPUBindingResource", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const format = BLOCK();
        const layout = new BindGroupLayout( 0, [
            ...BindGroupLayout.texturePair( "u_color", 0 ),
            ...BindGroupLayout.texturePair( "u_depth", 2, { texture: TK.DEPTH_2D, sampler: SK.COMPARISON } ),
            { name: "cells",   binding: 4, kind: K.STORAGE_BUFFER, wgsl_type: "array<u32>" },
            { name: "fixed",   binding: 5, kind: K.UNIFORM_BUFFER, format },
            { name: "whole",   binding: 6, kind: K.UNIFORM_BUFFER, whole_buffer: true },
            { name: "dynamic", binding: 7, kind: K.UNIFORM_BUFFER, format, has_dynamic_offset: true },
            { name: "sliced",  binding: 8, kind: K.UNIFORM_BUFFER, format },
        ] );
        const color = device.createTexture( { format: TextureFormat.Format.RGBA8, width: 2, height: 2 } );
        const depth = device.createTexture( { format: TextureFormat.Format.DEPTH24_STENCIL8, width: 2, height: 2 } );
        const cells = device.createBuffer( 64, GpuBuffer.Usage.STORAGE );
        const whole = device.createBuffer( 64, GpuBuffer.Usage.UNIFORM );
        const fixed = new UniformBuffer( device, format );
        device.dynamic_buffers.alloc( format.byte_size );
        const second = device.dynamic_buffers.alloc( format.byte_size );
        const comparison = new SamplerState( { compare: RenderState.CompareFunc.LESS } );

        const group = device.createBindGroup( layout, {
            u_color: color, u_color_sampler: SamplerState.LINEAR_CLAMP, u_depth: depth, u_depth_sampler: comparison,
            cells, fixed, whole, dynamic: second, sliced: second,
        } );
        const page = second.page.buffer;
        expect( group.handle.layout ).toBe( device.bind_group_cache.getLayout( layout ) );
        expect( Object.fromEntries( group.handle.entries.map( e => [ e.binding, e.resource ] ) ) ).toEqual( {
            0: color.sample_view,
            1: device.sampler_cache.get( SamplerState.LINEAR_CLAMP ),
            2: depth.sample_view,
            3: device.sampler_cache.get( comparison ),
            4: { buffer: cells.handle },
            5: { buffer: fixed.buffer.handle, offset: 0, size: format.byte_size },
            6: { buffer: whole.handle },
            // 動的オフセットの位置は setBindGroup で渡すので、ここでは 0
            7: { buffer: page, offset: 0, size: format.byte_size },
            8: { buffer: page, offset: second.byte_offset, size: format.byte_size },
        } );
        expect( second.byte_offset ).toBe( 256 );
        expect( group.handle.entries[2].resource ).toEqual( { aspect: "depth-only", texture: depth.handle } );
    } );
} );


test( "WebGPU: a bind group throws for an entry without a resource and for a uniform buffer entry without a format", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const storage = new BindGroupLayout( 0, [ { name: "cells", binding: 0, kind: K.STORAGE_BUFFER, wgsl_type: "array<u32>" } ] );
        expect( () => device.createBindGroup( storage, {} ) ).toThrow( "no resource was given for 'cells'" );

        const loose = new BindGroupLayout( 0, [ { name: "loose", binding: 0, kind: K.UNIFORM_BUFFER } ] );
        const allocation = device.dynamic_buffers.alloc( 16 );
        expect( () => device.createBindGroup( loose, { loose: allocation } ) ).toThrow( "'loose' has no uniform block format" );
    } );
} );


test( "WebGPU: the bind group cache makes one GPUBindGroupLayout per layout content, and create gives the resources by binding or throws for a missing one", () => {
    const made = [];
    const cache = new WebGPUBindGroupCache( {
        createBindGroupLayout: descriptor => { made.push( descriptor ); return { descriptor }; },
        createBindGroup: descriptor => descriptor,
    } );
    const layout = () => new BindGroupLayout( 0, [ { name: "cells", binding: 3, kind: K.STORAGE_BUFFER, wgsl_type: "array<u32>" } ] );
    const gpu_layout = cache.getLayout( layout() );
    expect( cache.getLayout( layout() ) ).toBe( gpu_layout );
    expect( cache.size ).toBe( 1 );
    expect( made ).toHaveLength( 1 );

    expect( () => cache.create( layout(), {} ) ).toThrow( "no resource was given for 'cells'" );
    expect( cache.create( layout(), { cells: { buffer: "cells" } } ) )
        .toEqual( { layout: gpu_layout, entries: [ { binding: 3, resource: { buffer: "cells" } } ] } );
} );
