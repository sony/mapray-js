// WebGL2Device の処理を通して WebGL 呼び出しを検証できるよう、WebGL コンテキストだけをスタブにする。
// ESM の dist/es を読み込むため、このヘルパーは webgl2-stub.cjs と分けている。
import GLEnv from "../../dist/es/GLEnv";
import Device from "../../dist/es/gpu/Device";
import WebGL2Device from "../../dist/es/gpu/webgl2/WebGL2Device";
import WebGPUDevice from "../../dist/es/gpu/webgpu/WebGPUDevice";
import FrameTextures from "../../dist/es/FrameTextures";
import { createWebGPUQueueStub } from "./webgpu-queue-stub.js";


// WebGPU のエラーはデバイスの構築後にも届くため、エラーのクラスはテスト中も残す。
for ( const name of [ "GPUValidationError", "GPUOutOfMemoryError", "GPUInternalError" ] ) {
    globalThis[name] ??= class { constructor( message ) { this.message = message; } };
}


/**
 * スタブの WebGL コンテキストを使う `WebGL2Device` を作る。
 *
 * @param gl     - `createGLStub().gl`
 * @param canvas - キャンバスの寸法。ビューポートの既定に使う
 */
export function createDeviceStub( gl, canvas = { width: 600, height: 400 } )
{
    return WebGL2Device.create( { ...canvas, getContext: () => gl } );
}


/**
 * jsdom のキャンバスを使う `WebGL2Device` を作る。
 *
 * `webglcontextlost` などを `device.canvas.dispatchEvent` で発行するテストに使う。
 *
 * @param gl - `createGLStub().gl`
 */
export function createCanvasDeviceStub( gl )
{
    const canvas = document.createElement( "canvas" );
    canvas.getContext = () => gl;
    return WebGL2Device.create( canvas );
}


/**
 * 指定した圧縮テクスチャ拡張をサポートする `WebGL2Device` を作る。
 *
 * @param stub       - `createGLStub()` の戻り値。拡張はその `extensions` へ足す
 * @param extensions - `{ s3tc, s3tc_srgb, etc }`。`true` の拡張だけを持つ
 */
export function createCompressionDeviceStub( stub, { s3tc = false, s3tc_srgb = false, etc = false } = {} )
{
    Object.assign( stub.extensions, {
        WEBGL_compressed_texture_s3tc:      s3tc ? {} : null,
        WEBGL_compressed_texture_s3tc_srgb: s3tc_srgb ? {} : null,
        WEBGL_compressed_texture_etc:       etc ? {} : null,
    } );
    return createDeviceStub( stub.gl );
}


/**
 * jsdom にない WebGPU の定数と `OffscreenCanvas` を補って `body` を実行する。
 *
 * `body` が返す Promise が完了するまで、グローバルの値を維持する。
 * 生成したキャンバスは `OffscreenCanvas.made` で参照できる。
 * コンテキストが利用できない状況は、その種類を `OffscreenCanvas.missing` に追加して再現する。
 */
export function withWebGPUGlobals( body )
{
    const saved = { GPUTextureUsage: globalThis.GPUTextureUsage, GPUBufferUsage: globalThis.GPUBufferUsage,
                    OffscreenCanvas: globalThis.OffscreenCanvas };
    const restore = () => Object.assign( globalThis, saved );
    globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
    globalThis.GPUBufferUsage  = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32,
                                   UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
    globalThis.OffscreenCanvas = class {
        static made = [];
        static missing = new Set();
        constructor( width, height ) { Object.assign( this, { width, height } ); this.constructor.made.push( this ); }
        getContext( type ) {
            if ( this.constructor.missing.has( type ) ) return null;
            this.contexts ??= {};
            return this.contexts[type] ??= this._makeContext( type );
        }
        _makeContext( type ) {
            const canvas = this;
            if ( type === "webgpu" ) {
                return { canvas, configure( configuration ) { this.configuration = configuration; },
                         getCurrentTexture() { return this.texture ??= { canvas }; } };
            }
            const calls = [];
            return { canvas, calls,
                     clearRect: ( ...args ) => calls.push( [ "clearRect", ...args ] ),
                     drawImage: ( ...args ) => calls.push( [ "drawImage", ...args ] ),
                     getImageData: ( x, y, width, height ) => ( { data: new Uint8ClampedArray( width * height * 4 ) } ) };
        }
    };
    let result;
    try {
        result = body();
    }
    catch ( error ) {
        restore();
        throw error;
    }
    if ( result instanceof Promise ) {
        return result.finally( restore );
    }
    restore();
    return result;
}


/**
 * スタブの `GPUDevice` を使う `WebGPUDevice` を作る。
 *
 * アダプタを必要とする `WebGPUDevice.create` を経由せず、コンストラクタを直接呼ぶ。
 * バッファの内容は `device.device.writes` で確認できる。
 * バッファを作るテストは {@link withWebGPUGlobals} の中で実行する。
 *
 * `raiseUncapturedError` で非同期エラーを発行できる。`failNextPipeline` で発生させた検証エラーは、
 * 最も内側のエラースコープに渡る。開いているスコープがなければ `uncapturederror` を発行する。
 *
 * @param limits - `GPUDevice.limits` に追加または上書きする値
 * @param lost   - `GPUDevice.lost`。既定は解決しない Promise
 * @param antialias - `Device.Option.antialias`。既定は `create` と同じ `"msaa"`
 */
export function createWebGPUDeviceStub( limits = {}, lost = new Promise( () => {} ), antialias = "msaa" )
{
    const writes = new Map();
    const error_listeners = new Set();
    const error_scopes = [];
    let pipeline_error = null;
    const generateError = message => {
        const scope = error_scopes.at( -1 );
        if ( scope === undefined ) target.raiseUncapturedError( message );
        else scope.error ??= { message };
    };
    const createPipeline = desc => {
        if ( pipeline_error !== null ) generateError( pipeline_error );
        pipeline_error = null;
        return { ...desc, getBindGroupLayout: index => ( { pipeline_layout_index: index } ) };
    };
    const recorder = fields => {
        const calls = [];
        return new Proxy( { calls, ...fields( calls ) },
                          { get: ( object, prop ) => prop in object ? object[prop] : ( ...args ) => { calls.push( [ prop, ...args ] ); } } );
    };
    const textures = [];
    const createTexture = desc => {
        const texture = { ...desc, destroyed: false, destroy: () => { texture.destroyed = true; } };
        texture.createView = view => ( { ...view, texture } );
        textures.push( texture );
        return texture;
    };
    const submitted = [];
    const target = {
        limits: { maxTextureDimension2D: 8192, minUniformBufferOffsetAlignment: 256,
                  maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16, ...limits },
        features: new Set(),
        lost,
        writes,
        error_scopes,
        textures,
        submitted,
        createBuffer: desc => ( { ...desc } ),
        createTexture,
        createSampler: desc => ( { ...desc } ),
        createBindGroupLayout: desc => ( { ...desc } ),
        createBindGroup: desc => ( { ...desc } ),
        createPipelineLayout: desc => ( { ...desc } ),
        createShaderModule: desc => ( { ...desc, messages: [], getCompilationInfo() { return Promise.resolve( { messages: this.messages } ); } } ),
        createRenderPipeline: createPipeline,
        createComputePipeline: createPipeline,
        createCommandEncoder: desc => recorder( calls => ( {
            descriptor: desc,
            beginRenderPass: pass => { const encoder = recorder( () => ( { descriptor: pass } ) ); calls.push( [ "beginRenderPass", encoder ] ); return encoder; },
            beginComputePass: pass => { const encoder = recorder( () => ( { descriptor: pass } ) ); calls.push( [ "beginComputePass", encoder ] ); return encoder; },
            finish: () => ( { commands: calls } ),
        } ) ),
        pushErrorScope: filter => { error_scopes.push( { filter, error: null } ); },
        popErrorScope: () => ( error_scopes.length === 0
            ? Promise.reject( new DOMException( "no error scope", "OperationError" ) )
            : Promise.resolve( error_scopes.pop().error ) ),
        failNextPipeline: message => { pipeline_error = message; },
        queue: createWebGPUQueueStub( writes, submitted ),
        onuncapturederror: null,
        addEventListener: ( type, listener ) => { if ( type === "uncapturederror" ) error_listeners.add( listener ); },
        removeEventListener: ( type, listener ) => { if ( type === "uncapturederror" ) error_listeners.delete( listener ); },
        raiseUncapturedError: ( message, ErrorClass = GPUValidationError ) => {
            const event = { type: "uncapturederror", error: new ErrorClass( message ) };
            target.onuncapturederror?.( event );
            for ( const listener of error_listeners ) listener( event );
        },
    };
    // `then` にスタブ関数を返すと、async 関数の戻り値にしたときに Promise が解決しない。
    const gpu = new Proxy( target, { get: ( object, prop ) => prop in object ? object[prop] : prop === "then" ? undefined : () => ( {} ) } );
    const canvas = { width: 600, height: 400 };
    let current = null;
    const context = {
        configure: () => {},
        unconfigure: () => {},
        getCurrentTexture: () => current ??= createTexture( { width: canvas.width, height: canvas.height, canvas: true } ),
        present: () => { current = null; },
    };
    return withWebGPUGlobals( () =>
        new WebGPUDevice( canvas, gpu, context, "bgra8unorm", 256 * 1024, antialias ) );
}


/**
 * 実際の WebGL コンテキストを作らずに `GLEnv` のメソッドをテストするためのヘルパー。
 *
 * テストで使う拡張は `extra` に渡す。デバイスはスタブの `getExtension` から拡張を取得する。
 *
 * @param stub  - `createGLStub()` の戻り値 (`gl` を持つもの)
 * @param extra - 上書き・追加したいフィールド。`canvas` はデバイスの寸法にも使う。
 *                `backend` はデバイスを本物のまま `GLEnv.backend` と `GLEnv.shader_language` だけを差し替える。
 */
export function createGLEnvStub( stub, extra = {} )
{
    const { backend, ...fields } = extra;
    const canvas = fields.canvas ?? { width: 600, height: 400 };
    const glenv  = Object.create( GLEnv.prototype );
    if ( backend !== undefined ) {
        Object.defineProperty( glenv, "backend", { value: backend } );
        Object.defineProperty( glenv, "shader_language", { value: Device.shaderLanguageOf( backend ) } );
    }
    for ( const name of Object.keys( fields ) ) {
        if ( EXTENSION_NAMES.includes( name ) ) {
            stub.extensions[name] = fields[name];
            delete fields[name];
        }
    }
    // `webgl2_device` と `context` を使えるよう、公開 getter を差し替えても `_backend` は WebGL2 のままにする。
    Object.assign( glenv, {
        _backend: "webgl2",
        _device: "_device" in fields ? fields._device : createDeviceStub( stub.gl, canvas ),
        _canvas: canvas,
        _skipped_legacy_paths: [],
        frame_textures: new FrameTextures(),
    }, fields );
    return glenv;
}


/** `GLEnv` が getter で返す拡張の名前 (`WebGL2Device.Extensions`) */
const EXTENSION_NAMES = [
    "OES_element_index_uint", "EXT_texture_filter_anisotropic", "EXT_color_buffer_float", "EXT_color_buffer_half_float",
    "WEBGL_compressed_texture_s3tc", "WEBGL_compressed_texture_s3tc_srgb", "WEBGL_compressed_texture_etc",
];
