import { Enum, type EnumType } from "../util/type";
import type ComputePassEncoder from "./ComputePassEncoder";
import ComputePipeline from "./ComputePipeline";
import type RenderPassEncoder from "./RenderPassEncoder";
import type RenderPass from "./RenderPass";
import BindGroupLayout from "./BindGroupLayout";
import type BindGroup from "./BindGroup";
import DynamicBuffers from "./DynamicBuffers";
import type GpuTimings from "./GpuTimings";
import GpuBuffer from "./GpuBuffer";
import GpuTexture from "./GpuTexture";
import RenderPipeline from "./RenderPipeline";
import OptionKeyedCache from "./OptionKeyedCache";
import TextureFormat from "./TextureFormat";
import type TextureCompression from "./TextureCompression";
import RenderState from "./RenderState";
import SamplerState from "./SamplerState";


/** {@link Device.checkPipeline} の結果。確認中は `null` */
interface PipelineCheck {

    errors: readonly string[] | null;

}


/**
 * バインドグループのキャッシュを構成するノード。レイアウトのエントリ順にリソースをキーとしてたどる。
 */
interface BindGroupNode {

    group: BindGroup | null;

    next: WeakMap<object, BindGroupNode>;

}


function newBindGroupNode(): BindGroupNode
{
    return { group: null, next: new WeakMap<object, BindGroupNode>() };
}


/** リソースが省略された場合のキャッシュキー */
const ABSENT = {};


/** {@link Device.selectTextureCompression} が試す順番 */
const TEXTURE_COMPRESSION_ORDER: readonly TextureCompression[] = [ "bc", "etc2" ];


/** {@link Device.selectTextureCompression} が試す圧縮の種類 */
function textureCompressionCandidates( option: Device.TextureCompressionOption ): readonly TextureCompression[]
{
    return option.forced != null ? [ option.forced ] : TEXTURE_COMPRESSION_ORDER;
}


/** uniform ページの既定サイズ。256 バイト境界で 1024 描画分 */
const DEFAULT_UNIFORM_PAGE_BYTES = 256 * 1024;


/** {@link Device.notifyError} が種類ごとに記録するエラーメッセージの上限 */
const MAX_ERROR_KINDS = 64;


/**
 * GPU デバイス
 *
 * WebGL2 と WebGPU に共通のインターフェース。キャンバスに描画するためのリソースを生成する。
 */
abstract class Device {

    /** 描画先のキャンバス */
    readonly canvas: HTMLCanvasElement;


    protected constructor( canvas: HTMLCanvasElement )
    {
        this.canvas = canvas;
    }


    /** バックエンドの種類 */
    abstract get backend(): Device.Backend;


    /** このデバイスで利用できる機能 */
    abstract get features(): ReadonlySet<Device.Feature>;


    /** デバイスの上限 */
    abstract get limits(): Device.Limits;


    /**
     * 既定のフレームバッファ (キャンバス) を描画先とするパスのディスクリプタ
     *
     * WebGL2 では、実際に生成されたコンテキストの属性とサンプル数を反映する。
     */
    abstract get canvas_render_pass(): RenderPass;


    /**
     * フラット補間で値を採用する三角形の頂点
     *
     * WebGL2 は最後の頂点、WebGPU (`@interpolate(flat)`) は最初の頂点。
     */
    abstract get provoking_vertex(): Device.ProvokingVertex;


    /**
     * このバックエンドで頂点属性を読み取るフォーマット
     *
     * WebGL2 は {@link RenderPipeline.Attribute.gl_format} と {@link RenderPipeline.Attribute.gl_float} を見る。
     * WebGPU は {@link RenderPipeline.Attribute.format} のまま読む。
     *
     * @param attribute - 頂点属性。`format` の指定が必要
     *
     * @return `GPUVertexFormat` の文字列
     */
    abstract vertexFormatOf( attribute: RenderPipeline.Attribute ): string;


    /**
     * パイプラインが使うテクスチャとサンプラの数が、このデバイスの上限を超えるか
     *
     * WebGL2 は、テクスチャとサンプラを 1 つのユニットとして数える。ステージごとの上限に加え、
     * 作業用ユニット 1 つを除いた全ステージの合計も確認する。
     * WebGPU は、テクスチャとサンプラそれぞれについてステージごとの上限を確認する。
     *
     * @param usage - ステージごとのテクスチャ数とサンプラ数
     *
     * @return 最初に見つかった上限超過の詳細。すべての上限に収まる場合は `null`
     */
    abstract textureBudgetExcess( usage: Device.TextureUsage ): Device.TextureBudgetExcess | null;


    /**
     * コンピュートシェーダ、ストレージバッファ、間接描画に対応しているか
     */
    get supports_compute(): boolean { return this.features.has( Device.Feature.COMPUTE ); }


    /**
     * RGBA16F テクスチャをカラーアタッチメントに使えるか
     *
     * WebGL2 では `EXT_color_buffer_float` または `EXT_color_buffer_half_float` が必要。
     * WebGPU はコア機能として対応している。
     */
    get supports_hdr_render_target(): boolean
    {
        return this.features.has( Device.Feature.COLOR_BUFFER_FLOAT ) || this.features.has( Device.Feature.COLOR_BUFFER_HALF_FLOAT );
    }


    /** {@link supports_hdr_render_target} が偽のときの、原因の句 */
    static readonly NO_HDR_RENDER_TARGET_CAUSE = "the GPU cannot render to floating-point color targets";


    /**
     * 要求された MSAA サンプル数を、このバックエンドで使える値に丸める
     *
     * @param requested - プリセットが要求するサンプル数
     */
    abstract quantizeSampleCount( requested: number ): number;


    /**
     * キャンバスに表示する絵に掛けるアンチエイリアスの方式。デバイスを作るときに決まる
     *
     * - `"msaa"`: キャンバスへ描くパスがマルチサンプルになる。キャンバスへ描かない経路 (HDR シーン) は、描画先をマルチサンプルにして掛ける
     * - `"fxaa"`: キャンバスへ描いた内容に、表示の前にデバイスが FXAA を掛ける。キャンバスへ描く前の経路で掛けると二重になる
     * - `"none"`: 掛けない
     */
    abstract get antialias(): Device.Antialias;



    /** 描画ごとの uniform をアップロードする一時バッファ群 */
    abstract get dynamic_buffers(): DynamicBuffers;


    /** GPU 時間の計測。測れるのは {@link Device.Feature.TIMESTAMP_QUERY} を持つときだけ */
    abstract get timings(): GpuTimings;


    /**
     * バッファを生成する
     *
     * @param byte_size - バイト数
     * @param usage     - 用途
     * @param dynamic   - 毎フレームのように書き換えるか。WebGL2 の `bufferData` の用途の目安だけに効く @defaultValue false
     */
    abstract createBuffer( byte_size: number, usage: GpuBuffer.Usage, dynamic?: boolean ): GpuBuffer;


    /**
     * テクスチャを生成する
     *
     * @param option - 生成オプション
     *
     * @throws Error
     * 圧縮フォーマットに {@link Device.requiredFeatures 必要な機能} をデバイスがサポートしていない場合
     */
    createTexture( option: GpuTexture.Option ): GpuTexture
    {
        const compression = TextureFormat.compressionOf( option.format );
        if ( compression !== null ) {
            const missing = Device.requiredFeatures( compression, TextureFormat.isSrgb( option.format ) )
                                  .filter( feature => !this.features.has( feature ) );
            if ( missing.length > 0 ) {
                throw new Error( `mapray: ${option.format} needs ${missing.join( ", " )}, which this device does not have` );
            }
        }
        return this._createTexture( option );
    }


    /**
     * {@link createTexture} の実装。必要な機能は検証済み
     *
     * @param option - 生成オプション
     */
    protected abstract _createTexture( option: GpuTexture.Option ): GpuTexture;


    /**
     * デバイスがサポートするテクスチャ圧縮を選ぶ
     *
     * BC、ETC2 の順に確認し、{@link Device.requiredFeatures 必要な機能} をすべてサポートする最初のフォーマットを返す。
     *
     * @param option - 選び方
     *
     * @return 使える圧縮が無ければ `null`
     */
    selectTextureCompression( option: Device.TextureCompressionOption ): TextureCompression | null
    {
        for ( const compression of textureCompressionCandidates( option ) ) {
            if ( Device.requiredFeatures( compression, option.srgb ).every( feature => this.features.has( feature ) ) ) {
                return compression;
            }
        }
        return null;
    }


    /**
     * {@link selectTextureCompression} でフォーマットが見つからなかった場合のエラーメッセージを生成する
     *
     * @param option - {@link selectTextureCompression} に渡したオプション
     */
    static describeNoTextureCompression( option: Device.TextureCompressionOption ): string
    {
        const names = textureCompressionCandidates( option ).map( compression => compression.toUpperCase() );
        const textures = ( option.srgb ? " sRGB" : "" ) + " compressed textures";
        switch ( names.length ) {
            case 1:  return `the GPU does not support ${names[0]}${textures}`;
            case 2:  return `the GPU supports neither ${names[0]} nor ${names[1]}${textures}`;
            default: return `the GPU supports none of ${names.join( ", " )}${textures}`;
        }
    }


    /**
     * 圧縮テクスチャの生成に必要な機能
     *
     * WebGL2 で sRGB の BC を使うには、BC の拡張に加えて `WEBGL_compressed_texture_s3tc_srgb` が必要。
     * ETC2 の拡張は sRGB を含む。
     *
     * @param compression - 圧縮の種類
     * @param srgb        - sRGB のフォーマットか
     */
    static requiredFeatures( compression: TextureCompression, srgb: boolean ): readonly Device.Feature[]
    {
        if ( compression === "etc2" ) return [ Device.Feature.TEXTURE_COMPRESSION_ETC2 ];
        return srgb ? [ Device.Feature.TEXTURE_COMPRESSION_BC, Device.Feature.TEXTURE_COMPRESSION_BC_SRGB ]
                    : [ Device.Feature.TEXTURE_COMPRESSION_BC ];
    }


    /**
     * {@link Device.Option} の省略されたフィールドに既定値を設定する
     *
     * WebGL2 では、既定値をコンテキストの生成に使うため、デバイスの生成前に呼ぶ。
     *
     * @param options - デバイスのオプション
     */
    static resolveOption( options: Device.Option ): Required<Device.Option>
    {
        return {
            antialias:          options.antialias ?? "msaa",
            fit_canvas:         options.fit_canvas ?? ( () => {} ),
            uniform_page_bytes: options.uniform_page_bytes ?? DEFAULT_UNIFORM_PAGE_BYTES,
        };
    }


    /**
     * バインドグループのフォールバックに使うテクスチャを取得する。種類の組み合わせごとに再利用する。
     *
     * @param kind         - フォールバックの種類
     * @param texture_kind - テクスチャの種類。WebGPU ではサンプル型と次元がバインディングに一致する必要がある
     */
    fallbackTexture( kind:         BindGroupLayout.Fallback,
                     texture_kind: BindGroupLayout.TextureKind = BindGroupLayout.TextureKind.FLOAT_2D ): GpuTexture
    {
        const key = `${kind}:${texture_kind}`;
        const known = this._fallback_textures.get( key );
        if ( known !== undefined ) return known;

        const white = ( kind === BindGroupLayout.Fallback.WHITE );
        const rgba  = white ? [ 255, 255, 255, 255 ] : [ 0, 0, 0, 255 ];

        let texture: GpuTexture;
        switch ( texture_kind ) {
        case BindGroupLayout.TextureKind.FLOAT_2D:
        case BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D:
            texture = this.createTexture( {
                format: TextureFormat.Format.RGBA8, width: 1, height: 1,
                sampler: SamplerState.NEAREST_CLAMP,
            } );
            texture.writeData( new Uint8Array( rgba ) );
            break;
        case BindGroupLayout.TextureKind.FLOAT_2D_ARRAY:
            texture = this.createTexture( {
                format: TextureFormat.Format.RGBA8, width: 1, height: 1, layers: 1,
                sampler: SamplerState.NEAREST_CLAMP,
            } );
            texture.writeData( new Uint8Array( rgba ) );
            break;
        case BindGroupLayout.TextureKind.FLOAT_3D:
            // 奥行き 1 では 2D テクスチャになる。
            texture = this.createTexture( {
                format: TextureFormat.Format.RGBA8, width: 1, height: 1, depth: 2,
                sampler: SamplerState.NEAREST_CLAMP,
            } );
            texture.writeData( new Uint8Array( [ ...rgba, ...rgba ] ) );
            break;
        case BindGroupLayout.TextureKind.UINT_2D:
            texture = this.createTexture( {
                format: TextureFormat.Format.R16UI, width: 1, height: 1,
                sampler: SamplerState.NEAREST_CLAMP,
            } );
            texture.writeData( new Uint16Array( [ white ? 0xffff : 0 ] ) );
            break;
        case BindGroupLayout.TextureKind.DEPTH_2D_ARRAY:
            // 影が無効な場合、シェーダはシャドウマップをサンプリングしない。
            texture = this.createTexture( {
                format: TextureFormat.Format.DEPTH32F, width: 1, height: 1, layers: 1,
                sampler: SamplerState.NEAREST_CLAMP.with( { compare: RenderState.CompareFunc.LESS_EQUAL } ),
            } );
            break;
        case BindGroupLayout.TextureKind.DEPTH_2D:
            // 不透明シーンのコピーがない場合、シェーダは深度テクスチャをサンプリングしない。
            texture = this.createTexture( {
                format: TextureFormat.Format.DEPTH32F, width: 1, height: 1,
                sampler: SamplerState.NEAREST_CLAMP,
            } );
            break;
        case BindGroupLayout.TextureKind.UINT_3D:
            texture = this.createTexture( {
                format: TextureFormat.Format.R16UI, width: 1, height: 1, depth: 2,
                sampler: SamplerState.NEAREST_CLAMP,
            } );
            texture.writeData( new Uint16Array( white ? [ 0xffff, 0xffff ] : [ 0, 0 ] ) );
            break;
        default:
            throw new Error( `mapray: no fallback texture for ${texture_kind}` );
        }

        this._fallback_textures.set( key, texture );
        return texture;
    }


    /**
     * バインドグループで省略されたリソースに既定値を設定する。
     *
     * テクスチャには {@link BindGroupLayout.Entry.fallback} に対応する値を使う。WebGPU でサンプラが
     * 省略されている場合は、対応するテクスチャの `sampler_state` を使う。
     * 必須のテクスチャや uniform バッファが不足していれば例外を送出する。
     *
     * @param layout        - バインドグループのレイアウト
     * @param resources     - マテリアルから渡されたリソース。既定値があればこの辞書に追加する
     * @param material_name - 必須リソースが不足した場合の例外メッセージに含めるマテリアル名
     */
    fillBindGroupResources( layout: BindGroupLayout, resources: BindGroup.Resources, material_name: string ): void
    {
        // 必須リソースが不足した場合だけ、例外メッセージ用の配列を確保する。
        let missing: string[] | null = null;

        for ( const entry of layout.entries ) {
            if ( BindGroupLayout.takesUniformBuffer( entry ) ) {
                if ( resources[entry.name] === undefined ) ( missing ??= [] ).push( entry.name );
                continue;
            }
            if ( entry.kind !== BindGroupLayout.Kind.TEXTURE ) continue;

            if ( resources[entry.name] === undefined ) {
                if ( entry.fallback === undefined ) {
                    ( missing ??= [] ).push( entry.name );
                    continue;
                }
                resources[entry.name] = this.fallbackTexture( entry.fallback, entry.texture );
            }

            const sampler = layout.pairedSampler( entry );
            if ( this.backend === Device.Backend.WEBGPU && sampler !== undefined ) {
                resources[sampler.name] ??= ( resources[entry.name] as GpuTexture ).sampler_state;
            }
        }

        if ( missing !== null ) {
            throw new Error( `mapray: ${material_name} did not bind ${missing.join( ", " )}` );
        }
    }


    /**
     * 描画パイプラインを取得する。同じ設定のパイプラインは再利用する。
     *
     * @param option - 生成オプション
     */
    getPipeline( option: RenderPipeline.Option ): RenderPipeline
    {
        return this._pipelines.resolve( option );
    }


    /** @internal */
    precompilePunctualPipelines( ground_enabled: boolean, ground_only = false ): void
    {
        for ( const pipeline of this._pipelines.values() ) {
            const variant = pipeline.punctual_variant;
            if ( !variant || ( variant.ground ? !ground_enabled : ground_only ) ) continue;

            const descriptor = variant.describe();
            if ( !descriptor ) {
                pipeline.punctual_variant = undefined;
                continue;
            }

            const option: RenderPipeline.Option = {
                ...descriptor,
                punctual_variant: undefined,
                vertex_buffers: pipeline.vertex_buffers.slice(),
                draw_mode: pipeline.draw_mode,
                index_format: pipeline.index_format,
            };
            if ( variant.check ) {
                this.checkPipeline( option );
            }
            else {
                this.getPipeline( option );
            }
            pipeline.punctual_variant = undefined;
        }
    }


    /** {@link getPipeline} が持っているパイプラインの数 */
    get num_pipelines(): number { return this._pipelines.size; }


    /**
     * パイプラインに含まれるシェーダのコンパイル結果を確認する。
     *
     * 成功時は空の配列、失敗時はエラーメッセージの配列、検証中は `null` を返す。
     * WebGL2 は同期的に結果を返す。WebGPU の検証結果は、完了後の呼び出しで取得できる。
     * 同じ設定の結果は、失敗も含めてキャッシュする。
     *
     * @param option - 生成オプション
     */
    checkPipeline( option: RenderPipeline.Option ): readonly string[] | null
    {
        return this._checks.resolve( option ).errors;
    }


    /** {@link checkPipeline} は最初の呼び出しで `null` を返し、後の呼び出しで結果を返すか */
    get async_pipeline_checks(): boolean { return false; }


    /** {@link checkPipeline} で検証中のディスクリプタ数 */
    get num_pending_pipeline_checks(): number { return this._num_pending_checks; }


    /**
     * パイプライン生成後に非同期で判明するコンパイルエラー。
     *
     * 生成時にエラーが判明するバックエンドでは `null` を返す。
     *
     * @param pipeline - {@link createPipeline} が作ったパイプライン
     */
    protected pendingCompilationErrors( pipeline: RenderPipeline ): Promise<string[]> | null
    {
        return null;
    }


    /**
     * {@link checkPipeline} で検証するパイプラインを取得する。
     *
     * エラーを {@link pendingCompilationErrors} で返すバックエンドは、パイプラインの生成時に
     * アプリへエラーを通知しないよう、このメソッドをオーバーライドする。
     *
     * @param option - 生成オプション
     */
    protected getCheckedPipeline( option: RenderPipeline.Option ): RenderPipeline
    {
        return this.getPipeline( option );
    }


    private _startCheck( option: RenderPipeline.Option ): PipelineCheck
    {
        let pipeline: RenderPipeline;
        try {
            pipeline = this.getCheckedPipeline( option );
        }
        catch ( error ) {
            return { errors: Object.freeze( [ error instanceof Error ? error.message : String( error ) ] ) };
        }

        const pending = this.pendingCompilationErrors( pipeline );
        if ( pending === null ) return { errors: Object.freeze( [] ) };

        const check: PipelineCheck = { errors: null };
        ++this._num_pending_checks;
        pending.then( errors => { check.errors = Object.freeze( errors ); },
                      error  => { check.errors = Object.freeze( [ error instanceof Error ? error.message : String( error ) ] ); } )
               .finally( () => { --this._num_pending_checks; } );
        return check;
    }


    /**
     * 描画パイプラインを新規に生成する。再利用する場合は {@link getPipeline} を使う。
     *
     * @param option - 生成オプション
     */
    abstract createPipeline( option: RenderPipeline.Option ): RenderPipeline;


    /**
     * コンピュートパイプラインを取得する。同じ設定のパイプラインは再利用する。
     *
     * @param option - 生成オプション
     */
    getComputePipeline( option: ComputePipeline.Option ): ComputePipeline
    {
        return this._compute_pipelines.resolve( option );
    }


    /** {@link getComputePipeline} が持っているパイプラインの数 */
    get num_compute_pipelines(): number { return this._compute_pipelines.size; }


    /**
     * コンピュートパイプラインを新規に生成する。再利用する場合は {@link getComputePipeline} を使う。
     *
     * @param option - 生成オプション
     *
     * @throws Error
     * WebGL2 バックエンドで呼んだ場合
     */
    abstract createComputePipeline( option: ComputePipeline.Option ): ComputePipeline;


    /**
     * バインドグループを取得する
     *
     * レイアウトと各リソースに同じオブジェクトが渡された場合は、バインドグループを再利用する。
     * リソースを弱参照のキーにするため、キャッシュがリソースの回収を妨げることはない。
     *
     * @param layout    - バインドグループのレイアウト
     * @param resources - 名前からリソースを取得する辞書
     *
     * @throws Error
     * 破棄済みのテクスチャを渡したとき
     */
    getBindGroup( layout:    BindGroupLayout,
                  resources: BindGroup.Resources ): BindGroup
    {
        let node: BindGroupNode | undefined = this._bind_groups.get( layout );
        if ( node === undefined ) {
            node = newBindGroupNode();
            this._bind_groups.set( layout, node );
        }

        for ( const entry of layout.entries ) {
            const resource: BindGroup.Resource | null | undefined = resources[entry.name];
            // テクスチャを破棄しても、ラッパーが参照されている間はキャッシュに残る。
            if ( resource instanceof GpuTexture && resource.destroyed ) {
                throw new Error( `mapray: the texture bound to '${entry.name}' was destroyed` );
            }
            // 不正な値はキャッシュを経由せず、生成時のリソース検証に渡す。
            if ( resource !== undefined && ( resource === null || typeof resource !== "object" ) ) {
                return this.createBindGroup( layout, resources );
            }
            const key = resource ?? ABSENT;

            let child: BindGroupNode | undefined = node.next.get( key );
            if ( child === undefined ) {
                child = newBindGroupNode();
                node.next.set( key, child );
            }
            node = child;
        }

        if ( node.group === null ) {
            node.group = this.createBindGroup( layout, resources );
        }
        return node.group;
    }


    /**
     * バインドグループを新規に生成する。再利用する場合は {@link getBindGroup} を使う。
     *
     * @param layout    - バインドグループのレイアウト
     * @param resources - 名前からリソースを取得する辞書
     */
    abstract createBindGroup( layout:    BindGroupLayout,
                              resources: BindGroup.Resources ): BindGroup;


    /**
     * レンダーパスを開始
     *
     * 返されたエンコーダに描画コマンドを記録し、{@link RenderPassEncoder.end} でパスを終了する。
     *
     * @param pass    - パスの内容
     * @param targets - 実際の描画先。省略すると既定のフレームバッファ
     */
    abstract beginRenderPass( pass:     RenderPass,
                              targets?: RenderPass.Targets ): RenderPassEncoder;


    /**
     * コンピュートパスを開始する。
     *
     * 返されたエンコーダにディスパッチを記録し、{@link ComputePassEncoder.end} でパスを終了する。
     * レンダーパスと同じコマンドエンコーダを使うため、後続のパスはコンピュートパスで
     * 書き込んだストレージバッファを読み取れる。
     *
     * @param label - デバッグ用の名前
     *
     * @throws Error
     * WebGL2 バックエンドで呼んだ場合
     */
    abstract beginComputePass( label?: string ): ComputePassEncoder;


    /**
     * バッファを 0 で埋める
     *
     * レンダーパスと同じコマンドエンコーダに記録する。
     *
     * @param buffer      - クリアするバッファ
     * @param byte_offset - 先頭からのバイト位置 (4 の倍数) @defaultValue 0
     * @param byte_size   - クリアするバイト数 (4 の倍数)。省略すると末尾まで
     *
     * @throws Error
     * WebGL2 バックエンドで呼んだ場合
     */
    abstract clearBuffer( buffer: GpuBuffer, byte_offset?: number, byte_size?: number ): void;


    /**
     * フレームの先頭で描画先をクリアする。各フレームで 1 回だけ呼ぶ。
     *
     * WebGPU はクリア専用のパスを実行する。再利用するパスに `CLEAR` を設定すると、
     * そのパスを開始するたびに描画結果が消える。
     *
     * ステンシルは、どちらのバックエンドでもクリアしない。
     *
     * @param pass    - パスの内容
     * @param targets - 実際の描画先。省略すると既定のフレームバッファ
     * @param color   - 色のクリア値。省略すると色を保持する
     * @param depth   - 深度のクリア値。省略すると深度を保持する
     */
    abstract clearTargets( pass:     RenderPass,
                           targets?: RenderPass.Targets,
                           color?:   [ number, number, number, number ],
                           depth?:   number ): void;


    /**
     * 描画先の矩形を、同じフォーマット・同じ位置で別の描画先へコピーする (パスの外で呼ぶ)
     *
     * 描画中のアタッチメントをサンプリングする場合は、別のテクスチャにコピーして参照する。
     * WebGPU ではコピー元に `usage.copy_src` が必要。矩形はテクセル座標で指定し、行 0 は
     * テクスチャ座標の `v = 0` に対応する (WebGL2 のウィンドウ座標の下端、WebGPU の上端)。
     *
     * 深度のコピーやマルチサンプルから単一サンプルへのリゾルブには {@link Device.Feature.MULTISAMPLE_COPY} が必要。
     *
     * @param source - コピー元。必要なアタッチメントはコピー対象の色や深度に対応する。
     *                 アタッチメントを指定しない場合は既定のフレームバッファを使う
     * @param target - コピー先。コピー元と同じアタッチメントが必要
     * @param x      - 左端の列
     * @param y      - 先頭の行 (v = 0 の側の端)
     * @param width  - 幅
     * @param height - 高さ
     * @param option - コピーするもの。省略すると色だけ
     *
     * @throws Error
     * 矩形がコピー元またはコピー先のアタッチメントの範囲外にある場合
     */
    copyTargets( source: RenderPass.Targets, target: RenderPass.Targets,
                 x: number, y: number, width: number, height: number,
                 option: Device.CopyOption = {} ): void
    {
        this._requireRect( "copyTargets", source, x, y, width, height );
        this._requireRect( "copyTargets", target, x, y, width, height );
        this._copyTargets( source, target, x, y, width, height, option.color ?? true, option.depth ?? false );
    }


    /**
     * {@link copyTargets} の実装。矩形は検証済み
     *
     * @param color - 色をコピーするか
     * @param depth - 深度をコピーするか
     */
    protected abstract _copyTargets( source: RenderPass.Targets, target: RenderPass.Targets,
                                     x: number, y: number, width: number, height: number,
                                     color: boolean, depth: boolean ): void;


    /**
     * パスの外でアタッチメントの内容を破棄する。
     *
     * アタッチメントの読み取りが済み、次のパスで全体を上書きする場合に呼ぶ。
     * WebGL2 では `invalidateFramebuffer` により、タイルベースの GPU が書き戻しや再読み込みを省ける。
     * WebGPU ではパスを閉じるときに {@link RenderPass.StoreOp.DISCARD} で指定するため、この呼び出しは何もしない。
     *
     * @param targets - 対象。アタッチメントを持たなければ既定のフレームバッファ
     * @param option  - 捨てるもの
     */
    abstract discardTargets( targets: RenderPass.Targets, option: Device.DiscardOption ): void;


    /**
     * 描画先を初めて使う前に、バックエンドに必要なリソースを準備する。
     *
     * WebGL2 ではフレームバッファを生成し、アタッチメントの組み合わせが無効なら例外を送出する。
     * 省略すると、最初のパスを開始するときにフレームバッファを生成する。WebGPU では何もしない。
     * キャンバスを描画先とする空の `{}` は渡せない。
     *
     * @param targets - 使い始める描画先
     */
    abstract prepareTargets( targets: RenderPass.Targets ): void;


    /**
     * 描画先に対応するバックエンドのリソースを解放する。
     *
     * WebGL2 では対応するフレームバッファを破棄する。WebGPU では何もしない。
     * アタッチメントは呼び出し側で破棄する。{@link prepareTargets} を省略した描画先にも呼べる。
     *
     * @param targets - 捨てる描画先
     */
    abstract releaseTargets( targets: RenderPass.Targets ): void;


    /**
     * キャンバスへ描画中のカラーと深度のテクスチャを取得する。
     *
     * テクスチャとして参照できないアタッチメントは `null`。WebGL2 の既定のフレームバッファでは
     * カラーと深度のどちらも `null` になる。
     *
     * キャンバスへのマルチサンプルの描画はパスごとにはリゾルブしない。`read_color` が真なら、カラーは、
     * 呼んだ後に最初に積むもの (パス・コピー) の前に、それまでの描画をリゾルブしたものになる。
     * 深度だけを読むときは偽を渡す (全画面のリゾルブを積まない)。
     *
     * @param read_color - 返したカラーを読むか
     */
    abstract canvasTextures( read_color?: boolean ): { color: GpuTexture | null, depth: GpuTexture | null };


    /**
     * キャンバスへのマルチサンプルの描画を、表示とキャンバスの読み出しに反映して送る
     *
     * キャンバスへのパスはマルチサンプルの色をリゾルブしないので、フレームの描画の後、キャンバスを読む
     * 処理 (`Viewer.addPostProcess` のコールバックなど) と表示の前に、1 回呼ぶ。リゾルブしていない描画が無いとき、
     * デバイスを失ったときは何もしない。WebGPU は、パスが開いているとき・`submitIsolated` の中では例外を投げる。
     * WebGL2 はブラウザが既定のフレームバッファをリゾルブするので、何もしない。
     */
    abstract resolveCanvas(): void;


    /**
     * 次に開くキャンバスへのマルチサンプルのパスを、そのパスの中でリゾルブさせる
     *
     * フレームでキャンバスへ描く最後のパスの前に呼ぶと、{@link resolveCanvas} が別のパスを開かずに済む。
     * 後でキャンバスへ描いても、{@link resolveCanvas} がリゾルブするので結果は変わらない。WebGL2 は何もしない。
     */
    abstract resolveCanvasInNextPass(): void;


    /**
     * フレームの描画を始める
     *
     * フレームで最初のパスを開く前に 1 回呼ぶ。WebGL2 で FXAA のときは、キャンバスの代わりの描画先を
     * キャンバスの大きさに合わせ、このフレームのキャンバスへの描画先にする。WebGPU はキャンバスのテクスチャを
     * パスを開くときに取るので、何もしない。
     *
     * @internal
     */
    abstract beginFrame(): void;


    /**
     * 描画先のピクセルを同期的に取得する。
     *
     * 読み出しの完了まで処理が止まるため、フレームの途中では呼ばない。
     * 矩形の原点は左上で、返すピクセルも上の行から順に並ぶ。
     * WebGPU ではキャンバスにコピーして `getImageData` で読み出すため、浮動小数点形式は指定できず、
     * 読めるのは RGBA8 だけで、アルファは常に 255 になる。
     *
     * @param pass    - パスの内容
     * @param targets - 読む描画先
     * @param width   - 読む幅
     * @param height  - 読む高さ
     * @param option  - 読む位置・アタッチメント・要素の型
     *
     * @return RGBA のピクセルデータ。配列の長さは `width * height * 4`。8 ビットの場合は `Uint8Array`、浮動小数点の場合は `Float32Array`
     *
     * @throws Error
     * カラーアタッチメントの番号または矩形が範囲外の場合
     */
    readTargetSync( pass: RenderPass, targets: RenderPass.Targets, width: number, height: number,
                    option?: Device.ReadOption & { float?: false } ): Uint8Array;
    readTargetSync( pass: RenderPass, targets: RenderPass.Targets, width: number, height: number,
                    option: Device.ReadOption & { float: true } ): Float32Array;
    readTargetSync( pass:    RenderPass,
                    targets: RenderPass.Targets,
                    width:   number,
                    height:  number,
                    option:  Device.ReadOption = {} ): Uint8Array | Float32Array
    {
        const color_index = option.color_index ?? 0;
        // 既定のフレームバッファにはカラーアタッチメントが 1 つある。
        const num_colors = targets.color?.length ?? ( targets.depth_stencil === undefined ? 1 : 0 );
        if ( !Number.isInteger( color_index ) || color_index < 0 || color_index >= num_colors ) {
            throw new Error( `mapray: readTargetSync has no color attachment ${color_index}` );
        }
        const x = option.x ?? 0;
        const y = option.y ?? 0;
        this._requireRect( "readTargetSync", targets, x, y, width, height );
        return this._readTargetSync( pass, targets, x, y, width, height, color_index, option.float ?? false );
    }


    /**
     * {@link readTargetSync} の実装。番号と矩形は検証済み
     *
     * @param x           - 左端の列
     * @param y           - 上端の行
     * @param color_index - 色のアタッチメントの番号
     * @param float       - float で読むか
     */
    protected abstract _readTargetSync( pass:        RenderPass,
                                        targets:     RenderPass.Targets,
                                        x:           number,
                                        y:           number,
                                        width:       number,
                                        height:      number,
                                        color_index: number,
                                        float:       boolean ): Uint8Array | Float32Array;


    /**
     * 描画先の寸法
     *
     * アタッチメントがなければ、キャンバスの寸法を返す。WebGPU では各アタッチメントの寸法が一致する必要がある。
     *
     * @param targets - 描画先
     */
    protected extentOf( targets: RenderPass.Targets ): { width: number, height: number }
    {
        const attachment = targets.color?.[0] ?? targets.depth_stencil;
        return attachment ?? { width: this.canvas.width, height: this.canvas.height };
    }


    /** 矩形が描画先の中に収まらなければ例外にする */
    private _requireRect( what: string, targets: RenderPass.Targets,
                          x: number, y: number, width: number, height: number ): void
    {
        const extent = this.extentOf( targets );
        if ( !( x >= 0 && y >= 0 && width >= 0 && height >= 0 &&
                x + width <= extent.width && y + height <= extent.height ) ) {
            throw new Error( `mapray: ${what} got ${width}x${height} at (${x}, ${y}), ` +
                             `outside the ${extent.width}x${extent.height} attachment` );
        }
    }


    /**
     * 記録したコマンドを GPU に送信する
     *
     * WebGL2 ではパスの `end()` までにコマンドを実行するため、この呼び出しは何もしない。
     */
    abstract submit(): void;


    /**
     * GPU が応答しているかを調べる
     *
     * デバイス喪失の通知が届く前に、描画の停止を検知するために使う。処理に時間がかかる場合があるため、毎フレームは呼ばない。
     *
     * @return 応答していなければ、その様子を表す文。応答していれば `null`
     */
    abstract detectUnresponsive(): string | null;


    /**
     * デバイスが失われているか
     *
     * 通知 ({@link Device.Listener.onLost}) が届く前でも確認できる。描画直前の確認に使える。
     */
    abstract get lost(): boolean;


    /**
     * デバイス喪失と非同期エラーのリスナーを設定する
     *
     * 最初にリスナーを設定したときにデバイス喪失の監視を開始する。
     *
     * @param listener - 通知を受け取るリスナー
     */
    setListener( listener: Device.Listener ): void
    {
        const first = this._listener === null;
        this._listener = listener;
        if ( first ) {
            this._watchLost();
        }
    }


    /**
     * デバイス喪失の監視を開始する。喪失を検知したら {@link notifyLost} を呼ぶ
     */
    protected abstract _watchLost(): void;


    /**
     * デバイス喪失をリスナーに通知する。破棄後は通知しない
     *
     * @param detail - デバイス喪失の詳細メッセージ
     */
    protected notifyLost( detail: string ): void
    {
        if ( this._disposed ) return;
        this._listener?.onLost( detail );
    }


    /**
     * 非同期エラーを通知する。リスナーがなければ `console.error` に出力する
     *
     * エラーの種類とメッセージの先頭行が同じ通知は 1 回にまとめる。
     * 種類ごとの上限に達すると、上限に達したことを一度通知し、以後は同じ種類の通知を止める。
     * `source` を付けた通知はまとめず、そのまま渡す (持ち主ごとにまとめるのは受け手)。
     * デバイスの破棄後は通知しない。
     *
     * @param message - エラーメッセージ
     * @param kind    - エラーの種類
     * @param source  - エラーを起こしたコマンドの持ち主。分からなければ省く
     */
    protected notifyError( message: string, kind: Device.ErrorKind, source?: object ): void
    {
        if ( this._disposed ) return;

        if ( source !== undefined ) {
            if ( this._listener ) this._listener.onError( message, kind, source );
            else console.error( "mapray: GPU error:", message );
            return;
        }

        // WebGPU のエラーメッセージは、2 行目以降のラベルや値がフレームごとに変わることがある。
        const key = message.split( "\n", 1 )[0];
        let keys = this._error_keys.get( kind );
        if ( keys === undefined ) {
            keys = new Set();
            this._error_keys.set( kind, keys );
        }
        if ( keys.has( key ) ) return;
        if ( keys.size >= MAX_ERROR_KINDS ) {
            if ( this._errors_truncated.has( kind ) ) return;
            this._errors_truncated.add( kind );
            message = "further GPU errors are not reported";
        }
        else {
            keys.add( key );
        }

        if ( this._listener ) {
            this._listener.onError( message, kind );
        }
        else {
            console.error( "mapray: GPU error:", message );
        }
    }


    /**
     * リソースを破棄する
     *
     * 破棄後はデバイス喪失と非同期エラーの通知を止める。
     */
    dispose(): void
    {
        this._disposed = true;
        this._disposePipelines();
        for ( const texture of this._fallback_textures.values() ) {
            texture.destroy();
        }
        this._fallback_textures.clear();
        this.timings.dispose();
        this._dispose();
    }


    /**
     * {@link dispose} のバックエンド別実装。共通リソースの破棄後に呼ばれる。
     */
    protected abstract _dispose(): void;


    /**
     * {@link getPipeline} と {@link getComputePipeline} がキャッシュしたパイプラインを破棄する
     */
    private _disposePipelines(): void
    {
        for ( const pipeline of this._pipelines.values() ) {
            pipeline.destroy();
        }
        this._pipelines.clear();
        this._checks.clear();

        for ( const pipeline of this._compute_pipelines.values() ) {
            pipeline.destroy();
        }
        this._compute_pipelines.clear();
    }


    private readonly _pipelines = new OptionKeyedCache<RenderPipeline.Option, RenderPipeline>( RenderPipeline.key, option => this.createPipeline( option ) );

    /** {@link getComputePipeline} が持っているパイプライン */
    private readonly _compute_pipelines = new OptionKeyedCache<ComputePipeline.Option, ComputePipeline>( ComputePipeline.key, option => this.createComputePipeline( option ) );

    /** {@link getBindGroup} の探索木の根 */
    private readonly _bind_groups = new WeakMap<BindGroupLayout, BindGroupNode>();

    /** {@link checkPipeline} の結果 */
    private readonly _checks = new OptionKeyedCache<RenderPipeline.Option, PipelineCheck>( RenderPipeline.key, option => this._startCheck( option ) );

    private _num_pending_checks = 0;


    /** {@link fallbackTexture} が使い回す既定テクスチャ */
    private readonly _fallback_textures = new Map<string, GpuTexture>();

    /** {@link setListener} で設定した受け手 */
    private _listener: Device.Listener | null = null;

    /** {@link dispose} を呼んだか */
    private _disposed = false;

    /** {@link notifyError} が知らせた文の 1 行目 (エラーの種類ごと) */
    private readonly _error_keys = new Map<Device.ErrorKind, Set<string>>();

    /** {@link notifyError} が、上限を超えたことを知らせたエラーの種類 */
    private readonly _errors_truncated = new Set<Device.ErrorKind>();

}


namespace Device {

/**
 * バックエンドの種類
 *
 * 1 つのキャンバスは 1 種類の描画コンテキストしか持てないので、`Viewer` は
 * どちらか一方を選ぶ。
 */
export const enum Backend {

    WEBGL2 = "webgl2",

    WEBGPU = "webgpu",

}


/**
 * シェーダの言語
 */
export const ShaderLanguage = Enum( {

    GLSL: "glsl",

    WGSL: "wgsl",

} );

export type ShaderLanguage = EnumType<typeof ShaderLanguage>;


/**
 * バックエンドが読むシェーダの言語 (WebGL2 は GLSL、WebGPU は WGSL)
 *
 * @param backend - バックエンド
 */
export function shaderLanguageOf( backend: Backend ): ShaderLanguage
{
    return backend === Backend.WEBGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
}


/**
 * バックエンドがサポートする機能
 */
export const enum Feature {

    COMPUTE = "compute",

    /** GPU 時間を測れる ({@link Device.timings})。WebGL2 は `EXT_disjoint_timer_query_webgl2`、WebGPU は `timestamp-query` */
    TIMESTAMP_QUERY = "timestamp-query",

    COLOR_BUFFER_FLOAT = "color-buffer-float",

    COLOR_BUFFER_HALF_FLOAT = "color-buffer-half-float",

    /** BC1・BC3。WebGL2 は `WEBGL_compressed_texture_s3tc`、WebGPU は `texture-compression-bc` */
    TEXTURE_COMPRESSION_BC = "texture-compression-bc",

    /** BC1・BC3 の sRGB。WebGL2 は `WEBGL_compressed_texture_s3tc_srgb`、WebGPU は `texture-compression-bc` */
    TEXTURE_COMPRESSION_BC_SRGB = "texture-compression-bc-srgb",

    /** ETC2 (sRGB を含む)。WebGL2 は `WEBGL_compressed_texture_etc`、WebGPU は `texture-compression-etc2` */
    TEXTURE_COMPRESSION_ETC2 = "texture-compression-etc2",

    /** {@link Device.copyTargets} が、深度のコピーと、マルチサンプルの元から 1 サンプルの先への解決をできる。WebGL2 だけ */
    MULTISAMPLE_COPY = "multisample-copy",

    /**
     * {@link Device.readTargetSync} で描画先のアルファ値や浮動小数点数をそのまま読み出せる。
     *
     * WebGL2 専用。WebGPU ではキャンバスを介して取得するため、どちらも取得できない。
     */
    DIRECT_READ = "direct-read",

}


/**
 * フラット補間で値を採用する三角形の頂点 ({@link Device.provoking_vertex})
 */
export const enum ProvokingVertex {

    FIRST = "first",

    LAST = "last",

}


/**
 * パイプラインが使うテクスチャ数とサンプラ数
 */
export interface TextureUsage {

    /** 頂点ステージのテクスチャの数 */
    vertex_textures: number;

    /** フラグメントステージのテクスチャの数 */
    fragment_textures: number;

    /** 頂点ステージのサンプラの数 */
    vertex_samplers: number;

    /** フラグメントステージのサンプラの数 */
    fragment_samplers: number;

}


/**
 * {@link Device.textureBudgetExcess} が返す上限超過の詳細
 */
export interface TextureBudgetExcess {

    /** 上限を超えたリソースの種類 */
    kind: "textures" | "samplers";

    /** 上限を超えたシェーダステージ。`combined` は全ステージの合計 */
    stage: "vertex" | "fragment" | "combined";

    /** パイプラインが使うリソースの数 */
    used: number;

    /** 利用できるリソース数の上限 */
    limit: number;

}


/**
 * {@link Device.copyTargets} のオプション
 */
export interface CopyOption {

    /** 色をコピーするか @defaultValue true */
    color?: boolean;

    /** 深度をコピーするか。ステンシルはコピーしない @defaultValue false */
    depth?: boolean;

}


/**
 * {@link Device.discardTargets} のオプション
 */
export interface DiscardOption {

    /** 色のアタッチメントを全部捨てるか @defaultValue false */
    color?: boolean;

    /** 深度を捨てるか。ステンシルを持つアタッチメントはステンシルも捨てる @defaultValue false */
    depth?: boolean;

}


/**
 * {@link Device.readTargetSync} のオプション
 */
export interface ReadOption {

    /** 読む矩形の左端の列 @defaultValue 0 */
    x?: number;

    /** 読む矩形の上端の行。上端が 0 @defaultValue 0 */
    y?: number;

    /** 読む色のアタッチメントの番号 @defaultValue 0 */
    color_index?: number;

    /** ピクセルを float で読むか。偽なら 8bit で読む @defaultValue false */
    float?: boolean;

}


/**
 * 非同期に起きたエラーの種類 ({@link Listener.onError})
 *
 * 値は WebGPU のエラーの 3 種類 (`GPUErrorFilter`) に対応する。
 */
export const ErrorKind = Enum( {

    /** 検証のエラー (`GPUValidationError`)。API の使い方の誤り */
    VALIDATION: "validation",

    /** GPU のメモリが足りず、リソースを確保できなかった (`GPUOutOfMemoryError`) */
    OUT_OF_MEMORY: "out_of_memory",

    /** 実装の内部のエラー (`GPUInternalError`) */
    INTERNAL: "internal",

} );

export type ErrorKind = EnumType<typeof ErrorKind>;


/**
 * {@link Device.setListener} で設定するリスナー
 */
export interface Listener {

    /**
     * デバイス喪失を検知したときに呼ばれる
     *
     * @param detail - デバイス喪失の詳細メッセージ
     */
    onLost( detail: string ): void;

    /**
     * 非同期エラーが起きたときに呼ばれる (WebGPU の `uncapturederror` と、持ち主ごとに送ったコマンドの検証エラー)
     *
     * @param message - エラーメッセージ
     * @param kind    - エラーの種類
     * @param source  - エラーを起こしたコマンドの持ち主。`uncapturederror` では省かれる
     */
    onError( message: string, kind: ErrorKind, source?: object ): void;

}


/**
 * デバイスを非同期で取得する関数
 *
 * 取得が非同期のバックエンド (WebGPU) で `createDevice` が返す。
 */
export type Request = () => Promise<Device>;


/** アンチエイリアスの方式 ({@link Device.antialias}) */
export type Antialias = "msaa" | "fxaa" | "none";


/**
 * デバイスの生成オプション (WebGL2 と WebGPU に共通)
 *
 * 省略されたフィールドには {@link Device.resolveOption} が既定値を設定する。
 */
export interface Option {

    /**
     * キャンバスに表示する絵に掛けるアンチエイリアスの方式 ({@link Device.antialias})
     *
     * - `"msaa"`: WebGL2 ではコンテキストの `antialias` 属性を真にする (実際に掛かるかはブラウザが決める)。
     *   WebGPU ではキャンバスへ描くパスを 4 サンプルにする。WebKit の WebGPU は `"fxaa"` として扱う
     * - `"fxaa"`: キャンバスの代わりの 1 サンプルの描画先へ描き、フレームの最後に FXAA を掛けてキャンバスへ写す
     * - `"none"`: 1 サンプルで描く
     *
     * @defaultValue `"msaa"`
     */
    antialias?: Antialias;

    /**
     * キャンバスの寸法を {@link Limits.max_canvas_dimension} に収める関数
     *
     * デバイスがキャンバスの描画コンテキストを作る前に、上限を渡して呼ぶ。
     * WebGPU はコンテキストを構成するときにキャンバスの寸法を検証するので、それより前に収める。
     *
     * @defaultValue 何もしない
     */
    fit_canvas?: ( max_canvas_dimension: number ) => void;

    /**
     * uniform ページのバイト数
     *
     * @defaultValue 262144
     */
    uniform_page_bytes?: number;

}


/**
 * {@link Device.selectTextureCompression} のオプション
 */
export interface TextureCompressionOption {

    /** sRGB のフォーマットを使うか */
    srgb: boolean;

    /**
     * 指定された種類だけを試す (テスト用)。対応していなければ {@link Device.selectTextureCompression} は `null` を返す
     *
     * @defaultValue 順に試す
     */
    forced?: TextureCompression | null;

}


/**
 * デバイスの上限
 */
export interface Limits {

    /** 2D テクスチャ (2D 配列の 1 レイヤーを含む) の 1 辺の上限 (テクセル)。WebGL2 の `MAX_TEXTURE_SIZE`、WebGPU の `maxTextureDimension2D` */
    readonly max_texture_dimension_2d: number;

    /**
     * キャンバスの 1 辺の上限 (ピクセル)
     *
     * WebGPU は `maxTextureDimension2D`。超えるとキャンバスのテクスチャを作れない。
     * WebGL2 は `Infinity`。描画バッファの寸法はブラウザが上限に収める。
     */
    readonly max_canvas_dimension: number;

    /** バッファ全体をストレージとしてバインドできる最大バイト数。ストレージが無ければ 0。 @internal */
    readonly max_storage_buffer_size: number;

    /**
     * 頂点とフラグメントの両ステージで使えるテクスチャ数の合計の上限。WebGL2 の `MAX_COMBINED_TEXTURE_IMAGE_UNITS`
     *
     * WebGPU はステージをまたぐ上限を持たないので `Infinity`。
     */
    readonly max_combined_textures: number;

    /**
     * 異方性フィルタの最大倍率 (1 以上)
     *
     * WebGL2 は `EXT_texture_filter_anisotropic` の `MAX_TEXTURE_MAX_ANISOTROPY_EXT`、拡張が無ければ 1。
     * WebGPU は `GPUSamplerDescriptor.maxAnisotropy` が受け付ける最大の 16。
     */
    readonly max_anisotropy: number;

}

} // namespace Device


export default Device;
