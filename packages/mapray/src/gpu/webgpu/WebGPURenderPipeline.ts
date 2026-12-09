/**
 * 描画パイプライン (WebGPU)
 *
 * `createRenderPipeline()` は同期なので描画中にパイプラインを生成できる。WGSL のエラーは {@link compilationErrors} で非同期に取得する。
 *
 * @internal
 */

import RenderPassEncoder from "../RenderPassEncoder";
import RenderPipeline from "../RenderPipeline";
import TextureFormat from "../TextureFormat";
import VertexLayout from "../VertexLayout";
import { wgslShaderConstants } from "../../ShaderConstants";
import WebGPUBindGroupCache from "./WebGPUBindGroupCache";
import WebGPURenderState from "./WebGPURenderState";
import { captureValidation } from "./validationScope";


class WebGPURenderPipeline extends RenderPipeline {

    /** WebGPU のパイプライン */
    readonly handle: GPURenderPipeline;


    /**
     * @param device     - GPU デバイス
     * @param bind_group_cache - バインドグループレイアウトのキャッシュ
     * @param option     - 生成オプション
     */
    constructor( device:     GPUDevice,
                 bind_group_cache: WebGPUBindGroupCache,
                 option:     RenderPipeline.Option )
    {
        super( option );

        // `arrayStride`/`offset` の整列は WebGPU だけの制約なので、ここでだけ検査する
        for ( const declared of option.vertex_buffers ) {
            const buffer = RenderPipeline.resolved( declared );
            for ( const attribute of buffer.attributes ) {
                VertexLayout.validateAttribute( {
                    format:      attribute.format,
                    byte_offset: attribute.byte_offset,
                    byte_stride: buffer.byte_stride,
                    name:        attribute.name,
                } );
            }
        }

        const { vertex_wgsl, fragment_wgsl } = option.shader;
        if ( vertex_wgsl === undefined || fragment_wgsl === undefined ) {
            throw new Error( "mapray: no WGSL source was given to the pipeline" );
        }

        this._modules = [
            device.createShaderModule( { code: vertex_wgsl + wgslShaderConstants(),   label: option.label } ),
            device.createShaderModule( { code: fragment_wgsl + wgslShaderConstants(), label: option.label } ),
        ];

        const state    = option.render_state;
        const point_sprite = RenderPipeline.isPointSprite( this.draw_mode );
        const topology = RenderPipeline.toTopology( this.draw_mode ) as GPUPrimitiveTopology;

        const primitive = WebGPURenderState.toPrimitiveState( state, topology );
        if ( RenderPipeline.isStrip( this.draw_mode ) ) {
            // ストリップのリスタート値はインデックス型で決まる。メッシュと同じ型を使う。
            primitive.stripIndexFormat =
                this.index_format === RenderPassEncoder.IndexFormat.UINT16 ? "uint16" : "uint32";
        }

        const depth_format = this.pass.depth_format;

        // パイプラインの検証エラーは `getCompilationInfo` に含まれないため、エラースコープで取得する。
        this.handle = captureValidation( device, () => device.createRenderPipeline( {
            label:  option.label,
            layout: device.createPipelineLayout( {
                bindGroupLayouts: option.bind_group_layouts.map( layout => bind_group_cache.getLayout( layout ) ),
            } ),
            vertex: {
                module:     this._modules[0],
                entryPoint: option.shader.vertex_entry ?? "main",
                buffers:    option.vertex_buffers.map(
                    b => toVertexBufferLayout( b, point_sprite ) ),
            },
            fragment: {
                module:     this._modules[1],
                entryPoint: option.shader.fragment_entry ?? "main",
                targets:    this.pass.color_formats.map( ( format, i ) => ( {
                    format:    TextureFormat.toWebGPU( format ),
                    blend:     WebGPURenderState.toBlendState( state ),
                    writeMask: i < this.color_outputs ? WebGPURenderState.toColorWriteMask( state ) : 0,
                } ) ),
            },
            primitive,
            depthStencil: WebGPURenderState.toDepthStencilState(
                state, depth_format === null ? null : TextureFormat.toWebGPU( depth_format ),
                // WebGPU は点・線で非ゼロのバイアスを許さない。WebGL2 の POLYGON_OFFSET_FILL も点 (点スプライトの四角形を含む)・線に効かない
                topology.startsWith( "triangle" ) && !point_sprite ),
            multisample: { count: this._sampleCount() },
        } ), validation => { this._validation = validation.then( m => m !== null ? [ m ] : [] ); } );
    }


    /**
     * WGSL のコンパイルエラー
     *
     * エラーがなければ空の配列を返す。
     */
    async compilationErrors(): Promise<string[]>
    {
        const infos = await Promise.all( this._modules.map( module => module.getCompilationInfo() ) );
        const compile = infos.flatMap( ( info, i ) => info.messages
            .filter( message => message.type === "error" )
            .map( message => `${ i === 0 ? "vertex" : "fragment" } ${message.lineNum}:${message.linePos} ${message.message}` ) );
        // パイプラインの検証エラーに対応するソース行はない。
        const validation = ( await this._validation ).map( m => `pipeline: ${m.split( "\n" )[0]}` );
        return [ ...compile, ...validation ];
    }


    /** 生成時の検証エラー。無ければ空 */
    private _validation: Promise<string[]> = Promise.resolve( [] );


    /** `GPURenderPipeline` に破棄は無いので何もしない */
    override destroy(): void
    {
    }

    /** WebGPU が保証するのは 1 と 4 だけ。WebGL2 専用の描画先はここへ来ない */
    private _sampleCount(): number
    {
        const count = this.pass.sample_count;
        if ( count !== 1 && count !== 4 ) {
            throw new Error( `mapray: WebGPU does not support ${count} samples` );
        }
        return count;
    }


    private readonly _modules: [ GPUShaderModule, GPUShaderModule ];

}


/**
 * 頂点バッファのレイアウトを変換する
 */
function toVertexBufferLayout( declared:     RenderPipeline.VertexBuffer,
                               point_sprite: boolean ): GPUVertexBufferLayout
{
    const buffer = RenderPipeline.resolved( declared );
    return {
        arrayStride: buffer.byte_stride,
        // 点スプライトの頂点属性は 1 点につき 1 インスタンスとして進める。
        stepMode:    ( buffer.instanced || point_sprite ) ? "instance" : "vertex",
        attributes:  buffer.attributes.map( attribute => ( {
            shaderLocation: attribute.location,
            offset:         attribute.byte_offset,
            format:         attribute.format as GPUVertexFormat,
        } ) ),
    };

}


export default WebGPURenderPipeline;
