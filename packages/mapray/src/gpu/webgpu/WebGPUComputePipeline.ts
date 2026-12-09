/**
 * compute パイプライン (WebGPU)
 *
 * パイプラインを同期的に生成する。WGSL のエラーは {@link compilationErrors} で確認できる。
 *
 * @internal
 */

import ComputePipeline from "../ComputePipeline";
import { wgslShaderConstants } from "../../ShaderConstants";
import WebGPUBindGroupCache from "./WebGPUBindGroupCache";
import { captureValidation } from "./validationScope";


class WebGPUComputePipeline extends ComputePipeline {

    /** WebGPU のパイプライン */
    readonly handle: GPUComputePipeline;


    /**
     * @param device           - GPU デバイス
     * @param bind_group_cache - バインドグループレイアウトのキャッシュ
     * @param option           - 生成オプション
     */
    constructor( device:           GPUDevice,
                 bind_group_cache: WebGPUBindGroupCache,
                 option:           ComputePipeline.Option )
    {
        super( option );

        this._module = device.createShaderModule( {
            code: option.shader.compute_wgsl + wgslShaderConstants(), label: option.label } );

        // パイプラインの検証エラーは `getCompilationInfo` に含まれないため、エラースコープで取得する。
        this.handle = captureValidation( device, () => device.createComputePipeline( {
            label:  option.label,
            // `"auto"` は未使用のバインディングを除くため、ディスクリプタのレイアウトを明示する。
            layout: device.createPipelineLayout( {
                bindGroupLayouts: option.bind_group_layouts.map(
                    layout => bind_group_cache.getLayout( layout ) ),
            } ),
            compute: {
                module:     this._module,
                entryPoint: this.entry_point,
            },
        } ), validation => { this._validation = validation.then( m => m !== null ? [ m ] : [] ); } );
    }


    /**
     * WGSL のコンパイルエラー
     *
     * エラーがなければ空の配列を返す。
     */
    async compilationErrors(): Promise<string[]>
    {
        const info = await this._module.getCompilationInfo();
        const compile = info.messages
            .filter( message => message.type === "error" )
            .map( message => `compute ${message.lineNum}:${message.linePos} ${message.message}` );
        // パイプラインの検証エラーに対応するソース行はない。
        const validation = ( await this._validation ).map( m => `pipeline: ${m.split( "\n" )[0]}` );
        return [ ...compile, ...validation ];
    }


    /** `GPUComputePipeline` に破棄は無いので何もしない */
    override destroy(): void
    {
    }


    private readonly _module: GPUShaderModule;

    /** 生成時の検証エラー。無ければ空 */
    private _validation: Promise<string[]> = Promise.resolve( [] );

}


export default WebGPUComputePipeline;
