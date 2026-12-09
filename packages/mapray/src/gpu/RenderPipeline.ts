import BindGroupLayout from "./BindGroupLayout";
import RenderPass from "./RenderPass";
import type RenderPassEncoder from "./RenderPassEncoder";
import RenderState from "./RenderState";
import ShaderPreprocessor from "./ShaderPreprocessor";
import VertexLayout from "./VertexLayout";

import { WGSL_INCLUDES } from "../shader/wgsl/common";
import { insertShaderConstantsPreamble } from "../ShaderConstants";


/**
 * 描画パイプライン
 *
 * WebGPU と WebGL2 でパイプラインの設定を共有する。
 *
 * GLSL の頂点属性は、プログラムのリンク前に WGSL の `@location` と同じ番号に割り当てる。
 */
abstract class RenderPipeline {

    /** 頂点バッファのレイアウト */
    readonly vertex_buffers: readonly RenderPipeline.VertexBuffer[];

    /** バインドグループレイアウト。インデックスが `@group` の番号になる */
    readonly bind_group_layouts: readonly BindGroupLayout[];

    /** レンダーステート */
    readonly render_state: RenderState;

    /** 描画モード */
    readonly draw_mode: RenderPipeline.DrawMode;

    /** インデックス付きのストリップで使うインデックスのフォーマット */
    readonly index_format?: RenderPassEncoder.IndexFormat;

    /** 同じアタッチメントのフォーマットとサンプル数を持つパスで使用できる */
    readonly pass: RenderPass;


    protected constructor( option: RenderPipeline.Option )
    {
        RenderPipeline.validate( option );

        this.vertex_buffers     = option.vertex_buffers;
        this.bind_group_layouts = option.bind_group_layouts;
        this.render_state       = option.render_state;
        this.draw_mode          = option.draw_mode ?? RenderPipeline.DrawMode.TRIANGLES;
        this.index_format       = option.index_format;
        this.pass               = option.pass;
        this._color_outputs     = option.color_outputs;
        this.punctual_variant    = option.punctual_variant;
    }


    /** フラグメントシェーダが書き込むカラーアタッチメントの数 ({@link RenderPipeline.Option.color_outputs}) */
    get color_outputs(): number
    {
        const targets = this.pass.color.length;
        return Math.min( this._color_outputs ?? targets, targets );
    }


    /** @internal */
    punctual_variant?: RenderPipeline.PunctualVariant;


    /**
     * リソースを破棄
     */
    abstract destroy(): void;


    private readonly _color_outputs?: number;

}


namespace RenderPipeline {

/**
 * 描画モード
 *
 * 点スプライトには {@link POINTS}、1 ピクセルの点には {@link POINT_LIST} を使う。
 * WebGPU が対応する描画モードに限る。
 */
export const enum DrawMode {

    /**
     * シェーダが大きさを指定する点スプライト
     *
     * WebGL2 では `gl_PointSize` で大きさを指定する。WebGPU では各点を 4 頂点の三角形ストリップとして描く。
     * `instanced` の設定は不要。描画には {@link RenderPassEncoder.drawPoints} を使う。
     */
    POINTS = "@@_RP_POINTS",

    /**
     * 1 ピクセルの点
     *
     * WebGL2 の頂点シェーダでは `gl_PointSize` に 1 を設定する。
     */
    POINT_LIST = "@@_RP_POINT_LIST",

    LINES = "@@_RP_LINES",

    LINE_STRIP = "@@_RP_LINE_STRIP",

    TRIANGLES = "@@_RP_TRIANGLES",

    TRIANGLE_STRIP = "@@_RP_TRIANGLE_STRIP",

}


/**
 * 頂点属性
 */
export interface Attribute {

    /** GLSL の `in` 変数名 */
    name: string;

    /** WGSL の `@location` の番号。WebGL2 でも同じ番号に固定する */
    location: number;

    /**
     * `GPUVertexFormat` 文字列
     *
     * glTF など、モデルによって要素型が変わる場合は省略できる。`Mesh.resolveOption` が実際のフォーマットを設定する。
     */
    format?: string;

    /**
     * 頂点データの先頭から属性までのバイトオフセット
     *
     * モデルごとにレイアウトが変わる場合は省略できる。`Mesh.resolveOption` が値を補うか、指定値が実際の位置と一致するか検査する。
     */
    byte_offset?: number;

    /**
     * WebGL2 専用のフォーマット
     *
     * WebGPU が対応しないパック済みデータに指定する。WebGPU では {@link format} を使い、WGSL で値を展開する。
     */
    gl_format?: string;

    /**
     * WebGL2 で整数成分を正規化せずに浮動小数点数へ変換するか
     *
     * glTF の `JOINTS_0` など、GLSL 側で `vec4` として受け取る整数属性に指定する。
     */
    gl_float?: boolean;

}


/**
 * 頂点バッファ 1 本のレイアウト
 */
export interface VertexBuffer {

    /**
     * 頂点間のバイトストライド
     *
     * 省略すると `Mesh.resolveOption` が値を補う。
     */
    byte_stride?: number;

    /** この頂点バッファが持つ属性 */
    attributes: Attribute[];

    /**
     * バッファの先頭から、このスロットで使うデータまでのバイトオフセット
     *
     * glTF など、属性ごとにデータを連続して格納する場合に使う。
     * WebGPU では属性のオフセットが要素の先頭を基準とするため、データ全体の開始位置は `setVertexBuffer` に渡す。
     * 省略時は 0。
     */
    byte_base?: number;

    /** 頂点属性をインスタンス単位で読み進めるか @defaultValue false */
    instanced?: boolean;

}


/**
 * ストライドと各属性のフォーマットおよびオフセットが確定した頂点バッファレイアウト
 */
export interface ResolvedVertexBuffer {

    byte_stride: number;

    /** スロットのデータの開始位置 (バイト単位)。省略時は 0 */
    byte_base?: number;

    attributes: ( Attribute & { format: string, byte_offset: number } )[];

    instanced?: boolean;

}


/**
 * 頂点レイアウトの必須項目を検査し、すべて指定されていればレイアウトを返す
 *
 * @param buffer - 頂点バッファ 1 本
 *
 * @throws Error
 * ストライド、属性のフォーマット、または属性のオフセットが未指定の場合
 */
export function resolved( buffer: VertexBuffer ): ResolvedVertexBuffer
{
    if ( buffer.byte_stride === undefined
      || buffer.attributes.some( a => a.byte_offset === undefined || a.format === undefined ) ) {
        throw new Error( "mapray: the vertex layout is unresolved."
                       + " Pass the option through Mesh.resolveOption first." );
    }
    return buffer as ResolvedVertexBuffer;
}


/**
 * シェーダのソース
 */
export interface ShaderSource {

    /** WebGPU が使う頂点シェーダ */
    vertex_wgsl?: string;

    /** WebGPU が使うフラグメントシェーダ */
    fragment_wgsl?: string;

    /** WGSL の頂点シェーダのエントリポイント @defaultValue `"main"` */
    vertex_entry?: string;

    /** WGSL のフラグメントシェーダのエントリポイント @defaultValue `"main"` */
    fragment_entry?: string;

    /** WebGL2 が使う頂点シェーダ */
    vertex_glsl?: string;

    /** WebGL2 が使うフラグメントシェーダ */
    fragment_glsl?: string;

}


/**
 * パイプラインの生成オプション
 */
export interface Option {

    /** デバッグ用の名前 */
    label?: string;

    /** シェーダのソース */
    shader: ShaderSource;

    /** 頂点バッファのレイアウト */
    vertex_buffers: VertexBuffer[];

    /** バインドグループレイアウト。インデックスが `@group` の番号になる */
    bind_group_layouts: readonly BindGroupLayout[];

    /** レンダーステート */
    render_state: RenderState;

    /**
     * 描画モード @defaultValue {@link DrawMode.TRIANGLES}
     *
     * `Mesh` で描画するときは、プリミティブの種類はメッシュが決める。
     * 点を描くメッシュで {@link DrawMode.POINTS} を指定すると、点スプライトとして描画する。
     */
    draw_mode?: DrawMode;

    /**
     * インデックス付きのストリップに必要なインデックスのフォーマット
     *
     * `Mesh` で描画するときは、`Mesh.resolveOption` がメッシュのフォーマットを設定する。
     */
    index_format?: RenderPassEncoder.IndexFormat;

    /**
     * フラグメントシェーダが書き込むカラーアタッチメントの数
     *
     * ピッキングで複数のアタッチメントのうち先頭だけに書く場合などに指定する。
     * WebGPU では、シェーダに対応する出力がないアタッチメントの書き込みを無効にする。
     *
     * @defaultValue 描画先の全ターゲット
     */
    color_outputs?: number;

    /** 描画先 */
    pass: RenderPass;

    /** @internal */
    punctual_variant?: PunctualVariant;

}


/** 受光の有無だけが変わり、解決済みの頂点レイアウトとトポロジーを引き継げるバリアント。 @internal */
export interface PunctualVariant {
    ground?: boolean;
    check?: boolean;
    describe(): Option | null;
}


/**
 * GLSL のソースと、先頭に追加するコードの設定
 */
export interface GlslSource {

    vertex: string;

    fragment: string;

    /**
     * 頂点シェーダに追加する `#version` の値。
     * ソース内に `#version` がある場合は `null` を指定する。この場合、頂点ステージに追加するマクロは指定できない。
     *
     * @defaultValue `"300 es"`
     */
    vertex_version?: string | null;

    /**
     * フラグメントシェーダに追加する `#version` の値。
     * ソース内に `#version` がある場合は `null` を指定する。この場合、フラグメントステージに追加するマクロは指定できない。
     *
     * @defaultValue `"300 es"`
     */
    fragment_version?: string | null;

    /** フラグメントシェーダのプリアンブルと本文の間に、この順で挿入するソース */
    fragment_includes?: string[];

    /**
     * 頂点シェーダとフラグメントシェーダに `MAPRAY_*` 定数のプリアンブルを追加するか
     *
     * @defaultValue `true`
     */
    shader_constants?: boolean;

}


/**
 * {@link describe} がパイプラインのオプションを組み立てるための設定
 */
export interface Description {

    /** デバッグ用の名前 */
    label: string;

    /** GLSL のソース。WebGPU 専用のパイプラインでは省略できる */
    glsl?: GlslSource;

    /** WGSL のソース */
    wgsl: {

        vertex: string;

        fragment: string;

        /** エラーメッセージ用の名前 @defaultValue `` `${label}.vert.wgsl` `` */
        vertex_origin?: string;

        /** エラーメッセージ用の名前 @defaultValue `` `${label}.frag.wgsl` `` */
        fragment_origin?: string;

    };

    /** `#define` (GLSL) / プリプロセッサの初期マクロ (WGSL) */
    defines?: { [name: string]: string };

    /**
     * WGSL の前処理にだけ使う初期マクロ。
     * `defines` と同じ名前を指定すると、WGSL で使用する値が上書きされる。
     */
    wgsl_defines?: { [name: string]: string };

    /**
     * フラグメントシェーダにだけ追加するマクロ。同名の `defines` を上書きする。
     *
     * 頂点シェーダが独自に `#version` を指定している場合も、フラグメントシェーダにマクロを追加できる。
     */
    fragment_defines?: { [name: string]: string };

    /** WGSL の `#include` に使うソース。同名の既定ソースを置き換える */
    includes?: { [path: string]: string };

    /** 頂点バッファのレイアウト */
    vertex_buffers: VertexBuffer[];

    /** バインドグループレイアウト。インデックスが `@group` の番号になる */
    bind_group_layouts: readonly BindGroupLayout[];

    /** レンダーステート */
    render_state: RenderState;

    /** 描画先 */
    pass: RenderPass;

    /**
     * 描画モード ({@link Option.draw_mode}) @defaultValue {@link DrawMode.TRIANGLES}
     */
    draw_mode?: DrawMode;

    /** ストリップのインデックスの型 */
    index_format?: RenderPassEncoder.IndexFormat;

    /** フラグメントシェーダが書き込むカラーアタッチメントの数 ({@link Option.color_outputs}) */
    color_outputs?: number;

}


/**
 * バインドグループレイアウトから WGSL のプリアンブルを生成する
 *
 * レイアウトとシェーダで宣言が一致するよう、uniform バッファの構造体とリソースのバインディングを定義する。
 */
export function wgslHead( bind_group_layouts: readonly BindGroupLayout[] ): string
{
    const pieces: string[] = [];
    const occupied_names = new Set<string>();

    for ( const layout of bind_group_layouts ) {
        for ( const entry of layout.entries ) {
            occupied_names.add( BindGroupLayout.wgslNameOf( entry ) );
        }
    }

    for ( const layout of bind_group_layouts ) {
        for ( const entry of layout.entries ) {
            if ( entry.kind !== BindGroupLayout.Kind.UNIFORM_BUFFER ) continue;
            if ( entry.format === undefined ) {
                throw new Error(
                    `mapray: uniform buffer '${entry.name}' has no format, so its WGSL struct ` +
                    "cannot be generated" );
            }
            const var_name = BindGroupLayout.wgslNameOf( entry );
            let struct_name = BindGroupLayout.structNameOf( var_name );
            while ( occupied_names.has( struct_name ) ) struct_name += "_";
            occupied_names.add( struct_name );
            pieces.push( entry.format.toWgslStruct( {
                struct_name,
                group:   layout.group,
                binding: entry.binding,
                var_name,
            } ) );
        }

        const declarations = layout.toWgslDeclarations();
        if ( declarations !== "" ) pieces.push( declarations );
    }

    return ( pieces.length > 0 ) ? pieces.join( "\n\n" ) + "\n\n" : "";
}


/**
 * GLSL のシェーダソースを組み立てる。定数のプリアンブルはここでは追加しない
 *
 * WebGL2 のプログラムを直接作るマテリアルもこの関数を使い、定数の追加は `Shader` に任せる。
 *
 * @param d - ディスクリプタのうち GLSL とマクロの部分
 */
export function composeGlsl( d: Pick<Description, "defines" | "fragment_defines"> & { glsl: GlslSource } ): { vertex: string, fragment: string }
{
    const defines = d.defines ?? {};
    const fragment_defines = d.fragment_defines ? { ...defines, ...d.fragment_defines } : defines;
    return {
        vertex:   glslPreamble( defines, d.glsl.vertex_version ) + d.glsl.vertex,
        fragment: glslPreamble( fragment_defines, d.glsl.fragment_version )
                + ( d.glsl.fragment_includes ?? [] ).join( "" )
                + d.glsl.fragment,
    };
}


function glslPreamble( defines: { [name: string]: string }, version: string | null = "300 es" ): string
{
    let preamble = ( version !== null ) ? `#version ${version}\n` : "";

    for ( const name of Object.keys( defines ) ) {
        const value = defines[name];
        preamble += ( value === "" ) ? `#define ${name}\n` : `#define ${name} ${value}\n`;
    }

    return preamble;
}


/**
 * ディスクリプタからパイプラインの生成オプションを作る
 *
 * @param d - ディスクリプタ
 */
export function describe( d: Description ): Option
{
    const head    = wgslHead( d.bind_group_layouts );
    const defines = d.defines ?? {};
    const includes = { ...WGSL_INCLUDES, ...( d.includes ?? {} ) };

    const vertex_origin   = d.wgsl.vertex_origin   ?? `${d.label}.vert.wgsl`;
    const fragment_origin = d.wgsl.fragment_origin ?? `${d.label}.frag.wgsl`;

    // 頂点シェーダとフラグメントシェーダでマクロの定義や解除が相互に影響しないようにする。
    const fragment_defines = d.fragment_defines ? { ...defines, ...d.fragment_defines } : defines;
    const vertex_wgsl_defines   = d.wgsl_defines ? { ...defines, ...d.wgsl_defines } : defines;
    const fragment_wgsl_defines = d.wgsl_defines ? { ...fragment_defines, ...d.wgsl_defines } : fragment_defines;

    const vertex_wgsl   = head + new ShaderPreprocessor( { includes, defines: vertex_wgsl_defines } )
        .process( d.wgsl.vertex, vertex_origin );
    const fragment_wgsl = head + new ShaderPreprocessor( { includes, defines: fragment_wgsl_defines } )
        .process( d.wgsl.fragment, fragment_origin );

    const shader: ShaderSource = { vertex_wgsl, fragment_wgsl };
    if ( d.glsl !== undefined ) {
        const glsl = composeGlsl( { ...d, glsl: d.glsl } );
        const constants = d.glsl.shader_constants ?? true;
        shader.vertex_glsl   = constants ? insertShaderConstantsPreamble( glsl.vertex )   : glsl.vertex;
        shader.fragment_glsl = constants ? insertShaderConstantsPreamble( glsl.fragment ) : glsl.fragment;
    }

    return {
        label: d.label,
        shader,
        vertex_buffers:     d.vertex_buffers,
        bind_group_layouts: d.bind_group_layouts,
        render_state:       d.render_state,
        draw_mode:          d.draw_mode ?? DrawMode.TRIANGLES,
        index_format:       d.index_format,
        color_outputs:      d.color_outputs,
        pass:               d.pass,
    };
}


const TOPOLOGY: { [mode: string]: string } = {
    [DrawMode.POINTS]:         "triangle-strip",
    [DrawMode.POINT_LIST]:     "point-list",
    [DrawMode.LINES]:          "line-list",
    [DrawMode.LINE_STRIP]:     "line-strip",
    [DrawMode.TRIANGLES]:      "triangle-list",
    [DrawMode.TRIANGLE_STRIP]: "triangle-strip",
};


/**
 * `GPUPrimitiveTopology` 文字列へ対応付ける
 *
 * @param draw_mode - 描画モード
 */
export function toTopology( draw_mode: DrawMode ): string
{
    const topology = TOPOLOGY[draw_mode];
    if ( topology === undefined ) {
        throw new Error( `mapray: unsupported draw mode: ${draw_mode}` );
    }
    return topology;
}


/**
 * インデックス付きの描画時に WebGPU の `stripIndexFormat` が必要な描画モードか
 *
 * @param draw_mode - 描画モード
 */
export function isStrip( draw_mode: DrawMode ): boolean
{
    return draw_mode === DrawMode.LINE_STRIP || draw_mode === DrawMode.TRIANGLE_STRIP;
}


/**
 * {@link RenderPassEncoder.drawPoints} で描画する点スプライトのモードか
 *
 * @param draw_mode - 描画モード
 */
export function isPointSprite( draw_mode: DrawMode ): boolean
{
    return draw_mode === DrawMode.POINTS;
}


/**
 * テクスチャ名とテクスチャユニット番号の対応表
 *
 * @internal
 */
export class TextureUnits {

    /** @internal */
    constructor( private readonly _units: ReadonlyMap<string, number> ) {}

    /**
     * テクスチャの名前からユニット番号を取得する
     *
     * @param name - テクスチャの名前
     *
     * @throws Error
     * 指定したテクスチャがどのレイアウトにも含まれない場合
     */
    require( name: string ): number
    {
        const unit = this._units.get( name );
        if ( unit === undefined ) {
            throw new Error( `mapray: '${name}' is not a texture of this pipeline` );
        }
        return unit;
    }

    /**
     * テクスチャ名からユニット番号を取得する。名前がなければ `undefined` を返す。
     *
     * @param name - テクスチャの名前
     */
    get( name: string ): number | undefined
    {
        return this._units.get( name );
    }

}


const texture_units = new WeakMap<readonly BindGroupLayout[], TextureUnits>();


/**
 * WebGL2 で使うテクスチャ名とユニット番号の対応表を取得する
 *
 * 番号はパイプライン全体の通し番号で、レイアウトの順に割り当てる。
 * キャッシュを再利用するには、各バリアントに同じレイアウト配列を渡す。
 *
 * @param layouts - グループ順のバインドグループレイアウト
 *
 * @throws Error
 * 同じ名前のテクスチャが 2 つのグループにあるとき
 *
 * @internal
 */
export function textureUnits( layouts: readonly BindGroupLayout[] ): TextureUnits
{
    let units = texture_units.get( layouts );
    if ( units === undefined ) {
        const built = new Map<string, number>();
        let base = 0;
        for ( const layout of layouts ) {
            for ( const entry of layout.entries ) {
                if ( entry.kind !== BindGroupLayout.Kind.TEXTURE ) continue;
                if ( built.has( entry.name ) ) {
                    throw new Error( `mapray: texture '${entry.name}' is declared in two bind groups` );
                }
                built.set( entry.name, base + layout.textureUnitOf( entry.name ) );
            }
            base += layout.texture_count;
        }
        units = new TextureUnits( built );
        texture_units.set( layouts, units );
    }
    return units;
}


/**
 * オプションを検査
 *
 * @param option - 生成オプション
 *
 * @throws Error
 * WebGPU または WebGL2 で使用できない組み合わせの場合
 */
export function validate( option: Option ): void
{
    if ( option.bind_group_layouts.some( ( layout, i ) => layout.group !== i ) ) {
        throw new Error( "mapray: bind group layouts must be given in group order" );
    }

    const seen = new Set<number>();
    for ( const declared of option.vertex_buffers ) {
        const buffer = resolved( declared );
        for ( const attribute of buffer.attributes ) {
            if ( seen.has( attribute.location ) ) {
                throw new Error( `mapray: duplicated attribute location: ${attribute.location}` );
            }
            seen.add( attribute.location );

            // WebGPU 固有のアライメントは VertexLayout.validateAttribute で検査する。
            const size = VertexLayout.formatByteSize( attribute.format );
            if ( buffer.byte_stride > 0 && attribute.byte_offset + size > buffer.byte_stride ) {
                throw new Error(
                    `mapray: vertex attribute '${attribute.name}' (offset ${attribute.byte_offset} + size ${size}) ` +
                    `overruns the stride ${buffer.byte_stride}.` );
            }
        }
    }

    toTopology( option.draw_mode ?? DrawMode.TRIANGLES );
}


/**
 * 同じ設定のパイプラインを再利用するためのキャッシュキーを作る
 *
 * @param option - 生成オプション
 */
export function key( option: Option ): string
{
    const attributes = JSON.stringify( option.vertex_buffers.map( declared => {
        const buffer = resolved( declared );
        // 属性の配置が同じでも、データの開始位置が異なるバッファは区別する。
        return [
            buffer.byte_stride, buffer.byte_base ?? 0, !!buffer.instanced,
            buffer.attributes.map( a => [
                a.location, a.format, a.byte_offset, a.name, a.gl_format, a.gl_float === true,
            ] ),
        ];
    } ) );

    const groups = option.bind_group_layouts.map( layout => layout.key ).join( "|" );
    const { vertex_wgsl = "", fragment_wgsl = "", vertex_glsl = "", fragment_glsl = "" } = option.shader;

    return [
        // ソースに改行があってもステージの境界を区別し、本文のエスケープは省く。
        `${vertex_wgsl.length},${fragment_wgsl.length},${vertex_glsl.length},${fragment_glsl.length}`,
        vertex_wgsl, fragment_wgsl, vertex_glsl, fragment_glsl,
        JSON.stringify( [ option.shader.vertex_entry ?? "main", option.shader.fragment_entry ?? "main" ] ),
        attributes,
        groups,
        option.render_state.key,
        option.draw_mode ?? DrawMode.TRIANGLES,
        option.index_format ?? "",
        option.color_outputs ?? "",
        option.pass.key,
    ].join( "\n" );
}

} // namespace RenderPipeline


export default RenderPipeline;
