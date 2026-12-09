import { BindGroupLayout, ComputePipeline, Device, GpuBuffer, RenderPass,
         TextureFormat, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { WebGPUBindGroupCache, WebGPUComputePassEncoder } from "../dist/es/gpu/webgpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createWebGPUDeviceStub } from "./mocks/glenv-stub.js";

const K = BindGroupLayout.Kind;
const SA = BindGroupLayout.StorageAccess;
const V = BindGroupLayout.Visibility;
const F = TextureFormat.Format;


function createDevice()
{
    const stub = createGLStub();
    return { stub, device: WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } ) };
}


// compute ラスタが要求する形。深度は読み書き、色は書くだけ
function computeLayout( access = SA.READ_WRITE )
{
    return new BindGroupLayout( 0, [
        { name: "depth_buffer", binding: 0, kind: K.STORAGE_BUFFER,
          storage: access, visibility: V.COMPUTE },
    ] );
}


const COMPUTE_WGSL =
    "@group(0) @binding(0) var<storage, read_write> depth_buffer : array<u32>;\n" +
    "@compute @workgroup_size(64) fn main( @builtin(global_invocation_id) id : vec3<u32> ) {\n" +
    "    depth_buffer[id.x] = id.x * 2u;\n" +
    "}\n";


function computeOption( overrides = {} )
{
    return {
        shader: { compute_wgsl: COMPUTE_WGSL },
        bind_group_layouts: [ computeLayout() ],
        ...overrides,
    };
}


// 抽象クラスを試すための最小の実装
class FakeComputePipeline extends ComputePipeline {
    constructor( option ) { super( option ); this.label = option.label; }
    destroy() { this.destroyed = true; }
}


// [[Device.getComputePipeline]] のキャッシュだけを見るためのデバイス
class FakeDevice extends Device {
    constructor() { super( { width: 1, height: 1 } ); this.created = 0; }
    get backend() { return Device.Backend.WEBGPU; }
    get features() { return new Set( [ Device.Feature.COMPUTE ] ); }
    createComputePipeline( option ) { ++this.created; return new FakeComputePipeline( option ); }
}


// ---- WebGL2 で未対応の機能を呼び出した場合 ----

test( "WebGL2 cannot create storage or indirect buffers", () => {
    const { device } = createDevice();

    expect( () => device.createBuffer( 64, GpuBuffer.Usage.STORAGE ) )
        .toThrow( /storage buffer is not available on WebGL2/ );
    expect( () => device.createBuffer( 16, GpuBuffer.Usage.INDIRECT ) )
        .toThrow( /indirect buffer is not available on WebGL2/ );
    expect( () => device.createBuffer( 16, GpuBuffer.Usage.INDIRECT_STORAGE ) )
        .toThrow( /indirect storage buffer is not available on WebGL2/ );
} );


test( "a buffer for both vertex and storage use is a vertex buffer on WebGL2", () => {
    // 点群の頂点バッファは compute から読むので VERTEX_STORAGE で作る。WebGL2 では
    // フォールバックの描画ではストレージ用途を使わないため、バッファの作成は許可する。
    const { stub, device } = createDevice();
    const buffer = device.createBuffer( 32, GpuBuffer.Usage.VERTEX_STORAGE );

    expect( buffer.target ).toBe( stub.gl.ARRAY_BUFFER );
} );


test( "WebGL2 cannot create a bind group with a storage binding", () => {
    const { device } = createDevice();

    expect( () => device.createBindGroup( computeLayout(), {} ) )
        .toThrow( /storage binding 'depth_buffer' is not available on WebGL2/ );
} );


test( "WebGL2 cannot create a compute pipeline or a compute pass", () => {
    const { device } = createDevice();

    expect( device.supports_compute ).toBe( false );
    expect( () => device.createComputePipeline( computeOption() ) )
        .toThrow( /compute pipeline is not available on WebGL2/ );
    expect( () => device.getComputePipeline( computeOption() ) )
        .toThrow( /compute pipeline is not available on WebGL2/ );
    expect( () => device.beginComputePass( "point_cloud.raster" ) )
        .toThrow( /compute pass is not available on WebGL2/ );
} );


test( "WebGL2 has no clearBuffer", () => {
    const { device } = createDevice();
    const buffer = device.createBuffer( 32, GpuBuffer.Usage.VERTEX );

    expect( () => device.clearBuffer( buffer ) )
        .toThrow( /clearBuffer is not available on WebGL2/ );
} );


test( "WebGL2 cannot draw indirect", () => {
    const { device } = createDevice();
    const buffer = device.createBuffer( 32, GpuBuffer.Usage.VERTEX );
    const encoder = device.beginRenderPass(
        new RenderPass( { color: [ { format: F.RGBA8 } ] } ), {} );

    expect( () => encoder.drawIndirect( buffer, 0 ) )
        .toThrow( /drawIndirect is not available on WebGL2/ );
    expect( () => encoder.drawIndexedIndirect( buffer, 0 ) )
        .toThrow( /drawIndexedIndirect is not available on WebGL2/ );
} );


// ---- ディスクリプタのキー ----

test( "the bind group layout key changes with the storage access", () => {
    // 入れないと「同じバインド番号・同じ種類」で読み書きだけ違うレイアウトが 1 つに潰れ、
    // 先に作られた方 (read-only) が返る
    expect( computeLayout( SA.READ_ONLY ).key ).not.toBe( computeLayout( SA.READ_WRITE ).key );
    expect( computeLayout( SA.READ_WRITE ).key ).toBe( computeLayout( SA.READ_WRITE ).key );
} );


test( "the storage access maps to the WebGPU buffer binding type", () => {
    const read_only = WebGPUBindGroupCache.toLayoutDescriptor( computeLayout( SA.READ_ONLY ) );
    expect( read_only.entries[0].buffer.type ).toBe( "read-only-storage" );

    const read_write = WebGPUBindGroupCache.toLayoutDescriptor( computeLayout( SA.READ_WRITE ) );
    expect( read_write.entries[0].buffer.type ).toBe( "storage" );

    // 省略したら read-only
    const layout = new BindGroupLayout( 0, [
        { name: "points", binding: 0, kind: K.STORAGE_BUFFER, visibility: V.COMPUTE } ] );
    expect( WebGPUBindGroupCache.toLayoutDescriptor( layout ).entries[0].buffer.type )
        .toBe( "read-only-storage" );
    expect( WebGPUBindGroupCache.toLayoutDescriptor( layout ).entries[0].visibility )
        .toBe( global.GPUShaderStage.COMPUTE );
} );


test( "the bind group layout generates the storage declarations", () => {
    // 要素の並びは宣言が持つ。compute シェーダにバインド番号を手書きさせないため
    const layout = new BindGroupLayout( 2, [
        { name: "u_points", binding: 0, kind: K.STORAGE_BUFFER, storage: SA.READ_ONLY,
          visibility: V.COMPUTE, wgsl_type: "array<f32>" },
        { name: "u_inv_depth", binding: 1, kind: K.STORAGE_BUFFER, storage: SA.READ_WRITE,
          visibility: V.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    ] );

    expect( layout.toWgslDeclarations().split( "\n" ) ).toEqual( [
        "@group(2) @binding(0) var<storage, read> u_points : array<f32>;",
        "@group(2) @binding(1) var<storage, read_write> u_inv_depth : array<atomic<u32>>;",
    ] );
} );


test( "a storage binding without an access is declared with read access", () => {
    const layout = new BindGroupLayout( 0, [
        { name: "b", binding: 0, kind: K.STORAGE_BUFFER, visibility: V.COMPUTE,
          wgsl_type: "array<u32>" } ] );
    expect( layout.toWgslDeclarations() ).toBe(
        "@group(0) @binding(0) var<storage, read> b : array<u32>;" );
} );


test( "a storage binding without wgsl_type cannot generate its declaration", () => {
    expect( () => computeLayout().toWgslDeclarations() ).toThrow( /wgsl_type/ );
} );


test( "storage bindings with different element types are different layouts", () => {
    // 同じバインド番号・同じ読み書きでも WGSL の型が違えば別のシェーダなので、
    // キーが同じだと先に作られたディスクリプタが返る
    const make = wgsl_type => new BindGroupLayout( 0, [
        { name: "b", binding: 0, kind: K.STORAGE_BUFFER, storage: SA.READ_WRITE,
          visibility: V.COMPUTE, wgsl_type } ] );
    expect( make( "array<u32>" ).key ).not.toBe( make( "array<atomic<u32>>" ).key );
} );


test( "the compute pipeline key changes with the shader, the layouts and the entry point", () => {
    const base = computeOption();
    const key = ComputePipeline.key( base );

    expect( ComputePipeline.key( computeOption() ) ).toBe( key );

    expect( ComputePipeline.key( computeOption( {
        shader: { compute_wgsl: COMPUTE_WGSL + "// resolve\n" } } ) ) ).not.toBe( key );

    expect( ComputePipeline.key( computeOption( {
        bind_group_layouts: [ computeLayout( SA.READ_ONLY ) ] } ) ) ).not.toBe( key );

    expect( ComputePipeline.key( computeOption( { entry_point: "resolve" } ) ) ).not.toBe( key );

    // 既定の入口は "main" なので、書いてもキーは変わらない
    expect( ComputePipeline.key( computeOption( { entry_point: "main" } ) ) ).toBe( key );

    // ラベルだけが異なるディスクリプタはパイプラインを共有する。
    expect( ComputePipeline.key( computeOption( { label: "point_cloud.raster" } ) ) ).toBe( key );
} );


test( "ComputePipeline.validate checks the group order and the shader", () => {
    expect( () => ComputePipeline.validate( computeOption( {
        bind_group_layouts: [ new BindGroupLayout( 1, [] ) ] } ) ) )
        .toThrow( /group order/ );

    expect( () => ComputePipeline.validate( { shader: { compute_wgsl: "" },
                                              bind_group_layouts: [] } ) )
        .toThrow( /no WGSL source/ );
} );


test( "describe a compute pipeline and check its WGSL head declares every layout entry", () => {
    const params = new UniformBufferFormat( [ new UniformFormat( "u_count", UniformBufferFormat.UniformType.UINT ) ] );
    const layouts = [
        new BindGroupLayout( 0, [
            { name: "u_params", binding: 0, kind: K.UNIFORM_BUFFER, visibility: V.COMPUTE, format: params } ] ),
        new BindGroupLayout( 1, [
            { name: "u_points", binding: 0, kind: K.STORAGE_BUFFER, storage: SA.READ_ONLY,
              visibility: V.COMPUTE, wgsl_type: "array<f32>" },
            { name: "u_inv_depth", binding: 1, kind: K.STORAGE_BUFFER, storage: SA.READ_WRITE,
              visibility: V.COMPUTE, wgsl_type: "array<atomic<u32>>" } ] ),
    ];
    const option = ComputePipeline.describe( {
        label: "raster", bind_group_layouts: layouts, entry_point: "resolve",
        prelude: "const PRELUDE: u32 = 1u;\n",
        defines: { WIDE: "" },
        compute: "#ifdef WIDE\nconst WIDE_ON: u32 = 1u;\n#endif\n@compute @workgroup_size(64) fn resolve() {}\n",
    } );
    const wgsl = option.shader.compute_wgsl;

    for ( const declaration of [ "var<uniform> u_params", "var<storage, read> u_points",
                                 "var<storage, read_write> u_inv_depth" ] ) {
        expect( wgsl ).toContain( declaration );
    }
    // プリアンブル → prelude → 前処理した本文の順
    expect( wgsl.indexOf( "u_inv_depth" ) ).toBeLessThan( wgsl.indexOf( "PRELUDE" ) );
    expect( wgsl.indexOf( "PRELUDE" ) ).toBeLessThan( wgsl.indexOf( "WIDE_ON" ) );
    expect( wgsl ).not.toContain( "#ifdef" );
    expect( option.bind_group_layouts ).toBe( layouts );
    expect( option.entry_point ).toBe( "resolve" );
    expect( () => ComputePipeline.validate( option ) ).not.toThrow();
} );


test( "describe resolves #include from the given includes", () => {
    const option = ComputePipeline.describe( {
        label: "inc", bind_group_layouts: [],
        includes: { "local.wgsl": "const LOCAL: u32 = 2u;" },
        compute: '#include "local.wgsl"\n@compute @workgroup_size(1) fn main() {}\n',
    } );
    expect( option.shader.compute_wgsl ).toContain( "const LOCAL: u32 = 2u;" );
} );


// ---- getComputePipeline のキャッシュ ----

test( "getComputePipeline returns the same object for the same option", () => {
    const device = new FakeDevice();
    const option = computeOption();

    const first = device.getComputePipeline( option );
    expect( device.getComputePipeline( option ) ).toBe( first );
    // ディスクリプタそのものでルックアップする高速パスが効いて、生成は 1 回
    expect( device.created ).toBe( 1 );
    expect( device.num_compute_pipelines ).toBe( 1 );

    // 別のディスクリプタでも中身が同じならキーでルックアップする
    expect( device.getComputePipeline( computeOption() ) ).toBe( first );
    expect( device.created ).toBe( 1 );
    expect( device.num_compute_pipelines ).toBe( 1 );
} );


test( "getComputePipeline returns a different object for a different key", () => {
    const device = new FakeDevice();
    const first = device.getComputePipeline( computeOption() );

    const other = device.getComputePipeline( computeOption( { entry_point: "resolve" } ) );
    expect( other ).not.toBe( first );
    expect( other.entry_point ).toBe( "resolve" );
    expect( device.num_compute_pipelines ).toBe( 2 );
} );


test( "compute pipelines are counted apart from render pipelines", () => {
    // 破棄も別に回るので、混ざると片方が残る
    const device = new FakeDevice();
    device.getComputePipeline( computeOption() );

    expect( device.num_pipelines ).toBe( 0 );
    expect( device.num_compute_pipelines ).toBe( 1 );
} );


// ---- dispatchWorkgroupsIndirect ----

test( "dispatchWorkgroupsIndirect passes the buffer and the offset to GPUComputePassEncoder", () => {
    const calls = [];
    const pass = { dispatchWorkgroupsIndirect: ( ...args ) => calls.push( args ) };
    const encoder = new WebGPUComputePassEncoder( pass );
    const buffer = { handle: "indirect_buffer" };

    encoder.dispatchWorkgroupsIndirect( buffer, 16 );

    expect( calls ).toEqual( [ [ "indirect_buffer", 16 ] ] );
} );


test( "dispatchWorkgroupsIndirect uses offset 0 when it is omitted", () => {
    const calls = [];
    const pass = { dispatchWorkgroupsIndirect: ( ...args ) => calls.push( args ) };
    const encoder = new WebGPUComputePassEncoder( pass );

    encoder.dispatchWorkgroupsIndirect( { handle: "b" } );

    expect( calls ).toEqual( [ [ "b", 0 ] ] );
} );


test( "WebGPU: dispatchWorkgroups passes 1 for y and z when they are left out", () => {
    const calls = [];
    const encoder = new WebGPUComputePassEncoder( { dispatchWorkgroups: ( ...args ) => calls.push( args ) } );

    encoder.dispatchWorkgroups( 8 );
    encoder.dispatchWorkgroups( 8, 2 );

    expect( calls ).toEqual( [ [ 8, 1, 1 ], [ 8, 2, 1 ] ] );
} );


test( "WebGPU: a compute pass setBindGroup passes the dynamic offsets, an empty list when they are left out, and throws at an index other than the group of its layout", () => {
    const calls = [];
    const encoder = new WebGPUComputePassEncoder( { setBindGroup: ( ...args ) => calls.push( args ) } );
    const group = { layout: computeLayout(), handle: "group" };

    encoder.setBindGroup( 0, group );
    encoder.setBindGroup( 0, group, [ 256 ] );
    expect( () => encoder.setBindGroup( 1, group ) ).toThrow( "the group is declared at 0 but was set at 1" );

    expect( calls ).toEqual( [ [ 0, "group", [] ], [ 0, "group", [ 256 ] ] ] );
} );


// WebGPU の compute パイプラインの誤り。WGSL の誤りはシェーダモジュールの getCompilationInfo、
// 生成の検証のエラーはエラースコープから取り出す (WebGPU 仕様の createComputePipeline)

test( "WebGPU: compilationErrors of a compute pipeline lists the compile errors with their line and column, then the first line of a validation error", async () => {
    const device = createWebGPUDeviceStub();
    device.device.failNextPipeline( "Invalid ComputePipeline.\n - While calling createComputePipeline" );
    const pipeline = device.createComputePipeline( computeOption() );
    pipeline.handle.compute.module.messages.push(
        { type: "error",   lineNum: 2, linePos: 7, message: "unresolved type 'u33'" },
        { type: "warning", lineNum: 3, linePos: 1, message: "unused variable" } );

    await expect( pipeline.compilationErrors() ).resolves.toEqual( [
        "compute 2:7 unresolved type 'u33'", "pipeline: Invalid ComputePipeline." ] );
    await expect( device.createComputePipeline( computeOption() ).compilationErrors() ).resolves.toEqual( [] );
} );
