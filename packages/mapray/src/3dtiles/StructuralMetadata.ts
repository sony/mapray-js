/**
 * EXT_structural_metadata のプロパティテーブルをデコードし、feature 単位で引けるようにする。schema はインラインのみ対応する。外部 schemaUri のタイルは、全列を FLOAT32 と誤読しないよう警告してメタデータを捨てる。
 * テーブルは列指向のまま保持し、行オブジェクトは {@link StructuralMetadata.getFeatureProperties} が呼ばれたときだけ組み立てる。
 */


import { FeaturePropertySource, FeatureProperties, isFeatureRow, toStyleVector, setFeatureProperty } from "./FeaturePropertySource";


/**
 * 1 つの glb がメタデータ行として確保してよい総行数の上限。
 *
 * BOOLEAN 列は 1 バイトで 8 行を供給でき、テーブルごとの検証だけでは合計行数を抑えられないので、100 万行で打ち止めにする。
 */
const MAX_TOTAL_METADATA_ROWS = 1 << 20;


/** 同じ警告を繰り返さないための既出メッセージ。タイル毎に出すと console 自体が負荷になる。 */
const _warned_messages = new Set<string>();

/**
 * 覚えておく警告メッセージの上限。
 *
 * メッセージにはデータ由来の名前 (class / enum) が入るので、別名を大量に並べた
 * glb を読ませれば覚える文字列をいくらでも増やせる。上限に達したら記録も警告も止める。
 */
const MAX_WARNED_MESSAGES = 64;


function _warnOnce( message: string ): void
{
    if ( _warned_messages.has( message ) || _warned_messages.size >= MAX_WARNED_MESSAGES ) {
        return;
    }
    _warned_messages.add( message );
    // eslint-disable-next-line no-console
    console.warn( "mapray: " + message );
}


/**
 * 1 つの propertyTable の列指向データ。style も pick も使わないタイルで行を作らないよう、行は {@link StructuralMetadata.getFeatureProperties} で要求時に組み立てる。
 */
export type PropertyTableColumns = {
    /** 行数 (feature 数)。 */
    count: number;
    /** プロパティ名 → 行順の値。デコードできなかった列は含まれない。 */
    columns: Record<string, unknown[]>;
    /** VEC2 / VEC3 / VEC4 の列名。ベクトル型の印は structured clone で失われるので行を組み立てるときに付ける */
    vector_columns?: string[];
    /** VEC2 / VEC3 / VEC4 の配列プロパティの列名 (要素ごとに印を付ける) */
    vector_array_columns?: string[];
};


/** worker から postMessage で渡すデコード済みの列データ。 */
export type StructuralMetadataTransferable = {
    tables: PropertyTableColumns[];
    default_property_table_index?: number;
};


class StructuralMetadata {

    private _tables: _PropertyTable[];


    private constructor( tables: PropertyTableColumns[] )
    {
        this._tables = tables.map( columns => new _PropertyTable( columns ) );
    }


    /**
     * worker がデコードしたテーブルから復元する。
     */
    static fromTransferable( data: StructuralMetadataTransferable ): StructuralMetadata | undefined
    {
        if ( !data?.tables || data.tables.length === 0 ) {
            return undefined;
        }
        return new StructuralMetadata( data.tables );
    }


    /**
     * glTF のルート JSON とバッファのバイナリから構築する。
     *
     * @param gjson  glTF のルートオブジェクト
     * @param get_binary  buffer[index] のバイナリを返す (GLB の BIN チャンクまたは外部ファイル)
     *
     * @throws propertyTable が自身のバッファで供給できる以上の行数を宣言している場合
     *         (そのタイルは読み込み失敗として扱う)
     */
    static fromGltfJson( gjson: object, get_binary: ( buffer_index: number ) => ArrayBuffer | null ): StructuralMetadata | undefined
    {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const root = gjson as any;
        const ext = root.extensions?.EXT_structural_metadata;
        if ( !ext ) {
            return undefined;
        }

        // schemaUri は未対応。空 classes で読むと全列を FLOAT32 と誤読するので、警告して捨てる。
        if ( !ext.schema && ext.schemaUri ) {
            _warnOnce(
                "EXT_structural_metadata: external schemaUri is not supported; " +
                "feature properties are unavailable for tiles that use it"
            );
            return undefined;
        }

        const schema = ext.schema ?? {};
        const classes = schema.classes ?? {};
        const enums = schema.enums ?? {};
        const source: _BufferSource = { views: root.bufferViews ?? [], get_binary };
        const property_tables: object[] = ext.propertyTables ?? [];

        const tables: PropertyTableColumns[] = [];
        let total_rows = 0;

        for ( const table of property_tables ) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const t = table as any;
            const class_def = classes[t.class];
            if ( !class_def ) {
                // 型不明の列を FLOAT32 既定で読まない。空テーブルを置き、後続テーブルの索引はずらさない。
                _warnOnce(
                    `EXT_structural_metadata: class '${String( t.class )}' is not in the schema; ` +
                    `properties of that property table are unavailable`
                );
                tables.push( { count: 0, columns: {} } );
                continue;
            }
            const class_props = class_def.properties ?? {};
            const props = t.properties ?? {};

            // count は glb 由来なので、確保の前に検証する (巨大な値でワーカが OOM になる)。
            const count = _validateRowCount( t.count, props, class_props, source );

            total_rows += count;
            if ( total_rows > MAX_TOTAL_METADATA_ROWS ) {
                throw new Error(
                    `EXT_structural_metadata: property tables declare more than ` +
                    `${MAX_TOTAL_METADATA_ROWS} rows in total`
                );
            }

            // 列のまま保持する。行オブジェクトは getFeatureProperties で組み立てる。
            const columns: Record<string, unknown[]> = Object.create( null );
            const vector_columns: string[] = [];
            const vector_array_columns: string[] = [];

            for ( const prop_id of Object.keys( props ) ) {
                const prop_storage = props[prop_id];
                const class_prop = class_props[prop_id] ?? {};
                // 列のデコードに失敗したら、タイル全体ではなくその列だけを捨てる。
                let values: unknown[] | undefined;
                try {
                    values = _decodePropertyColumn(
                        prop_storage, class_prop, enums, count, source
                    );
                }
                catch ( e ) {
                    values = undefined;
                }
                if ( !values ) {
                    continue;
                }
                columns[prop_id] = values;
                if ( VECTOR_TYPES.indexOf( class_prop.type ) >= 0 ) {
                    ( class_prop.array === true ? vector_array_columns : vector_columns ).push( prop_id );
                }
            }

            // 表で省いたプロパティは noData と同じく default を取る (3D Metadata)。default が無ければ
            // 扱いは実装定義なので、列を置かない。
            for ( const prop_id of Object.keys( class_props ) ) {
                const fallback = class_props[prop_id]?.default;
                if ( Object.prototype.hasOwnProperty.call( props, prop_id ) || fallback === undefined || fallback === null ) {
                    continue;
                }
                columns[prop_id] = Array.from( { length: count }, () => Array.isArray( fallback ) ? fallback.slice() : fallback );
                if ( VECTOR_TYPES.indexOf( class_props[prop_id].type ) >= 0 ) {
                    ( class_props[prop_id].array === true ? vector_array_columns : vector_columns ).push( prop_id );
                }
            }

            const decoded: PropertyTableColumns = { count, columns };
            if ( vector_columns.length > 0 ) {
                decoded.vector_columns = vector_columns;
            }
            if ( vector_array_columns.length > 0 ) {
                decoded.vector_array_columns = vector_array_columns;
            }
            tables.push( decoded );
        }

        if ( tables.length === 0 ) {
            return undefined;
        }

        return new StructuralMetadata( tables );
    }


    /**
     * デコード済みのテーブルを postMessage で渡せる形に包む (コピーは structured clone が行う)。
     */
    toTransferable( default_property_table_index: number = 0 ): StructuralMetadataTransferable
    {
        return {
            tables: this._tables.map( table => table.columns ),
            default_property_table_index: default_property_table_index,
        };
    }


    /**
     * propertyTable 内の feature ID (行番号) に対応するプロパティを取得する。
     * {@link getPropertyTable} の行と同じ。
     *
     * @param feature_id  EXT_mesh_features / _BATCHID 由来の行番号
     * @param property_table_index  propertyTables への添字 (既定 0)
     */
    getFeatureProperties( feature_id: number, property_table_index: number = 0 ): FeatureProperties | undefined
    {
        return this._tables[property_table_index]?.getFeatureProperties( feature_id );
    }


    /**
     * propertyTable を feature の属性源として取得する。添字が範囲外なら undefined
     *
     * @param property_table_index  propertyTables への添字
     */
    getPropertyTable( property_table_index: number ): FeaturePropertySource | undefined
    {
        return this._tables[property_table_index];
    }


    getPropertyTableCount(): number
    {
        return this._tables.length;
    }

}


/**
 * 1 つの propertyTable。行オブジェクトはデコード済みの列から要求時に組み立てるので、
 * プロパティを一度も引かないタイル (style も feature pick も無い) は列だけを保持する。
 */
class _PropertyTable implements FeaturePropertySource {

    readonly columns: PropertyTableColumns;


    constructor( columns: PropertyTableColumns )
    {
        this.columns = columns;
    }


    get row_count(): number
    {
        return this.columns.count;
    }


    getFeatureProperties( feature_id: number ): FeatureProperties | undefined
    {
        const table = this.columns;
        if ( !isFeatureRow( feature_id, table.count ) ) {
            return undefined;
        }
        const row: FeatureProperties = {};
        const vector_columns = table.vector_columns ?? [];
        const vector_array_columns = table.vector_array_columns ?? [];
        for ( const prop_id of Object.keys( table.columns ) ) {
            let value = table.columns[prop_id][feature_id];
            if ( vector_columns.indexOf( prop_id ) >= 0 ) {
                value = toStyleVector( value );
            }
            else if ( vector_array_columns.indexOf( prop_id ) >= 0 && Array.isArray( value ) ) {
                value = value.map( toStyleVector );
            }
            setFeatureProperty( row, prop_id, value );
        }
        return row;
    }

}


/** glTF の bufferViews と、buffer の添字からバイナリを引く関数 */
interface _BufferSource {
    views: object[];
    get_binary: ( buffer_index: number ) => ArrayBuffer | null;
}


/** スタイル式で vec2 / vec3 / vec4 として渡す type。MATN に当たる型は式に無いので配列のまま */
const VECTOR_TYPES = [ "VEC2", "VEC3", "VEC4" ];


/** 1 つの値の成分数 (SCALAR 1、VECN は N、MATN は N×N)。数値型でなければ 0 */
function _componentCount( type: string ): number
{
    switch ( type ) {
        case "SCALAR": return 1;
        case "VEC2": return 2;
        case "VEC3": return 3;
        case "VEC4": return 4;
        case "MAT2": return 4;
        case "MAT3": return 9;
        case "MAT4": return 16;
        default: return 0;
    }
}


/**
 * propertyTable の `count` を、確保より前に検証して返す。
 *
 * `count` は glb の値なので、各列のバッファが実際に供給できる行数と突き合わせる。
 *
 * @throws `count` が非負整数でない、またはどの列のバッファでも供給できない行数のとき
 */
function _validateRowCount(
    raw_count: unknown,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    props: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    class_props: any,
    source: _BufferSource
): number
{
    const count = raw_count ?? 0;
    if ( typeof count !== "number" || !Number.isSafeInteger( count ) || count < 0 ) {
        throw new Error( `EXT_structural_metadata: invalid propertyTable count '${String( raw_count )}'` );
    }
    if ( count === 0 ) {
        return 0;
    }

    // 列が 1 つでも count 行を供給できれば妥当とみなす (短い列は個別に skip される)。
    let capacity = 0;
    for ( const prop_id of Object.keys( props ) ) {
        const c = _rowCapacityOfColumn( props[prop_id], class_props[prop_id] ?? {}, source );
        if ( c > capacity ) {
            capacity = c;
        }
        if ( capacity >= count ) {
            return count;
        }
    }

    throw new Error(
        `EXT_structural_metadata: propertyTable count ${count} exceeds the ${capacity} rows its buffers can supply`
    );
}


/** 1 列のバッファが供給できる行数の上限。 */
function _rowCapacityOfColumn(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prop_storage: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    class_prop: any,
    source: _BufferSource
): number
{
    if ( !prop_storage || prop_storage.values === undefined ) {
        return 0;
    }

    const values_bytes = _bufferViewAvailableBytes( prop_storage.values, source );
    const type: string = class_prop.type ?? "SCALAR";

    // 可変長配列は arrayOffsets が feature ごとの範囲を与えるので、行数はそこで決まる。
    if ( class_prop.array === true ) {
        if ( prop_storage.arrayOffsets !== undefined ) {
            return _offsetsRowCapacity( prop_storage.arrayOffsets, prop_storage.arrayOffsetType,
                                        source );
        }
        const k = class_prop.count;
        if ( typeof k !== "number" || !Number.isSafeInteger( k ) || k <= 0 ) {
            return 0;
        }
        if ( type === "STRING" ) {
            return ( _offsetsRowCapacity( prop_storage.stringOffsets, prop_storage.stringOffsetType,
                                          source ) / k ) | 0;
        }
        if ( type === "BOOLEAN" ) {
            return ( values_bytes * 8 / k ) | 0;
        }
        // ENUM は componentType を持たない。非配列と同じく最小幅 (1 バイト) で上限を取る
        const unit = type === "ENUM" ? 1 : _componentByteSize( class_prop.componentType ?? "FLOAT32" ) * Math.max( _componentCount( type ), 1 );
        return unit === 0 ? 0 : ( values_bytes / ( unit * k ) ) | 0;
    }

    if ( type === "STRING" ) {
        return _offsetsRowCapacity( prop_storage.stringOffsets, prop_storage.stringOffsetType,
                                    source );
    }

    if ( type === "BOOLEAN" ) {
        return values_bytes * 8;
    }

    // SCALAR / VECN / MATN / ENUM。ENUM の valueType は enums 側にあるが、上限は最小幅 (1 バイト) で取れば足りる。
    const unit = type === "ENUM" ? 1 : _componentByteSize( class_prop.componentType ?? "FLOAT32" ) * Math.max( _componentCount( type ), 1 );
    return unit === 0 ? 0 : ( values_bytes / unit ) | 0;
}


/** offsets バッファ (行数 + 1 個) が示す行数の上限。 */
function _offsetsRowCapacity(
    view_index: unknown,
    offset_type: unknown,
    source: _BufferSource
): number
{
    if ( typeof view_index !== "number" ) {
        return 0;
    }
    const unit = _componentByteSize( typeof offset_type === "string" ? offset_type : "UINT32" );
    if ( unit === 0 ) {
        return 0;
    }
    const bytes = _bufferViewAvailableBytes( view_index, source );
    return Math.max( 0, ( ( bytes / unit ) | 0 ) - 1 );
}


/**
 * bufferView から実際に読めるバイト数。宣言の `byteLength` を実バッファ長で切り詰める。
 */
function _bufferViewAvailableBytes(
    view_index: number,
    source: _BufferSource
): number
{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const view = source.views[view_index] as any;
    if ( !view ) {
        return 0;
    }
    const binary = source.get_binary( view.buffer ?? 0 );
    if ( !binary ) {
        return 0;
    }
    const offset: number = view.byteOffset ?? 0;
    const length: number = view.byteLength ?? 0;
    if ( !Number.isFinite( offset ) || !Number.isFinite( length ) || offset < 0 || length < 0 ) {
        return 0;
    }
    return Math.max( 0, Math.min( length, binary.byteLength - offset ) );
}


function _decodePropertyColumn(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prop_storage: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    class_prop: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    enums: any,
    count: number,
    source: _BufferSource
): unknown[] | undefined
{
    const values = _decodeRawColumn( prop_storage, class_prop, enums, count, source );
    return values && _convertValues( values, class_prop, prop_storage );
}


/**
 * 生の値を、noData → default / undefined、それ以外は normalized・offset・scale の変換へ通す。
 *
 * noData は変換前の値で与えられ、default は変換後の値で与えられる (3D Metadata の
 * Required Properties, No Data Values, and Default Values)。可変長配列は
 * noData の構造が仕様に無いので比べない。
 */
function _convertValues( values: unknown[], class_prop: any, prop_storage: any ): unknown[] // eslint-disable-line @typescript-eslint/no-explicit-any
{
    const transform = _makeValueTransform( class_prop, prop_storage );
    const no_data = class_prop.noData;
    const has_no_data = no_data !== undefined && no_data !== null && class_prop.type !== "BOOLEAN" &&
                        !( class_prop.array === true && typeof class_prop.count !== "number" );
    if ( !has_no_data && !transform ) {
        return values;
    }

    // FLOAT32 の列から読んだ値は単精度に丸まっているので、倍精度で書かれた noData も丸めて比べる
    const target = class_prop.componentType === "FLOAT32" ? _roundToFloat32( no_data ) : no_data;
    const fallback = class_prop.default;
    return values.map( v => {
        if ( has_no_data && _sameValue( v, target ) ) {
            return Array.isArray( fallback ) ? fallback.slice() : fallback;
        }
        return transform ? transform( v ) : v;
    } );
}


/** 整数 componentType の正規化の分母 (3D Metadata の Normalized Values)。 */
const NORMALIZE_DENOMINATOR: Record<string, number> = {
    INT8: 127, UINT8: 255,
    INT16: 32767, UINT16: 65535,
    INT32: 2147483647, UINT32: 4294967295,
    INT64: 9223372036854775807, UINT64: 18446744073709551615,
};


/** 符号付き整数は最小値が -1 未満にならないよう下限を切る。 */
function _normalizeComponent( v: number, component_type: string ): number
{
    const f = v / NORMALIZE_DENOMINATOR[component_type];
    return component_type.startsWith( "INT" ) ? Math.max( f, -1 ) : f;
}


/**
 * 1 つの値に成分ごとに掛ける変換 `offset + scale * normalize( value )`。恒等なら undefined。
 *
 * offset / scale は float 型か normalized の SCALAR / VECN / MATN だけに掛ける。値と同じ入れ子の
 * 構造 (Property Values Structure) で与えられる。property table 側の指定が class 側より優先される。
 * 構造が仕様に無い可変長配列には掛けない。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _makeValueTransform( class_prop: any, prop_storage: any ): ( ( v: unknown ) => unknown ) | undefined
{
    const component_type: unknown = class_prop.componentType;
    if ( _componentCount( class_prop.type ?? "SCALAR" ) === 0 || typeof component_type !== "string" ) {
        return undefined;
    }
    const normalized = class_prop.normalized === true && component_type in NORMALIZE_DENOMINATOR;
    const is_float = component_type === "FLOAT32" || component_type === "FLOAT64";
    if ( !normalized && !is_float ) {
        return undefined;
    }

    const variable_array = class_prop.array === true && typeof class_prop.count !== "number";
    const offset = variable_array ? undefined : prop_storage.offset ?? class_prop.offset;
    const scale = variable_array ? undefined : prop_storage.scale ?? class_prop.scale;
    if ( !normalized && offset === undefined && scale === undefined ) {
        return undefined;
    }

    // offset / scale は値と並行に辿る。形の合わない指定 (数でない成分) は既定の 0 / 1
    const apply = ( v: unknown, o: unknown, s: unknown ): unknown => {
        if ( Array.isArray( v ) ) {
            return v.map( ( x, j ) => apply( x, Array.isArray( o ) ? o[j] : undefined, Array.isArray( s ) ? s[j] : undefined ) );
        }
        const f = normalized ? _normalizeComponent( v as number, component_type ) : v as number;
        return ( typeof o === "number" ? o : 0 ) + ( typeof s === "number" ? s : 1 ) * f;
    };
    return ( v: unknown ) => apply( v, offset, scale );
}


function _roundToFloat32( v: unknown ): unknown
{
    if ( Array.isArray( v ) ) {
        return v.map( _roundToFloat32 );
    }
    return typeof v === "number" ? Math.fround( v ) : v;
}


function _sameValue( a: unknown, b: unknown ): boolean
{
    if ( Array.isArray( a ) || Array.isArray( b ) ) {
        return Array.isArray( a ) && Array.isArray( b ) && a.length === b.length &&
               a.every( ( x, i ) => _sameValue( x, b[i] ) );
    }
    return a === b;
}


function _decodeRawColumn(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prop_storage: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    class_prop: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    enums: any,
    count: number,
    source: _BufferSource
): unknown[] | undefined
{
    if ( prop_storage.values === undefined ) {
        return undefined;
    }

    const type: string = class_prop.type ?? "SCALAR";
    const component_type: string | undefined = class_prop.componentType;
    const enum_type: string | undefined = class_prop.enumType;

    const values_bytes = _readBufferView( prop_storage.values, source );
    if ( !values_bytes ) {
        return undefined;
    }

    // 可変長 / 固定長配列プロパティ (PLATEAU 1.1 の usage, *Attribute など)。
    // arrayOffsets で feature ごとの要素範囲を切り出す。
    if ( class_prop.array === true ) {
        return _decodeArrayColumn(
            prop_storage, class_prop, type, component_type, enum_type,
            enums, count, values_bytes, source
        );
    }

    if ( type === "STRING" ) {
        return _decodeStrings( prop_storage, values_bytes, count, source );
    }

    if ( type === "BOOLEAN" ) {
        return _decodeBooleans( values_bytes, count );
    }

    if ( type === "ENUM" ) {
        return _decodeEnums( enums, enum_type, values_bytes, count );
    }

    const components = _componentCount( type );
    if ( components > 0 ) {
        if ( typeof component_type !== "string" ) {
            _warnOnce(
                `EXT_structural_metadata: ${type} property without componentType; ` +
                "the column is dropped instead of being read as FLOAT32"
            );
            return undefined;
        }
        const flat = _readNumericArray( values_bytes, component_type, count * components );
        return flat && _groupComponents( flat, components );
    }

    return undefined;
}


/** 平らに並んだ成分を `components` 個ずつの配列に分ける (MATN は列優先のまま)。1 なら分けない */
function _groupComponents( flat: number[], components: number ): unknown[]
{
    if ( components === 1 ) {
        return flat;
    }
    const result: number[][] = [];
    for ( let i = 0; i + components <= flat.length; i += components ) {
        result.push( flat.slice( i, i + components ) );
    }
    return result;
}


/** enum 定義を引く。schema に定義が無い列は捨てる (FLOAT32 として誤読しないため)。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _resolveEnum( enums: any, enum_type: string | undefined ): any | undefined
{
    const enum_def = enum_type ? enums?.[enum_type] : undefined;
    if ( !enum_def ) {
        _warnOnce(
            `EXT_structural_metadata: enum '${String( enum_type )}' is not in the schema; ` +
            `the column is dropped instead of being read as FLOAT32`
        );
        return undefined;
    }
    return enum_def;
}


/** enum の列を `count` 個読み、名前へ写す。未知の値は数値のまま返す (仕様どおり)。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _decodeEnums( enums: any, enum_type: string | undefined, values_bytes: ArrayBuffer, count: number ): unknown[] | undefined
{
    const enum_def = _resolveEnum( enums, enum_type );
    if ( !enum_def ) {
        return undefined;
    }
    const raw = _readNumericArray( values_bytes, enum_def.valueType ?? "UINT16", count );
    if ( !raw ) {
        return undefined;
    }

    const name_by_value = new Map<number, string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for ( const entry of ( enum_def.values ?? [] ) as any[] ) {
        name_by_value.set( entry.value, entry.name );
    }
    return raw.map( ( v ) => name_by_value.get( v ) ?? v );
}


// feature ID 属性と propertyTable の対応づけ。glb と b3dm で同じ規則を使う。


/** {@link resolveFeatureIdBinding} の結果。 */
export interface FeatureIdBinding {
    /** feature ID が指す propertyTables の索引。 */
    property_table_index: number;
    /** 未対応のため無視した指定 (feature ID テクスチャなど)。content の unsupported_feature として通知する。 */
    unsupported: string[];
}


/**
 * feature ID を持つ頂点属性の名前を選ぶ。
 *
 * b3dm の `_BATCHID` を最優先し、次に `_FEATURE_ID_0`、最後にその他の
 * `_FEATURE_ID_N` を拾う。{@link resolveFeatureIdBinding} が
 * `featureIds[].attribute` と突き合わせるので、メッシュを読む側と同じ規則を使うこと。
 */
export function featureIdAttributeName( attribute_names: string[] ): string | undefined
{
    if ( attribute_names.indexOf( "_BATCHID" ) >= 0 ) {
        return "_BATCHID";
    }
    if ( attribute_names.indexOf( "_FEATURE_ID_0" ) >= 0 ) {
        return "_FEATURE_ID_0";
    }
    for ( const name of attribute_names ) {
        if ( /^_FEATURE_ID_\d+$/.test( name ) ) {
            return name;
        }
    }
    return undefined;
}


/**
 * feature ID が指す propertyTable の索引。未対応の指定 (テクスチャ・暗黙 ID 等) は unsupported に載せる。
 * @param gjson  glTF ルート JSON
 */
export function resolveFeatureIdBinding( gjson: object ): FeatureIdBinding
{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const root = gjson as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const meshes: any[] = root?.meshes ?? [];

    const unsupported: string[] = [];
    const addUnsupported = ( what: string ) => {
        if ( unsupported.indexOf( what ) < 0 ) {
            unsupported.push( what );
        }
    };

    let property_table_index: number | undefined = undefined;

    for ( const mesh of meshes ) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for ( const primitive of ( mesh?.primitives ?? [] ) as any[] ) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const feature_ids: any[] = primitive?.extensions?.EXT_mesh_features?.featureIds ?? [];

            for ( const feature_id of feature_ids ) {
                if ( feature_id?.texture !== undefined ) {
                    addUnsupported( "feature ID textures" );
                }
                else if ( feature_id?.attribute === undefined ) {
                    addUnsupported( "implicit feature IDs (offset / repeat)" );
                }
                if ( feature_id?.nullFeatureId !== undefined ) {
                    addUnsupported( "nullFeatureId" );
                }
            }

            const name = featureIdAttributeName( Object.keys( primitive?.attributes ?? {} ) );
            if ( name === undefined ) {
                continue;
            }
            const set_index = _featureIdSetIndex( name );
            const entry = set_index === undefined ? undefined : feature_ids.find(
                f => f?.attribute === set_index && f?.texture === undefined
            );
            const index = typeof entry?.propertyTable === "number" ? entry.propertyTable : 0;

            if ( property_table_index === undefined ) {
                property_table_index = index;
            }
            else if ( property_table_index !== index ) {
                // content 単位に 1 つの表しか持てないため、最初の primitive のものを使う
                addUnsupported( "a different property table per primitive" );
            }
        }
    }

    if ( unsupported.length > 0 ) {
        _warnOnce( "EXT_mesh_features: ignoring unsupported feature ID declarations: " + unsupported.join( ", " ) );
    }

    return { property_table_index: property_table_index ?? 0, unsupported };
}


/** `_FEATURE_ID_3` の 3。`_BATCHID` (feature ID セット外) は undefined。 */
function _featureIdSetIndex( attribute_name: string ): number | undefined
{
    const m = /^_FEATURE_ID_(\d+)$/.exec( attribute_name );
    return m ? Number( m[1] ) : undefined;
}


function _readBufferView(
    view_index: number,
    source: _BufferSource
): ArrayBuffer | undefined
{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const view = source.views[view_index] as any;
    if ( !view ) {
        return undefined;
    }
    const binary = source.get_binary( view.buffer ?? 0 );
    if ( !binary ) {
        return undefined;
    }
    const offset = view.byteOffset ?? 0;
    const length = view.byteLength ?? 0;
    return binary.slice( offset, offset + length );
}


/** offsets (`count + 1` 個) で区切った文字列 `count` 個 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _decodeStrings( prop_storage: any, values_bytes: ArrayBuffer, count: number, source: _BufferSource ): string[] | undefined
{
    if ( prop_storage.stringOffsets === undefined ) {
        return undefined;
    }
    const offsets_bytes = _readBufferView( prop_storage.stringOffsets, source );
    if ( !offsets_bytes ) {
        return undefined;
    }
    const offsets = _readNumericArray( offsets_bytes, prop_storage.stringOffsetType ?? "UINT32", count + 1 );
    if ( !offsets || !_isMonotonicOffsets( offsets, count, values_bytes.byteLength ) ) {
        return undefined;
    }
    const decoder = new TextDecoder();
    const result: string[] = [];
    for ( let i = 0; i < count; ++i ) {
        result.push( decoder.decode( values_bytes.slice( offsets[i], offsets[i + 1] ) ) );
    }
    return result;
}


/** ビット詰めの BOOLEAN を `count` 個読む。バッファが足りなければ、欠けたビットを false と読まずに捨てる。 */
function _decodeBooleans( values_bytes: ArrayBuffer, count: number ): boolean[] | undefined
{
    const u8 = new Uint8Array( values_bytes );
    if ( Math.ceil( count / 8 ) > u8.length ) {
        return undefined;
    }
    const result: boolean[] = [];
    for ( let i = 0; i < count; ++i ) {
        result.push( ( ( u8[( i / 8 ) | 0] >> ( i % 8 ) ) & 1 ) === 1 );
    }
    return result;
}


/**
 * `offsets[0..count]` が単調非減少で `limit` 以下か。
 * 戻るオフセットは同じ範囲を何度も読ませて出力を膨らませるので、行数の上限とは別に弾く。
 */
function _isMonotonicOffsets( offsets: number[], count: number, limit: number ): boolean
{
    if ( offsets[count] > limit ) {
        return false;
    }
    for ( let i = 0; i < count; ++i ) {
        if ( offsets[i] > offsets[i + 1] ) {
            return false;
        }
    }
    return true;
}


/** `elements` を `offsets` (`count + 1` 個) で行ごとに切る */
function _sliceRows<T>( elements: T[], offsets: number[], count: number ): T[][]
{
    const result: T[][] = [];
    for ( let i = 0; i < count; ++i ) {
        result.push( elements.slice( offsets[i], offsets[i + 1] ) );
    }
    return result;
}


/** componentType ごとの読み出しに使う TypedArray */
const NUMERIC_ARRAYS = new Map<string, { new( buffer: ArrayBuffer, byte_offset: number, length: number ): ArrayLike<number | bigint>, BYTES_PER_ELEMENT: number }>( [
    [ "INT8",    Int8Array ],
    [ "UINT8",   Uint8Array ],
    [ "INT16",   Int16Array ],
    [ "UINT16",  Uint16Array ],
    [ "INT32",   Int32Array ],
    [ "UINT32",  Uint32Array ],
    [ "FLOAT32", Float32Array ],
    [ "FLOAT64", Float64Array ],
    [ "INT64",   BigInt64Array ],
    [ "UINT64",  BigUint64Array ],
] );


/** コンポーネント型のバイト幅。未知の型は 0。 */
function _componentByteSize( component_type: string ): number
{
    return NUMERIC_ARRAYS.get( component_type )?.BYTES_PER_ELEMENT ?? 0;
}


function _readNumericArray( buffer: ArrayBuffer, component_type: string, count: number ): number[] | undefined
{
    // バッファが足りないと TypedArray が RangeError を投げるので、先に長さを見る。
    const NumericArray = NUMERIC_ARRAYS.get( component_type );
    if ( !NumericArray || count < 0 || count * NumericArray.BYTES_PER_ELEMENT > buffer.byteLength ) {
        return undefined;
    }

    return Array.from( new NumericArray( buffer, 0, count ), Number );
}


/**
 * 配列プロパティ (`array: true`) の 1 列をデコードする。
 *
 * arrayOffsets (count+1 個) が feature ごとの要素範囲を与える。STRING 配列は
 * さらに stringOffsets で各文字列のバイト範囲を与える 2 段オフセット。固定長配列
 * (arrayOffsets 無し + class.count 指定) にもフォールバックする。
 */
function _decodeArrayColumn(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prop_storage: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    class_prop: any,
    type: string,
    component_type: string | undefined,
    enum_type: string | undefined,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    enums: any,
    count: number,
    values_bytes: ArrayBuffer,
    source: _BufferSource
): unknown[] | undefined
{
    let array_offsets: number[] | undefined;
    if ( prop_storage.arrayOffsets !== undefined ) {
        const ao_bytes = _readBufferView( prop_storage.arrayOffsets, source );
        if ( !ao_bytes ) {
            return undefined;
        }
        const ao_type: string = prop_storage.arrayOffsetType ?? "UINT32";
        array_offsets = _readNumericArray( ao_bytes, ao_type, count + 1 );
    }
    else if ( typeof class_prop.count === "number" && class_prop.count >= 0 ) {
        const k = class_prop.count;
        array_offsets = [];
        for ( let i = 0; i <= count; ++i ) {
            array_offsets.push( i * k );
        }
    }
    // 要素の読み出しは末尾 (total) までの容量しか見ないので、戻るオフセットで同じ範囲を何度も切り出させない
    if ( !array_offsets || array_offsets.length < count + 1 || !_isMonotonicOffsets( array_offsets, count, Number.MAX_SAFE_INTEGER ) ) {
        return undefined;
    }
    const total = array_offsets[count];

    // 全要素をまとめて読み、arrayOffsets で feature ごとに切る
    let elements: unknown[] | undefined;
    if ( type === "STRING" ) {
        elements = _decodeStrings( prop_storage, values_bytes, total, source );
    }
    else if ( type === "ENUM" ) {
        elements = _decodeEnums( enums, enum_type, values_bytes, total );
    }
    else if ( type === "BOOLEAN" ) {
        elements = _decodeBooleans( values_bytes, total );
    }
    else {
        if ( typeof component_type !== "string" ) {
            _warnOnce(
                "EXT_structural_metadata: array property without componentType; " +
                "the column is dropped instead of being read as FLOAT32"
            );
            return undefined;
        }
        const components = _componentCount( type );
        if ( components === 0 ) {
            return undefined;
        }
        const flat = _readNumericArray( values_bytes, component_type, total * components );
        elements = flat && _groupComponents( flat, components );
    }
    return elements && _sliceRows( elements, array_offsets, count );
}


export default StructuralMetadata;
