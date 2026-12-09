/**
 * Uniform バッファのレイアウト
 *
 * uniform 名をバッファ内のバイトオフセットに対応付ける。
 * WebGL2 の std140 と WGSL の uniform アドレス空間でレイアウトを共有できる型を扱う。
 *
 * @internal
 */

/** 各型のサイズ (バイト単位)。値同士の間に入るパディングは含まない */
const BASE_BYTES: { [type: string]: number } = {
    "@@_UBF_BOOL":  4,
    "@@_UBF_INT":   4,
    "@@_UBF_UINT":  4,
    "@@_UBF_FLOAT": 4,
    "@@_UBF_VEC2":  8,
    "@@_UBF_VEC3":  12,
    "@@_UBF_VEC4":  16,
    "@@_UBF_IVEC2": 8,
    "@@_UBF_IVEC3": 12,
    "@@_UBF_IVEC4": 16,
    "@@_UBF_MAT3":  48,   // 3 列を vec4 の間隔で並べる (各列の末尾に 4 バイトのパディング)
    "@@_UBF_MAT4":  64,
};


/** 型ごとのアライメント */
const BASE_ALIGN: { [type: string]: number } = {
    "@@_UBF_BOOL":  4,
    "@@_UBF_INT":   4,
    "@@_UBF_UINT":  4,
    "@@_UBF_FLOAT": 4,
    "@@_UBF_VEC2":  8,
    "@@_UBF_VEC3":  16,   // vec3 は vec4 と同じアライメント
    "@@_UBF_VEC4":  16,
    "@@_UBF_IVEC2": 8,
    "@@_UBF_IVEC3": 16,
    "@@_UBF_IVEC4": 16,
    "@@_UBF_MAT3":  16,
    "@@_UBF_MAT4":  16,
};


/** 浮動小数点型は Float32Array、整数型は Int32Array に書き込む */
const FLOAT_VIEW: { [type: string]: boolean } = {
    "@@_UBF_BOOL":  false,
    "@@_UBF_INT":   false,
    "@@_UBF_UINT":  false,
    "@@_UBF_FLOAT": true,
    "@@_UBF_VEC2":  true,
    "@@_UBF_VEC3":  true,
    "@@_UBF_VEC4":  true,
    "@@_UBF_IVEC2": false,
    "@@_UBF_IVEC3": false,
    "@@_UBF_IVEC4": false,
    "@@_UBF_MAT3":  true,
    "@@_UBF_MAT4":  true,
};


/** 配列要素のストライドと配列自身のアライメント */
const ARRAY_STRIDE_ALIGN = 16;


/**
 * 型ごとの WGSL の型名
 *
 * WGSL の `bool` は uniform バッファに格納できないため、0 または 1 の `u32` を使う。
 */
const WGSL_TYPE: { [type: string]: string } = {
    "@@_UBF_BOOL":  "u32",
    "@@_UBF_INT":   "i32",
    "@@_UBF_UINT":  "u32",
    "@@_UBF_FLOAT": "f32",
    "@@_UBF_VEC2":  "vec2<f32>",
    "@@_UBF_VEC3":  "vec3<f32>",
    "@@_UBF_VEC4":  "vec4<f32>",
    "@@_UBF_IVEC2": "vec2<i32>",
    "@@_UBF_IVEC3": "vec3<i32>",
    "@@_UBF_IVEC4": "vec4<i32>",
    "@@_UBF_MAT3":  "mat3x3<f32>",
    "@@_UBF_MAT4":  "mat4x4<f32>",
};


/**
 * 型ごとの GLSL の型名
 *
 * 頂点シェーダとフラグメントシェーダで既定の精度が違ってもブロックの宣言が一致するように、`highp` を明示する。
 */
const GLSL_TYPE: { [type: string]: string } = {
    "@@_UBF_BOOL":  "bool",
    "@@_UBF_INT":   "highp int",
    "@@_UBF_UINT":  "highp uint",
    "@@_UBF_FLOAT": "highp float",
    "@@_UBF_VEC2":  "highp vec2",
    "@@_UBF_VEC3":  "highp vec3",
    "@@_UBF_VEC4":  "highp vec4",
    "@@_UBF_IVEC2": "highp ivec2",
    "@@_UBF_IVEC3": "highp ivec3",
    "@@_UBF_IVEC4": "highp ivec4",
    "@@_UBF_MAT3":  "highp mat3",
    "@@_UBF_MAT4":  "highp mat4",
};


function roundUp( value: number, alignment: number ): number
{
    return Math.ceil( value / alignment ) * alignment;
}


/**
 * 個々の uniform のレイアウト
 */
class UniformFormat {

    /** 変数名 (配列でもインデックスは付けない) */
    readonly name: string;

    /** GLSL と CPU 側の名前を保ったまま、WGSL のメンバー名だけを変える。 @internal */
    wgsl_name?: string;

    /** 型 */
    readonly type: UniformBufferFormat.UniformType;

    /** 配列要素数。配列でないときは 0 */
    readonly count: number;

    /** バッファ先頭からのバイトオフセット。{@link UniformBufferFormat} が確定させる */
    get byte_offset(): number { return this._byte_offset; }

    /** ブロック内の宣言順。{@link UniformBufferFormat} が確定させる */
    get index(): number { return this._index; }

    /** uniform が占める範囲のバイト数 */
    readonly byte_size: number;

    /** 配列要素間のバイトストライド。配列でないときは 0 */
    readonly byte_stride: number;

    /** 開始位置のアライメント */
    readonly byte_align: number;


    /**
     * @param name  - 変数名
     * @param type  - 型
     * @param count - 配列要素数 (配列でないときは 0)
     */
    constructor( name:  string,
                 type:  UniformBufferFormat.UniformType,
                 count: number = 0 )
    {
        const base_bytes = BASE_BYTES[type];
        if ( base_bytes === undefined ) {
            throw new Error( `mapray: unsupported uniform type for '${name}': ${type}` );
        }
        if ( !Number.isInteger( count ) || count < 0 ) {
            throw new Error( `mapray: invalid array count for '${name}': ${count}` );
        }
        if ( type === UniformBufferFormat.UniformType.MAT3 && count > 0 ) {
            throw new Error( `mapray: mat3 arrays are not supported for '${name}'` );
        }

        this.name  = name;
        this.type  = type;
        this.count = count;

        this._float_view = FLOAT_VIEW[type];

        if ( count > 0 ) {
            this.byte_stride = roundUp( base_bytes, ARRAY_STRIDE_ALIGN );
            this.byte_size   = this.byte_stride * count;
            this.byte_align  = ARRAY_STRIDE_ALIGN;
        }
        else {
            this.byte_stride = 0;
            this.byte_size   = base_bytes;
            this.byte_align  = BASE_ALIGN[type];
        }

        this._byte_offset = -1;
        this._index       = -1;
        this._words       = this.byte_size >> 2;
        this._is_mat3     = type === UniformBufferFormat.UniformType.MAT3;
    }


    /**
     * @internal
     * バッファ内のバイトオフセットと宣言順を確定する。{@link UniformBufferFormat} からだけ呼び出す。
     */
    _placeAt( byte_offset: number, index: number ): void
    {
        this._byte_offset = byte_offset;
        this._index       = index;
    }


    /**
     * uniform の値をブロック内の所定の位置に書き込む
     *
     * @param f32   - ブロック全体の Float32Array ビュー
     * @param i32   - 同じブロックの Int32Array ビュー
     * @param value - 数値または数値の配列
     *
     * @throws Error
     * 値の要素数が宣言と一致しない場合
     */
    writeTo( f32:   Float32Array,
             i32:   Int32Array,
             value: number | ArrayLike<number> ): void
    {
        const view = this._float_view ? f32 : i32;
        const at   = this._byte_offset >> 2;

        if ( this._is_mat3 ) {
            if ( typeof value === "number" || value.length !== 9 ) {
                throw new Error( `mapray: '${this.name}' needs 9 elements` );
            }
            for ( let c = 0; c < 3; ++c ) {
                for ( let r = 0; r < 3; ++r ) view[at + 4 * c + r] = value[3 * c + r];
            }
            return;
        }

        if ( typeof value === "number" ) {
            if ( this._words !== 1 ) {
                throw new Error( `mapray: '${this.name}' needs ${this._words} elements but got a number` );
            }
            view[at] = value;
        }
        else {
            if ( value.length !== this._words ) {
                throw new Error(
                    `mapray: '${this.name}' needs ${this._words} elements but got ${value.length}` );
            }
            view.set( value as ArrayLike<number> & { length: number }, at );
        }
    }


    private _byte_offset: number;

    private _index: number;

    /** 書き込む 32 ビット値の数 */
    private readonly _words: number;

    private readonly _is_mat3: boolean;

    private readonly _float_view: boolean;

}


/**
 * uniform バッファ全体のレイアウト
 */
class UniformBufferFormat {

    /** バッファのバイト数 (16 バイト境界に切り上げ済み) */
    readonly byte_size: number;

    /** 宣言順の uniform */
    readonly uniforms: readonly UniformFormat[];


    /**
     * @param uniforms - 宣言順の uniform。同じ宣言を複数のブロックで使える。
     *
     * @throws Error
     * uniform 名が重複している場合、または配列の要素サイズがストライドと一致しない場合。
     * std140、WGSL、`gl.uniform*v` でストライドを揃えるには、必要に応じて データを `vec4` の配列に格納する。
     */
    constructor( uniforms: UniformFormat[] )
    {
        const map = new Map<string, UniformFormat>();
        let offset = 0;

        this.uniforms = uniforms.map( ( uniform, index ) => {
            if ( map.has( uniform.name ) ) {
                throw new Error( `mapray: duplicated uniform name: ${uniform.name}` );
            }
            if ( uniform.count > 0 && uniform.byte_stride !== BASE_BYTES[uniform.type] ) {
                throw new Error(
                    `mapray: array uniform '${uniform.name}' is ${BASE_BYTES[uniform.type]} bytes per ` +
                    `element, so std140, WGSL and gl.uniform*v disagree on the element stride. ` +
                    `Pack it into a vec4 array.` );
            }
            offset = roundUp( offset, uniform.byte_align );
            const placed = uniform.index < 0 ? uniform : new UniformFormat( uniform.name, uniform.type, uniform.count );
            if ( placed !== uniform ) placed.wgsl_name = uniform.wgsl_name;
            placed._placeAt( offset, index );
            offset += uniform.byte_size;
            map.set( placed.name, placed );
            return placed;
        } );

        this.byte_size = roundUp( offset, 16 );
        this._map      = map;
    }


    /**
     * 名前から uniform のレイアウトを取得
     *
     * @param name - 変数名
     * @return レイアウト (未宣言のときは `undefined`)
     */
    get( name: string ): UniformFormat | undefined
    {
        return this._map.get( name );
    }


    /**
     * 名前で uniform のレイアウトを取得する。未宣言の場合は例外を投げる
     *
     * 描画ごとに使うレイアウトは、名前の検索を繰り返さずに済むよう読み込み時に取得する。
     *
     * @param name - 変数名
     */
    require( name: string ): UniformFormat
    {
        const uniform = this._map.get( name );
        if ( uniform === undefined ) {
            throw new Error( `mapray: '${name}' is not in this uniform block` );
        }
        return uniform;
    }


    /**
     * 指定した uniform の値をブロックに書き込む
     *
     * `values` に含まれない uniform の値はそのまま残る。
     *
     * @param f32    - ブロック全体の Float32Array ビュー
     * @param i32    - 同じブロックの Int32Array ビュー
     * @param values - uniform 名をキーにした数値または数値配列
     *
     * @throws Error
     * `values` に未宣言の uniform 名がある場合
     */
    writeValues( f32:    Float32Array,
                 i32:    Int32Array,
                 values: UniformBufferFormat.Values ): void
    {
        for ( const name in values ) {
            const uniform = this._map.get( name );
            if ( uniform === undefined ) {
                throw new Error( `mapray: '${name}' is not in this uniform block` );
            }

            uniform.writeTo( f32, i32, values[name] );
        }
    }


    /**
     * このレイアウトに対応する WGSL の構造体と uniform バッファの宣言を生成する
     *
     * シェーダと CPU でバイトオフセットが一致するように、`@align` でメンバーの位置を、
     * 最後のメンバーの `@size` で構造体の全体サイズを揃える。
     *
     * @param options - 構造体の名前とバインドの指定
     *
     * @return WGSL のソース
     */
    toWgslStruct( options: UniformBufferFormat.WgslOption ): string
    {
        const lines: string[] = [];
        lines.push( `struct ${options.struct_name} {` );

        this.uniforms.forEach( ( uniform, index ) => {
            let type = WGSL_TYPE[uniform.type];

            if ( uniform.count > 0 ) {
                type = `array<${type}, ${uniform.count}>`;
            }

            const attrs = [ `@align(${uniform.byte_align})` ];
            if ( index === this.uniforms.length - 1 ) {
                const tail = this.byte_size - uniform.byte_offset;
                if ( tail !== uniform.byte_size ) attrs.push( `@size(${tail})` );
            }
            lines.push( `    ${attrs.join( " " )} ${uniform.wgsl_name ?? uniform.name} : ${type},` );
        } );

        lines.push( "};" );
        lines.push( `@group(${options.group}) @binding(${options.binding}) ` +
                    `var<uniform> ${options.var_name} : ${options.struct_name};` );

        return lines.join( "\n" );
    }


    /**
     * このレイアウトに対応する GLSL の `layout(std140)` ブロックを生成する
     *
     * メンバーはブロックのインスタンス名を付けずに宣言するため、シェーダからは個別の uniform と同じ名前で参照できる。
     *
     * @param options - ブロックの名前
     *
     * @return GLSL のソース
     */
    toGlslBlock( options: UniformBufferFormat.GlslOption ): string
    {
        const lines: string[] = [];
        lines.push( `layout(std140) uniform ${options.block_name} {` );
        for ( const uniform of this.uniforms ) {
            const array = uniform.count > 0 ? `[${uniform.count}]` : "";
            lines.push( `    ${GLSL_TYPE[uniform.type]} ${uniform.name}${array};` );
        }
        lines.push( "};" );
        return lines.join( "\n" );
    }


    /**
     * GLSL から、ブロックのメンバーと重複する個別の `uniform` 宣言を取り除く
     *
     * 共通の GLSL ソースを個別の uniform を使う描画でも利用できるように、ブロックを使う場合にだけ取り除く。
     * コンパイルエラーの行番号がずれないよう、宣言を取り除くときは改行を残す。
     *
     * @param source - 処理する GLSL ソース
     *
     * @return 重複する宣言を取り除いた GLSL ソース
     *
     * @throws Error
     * 個別の uniform 宣言とブロックのメンバーで、型、配列かどうか、または整数リテラルで指定した配列の長さが一致しない場合
     */
    stripGlslDeclarations( source: string ): string
    {
        const logical_line = /(?:\\\r?\n|[^\r\n])*/.source;
        const line_comment = `//${logical_line}`;
        // コメントやディレクティブに現れる uniform は宣言として扱わない。
        const pattern = new RegExp(
            `/\\*[\\s\\S]*?(?:\\*/|(?![\\s\\S]))|${line_comment}|^[ \\t]*#${logical_line}|`
          + "[ \\t]*\\buniform\\s+(?:(?:highp|mediump|lowp)\\s+)?(\\w+)\\s+(\\w+)\\s*(\\[[^\\]]*\\])?\\s*;"
          + `(?:[ \\t]*(?:${line_comment})?(?=\\r?$))?`, "gm" );

        return source.replace( pattern, ( declaration: string, type: string | undefined, name: string | undefined,
                                          array: string | undefined, start: number ) => {
            if ( name === undefined || ( start > 0 && !";\r\n}".includes( source[start - 1] ) &&
                                         source.slice( start - 2, start ) !== "*/" ) ) {
                return declaration;
            }
            const uniform = this._map.get( name );
            if ( uniform === undefined ) return declaration;

            const expected = GLSL_TYPE[uniform.type].replace( /^highp /, "" );
            const literal = array?.match( /^\[\s*(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)[uU]?\s*\]$/ )?.[1];
            const count = literal !== undefined && /^0[0-7]/.test( literal )
                        ? Number.parseInt( literal, 8 ) : Number( literal );
            if ( type !== expected || ( array !== undefined ) !== ( uniform.count > 0 ) ||
                 ( literal !== undefined && count !== uniform.count ) ) {
                throw new Error(
                    `mapray: '${uniform.name}' is declared as ${type}${array ?? ""} in GLSL`
                    + ` but as ${expected}${uniform.count > 0 ? `[${uniform.count}]` : ""} in its uniform block` );
            }
            return declaration.match( /\r\n|[\r\n]/g )?.join( "" ) ?? "";
        } );
    }


    private readonly _map: Map<string, UniformFormat>;

}


namespace UniformBufferFormat {

/**
 * uniform の型
 *
 * `mat2` は std140 で 32 バイト、WGSL で 16 バイトになるため、共通のレイアウトでは扱えない。
 * `MAT3` は列優先の 9 要素で渡す。バッファでは各列の末尾に 4 バイトのパディングを入れ、48 バイトで格納する。
 * `MAT3` の配列には対応していない。
 */
export const enum UniformType {

    BOOL  = "@@_UBF_BOOL",
    INT   = "@@_UBF_INT",
    UINT  = "@@_UBF_UINT",
    FLOAT = "@@_UBF_FLOAT",
    VEC2  = "@@_UBF_VEC2",
    VEC3  = "@@_UBF_VEC3",
    VEC4  = "@@_UBF_VEC4",
    IVEC2 = "@@_UBF_IVEC2",
    IVEC3 = "@@_UBF_IVEC3",
    IVEC4 = "@@_UBF_IVEC4",
    MAT3  = "@@_UBF_MAT3",
    MAT4  = "@@_UBF_MAT4",

}


/**
 * {@link UniformBufferFormat.writeValues} に渡す値
 */
export interface Values {

    [name: string]: number | ArrayLike<number>;

}


/**
 * {@link UniformBufferFormat.toWgslStruct} のオプション
 */
export interface WgslOption {

    /** 生成する構造体の名前 */
    struct_name: string;

    /** バインドグループ番号 */
    group: number;

    /** バインド番号 */
    binding: number;

    /** 宣言する変数名 */
    var_name: string;

}

/**
 * {@link UniformBufferFormat.toGlslBlock} のオプション
 */
export interface GlslOption {

    /** 生成するブロックの名前 */
    block_name: string;

}

} // namespace UniformBufferFormat


export { UniformFormat };
export default UniformBufferFormat;
