import DracoModuleLoader from "./DracoModuleLoader";

class DracoDecoder
{
    constructor()
    {
        this._draco_module = undefined;
        this._draco_decoder = {};
        this._last_failure = null;
    }


    /**
     * 直前の {@link createGeometry} が undefined を返した理由
     *
     * `unsupported` は対応していない形式かどうか。`console_text` は、呼び出し側がログの出力先を持たないときに console.error へ出す文。
     * @type {?{ unsupported: boolean, message: string, console_text: (string|undefined) }}
     * @readonly
     */
    get last_failure() { return this._last_failure; }

    async init()
    {
        const loader = new DracoModuleLoader();
        this._draco_module = await loader.load();
        this._draco_decoder = new this._draco_module.Decoder();
    }

    /**
     * draco geometry を作成
     * @param {ArrayBuffer} buffer
     */
    createGeometry( buffer )
    {
        const draco = this._draco_module;
        const decoder = this._draco_decoder;

        const decode_buffer = new Int8Array( buffer );
        const geometryType = decoder.GetEncodedGeometryType( decode_buffer );

        let geometry = undefined;
        let status = undefined;
        let has_decode_error = false;
        if ( geometryType == draco.TRIANGULAR_MESH ) {
            geometry = new draco.Mesh();
            status = decoder.DecodeArrayToMesh(decode_buffer, decode_buffer.length, geometry);

            has_decode_error = !status.ok();
            draco.destroy( status );
        }
        else if ( geometryType == draco.POINT_CLOUD ) {
            this._last_failure = { unsupported: true, message: "Draco point clouds are not supported", console_text: undefined };
        }
        else {
            this._last_failure = { unsupported: false, message: "draco::GetEncodedGeometryType failed", console_text: "error: draco::GetEncodedGeometryType" };
            return undefined;
        }

        if ( has_decode_error ) {
            this._last_failure = { unsupported: false, message: "draco::DecodeArrayToMesh failed", console_text: "error: draco::DecodeArrayToMesh" };
            // 失敗時も Mesh を破棄しないと wasm ヒープがタイル毎に残る
            if ( geometry ) {
                draco.destroy( geometry );
            }
            return undefined;
        }

        return geometry;
    }


    /**
     * Decoder インスタンスを破棄する
     *
     * Context 破棄時などに呼び、wasm 側 Decoder の常駐を防ぐ。
     */
    dispose()
    {
        if ( this._draco_module && this._draco_decoder ) {
            this._draco_module.destroy( this._draco_decoder );
        }

        this._draco_decoder = undefined;
        this._draco_module = undefined;
    }


    /**
     * 頂点属性をデコード
     * @param {object} geometry
     * @param {number} attribute_id
     */
    decodeVertexAttribute( geometry, attribute_id )
    {
        const draco = this._draco_module;
        const decoder = this._draco_decoder;

        const attribute = decoder.GetAttributeByUniqueId( geometry, attribute_id );

        let buffer;
        let points;

        switch ( attribute.data_type() ) {
            case 1:  // DT_INT8
            case 11: // DT_BOOL
                buffer = new draco.DracoInt8Array();
                decoder.GetAttributeInt8ForAllPoints( geometry, attribute, buffer );
                points = new Int8Array( buffer.size() );
                break;
            case 2:  // DT_UINT8
                buffer = new draco.DracoUInt8Array();
                decoder.GetAttributeUInt8ForAllPoints( geometry, attribute, buffer );
                points = new Uint8Array( buffer.size() );
                break;
            case 3:  // DT_INT16
                buffer = new draco.DracoInt16Array();
                decoder.GetAttributeInt16ForAllPoints( geometry, attribute, buffer );
                points = new Int16Array( buffer.size() );
                break;
            case 4:  // DT_UINT16
                buffer = new draco.DracoUInt16Array();
                decoder.GetAttributeUInt16ForAllPoints( geometry, attribute, buffer );
                points = new Uint16Array( buffer.size() );
                break;
            case 5:  // DT_INT32
            case 7:  // DT_INT64
                buffer = new draco.DracoInt32Array();
                decoder.GetAttributeInt32ForAllPoints( geometry, attribute, buffer );
                points = new Int32Array( buffer.size() );
                break;
            case 6:  // DT_UINT32
            case 8:  // DT_UINT64
                buffer = new draco.DracoUInt32Array();
                decoder.GetAttributeUInt32ForAllPoints( geometry, attribute, buffer );
                points = new Uint32Array( buffer.size() );
                break;
            case 9:  // DT_FLOAT32
            case 10: // DT_FLOAT64
                buffer = new draco.DracoFloat32Array();
                decoder.GetAttributeFloatForAllPoints( geometry, attribute, buffer );
                points = new Float32Array( buffer.size() );
                break;
        }

        for ( let i = 0; i < buffer.size(); ++i ) {
            points[i] =  buffer.GetValue( i );
        }

        draco.destroy( buffer );

        return points.buffer;
    }

    /**
     * geometry の実点数 (展開結果。accessor.count とは食い違うことがある)
     * @param {object} geometry
     */
    numPoints( geometry )
    {
        return geometry.num_points();
    }

    /**
     * インデックスをデコード
     * @param {object} geometry
     * @param {number} primitive_mode
     */
    decodeIndices( geometry, primitive_mode )
    {
        const draco = this._draco_module;
        const decoder = this._draco_decoder;

        const triangle_strip_mode = 5;

        // インデックスは UInt32 で取得する。Int32 だと頂点数 ≥ 2^31 のメッシュ (Google 3D Tiles で出現) で
        // 負値になり頂点配列の範囲外アクセスになる。
        let indices;
        if ( primitive_mode == triangle_strip_mode ) {
            const index_buffer = new draco.DracoUInt32Array();
            decoder.GetTriangleStripsFromMesh( geometry, index_buffer );

            indices = new Uint32Array( index_buffer.size() );
            for ( let i = 0; i < index_buffer.size(); ++i ) {
                indices[i] = index_buffer.GetValue(i);
            }

            draco.destroy( index_buffer );
        }
        else {
            const num_faces = geometry.num_faces();
            const num_indices = num_faces * 3;

            indices = new Uint32Array( num_indices );

            const index_buffer = new draco.DracoUInt32Array();

            for ( let i = 0; i < num_faces; ++i ) {
                decoder.GetFaceFromMesh( geometry, i, index_buffer );
                const index = i * 3;
                indices[index] = index_buffer.GetValue(0);
                indices[index + 1] = index_buffer.GetValue(1);
                indices[index + 2] = index_buffer.GetValue(2);
            }

            draco.destroy( index_buffer );
        }

        return indices.buffer;
    }


    /**
     * dracoが作成したリソースを破棄する
     * @param {object} resource
     */
    destroyResource( resource )
    {
        this._draco_module.destroy( resource );
    }
}

export default DracoDecoder;
