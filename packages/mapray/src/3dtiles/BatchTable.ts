import { decodeBatchTableBinaryColumn } from "./BatchTableBinary";
import { FeaturePropertySource, FeatureProperties, isFeatureRow, toStyleVector, setFeatureProperty } from "./FeaturePropertySource";


/**
 * 3D Tiles 1.0 の Batch Table。
 *
 * 列は JSON の配列と、binary body を指す記述 ({@link decodeBatchTableBinaryColumn}) が混在し得る。
 * binary body の列は最初に行を引いたときにまとめてデコードして保持する。
 *
 * @internal
 */
class BatchTable implements FeaturePropertySource {

    readonly row_count: number;

    private readonly _json: Record<string, unknown>;

    private readonly _binary?: ArrayBuffer;

    private readonly _batch_length?: number;

    /** デコード済みの binary body の列。壊れた列は {@link decodeBatchTableBinaryColumn} が個別に捨てる */
    private _binary_columns?: Record<string, unknown[]>;


    /**
     * @param json  Batch Table JSON
     * @param binary  Batch Table の binary body
     * @param batch_length  feature 数 (BATCH_LENGTH)。無ければ binary body の列は読めず、行数は JSON 配列の列の最長とする
     */
    constructor( json: object, binary?: ArrayBuffer, batch_length?: number )
    {
        this._json = json as Record<string, unknown>;
        this._binary = binary;
        this._batch_length = batch_length;

        let row_count = batch_length ?? 0;
        if ( batch_length === undefined ) {
            for ( const column of Object.values( this._json ) ) {
                if ( Array.isArray( column ) ) {
                    row_count = Math.max( row_count, column.length );
                }
            }
        }
        this.row_count = row_count;
    }


    getFeatureProperties( feature_id: number ): FeatureProperties | undefined
    {
        if ( !isFeatureRow( feature_id, this.row_count ) ) {
            return undefined;
        }

        const binary_columns = this._getBinaryColumns();

        const row: FeatureProperties = {};
        let found = false;
        for ( const key of Object.keys( this._json ) ) {
            const column = this._json[key];
            if ( Array.isArray( column ) ) {
                setFeatureProperty( row, key, column[feature_id] );
                found = true;
            }
            else if ( binary_columns && Object.prototype.hasOwnProperty.call( binary_columns, key ) ) {
                setFeatureProperty( row, key, toStyleVector( binary_columns[key][feature_id] ) );
                found = true;
            }
        }
        return found ? row : undefined;
    }


    private _getBinaryColumns(): Record<string, unknown[]> | undefined
    {
        if ( !this._binary || this._batch_length === undefined ) {
            return undefined;
        }
        if ( this._binary_columns ) {
            return this._binary_columns;
        }

        const columns = Object.create( null ) as Record<string, unknown[]>;
        for ( const key of Object.keys( this._json ) ) {
            const descriptor = this._json[key];
            if ( Array.isArray( descriptor ) ) {
                continue;
            }
            const decoded = decodeBatchTableBinaryColumn( descriptor, this._binary, this._batch_length );
            if ( decoded ) {
                columns[key] = decoded;
            }
        }

        this._binary_columns = columns;
        return columns;
    }

}


export default BatchTable;
