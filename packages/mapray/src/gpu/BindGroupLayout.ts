/**
 * バインドグループのレイアウト
 *
 * GLSL の `sampler2D` に対応する WGSL のテクスチャとサンプラには、それぞれバインディングが必要になる。
 * 同じレイアウトを使って、WGSL の宣言を生成し、WebGL2 のテクスチャユニットを割り当てる。
 *
 * @internal
 */

import type GpuBuffer from "./GpuBuffer";
import type UniformBufferFormat from "./UniformBufferFormat";


const uniform_format_ids = new WeakMap<UniformBufferFormat, number>();
let next_uniform_format_id = 0;


function uniformFormatId( format: UniformBufferFormat | undefined ): number | undefined
{
    if ( format === undefined ) return undefined;

    let id = uniform_format_ids.get( format );
    if ( id === undefined ) {
        id = next_uniform_format_id++;
        uniform_format_ids.set( format, id );
    }
    return id;
}


class BindGroupLayout {

    /** グループ番号 */
    readonly group: number;

    /** バインディングの一覧 (バインディング番号の昇順) */
    readonly entries: readonly BindGroupLayout.Entry[];


    /**
     * @param group   - グループ番号
     * @param entries - バインディングの一覧
     */
    constructor( group: number, entries: BindGroupLayout.Entry[] )
    {
        if ( !Number.isInteger( group ) || group < 0 || group > 3 ) {
            // WebGPU が保証する maxBindGroups の最小値は 4。
            throw new Error( `mapray: bind group index must be 0-3, got ${group}` );
        }

        const by_binding = new Map<number, BindGroupLayout.Entry>();
        const by_name    = new Map<string, BindGroupLayout.Entry>();
        const wgsl_names = new Set<string>();

        for ( const entry of entries ) {
            if ( by_binding.has( entry.binding ) ) {
                throw new Error( `mapray: duplicated binding ${entry.binding} in group ${group}` );
            }
            if ( by_name.has( entry.name ) ) {
                throw new Error( `mapray: duplicated binding name '${entry.name}' in group ${group}` );
            }
            const wgsl_name = BindGroupLayout.wgslNameOf( entry );
            if ( wgsl_names.has( wgsl_name ) ) {
                throw new Error( `mapray: duplicated WGSL variable name '${wgsl_name}' in group ${group}` );
            }
            by_binding.set( entry.binding, entry );
            by_name.set( entry.name, entry );
            wgsl_names.add( wgsl_name );
        }

        const samplers = new Map<BindGroupLayout.Entry, BindGroupLayout.Entry>();
        for ( const entry of entries ) {
            if ( entry.kind === BindGroupLayout.Kind.TEXTURE && entry.sampler_binding !== undefined ) {
                const paired = by_binding.get( entry.sampler_binding );
                if ( !paired || paired.kind !== BindGroupLayout.Kind.SAMPLER ) {
                    throw new Error(
                        `mapray: texture '${entry.name}' points at binding ${entry.sampler_binding}, ` +
                        `which is not a sampler` );
                }
                samplers.set( entry, paired );
            }
        }

        this.group     = group;
        this.entries   = [ ...entries ].sort( ( a, b ) => a.binding - b.binding );
        this._by_name  = by_name;
        this._samplers = samplers;

        this._units = new Map<string, number>();
        let unit = 0;
        for ( const entry of this.entries ) {
            if ( entry.kind === BindGroupLayout.Kind.TEXTURE ) {
                this._units.set( entry.name, unit++ );
            }
        }

        // uniform のバッファと割り当てはフォーマットの参照で照合するため、同じ構造の別インスタンスも区別する。
        this._key = JSON.stringify( [ group, this.entries.map( e => [
            e.binding, e.kind, e.name, BindGroupLayout.wgslNameOf( e ),
            e.texture, e.sampler, e.sampler_binding, e.storage, e.wgsl_type, e.visibility,
            e.has_dynamic_offset === true, e.whole_buffer === true, e.fallback,
            uniformFormatId( e.format ),
        ] ) ] );
    }


    /** レイアウトの内容を表すキャッシュキー */
    get key(): string { return this._key; }


    /**
     * 名前に対応するバインディングを取得する
     *
     * @param name - バインディングの名前
     */
    get( name: string ): BindGroupLayout.Entry | undefined
    {
        return this._by_name.get( name );
    }


    /**
     * テクスチャと対になるサンプラ
     *
     * @param entry - このレイアウトのエントリ
     * @return {@link Entry.sampler_binding} のサンプラ。テクスチャでないか、サンプラを持たないときは `undefined`
     */
    pairedSampler( entry: BindGroupLayout.Entry ): BindGroupLayout.Entry | undefined
    {
        return this._samplers.get( entry );
    }


    /**
     * テクスチャに割り当てられたユニット番号
     *
     * WebGL2 用。バインディング番号の昇順に、0 から割り当てる。
     *
     * @param name - テクスチャの名前
     */
    textureUnitOf( name: string ): number
    {
        const unit = this._units.get( name );
        if ( unit === undefined ) {
            throw new Error( `mapray: '${name}' is not a texture in this group` );
        }
        return unit;
    }


    /**
     * ユニット番号に割り当てられたテクスチャの名前
     *
     * マテリアルからユニット番号で渡されたテクスチャを、名前でバインドグループに登録するときに使う。
     *
     * @param unit - テクスチャユニット番号
     */
    textureNameOf( unit: number ): string
    {
        for ( const [ name, at ] of this._units ) {
            if ( at === unit ) return name;
        }
        throw new Error( `mapray: no texture is bound to unit ${unit} in this group` );
    }


    /** テクスチャの数 */
    get texture_count(): number { return this._units.size; }


    /**
     * WGSL の宣言を生成する
     *
     * uniform バッファは {@link UniformBufferFormat.toWgslStruct} で宣言する。
     */
    toWgslDeclarations(): string
    {
        const lines: string[] = [];

        for ( const entry of this.entries ) {
            if ( entry.kind === BindGroupLayout.Kind.UNIFORM_BUFFER ) continue;

            if ( entry.kind === BindGroupLayout.Kind.STORAGE_BUFFER ) {
                lines.push( `@group(${this.group}) @binding(${entry.binding}) `
                          + `var<storage, ${BindGroupLayout._storageAccess( entry )}> `
                          + `${BindGroupLayout.wgslNameOf( entry )} : ${BindGroupLayout._storageType( entry )};` );
                continue;
            }

            const type = ( entry.kind === BindGroupLayout.Kind.TEXTURE )
                ? BindGroupLayout._textureType( entry )
                : BindGroupLayout._samplerType( entry );

            lines.push( `@group(${this.group}) @binding(${entry.binding}) var ${BindGroupLayout.wgslNameOf( entry )} : ${type};` );
        }

        return lines.join( "\n" );
    }


    /**
     * エントリの WGSL の変数名
     *
     * @param entry - エントリ
     * @return {@link Entry.wgsl_name}。省略されていれば {@link Entry.name}
     */
    static wgslNameOf( entry: BindGroupLayout.Entry ): string
    {
        return entry.wgsl_name ?? entry.name;
    }


    /**
     * エントリが {@link UniformBuffer} を受け取るか
     *
     * 対象はフォーマット付きの uniform バッファ。動的オフセットと `whole_buffer` を使うエントリは対象外。
     *
     * @param entry - エントリ
     */
    static takesUniformBuffer( entry: BindGroupLayout.Entry ): boolean
    {
        return entry.kind === BindGroupLayout.Kind.UNIFORM_BUFFER
            && entry.format !== undefined
            && entry.has_dynamic_offset !== true
            && entry.whole_buffer !== true;
    }


    /** `var<storage, ...>` の読み書き */
    private static _storageAccess( entry: BindGroupLayout.Entry ): string
    {
        return ( entry.storage === BindGroupLayout.StorageAccess.READ_WRITE ) ? "read_write" : "read";
    }


    /** storage の要素の並び。レイアウトから導けないので宣言が持つ */
    private static _storageType( entry: BindGroupLayout.Entry ): string
    {
        if ( entry.wgsl_type === undefined ) {
            throw new Error(
                `mapray: storage binding '${entry.name}' has no wgsl_type, so its declaration ` +
                "cannot be generated" );
        }
        return entry.wgsl_type;
    }


    private static _textureType( entry: BindGroupLayout.Entry ): string
    {
        switch ( entry.texture ?? BindGroupLayout.TextureKind.FLOAT_2D ) {
        case BindGroupLayout.TextureKind.FLOAT_2D:       return "texture_2d<f32>";
        case BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D: return "texture_2d<f32>";
        case BindGroupLayout.TextureKind.FLOAT_2D_ARRAY: return "texture_2d_array<f32>";
        case BindGroupLayout.TextureKind.FLOAT_3D:       return "texture_3d<f32>";
        case BindGroupLayout.TextureKind.DEPTH_2D:       return "texture_depth_2d";
        case BindGroupLayout.TextureKind.DEPTH_2D_ARRAY: return "texture_depth_2d_array";
        case BindGroupLayout.TextureKind.UINT_2D:        return "texture_2d<u32>";
        case BindGroupLayout.TextureKind.UINT_3D:        return "texture_3d<u32>";
        case BindGroupLayout.TextureKind.FLOAT_2D_MULTISAMPLED: return "texture_multisampled_2d<f32>";
        case BindGroupLayout.TextureKind.DEPTH_2D_MULTISAMPLED: return "texture_depth_multisampled_2d";
        default:
            throw new Error( `mapray: unmapped texture kind: ${entry.texture}` );
        }
    }


    private static _samplerType( entry: BindGroupLayout.Entry ): string
    {
        switch ( entry.sampler ?? BindGroupLayout.SamplerKind.FILTERING ) {
        case BindGroupLayout.SamplerKind.FILTERING:     return "sampler";
        case BindGroupLayout.SamplerKind.NON_FILTERING: return "sampler";
        case BindGroupLayout.SamplerKind.COMPARISON:    return "sampler_comparison";
        default:
            throw new Error( `mapray: unmapped sampler kind: ${entry.sampler}` );
        }
    }


    private readonly _by_name:  Map<string, BindGroupLayout.Entry>;
    private readonly _samplers: Map<BindGroupLayout.Entry, BindGroupLayout.Entry>;
    private readonly _units:    Map<string, number>;
    private readonly _key:      string;

}


namespace BindGroupLayout {

/**
 * バインディングの種類
 */
export const enum Kind {

    UNIFORM_BUFFER = "@@_BG_UNIFORM_BUFFER",
    TEXTURE        = "@@_BG_TEXTURE",
    SAMPLER        = "@@_BG_SAMPLER",

    /**
     * storage バッファ
     *
     * WebGPU 専用。バッファ全体をバインドするため、動的オフセットは指定できない。
     * WebGL2 は `WebGL2BindGroup` の生成で例外になる。
     */
    STORAGE_BUFFER = "@@_BG_STORAGE_BUFFER",

}


/**
 * storage バッファの読み書き
 *
 * WGSL の `var<storage, read>` / `var<storage, read_write>` に対応する。
 */
export const enum StorageAccess {

    READ_ONLY  = "@@_BG_READ_ONLY",
    READ_WRITE = "@@_BG_READ_WRITE",

}


/**
 * テクスチャの種類
 */
export const enum TextureKind {

    FLOAT_2D       = "@@_BG_FLOAT_2D",
    /**
     * フィルタリングしない 2D テクスチャ
     *
     * 深度アタッチメントを比較やフィルタリングなしで読み出すときにも使える。
     * WGSL では `texture_2d<f32>` として、`textureLoad` の結果の `.r` を読む。
     */
    UNFILTERABLE_FLOAT_2D = "@@_BG_UNFILTERABLE_FLOAT_2D",
    FLOAT_2D_ARRAY = "@@_BG_FLOAT_2D_ARRAY",
    FLOAT_3D       = "@@_BG_FLOAT_3D",
    DEPTH_2D       = "@@_BG_DEPTH_2D",
    /** カスケードシャドウが使う */
    DEPTH_2D_ARRAY = "@@_BG_DEPTH_2D_ARRAY",
    /** 整数 (R16UI)。`textureLoad` でしか読めないので、対のサンプラは `NON_FILTERING` にする */
    UINT_2D        = "@@_BG_UINT_2D",
    /** 整数の 3D。ライトグリッドのセルが使う。{@link UINT_2D} と同じくサンプラは `NON_FILTERING` にする */
    UINT_3D        = "@@_BG_UINT_3D",
    /**
     * マルチサンプルの色。WebGPU 専用 (WebGL2 にマルチサンプルテクスチャは無い)。
     * `textureLoad` で読み出すため、サンプラは不要。
     */
    FLOAT_2D_MULTISAMPLED = "@@_BG_FLOAT_2D_MULTISAMPLED",
    /** マルチサンプルの深度。WebGPU 専用 */
    DEPTH_2D_MULTISAMPLED = "@@_BG_DEPTH_2D_MULTISAMPLED",

}


/**
 * サンプラの種類
 */
export const enum SamplerKind {

    FILTERING     = "@@_BG_FILTERING",
    /**
     * 補間しない
     *
     * WebGPU で深度テクスチャを比較なしでサンプリングするときに使う。
     */
    NON_FILTERING = "@@_BG_NON_FILTERING",
    /** 深度比較。カスケードシャドウが使う */
    COMPARISON    = "@@_BG_COMPARISON",

}


/**
 * バインディングを参照できるシェーダステージ
 */
export const enum Visibility {

    VERTEX   = "@@_BG_VERTEX",
    FRAGMENT = "@@_BG_FRAGMENT",
    BOTH     = "@@_BG_BOTH",

    /** compute パスから。WebGPU 専用 */
    COMPUTE  = "@@_BG_COMPUTE",

}


/**
 * バインドグループのフォールバックに使う既定テクスチャの種類
 *
 * リソースが指定されていない {@link Entry.fallback} 付きのエントリに、既定のテクスチャをバインドする。
 */
export const enum Fallback {

    /** 1×1 の白。LUT の透過率 (減光しない)・カラーマップ */
    WHITE = "@@_BG_FB_WHITE",
    /** 1×1 の黒。放射輝度 (加算して変わらない) */
    BLACK = "@@_BG_FB_BLACK",

}


/**
 * バインディング
 */
export interface Entry {

    /** 名前。GLSL の uniform 名・リソースのキー・テクスチャユニットのキーを兼ね、{@link wgsl_name} を省略すると WGSL の変数名も兼ねる */
    name: string;

    /** WGSL の変数名 @defaultValue {@link name} */
    wgsl_name?: string;

    /** バインディング番号 */
    binding: number;

    /** 種類 */
    kind: Kind;

    /** バインディングを参照できるシェーダステージ @defaultValue {@link Visibility.BOTH} */
    visibility?: Visibility;

    /** {@link Kind.TEXTURE} のとき、テクスチャの種類 */
    texture?: TextureKind;

    /** {@link Kind.SAMPLER} のとき、サンプラの種類 */
    sampler?: SamplerKind;

    /** {@link Kind.TEXTURE} のとき、対になるサンプラのバインディング番号 */
    sampler_binding?: number;

    /** {@link Kind.STORAGE_BUFFER} のとき、読み書き @defaultValue {@link StorageAccess.READ_ONLY} */
    storage?: StorageAccess;

    /**
     * {@link Kind.STORAGE_BUFFER} にバインドする変数の WGSL 型。例は `array<atomic<u32>>`。
     *
     * {@link BindGroupLayout.toWgslDeclarations} が `@group` と `@binding` を含む変数宣言を生成する。
     */
    wgsl_type?: string;

    /** {@link Kind.UNIFORM_BUFFER} のとき、動的オフセットを使うか */
    has_dynamic_offset?: boolean;

    /**
     * {@link Kind.UNIFORM_BUFFER} のとき、{@link GpuBuffer} 全体をバインドするか
     *
     * WebGL2 は GLSL の uniform ブロックとしてバインドする。ブロック名は {@link name}、バインドポイントは WebGL2 の対応表が決める。
     * 動的オフセットとは併用できない。
     */
    whole_buffer?: boolean;

    /** {@link Kind.TEXTURE} のとき、マテリアルがバインドしなかった場合にレイヤーが入れるもの。無ければ例外 */
    fallback?: Fallback;

    /**
     * {@link Kind.UNIFORM_BUFFER} のメンバーの配置。
     *
     * WebGL2 が `gl.uniform*` で個別に設定する uniform のオフセットを取得するときに使う。
     */
    format?: UniformBufferFormat;

}


/**
 * uniform ブロックの変数名から WGSL 構造体名を作る
 *
 * WGSL では同じモジュールの構造体と変数に同じ名前を使えないため、名前が重なる場合は `Block` を付ける。
 *
 * @param name - uniform ブロックの変数名
 */
export function structNameOf( name: string ): string
{
    const base = name.startsWith( "u_" ) ? name.slice( 2 ) : name;
    const struct_name = base.charAt( 0 ).toUpperCase() + base.slice( 1 );
    return ( struct_name === name ) ? struct_name + "Block" : struct_name;
}


/**
 * テクスチャとサンプラの対を作る
 *
 * GLSL の `uniform sampler2D name` 1 つに対応する。
 *
 * @param name    - テクスチャの名前
 * @param binding - テクスチャのバインディング番号。サンプラは次の番号
 * @param option  - 種類と、テクスチャの WGSL の変数名 (`wgsl_name`) とサンプラの名前 (`sampler_name`。既定は `name + "_sampler"`)
 */
export function texturePair( name:    string,
                             binding: number,
                             option:  { texture?: TextureKind, sampler?: SamplerKind,
                                        visibility?: Visibility, fallback?: Fallback,
                                        wgsl_name?: string, sampler_name?: string } = {} ): Entry[]
{
    return [
        {
            name, wgsl_name: option.wgsl_name, binding, kind: Kind.TEXTURE,
            texture: option.texture, visibility: option.visibility,
            sampler_binding: binding + 1, fallback: option.fallback,
        },
        {
            name: option.sampler_name ?? `${name}_sampler`, binding: binding + 1, kind: Kind.SAMPLER,
            sampler: option.sampler, visibility: option.visibility,
        },
    ];
}

} // namespace BindGroupLayout


export default BindGroupLayout;
