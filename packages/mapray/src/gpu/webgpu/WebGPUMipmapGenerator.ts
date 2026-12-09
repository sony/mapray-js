/**
 * ミップマップ生成 (WebGPU)
 *
 * WebGPU に `generateMipmap` は無いので、レベルごとに 1 つ前のレベルを描いて作る。
 * タイル画像は `LINEAR_MIPMAP_LINEAR` が既定なので、これが無いと地表テクスチャが作れない。
 *
 * @internal
 */

const SHADER_CODE = `
struct VertexOutput {
    @builtin(position) position : vec4<f32>,
    @location(0) texcoord : vec2<f32>,
};

// 画面全体を 1 枚の三角形で覆う。頂点番号から座標を作るので頂点バッファは要らない。
// 対角線での二重描画が無い分、四角形 2 枚より安い。
@vertex
fn vs( @builtin(vertex_index) vi : u32 ) -> VertexOutput
{
    var out : VertexOutput;

    // vi = 0,1,2 → uv = (0,0), (2,0), (0,2)
    let uv = vec2<f32>( f32( ( vi << 1u ) & 2u ), f32( vi & 2u ) );

    out.texcoord = uv;
    // テクスチャ座標の原点は左上、NDC の原点は中央で y が上向き
    out.position = vec4<f32>( uv * vec2<f32>( 2.0, -2.0 ) + vec2<f32>( -1.0, 1.0 ), 0.0, 1.0 );
    return out;
}

@group(0) @binding(0) var u_sampler : sampler;
@group(0) @binding(1) var u_source  : texture_2d<f32>;

@fragment
fn fs( @location(0) texcoord : vec2<f32> ) -> @location(0) vec4<f32>
{
    return textureSample( u_source, u_sampler, texcoord );
}
`;


class WebGPUMipmapGenerator {

    /**
     * @param device  - GPU デバイス
     * @param pending - サブミットを待っているコマンドエンコーダ。パスを開いていて積めないときと、待っているものが無いときは `null`。
     *                  開いたパスの後で同じエンコーダへ積み直すときは `false` を返し、パスを閉じた後に `retry` を呼ぶ
     */
    constructor( device: GPUDevice,
                 pending: ( texture: GPUTexture, retry: () => void ) => GPUCommandEncoder | null | false = () => null )
    {
        this._device  = device;
        this._pending = pending;
        this._module  = device.createShaderModule( { label: "mapray mipmap", code: SHADER_CODE } );
        this._sampler = device.createSampler( { minFilter: "linear", magFilter: "linear" } );
        this._pipelines = new Map<string, GPURenderPipeline>();
    }


    /**
     * ミップレベルを生成する
     *
     * テクスチャは `mipLevelCount > 1` かつ usage に `RENDER_ATTACHMENT` と
     * `TEXTURE_BINDING` を持って作られていなければならない。
     *
     * @param texture         - 対象のテクスチャ
     * @param format          - テクスチャのフォーマット
     * @param mip_level_count - ミップレベル数
     * @param encoder         - 既に開いているコマンドエンコーダ。省略すると、サブミットを待っているエンコーダがあればそこへ積み、
     *                          無ければ内部で作ってサブミットする
     */
    generate( texture:         GPUTexture,
              format:          GPUTextureFormat,
              mip_level_count: number,
              encoder?:        GPUCommandEncoder ): void
    {
        if ( mip_level_count <= 1 ) return;
        // 生成は線形フィルタで縮める。整数は filtering サンプラで読めず、32 ビット浮動小数は float32-filterable が要る
        if ( format.endsWith( "uint" ) || format.endsWith( "sint" ) ||
             ( format.endsWith( "32float" ) && !this._device.features.has( "float32-filterable" ) ) ) {
            throw new Error( `mapray: WebGPU cannot generate mipmaps of ${format} with linear filtering` );
        }
        // 未送信の書き込みより後に実行し、更新後のテクスチャからミップレベルを生成する。
        if ( encoder === undefined ) {
            const pending = this._pending( texture, () => this.generate( texture, format, mip_level_count ) );
            if ( pending === false ) return;
            encoder = pending ?? undefined;
        }

        const pipeline = this._getPipeline( format );
        const owned    = ( encoder === undefined );
        const command  = encoder ?? this._device.createCommandEncoder( { label: "mapray mipmap" } );

        for ( let level = 1; level < mip_level_count; ++level ) {
            const source = texture.createView( { baseMipLevel: level - 1, mipLevelCount: 1 } );
            const target = texture.createView( { baseMipLevel: level,     mipLevelCount: 1 } );

            const bind_group = this._device.createBindGroup( {
                layout: pipeline.getBindGroupLayout( 0 ),
                entries: [
                    { binding: 0, resource: this._sampler },
                    { binding: 1, resource: source },
                ],
            } );

            const pass = command.beginRenderPass( {
                colorAttachments: [ {
                    view: target,
                    loadOp: "clear",
                    storeOp: "store",
                    clearValue: { r: 0, g: 0, b: 0, a: 0 },
                } ],
            } );
            pass.setPipeline( pipeline );
            pass.setBindGroup( 0, bind_group );
            pass.draw( 3 );
            pass.end();
        }

        if ( owned ) {
            this._device.queue.submit( [ command.finish() ] );
        }
    }


    private _getPipeline( format: GPUTextureFormat ): GPURenderPipeline
    {
        let pipeline = this._pipelines.get( format );
        if ( !pipeline ) {
            pipeline = this._device.createRenderPipeline( {
                label: `mapray mipmap ${format}`,
                layout: "auto",
                vertex:   { module: this._module, entryPoint: "vs" },
                fragment: { module: this._module, entryPoint: "fs", targets: [ { format } ] },
                primitive: { topology: "triangle-list" },
            } );
            this._pipelines.set( format, pipeline );
        }
        return pipeline;
    }


    private readonly _device:    GPUDevice;
    private readonly _pending:   ( texture: GPUTexture, retry: () => void ) => GPUCommandEncoder | null | false;
    private readonly _module:    GPUShaderModule;
    private readonly _sampler:   GPUSampler;
    private readonly _pipelines: Map<string, GPURenderPipeline>;

}


export default WebGPUMipmapGenerator;
