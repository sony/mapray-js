/**
 * キャンバスの代わりに描いたテクスチャを、キャンバスへ出力する (WebGPU)
 *
 * アンチエイリアスが FXAA のときと、キャンバスへ 1 回だけ描くブラウザ ({@link WebGPUDevice.presentsCanvasOnce}) で、
 * フレームの最後に 1 回だけ使う。FXAA なら掛けながら写し、アンチエイリアスなしならそのまま写す。
 * FXAA の計算は、ポストプロセスの FXAA (`FxaaPipeline`) と同じシェーダと定数を使う。
 *
 * @internal
 */

import fxaa_wgsl from "../../shader/wgsl/fxaa.frag.wgsl";
import { wgslShaderConstants } from "../../ShaderConstants";


// 画面全体を 1 枚の三角形で覆う。テクスチャ座標の原点は左上、NDC の原点は中央で y が上向き
const VERTEX_CODE = `
struct VertexOutput {
    @builtin(position) position : vec4<f32>,
    @location(0) v_texcoord : vec2<f32>,
};

@vertex
fn vs( @builtin(vertex_index) vi : u32 ) -> VertexOutput
{
    var out : VertexOutput;
    let uv = vec2<f32>( f32( ( vi << 1u ) & 2u ), f32( vi & 2u ) );
    out.v_texcoord = uv;
    out.position = vec4<f32>( uv * vec2<f32>( 2.0, -2.0 ) + vec2<f32>( -1.0, 1.0 ), 0.0, 1.0 );
    return out;
}

@group(0) @binding(0) var u_source_texture_sampler : sampler;
@group(0) @binding(1) var u_source_texture : texture_2d<f32>;
`;

// fxaa.frag.wgsl が読む名前で宣言する
const FXAA_CODE = VERTEX_CODE + `
struct Post { u_texel_size : vec2<f32> };
@group(0) @binding(2) var<uniform> u_post : Post;
` + fxaa_wgsl;

const COPY_CODE = VERTEX_CODE + `
@fragment
fn main( @location(0) v_texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    return textureSampleLevel( u_source_texture, u_source_texture_sampler, v_texcoord, 0.0 );
}
`;


class WebGPUCanvasPresenter {

    /**
     * @param device    - GPU デバイス
     * @param format    - キャンバスのフォーマット
     * @param antialias - FXAA を掛けるか
     */
    constructor( device: GPUDevice, format: GPUTextureFormat, antialias: boolean )
    {
        this._device    = device;
        this._antialias = antialias;

        const label  = antialias ? "mapray canvas fxaa" : "mapray canvas copy";
        const module = device.createShaderModule( {
            label,
            code: antialias ? FXAA_CODE + wgslShaderConstants() : COPY_CODE,
        } );
        this._pipeline = device.createRenderPipeline( {
            label,
            layout: "auto",
            vertex:   { module, entryPoint: "vs" },
            fragment: { module, entryPoint: "main", targets: [ { format } ] },
            primitive: { topology: "triangle-list" },
        } );
        // FXAA はピクセルの間を線形に読む
        this._sampler = device.createSampler( { minFilter: "linear", magFilter: "linear" } );
        this._texel_size = antialias
            ? device.createBuffer( { label, size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST } )
            : null;
    }


    /** FXAA を掛けるか */
    get antialias(): boolean { return this._antialias; }


    /**
     * `source` を `target` の全面へ出力するパスを積む
     *
     * @param encoder - 積む先
     * @param source  - 写す元。`TEXTURE_BINDING` を持つ 1 サンプルのテクスチャ
     * @param target  - 写す先 (キャンバスのテクスチャのビュー)
     * @param timestamp_writes - GPU 時間の計測の予約
     */
    present( encoder: GPUCommandEncoder, source: GPUTexture, target: GPUTextureView, timestamp_writes?: GPURenderPassTimestampWrites ): void
    {
        if ( this._bind_group === null || this._bound_source !== source ) {
            this._bound_source = source;
            const entries: GPUBindGroupEntry[] = [
                { binding: 0, resource: this._sampler },
                { binding: 1, resource: source.createView() },
            ];
            if ( this._texel_size !== null ) {
                this._device.queue.writeBuffer( this._texel_size, 0,
                    new Float32Array( [ 1 / source.width, 1 / source.height, 0, 0 ] ) );
                entries.push( { binding: 2, resource: { buffer: this._texel_size } } );
            }
            this._bind_group = this._device.createBindGroup( {
                layout: this._pipeline.getBindGroupLayout( 0 ),
                entries,
            } );
        }

        const pass = encoder.beginRenderPass( {
            // 全面を上書きする。読み込まないので、タイルベースの GPU で前の内容の読み込みが要らない
            colorAttachments: [ { view: target, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } } ],
            timestampWrites: timestamp_writes,
        } );
        pass.setPipeline( this._pipeline );
        pass.setBindGroup( 0, this._bind_group );
        pass.draw( 3 );
        pass.end();
    }


    /** 持っているバッファを破棄する */
    destroy(): void
    {
        this._texel_size?.destroy();
        this._bound_source = null;
        this._bind_group   = null;
    }


    private readonly _device:    GPUDevice;
    private readonly _antialias: boolean;
    private readonly _pipeline:  GPURenderPipeline;
    private readonly _sampler:   GPUSampler;

    /** FXAA が読む 1 ピクセルの大きさ。写すだけのときは持たない */
    private readonly _texel_size: GPUBuffer | null;

    /** {@link _bind_group} を作ったときの写す元。寸法が変わると別のテクスチャになる */
    private _bound_source: GPUTexture | null = null;
    private _bind_group:   GPUBindGroup | null = null;

}


export default WebGPUCanvasPresenter;
