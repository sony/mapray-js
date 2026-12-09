/**
 * WebGL2 用のバインドグループ
 *
 * {@link bind} が、保持しているリソースをテクスチャユニットと uniform ブロックのバインドポイントに設定する。
 * フォーマットを持つ uniform バッファのエントリは、ページの範囲を `bindBufferRange` でバインドする (バインドポイントは {@link WebGL2UniformBlockBindings.generatedPointOf})。
 * {@link BindGroupLayout.Entry.whole_buffer} のエントリはバッファ全体を `bindBufferBase` でバインドする。
 *
 * @internal
 */

import BindGroup from "../BindGroup";
import BindGroupLayout from "../BindGroupLayout";
import type DynamicBuffers from "../DynamicBuffers";
import type SamplerState from "../SamplerState";
import UniformBuffer from "../UniformBuffer";
import type UniformBufferFormat from "../UniformBufferFormat";
import WebGL2SamplerCache from "./WebGL2SamplerCache";
import WebGL2Texture from "./WebGL2Texture";
import WebGL2TextureBinder from "./WebGL2TextureBinder";
import WebGL2UniformBlockBindings from "./WebGL2UniformBlockBindings";
import type WebGL2Buffer from "./WebGL2Buffer";
import type { WebGL2UniformPage } from "./WebGL2DynamicBuffers";


/** テクスチャ 1 枚のバインド設定 */
interface TextureStep {

    kind: BindGroupLayout.Kind.TEXTURE;

    /** グループ内のユニット番号。{@link WebGL2BindGroup.bind} が開始番号を加える */
    unit: number;

    target: GLenum;

    texture: WebGLTexture;

    /** 対になるサンプラがレイアウトに含まれるか */
    paired: boolean;

    /** `null` はテクスチャ側のパラメータを使う */
    sampler: WebGLSampler | null;

}


/** uniform ブロック 1 つのバインド設定 */
interface UniformStep {

    kind: BindGroupLayout.Kind.UNIFORM_BUFFER;

    /** エラーメッセージに含める宣言名 */
    name: string;

    format: UniformBufferFormat;

    allocation: DynamicBuffers.Allocation;

    has_dynamic_offset: boolean;

    /** {@link WebGL2UniformBlockBindings.generatedPointOf} のバインドポイント */
    point: number;

}


/** バッファ全体を GLSL の uniform ブロックにバインドする設定 */
interface BlockStep {

    kind: "block";

    point: number;

    buffer: WebGLBuffer;

}


type Step = TextureStep | UniformStep | BlockStep;


class WebGL2BindGroup extends BindGroup {

    /**
     * @param gl            - WebGL2 コンテキスト
     * @param sampler_cache - サンプラの共有キャッシュ
     * @param layout        - バインドグループのレイアウト
     * @param resources     - 名前からリソースを取得する辞書
     */
    constructor( gl:            WebGL2RenderingContext,
                 sampler_cache: WebGL2SamplerCache,
                 layout:        BindGroupLayout,
                 resources:     BindGroup.Resources )
    {
        super( layout );

        this._sampler_cache  = sampler_cache;
        this._texture_binder = WebGL2TextureBinder.of( gl );
        this._block_bindings = WebGL2UniformBlockBindings.of( gl );

        // 描画のたびに検索しなくて済むよう、ユニット番号とリソースの対応を組み立てておく。
        this._plan = [];
        let block_ordinal = 0;

        for ( const entry of layout.entries ) {
            switch ( entry.kind ) {

            case BindGroupLayout.Kind.TEXTURE: {
                const texture = WebGL2BindGroup._require( resources, entry.name ) as WebGL2Texture;
                // レンダーバッファはサンプリングできないため、グループの作成時に弾く。
                if ( !texture.usage.sampled ) {
                    throw new Error( `mapray: '${entry.name}' cannot be sampled` );
                }

                let sampler: WebGLSampler | null = null;
                const opposite = layout.pairedSampler( entry );
                const paired = opposite !== undefined;
                if ( paired ) {
                    // サンプラを指定しない場合は、テクスチャのパラメータを使う。
                    const state = resources[opposite.name] as SamplerState | undefined;
                    sampler = state ? sampler_cache.get( state ) : null;
                }

                // 次元が合わないと bindTexture が GL エラーになり、ユニットに残った前のテクスチャで描いてしまう
                const target = WebGL2BindGroup.targetOf( gl, entry );
                if ( texture.target !== target ) {
                    throw new Error( `mapray: '${entry.name}' and its texture do not agree on 2D, 2D array or 3D` );
                }

                this._plan.push( {
                    kind:    BindGroupLayout.Kind.TEXTURE,
                    unit:    layout.textureUnitOf( entry.name ),
                    target,
                    texture: texture.handle,
                    paired, sampler,
                } );
                break;
            }

            case BindGroupLayout.Kind.UNIFORM_BUFFER: {
                const owned = resources[entry.name];
                if ( owned instanceof UniformBuffer ) {
                    owned.requireBindableTo( entry );
                    this._plan.push( {
                        kind:   "block",
                        point:  WebGL2UniformBlockBindings.generatedPointOf( layout.group, block_ordinal++ ),
                        buffer: ( owned.buffer as WebGL2Buffer ).handle,
                    } );
                    break;
                }
                if ( entry.whole_buffer === true ) {
                    if ( entry.has_dynamic_offset === true ) {
                        throw new Error( `mapray: '${entry.name}' binds a whole buffer, which has no dynamic offset` );
                    }
                    const buffer = WebGL2BindGroup._require( resources, entry.name ) as WebGL2Buffer;
                    this._plan.push( {
                        kind:   "block",
                        point:  WebGL2UniformBlockBindings.pointOf( entry.name ),
                        buffer: buffer.handle,
                    } );
                    break;
                }
                const format = entry.format;
                if ( format === undefined ) {
                    throw new Error( `mapray: '${entry.name}' has no uniform block format` );
                }
                const allocation = WebGL2BindGroup._require( resources, entry.name ) as DynamicBuffers.Allocation;

                this._plan.push( {
                    kind:   BindGroupLayout.Kind.UNIFORM_BUFFER,
                    name:   entry.name,
                    format, allocation,
                    has_dynamic_offset: entry.has_dynamic_offset === true,
                    point:  WebGL2UniformBlockBindings.generatedPointOf( layout.group, block_ordinal++ ),
                } );
                break;
            }

            case BindGroupLayout.Kind.STORAGE_BUFFER:
                throw new Error(
                    `mapray: the storage binding '${entry.name}' is not available on WebGL2.`
                    + " Branch on Device.features." );

            // サンプラは対になるテクスチャと一緒にバインディング済み
            case BindGroupLayout.Kind.SAMPLER:
                break;

            }
        }
    }


    /**
     * リソースをバインドする
     *
     * テクスチャユニットの番号はプログラムに紐づくので、`useProgram` の後に
     * 呼ぶこと。
     *
     * @param program              - 対象のプログラム
     * @param dynamic_byte_offsets - 動的オフセットを宣言した順のバイト位置
     * @param unit_base            - パイプラインが決めるテクスチャユニットの開始番号
     */
    bind( program:              WebGLProgram,
          dynamic_byte_offsets: readonly number[] = [],
          unit_base:            number = 0,
          offset_start:         number = 0,
          offset_count:         number = dynamic_byte_offsets.length - offset_start ): void
    {
        let dynamic_index = 0;

        for ( const step of this._plan ) {
            if ( step.kind === BindGroupLayout.Kind.TEXTURE ) {
                const unit = unit_base + step.unit;
                if ( step.paired ) {
                    this._texture_binder.bindUnitWithSampler( unit, step.target, step.texture );
                    this._sampler_cache.bindToUnit( unit, step.sampler );
                }
                else {
                    this._texture_binder.bindUnit( unit, step.target, step.texture );
                }
            }
            else if ( step.kind === "block" ) {
                this._block_bindings.bind( step.point, step.buffer );
            }
            else {
                let byte_offset = step.allocation.byte_offset;
                if ( step.has_dynamic_offset ) {
                    // 足りない分を 0 で埋めると、他の描画の領域を読んでサイレントに絵が変わる
                    const given = dynamic_index < offset_count
                        ? dynamic_byte_offsets[offset_start + dynamic_index++]
                        : undefined;
                    if ( given === undefined ) {
                        throw new Error(
                            `mapray: '${step.name}' declares a dynamic offset but only`
                            + ` ${offset_count} was given` );
                    }
                    byte_offset = given;
                }

                const page = step.allocation.page as WebGL2UniformPage;
                this._block_bindings.bindRange( step.point, page.buffer, byte_offset, step.format.byte_size );
            }
        }
        // 余ったオフセットは呼び出し側の数え違い (WebGPU は検証エラー)
        if ( dynamic_index !== offset_count ) {
            throw new Error( `mapray: ${offset_count} dynamic offsets were given for ${dynamic_index} block(s)` );
        }
    }


    /** リソースの破棄は所有者が行う。 */
    override destroy(): void
    {
    }


    private static _require( resources: BindGroup.Resources, name: string ): BindGroup.Resource
    {
        const resource = resources[name];
        // null を許すと、テクスチャがエラーなしでアンバインドされる。
        if ( resource === undefined || resource === null ) {
            throw new Error( `mapray: no resource was given for '${name}'` );
        }
        return resource;
    }


    /**
     * テクスチャのエントリをバインドする GL のターゲット
     *
     * @param gl    - WebGL2 コンテキスト
     * @param entry - テクスチャのエントリ
     *
     * @throws Error
     * マルチサンプルのテクスチャのとき (WebGL2 には無い)
     *
     * @internal
     */
    static targetOf( gl: WebGL2RenderingContext, entry: BindGroupLayout.Entry ): GLenum
    {
        switch ( entry.texture ?? BindGroupLayout.TextureKind.FLOAT_2D ) {
        case BindGroupLayout.TextureKind.FLOAT_2D:
        case BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D:
        case BindGroupLayout.TextureKind.DEPTH_2D:
        case BindGroupLayout.TextureKind.UINT_2D:
            return gl.TEXTURE_2D;
        case BindGroupLayout.TextureKind.FLOAT_2D_ARRAY:
        case BindGroupLayout.TextureKind.DEPTH_2D_ARRAY:
            return gl.TEXTURE_2D_ARRAY;
        case BindGroupLayout.TextureKind.FLOAT_3D:
        case BindGroupLayout.TextureKind.UINT_3D:
            return gl.TEXTURE_3D;
        case BindGroupLayout.TextureKind.FLOAT_2D_MULTISAMPLED:
        case BindGroupLayout.TextureKind.DEPTH_2D_MULTISAMPLED:
            throw new Error( `mapray: '${entry.name}' is a multisample texture, which WebGL2 does not have.`
                           + " Branch on Device.backend." );
        default:
            throw new Error( `mapray: unmapped texture kind: ${entry.texture}` );
        }
    }


    private readonly _sampler_cache: WebGL2SamplerCache;

    private readonly _block_bindings: WebGL2UniformBlockBindings;
    private readonly _texture_binder: WebGL2TextureBinder;
    private readonly _plan:          Step[];

}


export default WebGL2BindGroup;
