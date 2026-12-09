// WebGL2 の対応機能は拡張で、WebGPU の GPU 時間計測はアダプタの timestamp-query 対応で決まる。
//
// WebGPU の対応機能・要求する機能・要求する上限は private static の `WebGPUDevice._buildFeatures`・
// `_buildRequiredFeatures`・`_buildRequiredLimits` を直接呼んで確かめる。これらを通る公開の口は
// `WebGPUDevice.create` だけで、`navigator.gpu` のアダプタを要するため jsdom では呼べない。
import { Device, createDevice } from "../dist/es/gpu/index";
import { resolveAntialias } from "../dist/es/gpu/createDevice";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { WebGPUDevice } from "../dist/es/gpu/webgpu/index";
import { createGLStub, ANISOTROPY_EXT } from "./mocks/webgl2-stub.cjs";
import { createWebGPUDeviceStub } from "./mocks/glenv-stub.js";


function createWebGL2Device( { float = true, half_float = true, extensions = {}, ...stub_options } = {} )
{
    const stub = createGLStub( { ...stub_options, extensions: {
        EXT_color_buffer_float: float ? {} : null, EXT_color_buffer_half_float: half_float ? {} : null, ...extensions } } );
    return WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
}


test.each( [
    // float, half_float
    [ true,  true  ],
    [ false, false ],
    [ false, true  ],
    [ true,  false ],
] )( "the WebGL2 features have COLOR_BUFFER_FLOAT %s and COLOR_BUFFER_HALF_FLOAT %s as the extensions do", ( float, half_float ) => {
    const features = createWebGL2Device( { float, half_float } ).features;
    expect( [ features.has( Device.Feature.COLOR_BUFFER_FLOAT ), features.has( Device.Feature.COLOR_BUFFER_HALF_FLOAT ) ] )
        .toEqual( [ float, half_float ] );
} );


test( "a WebGL2 device does not support COMPUTE", () => {
    const device = createWebGL2Device();
    expect( [ device.features.has( Device.Feature.COMPUTE ), device.supports_compute ] ).toEqual( [ false, false ] );
} );


test.each( [
    // s3tc,  s3tc_srgb, etc,   expected
    [ true,  false, false, [ "texture-compression-bc" ] ],
    [ true,  true,  false, [ "texture-compression-bc", "texture-compression-bc-srgb" ] ],
    [ false, false, true,  [ "texture-compression-etc2" ] ],
    [ true,  true,  true,  [ "texture-compression-bc", "texture-compression-bc-srgb", "texture-compression-etc2" ] ],
    [ false, false, false, [] ],
] )( "WebGL2 compression features follow the extensions the device gets (s3tc %s, s3tc_srgb %s, etc %s)", ( s3tc, s3tc_srgb, etc, expected ) => {
    const stub = createGLStub( { extensions: {
        WEBGL_compressed_texture_s3tc:      s3tc ? {} : null,
        WEBGL_compressed_texture_s3tc_srgb: s3tc_srgb ? {} : null,
        WEBGL_compressed_texture_etc:       etc ? {} : null,
    } } );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    const compression = [ ...device.features ].filter( f => f.startsWith( "texture-compression-" ) ).sort();
    expect( compression ).toEqual( expected );
} );


// 接頭辞付きの拡張名は、標準の名前で取得できない場合に試す。
const EXTENSION_REQUESTS = [
    "OES_element_index_uint",
    "EXT_texture_filter_anisotropic", "WEBKIT_EXT_texture_filter_anisotropic", "MOZ_EXT_texture_filter_anisotropic",
    "EXT_color_buffer_float",
    "EXT_color_buffer_half_float",
    "WEBGL_compressed_texture_s3tc", "WEBKIT_WEBGL_compressed_texture_s3tc",
    "WEBGL_compressed_texture_s3tc_srgb",
    "WEBGL_compressed_texture_etc",
    "EXT_disjoint_timer_query_webgl2",
];


// ブラウザのマルチサンプルを使うのは MSAA のときだけ。FXAA は代わりの描画先へ描いてから写す
test.each( [
    [ undefined, true ],
    [ "msaa",    true ],
    [ "fxaa",    false ],
    [ "none",    false ],
] )( "WebGL2Device.create with antialias %s gets one context with depth, stencil and antialias %s, then asks for the extensions in a fixed order", ( method, antialias ) => {
    const stub = createGLStub();
    const asked_context = [];
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: ( ...args ) => { asked_context.push( args ); return stub.gl; } },
                                        method === undefined ? {} : { antialias: method } );
    expect( device.antialias ).toBe( method ?? "msaa" );
    expect( asked_context ).toEqual( [ [ "webgl2", { depth: true, antialias, stencil: true } ] ] );
    expect( device.context ).toBe( stub.gl );
    expect( stub.of( "getExtension" ).map( c => c.args[0] ) ).toEqual( EXTENSION_REQUESTS );
    expect( Object.values( device.extensions ).every( ext => ext === null ) ).toBe( true );
} );


test( "Device.resolveOption fills the defaults and keeps the given values", () => {
    expect( Device.resolveOption( {} ) )
        .toEqual( { antialias: "msaa", fit_canvas: expect.any( Function ), uniform_page_bytes: 256 * 1024 } );
    const fit_canvas = () => {};
    expect( Device.resolveOption( { antialias: "none", fit_canvas, uniform_page_bytes: 4096 } ) )
        .toEqual( { antialias: "none", fit_canvas, uniform_page_bytes: 4096 } );
} );


// 指定されたアンチエイリアスから、デバイスに渡す方式を決める
describe( "resolveAntialias", () => {

    const UA = {
        "Chrome on macOS":  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Safari on macOS":  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        "Safari on iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        // iPadOS 13 以降は Mac を名乗る。タッチの点数で見分ける
        "Safari on iPad":   "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    };
    const TOUCH_POINTS = { "Safari on iPad": 5 };

    function withBrowser( name, fn )
    {
        Object.defineProperty( window.navigator, "userAgent", { value: UA[name], configurable: true } );
        Object.defineProperty( window.navigator, "maxTouchPoints", { value: TOUCH_POINTS[name] ?? 0, configurable: true } );
        try {
            return fn();
        }
        finally {
            delete window.navigator.userAgent;
            delete window.navigator.maxTouchPoints;
        }
    }

    test.each( [
        [ "auto", "webgl2", "Chrome on macOS",  "msaa" ],
        [ "auto", "webgl2", "Safari on macOS",  "msaa" ],
        [ "auto", "webgl2", "Safari on iPhone", "msaa" ],
        [ "auto", "webgl2", "Safari on iPad",   "msaa" ],
        [ "auto", "webgpu", "Chrome on macOS",  "msaa" ],
        [ "auto", "webgpu", "Safari on macOS",  "fxaa" ],
        [ "auto", "webgpu", "Safari on iPad",   "fxaa" ],
        // WebKit の WebGPU はマルチサンプルが重いので、MSAA を指定しても FXAA になる
        [ "msaa", "webgpu", "Safari on macOS",  "fxaa" ],
        [ "msaa", "webgpu", "Chrome on macOS",  "msaa" ],
        [ "msaa", "webgl2", "Safari on iPad",   "msaa" ],
        [ "fxaa", "webgl2", "Chrome on macOS",  "fxaa" ],
        [ "fxaa", "webgpu", "Chrome on macOS",  "fxaa" ],
        [ "none", "webgl2", "Safari on iPad",   "none" ],
        [ "none", "webgpu", "Safari on macOS",  "none" ],
    ] )( "%s on %s with %s is %s", ( requested, backend, browser, expected ) => {
        expect( withBrowser( browser, () => resolveAntialias( backend, requested ) ) ).toBe( expected );
    } );

} );


test( "createDevice returns a WebGL2 device at once for the WebGL2 backend", () => {
    const stub = createGLStub();
    const gl_device = createDevice( Device.Backend.WEBGL2, { width: 8, height: 4, getContext: () => stub.gl }, { antialias: "none" } );
    expect( gl_device ).toBeInstanceOf( WebGL2Device );
} );


describe( "createDevice for the WebGPU backend", () => {

    let gpu_device;
    let create;

    beforeEach( () => {
        gpu_device = createWebGPUDeviceStub();
        create = jest.spyOn( WebGPUDevice, "create" ).mockResolvedValue( gpu_device );
    } );

    afterEach( () => {
        create.mockRestore();
    } );

    test( "returns a request that has not called WebGPUDevice.create yet", () => {
        const request = createDevice( Device.Backend.WEBGPU, { width: 8, height: 4 }, { antialias: "none" } );
        expect( request ).not.toBeInstanceOf( Device );
        expect( create ).not.toHaveBeenCalled();
    } );

    test( "returns a request that resolves to WebGPUDevice.create with the canvas and the option", async () => {
        const canvas = { width: 8, height: 4 };
        const request = createDevice( Device.Backend.WEBGPU, canvas, { antialias: "none" } );
        expect( await request() ).toBe( gpu_device );
        expect( create ).toHaveBeenCalledWith( canvas, { antialias: "none" } );
    } );

} );


test( "WebGL2Device.create does not ask for a prefixed name once the plain name is found, and keeps what it got", () => {
    const anisotropic = {};
    const s3tc = {};
    const stub = createGLStub( { extensions: { EXT_texture_filter_anisotropic: anisotropic, WEBGL_compressed_texture_s3tc: s3tc } } );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    expect( stub.of( "getExtension" ).map( c => c.args[0] ) )
        .toEqual( EXTENSION_REQUESTS.filter( name => !/^(WEBKIT|MOZ)_/.test( name ) ) );
    expect( device.extensions.EXT_texture_filter_anisotropic ).toBe( anisotropic );
    expect( device.extensions.WEBGL_compressed_texture_s3tc ).toBe( s3tc );
} );


test( "WebGL2Device.create freezes the extensions", () => {
    expect( Object.isFrozen( createWebGL2Device().extensions ) ).toBe( true );
} );


test( "WebGL2Device.create takes the prefixed anisotropic and s3tc extensions when only those exist", () => {
    const anisotropic = {};
    const s3tc = {};
    const stub = createGLStub( { extensions: { MOZ_EXT_texture_filter_anisotropic: anisotropic, WEBKIT_WEBGL_compressed_texture_s3tc: s3tc } } );
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    expect( device.extensions.EXT_texture_filter_anisotropic ).toBe( anisotropic );
    expect( device.extensions.WEBGL_compressed_texture_s3tc ).toBe( s3tc );
    expect( device.features.has( Device.Feature.TEXTURE_COMPRESSION_BC ) ).toBe( true );
} );


test( "WebGL2 has TIMESTAMP_QUERY only when the device gets EXT_disjoint_timer_query_webgl2", () => {
    const timer = {};
    const with_timer = createWebGL2Device( { extensions: { EXT_disjoint_timer_query_webgl2: timer } } );
    expect( with_timer.extensions.EXT_disjoint_timer_query_webgl2 ).toBe( timer );
    expect( with_timer.features.has( Device.Feature.TIMESTAMP_QUERY ) ).toBe( true );
    expect( createWebGL2Device().features.has( Device.Feature.TIMESTAMP_QUERY ) ).toBe( false );
} );


test( "only WebGL2 has MULTISAMPLE_COPY, whatever the extensions", () => {
    expect( Device.Feature.MULTISAMPLE_COPY ).toBe( "multisample-copy" );
    expect( createWebGL2Device( { float: false, half_float: false } ).features.has( Device.Feature.MULTISAMPLE_COPY ) ).toBe( true );
    expect( createWebGL2Device().features.has( Device.Feature.MULTISAMPLE_COPY ) ).toBe( true );
    expect( WebGPUDevice._buildFeatures( { has: () => true } ).has( Device.Feature.MULTISAMPLE_COPY ) ).toBe( false );
} );


test( "the WebGL2 quantizeSampleCount rounds down to MAX_SAMPLES (and the RGBA16F sample count)", () => {
    const device = createWebGL2Device( { max_samples: 8, fp16_samples: 8 } );
    expect( device.quantizeSampleCount( 2 ) ).toBe( 2 );
    expect( device.quantizeSampleCount( 16 ) ).toBe( 8 );

    // RGBA16F がサポートするサンプル数を上限とする。
    const fp16Limited = createWebGL2Device( { max_samples: 8, fp16_samples: 2 } );
    expect( fp16Limited.quantizeSampleCount( 8 ) ).toBe( 2 );
} );


// 機能の判定とサンプル数の丸めはデバイスの状態に依存しないため、実際の GPU を使わずに検証できる。
test.each( [
    [ "with",    true  ],
    [ "without", false ],
] )( "the WebGPU features always have COMPUTE and COLOR_BUFFER_* (adapter %s timestamp-query)", ( _label, timestamps ) => {
    const features = WebGPUDevice._buildFeatures( { has: name => timestamps && name === "timestamp-query" } );
    expect( [ Device.Feature.COMPUTE, Device.Feature.COLOR_BUFFER_FLOAT, Device.Feature.COLOR_BUFFER_HALF_FLOAT ].map( f => features.has( f ) ) )
        .toEqual( [ true, true, true ] );
} );


test.each( [
    [ "with",    true  ],
    [ "without", false ],
] )( "the WebGPU features have TIMESTAMP_QUERY only when the adapter has timestamp-query (%s)", ( _label, timestamps ) => {
    const features = WebGPUDevice._buildFeatures( { has: name => timestamps && name === "timestamp-query" } );
    expect( features.has( Device.Feature.TIMESTAMP_QUERY ) ).toBe( timestamps );
} );


test.each( [
    // adapter features,                                       expected compression features
    [ [ "texture-compression-bc" ],                            [ "texture-compression-bc", "texture-compression-bc-srgb" ] ],
    [ [ "texture-compression-etc2" ],                          [ "texture-compression-etc2" ] ],
    [ [ "texture-compression-bc", "texture-compression-etc2" ], [ "texture-compression-bc", "texture-compression-bc-srgb", "texture-compression-etc2" ] ],
    [ [],                                                      [] ],
] )( "WebGPU with %j has the compression features %j", ( names, expected ) => {
    const features = WebGPUDevice._buildFeatures( { has: name => names.includes( name ) } );
    expect( [ ...features ].filter( f => f.startsWith( "texture-compression-" ) ).sort() ).toEqual( expected );
} );


test( "WebGPU requests only the optional features the adapter has", () => {
    const all = [ "timestamp-query", "indirect-first-instance", "texture-compression-bc", "texture-compression-etc2", "depth32float-stencil8", "float32-filterable" ];
    expect( WebGPUDevice._buildRequiredFeatures( { has: () => true } ).sort() ).toEqual( [ ...all ].sort() );
    expect( WebGPUDevice._buildRequiredFeatures( { has: () => false } ) ).toEqual( [] );
    expect( WebGPUDevice._buildRequiredFeatures( { has: name => name === "texture-compression-etc2" || name === "shader-f16" } ) )
        .toEqual( [ "texture-compression-etc2" ] );
} );


test( "the WebGPU quantizeSampleCount rounds up to 1 or 4, the counts that the specification guarantees", () => {
    expect( WebGPUDevice.prototype.quantizeSampleCount( 1 ) ).toBe( 1 );
    expect( WebGPUDevice.prototype.quantizeSampleCount( 2 ) ).toBe( 4 );
    expect( WebGPUDevice.prototype.quantizeSampleCount( 4 ) ).toBe( 4 );
    expect( WebGPUDevice.prototype.quantizeSampleCount( 8 ) ).toBe( 4 );
} );


test( "WebGPU requests the adapter's texture, storage buffer and buffer size limits", () => {
    const adapter_limits = { maxTextureDimension2D: 16384, maxStorageBufferBindingSize: 2 ** 31, maxBufferSize: 2 ** 32, maxBindGroups: 4 };
    expect( WebGPUDevice._buildRequiredLimits( adapter_limits ) ).toEqual( {
        maxTextureDimension2D:       16384,
        maxStorageBufferBindingSize: 2 ** 31,
        maxBufferSize:               2 ** 32,
    } );
} );


// --- バックエンドごとの上限と対応機能 ---------------------------

test( "only WebGL2 reads the render targets directly (DIRECT_READ)", () => {
    expect( Device.Feature.DIRECT_READ ).toBe( "direct-read" );
    expect( createWebGL2Device( { float: false, half_float: false } ).features.has( Device.Feature.DIRECT_READ ) ).toBe( true );
    expect( WebGPUDevice._buildFeatures( { has: () => true } ).has( Device.Feature.DIRECT_READ ) ).toBe( false );
    expect( createWebGPUDeviceStub().features.has( Device.Feature.DIRECT_READ ) ).toBe( false );
} );


// GL の flat 補間は三角形の最後の頂点 (provoking vertex) の値を取り、WGSL の @interpolate(flat) は最初の頂点の値を取る
test( "a flat varying takes the last vertex of a triangle on WebGL2 and the first on WebGPU", () => {
    expect( createWebGL2Device().provoking_vertex ).toBe( Device.ProvokingVertex.LAST );
    expect( createWebGPUDeviceStub().provoking_vertex ).toBe( Device.ProvokingVertex.FIRST );
    expect( [ Device.ProvokingVertex.FIRST, Device.ProvokingVertex.LAST ] ).toEqual( [ "first", "last" ] );
} );


test( "max_anisotropy is the extension's limit on WebGL2, 1 without the extension, and 16 on WebGPU", () => {
    expect( createWebGL2Device( { extensions: { EXT_texture_filter_anisotropic: ANISOTROPY_EXT }, max_anisotropy: 8 } ).limits.max_anisotropy ).toBe( 8 );
    expect( createWebGL2Device( { extensions: { EXT_texture_filter_anisotropic: ANISOTROPY_EXT }, max_anisotropy: 16 } ).limits.max_anisotropy ).toBe( 16 );
    expect( createWebGL2Device( { max_anisotropy: 8 } ).limits.max_anisotropy ).toBe( 1 );
    expect( createWebGPUDeviceStub().limits.max_anisotropy ).toBe( 16 );
} );


test( "max_combined_textures is MAX_COMBINED_TEXTURE_IMAGE_UNITS on WebGL2, the units of the texture binder, and unlimited on WebGPU", () => {
    const device = createWebGL2Device( { max_combined_texture_image_units: 20 } );
    expect( device.limits.max_combined_textures ).toBe( 20 );
    expect( device.texture_binder.max_units ).toBe( 20 );
    expect( device.texture_binder.work_unit ).toBe( 19 );
    expect( createWebGPUDeviceStub().limits.max_combined_textures ).toBe( Infinity );
} );


test( "WebGL2Device.create freezes the limits", () => {
    expect( Object.isFrozen( createWebGL2Device().limits ) ).toBe( true );
} );


test.each( [
    // attribute,                                                     WebGL2,        WebGPU
    [ { format: "unorm16x4", gl_format: "unorm16x3" },                "unorm16x3",   "unorm16x4" ],
    [ { format: "snorm8x4", gl_format: "snorm8x3" },                  "snorm8x3",    "snorm8x4" ],
    [ { format: "float32x3" },                                        "float32x3",   "float32x3" ],
    [ { format: "uint16x4", gl_float: true },                         "uscaled16x4", "uint16x4" ],
    [ { format: "uint8x4", gl_float: true },                          "uscaled8x4",  "uint8x4" ],
    [ { format: "sint16x2", gl_float: true },                         "sscaled16x2", "sint16x2" ],
    [ { format: "unorm8x4", gl_float: true },                         "unorm8x4",    "unorm8x4" ],
    [ { format: "float32x4", gl_float: true },                        "float32x4",   "float32x4" ],
    [ { format: "uint16x4" },                                         "uint16x4",    "uint16x4" ],
    // 変換済みのフォーマットを渡すと同じ値を返す。
    [ { format: "uscaled16x4", gl_float: true },                      "uscaled16x4", "uscaled16x4" ],
    [ { format: "unorm16x3", gl_format: "unorm16x3" },                "unorm16x3",   "unorm16x3" ],
] )( "vertexFormatOf( %j ) is %s on WebGL2 and %s on WebGPU", ( attribute, webgl2, webgpu ) => {
    const attr = { name: "a", location: 0, ...attribute };
    expect( createWebGL2Device().vertexFormatOf( attr ) ).toBe( webgl2 );
    expect( createWebGPUDeviceStub().vertexFormatOf( attr ) ).toBe( webgpu );
} );


function usage( { vertex_textures = 0, fragment_textures = 0, vertex_samplers = 0, fragment_samplers = 0 } = {} )
{
    return { vertex_textures, fragment_textures, vertex_samplers, fragment_samplers };
}


// テスト用の WebGL2 上限はフラグメント 16、頂点 4、合計 20 ユニット。作業用の 1 ユニットを除くと、宣言に使える上限は 19。
test.each( [
    // usage,                                                  expected
    [ { fragment_textures: 16, vertex_textures: 3 },           null ],
    [ { fragment_textures: 15, vertex_textures: 4 },           null ],
    [ { fragment_textures: 17 },                               { kind: "textures", stage: "fragment", used: 17, limit: 16 } ],
    [ { vertex_textures: 5 },                                  { kind: "textures", stage: "vertex",   used: 5,  limit: 4 } ],
    [ { fragment_textures: 16, vertex_textures: 4 },           { kind: "textures", stage: "combined", used: 20, limit: 19 } ],
    [ { fragment_textures: 17, vertex_textures: 5 },           { kind: "textures", stage: "fragment", used: 17, limit: 16 } ],
    // サンプラはテクスチャのユニットに含まれるので数えない
    [ { fragment_textures: 1, fragment_samplers: 99, vertex_samplers: 99 }, null ],
] )( "WebGL2 textureBudgetExcess( %j ) is %j", ( counts, expected ) => {
    const device = createWebGL2Device( { max_texture_image_units: 16, max_vertex_texture_image_units: 4, max_combined_texture_image_units: 20 } );
    expect( device.textureBudgetExcess( usage( counts ) ) ).toEqual( expected );
} );


test( "the combined limit of WebGL2 textureBudgetExcess is the work unit of the texture binder", () => {
    const device = createWebGL2Device( { max_texture_image_units: 32, max_vertex_texture_image_units: 32, max_combined_texture_image_units: 24 } );
    const fits = device.texture_binder.work_unit;
    expect( device.textureBudgetExcess( usage( { fragment_textures: fits } ) ) ).toBeNull();
    expect( device.textureBudgetExcess( usage( { fragment_textures: fits + 1 } ) ) )
        .toEqual( { kind: "textures", stage: "combined", used: 24, limit: 23 } );
} );


// WebGPU: テクスチャ 16・サンプラ 12 をステージごとに。ステージをまたぐ合計の上限は無い
test.each( [
    // usage,                                                                                       expected
    [ { fragment_textures: 16, vertex_textures: 16, fragment_samplers: 12, vertex_samplers: 12 },   null ],
    [ { fragment_textures: 17 },                                                                    { kind: "textures", stage: "fragment", used: 17, limit: 16 } ],
    [ { vertex_textures: 17 },                                                                      { kind: "textures", stage: "vertex",   used: 17, limit: 16 } ],
    [ { fragment_samplers: 13 },                                                                    { kind: "samplers", stage: "fragment", used: 13, limit: 12 } ],
    [ { vertex_samplers: 13 },                                                                      { kind: "samplers", stage: "vertex",   used: 13, limit: 12 } ],
    [ { fragment_textures: 17, fragment_samplers: 13 },                                             { kind: "textures", stage: "fragment", used: 17, limit: 16 } ],
] )( "WebGPU textureBudgetExcess( %j ) is %j", ( counts, expected ) => {
    const device = createWebGPUDeviceStub( { maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 12 } );
    expect( device.textureBudgetExcess( usage( counts ) ) ).toEqual( expected );
} );
