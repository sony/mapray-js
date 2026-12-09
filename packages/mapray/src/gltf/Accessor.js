import BufferView from "./BufferView";


/**
 * glTF の accessor に対応
 * @memberof mapray.gltf
 * @private
 */
class Accessor {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  アクセサ索引
     */
    constructor( ctx, index )
    {
        // glTF の accessor オブジェクト (specification/2.0/schema/accessor.schema.json)
        var jaccessor = (ctx.gjson.accessors || [])[index];
        if ( !jaccessor ) {
            throw new Error( `glTF accessor ${index} does not exist` );
        }

        this._type          = jaccessor.type;  // 文字列: SCALAR, VEC2, VEC3, VEC4, MAT2, MAT3, MAT4
        this._componentType = jaccessor.componentType;  // GL_UNSIGNED_INT ...
        this._count         = jaccessor.count; // >= 1
        this._index         = index;

        if ( Accessor._NumComponents[this._type] === undefined || Accessor._ComponentData[this._componentType] === undefined ) {
            throw new Error( `glTF accessor ${index} has an unknown type/componentType (${this._type}/${this._componentType})` );
        }
        if ( !Number.isInteger( this._count ) || this._count < 1 ) {
            throw new Error( `glTF accessor ${index} has an invalid count ${this._count}` );
        }

        this._byteOffset = (jaccessor.byteOffset !== undefined) ? jaccessor.byteOffset : 0;
        this._normalized = jaccessor.normalized || false;

        if ( !Number.isInteger( this._byteOffset ) || this._byteOffset < 0 ) {
            throw new Error( `glTF accessor ${index} has an invalid byteOffset ${this._byteOffset}` );
        }

        if ( jaccessor.bufferView !== undefined ) {
            this._bufferView = new BufferView( ctx, jaccessor.bufferView );
            // 仕様 (Accessing Data from Buffer Views): byteOffset + (count-1)*stride + size <= bufferView.byteLength
            var range = this.getRangeInBuffer();
            if ( range.last - this._bufferView.byteOffset > this._bufferView.byteLength ) {
                throw new Error( `glTF accessor ${index} (${this._count} elements) exceeds bufferView ${jaccessor.bufferView} (${this._bufferView.byteLength} bytes)` );
            }
        }
        else {
            this._bufferView = null;
        }

        // bufferView の無い accessor (仕様: 全要素 0 で初期化) と sparse accessor は、値を確定させた密な合成バッファを参照させる。
        // 読み手 (ModelContainer、3D Tiles ワーカ等) は通常の accessor と区別せずに読める
        if ( this._bufferView === null || jaccessor.sparse !== undefined ) {
            var sparse = (jaccessor.sparse !== undefined) ? Accessor._parseSparse( ctx, index, jaccessor.sparse, this._count, this._getDataSize() ) : null;
            this._bufferView = ctx.findDenseBufferView( index, this._count * this._getDataSize(), this._createDenseFiller( sparse ) );
            this._byteOffset = 0;
        }

        this._min = jaccessor.min ? jaccessor.min.slice() : null;
        this._max = jaccessor.max ? jaccessor.max.slice() : null;
    }


    /**
     * 対応する glTF オブジェクトでの索引を取得
     * @type {number}
     * @readonly
     */
    get index() { return this._index; }


    /**
     * 参照する gltf.BufferView インスタンスを取得
     * @type {mapray.gltf.BufferView}
     * @readonly
     */
    get bufferView() { return this._bufferView; }


    /**
     * データの型を取得
     * @type {string}
     * @readonly
     */
    get type() { return this._type; }


    /**
     * データ要素の型を取得
     * @type {number}
     * @readonly
     */
    get componentType() { return this._componentType; }


    /**
     * データの個数を取得
     * @type {number}
     * @readonly
     */
    get count() { return this._count; }


    /**
     * バッファビュー先頭からのバイトオフセットを取得
     * @type {number}
     * @readonly
     */
    get byteOffset() { return this._byteOffset; }


    /**
     * 正規化するか？
     * @type {boolean}
     * @readonly
     */
    get normalized() { return this._normalized; }


    /**
     * 座標の最小値
     * @type {?number[]}
     * @readonly
     */
    get min() { return this._min; }


    /**
     * 座標の最大値
     * @type {?number[]}
     * @readonly
     */
    get max() { return this._max; }


    /**
     * 1 要素のバイト数
     * @private
     */
    _getDataSize()
    {
        return Accessor._ComponentData[this._componentType].bytes * Accessor._NumComponents[this._type];
    }


    /**
     * 密な合成バッファ (0 で初期化済み) に、bufferView の値と sparse の置換を書き込む関数を生成する。
     * バッファを読み終えた後、バイトオーダーを書き換える前 (リトルエンディアンのまま) に呼ばれる。
     *
     * @param  {?object} sparse  {@link mapray.gltf.Accessor._parseSparse} の結果
     * @return {function(ArrayBuffer)}
     * @private
     */
    _createDenseFiller( sparse )
    {
        var source_view   = this._bufferView;
        var source_offset = this._byteOffset;
        var count         = this._count;
        var data_size     = this._getDataSize();
        var index         = this._index;

        return ( binary ) => {
            var dst = new Uint8Array( binary );

            if ( source_view !== null ) {
                var stride = (source_view.byteStride == 0) ? data_size : source_view.byteStride;
                var src = new Uint8Array( source_view.buffer.binary, source_view.byteOffset + source_offset );
                for ( var i = 0; i < count; ++i ) {
                    dst.set( src.subarray( i * stride, i * stride + data_size ), i * data_size );
                }
            }

            if ( sparse !== null ) {
                var indices = new DataView( sparse.indices_view.buffer.binary, sparse.indices_view.byteOffset + sparse.indices_offset );
                var values  = new Uint8Array( sparse.values_view.buffer.binary, sparse.values_view.byteOffset + sparse.values_offset );
                var getIndex = Accessor._ComponentData[sparse.indices_type].getcompo;
                var index_bytes = Accessor._ComponentData[sparse.indices_type].bytes;
                for ( var k = 0; k < sparse.count; ++k ) {
                    var target = getIndex.call( indices, k * index_bytes, true );
                    if ( target >= count ) {
                        throw new Error( `glTF accessor ${index} has a sparse index ${target} outside its ${count} elements` );
                    }
                    dst.set( values.subarray( k * data_size, (k + 1) * data_size ), target * data_size );
                }
            }
        };
    }


    /**
     * accessor.sparse を検査して読み出しに必要な値を返す
     *
     * @param  {mapray.gltf.Context} ctx
     * @param  {number} index      アクセサ索引 (エラーメッセージ用)
     * @param  {object} jsparse    glTF の accessor.sparse オブジェクト
     * @param  {number} count      accessor の要素数
     * @param  {number} data_size  1 要素のバイト数
     * @return {object}
     * @private
     */
    static
    _parseSparse( ctx, index, jsparse, count, data_size )
    {
        var jindices = jsparse.indices || {};
        var jvalues  = jsparse.values  || {};
        var sparse_count = jsparse.count;

        if ( !Number.isInteger( sparse_count ) || sparse_count < 1 || sparse_count > count ) {
            throw new Error( `glTF accessor ${index} has an invalid sparse count ${sparse_count}` );
        }
        if ( ![5121, 5123, 5125].includes( jindices.componentType ) ) {
            throw new Error( `glTF accessor ${index} has an invalid sparse indices componentType ${jindices.componentType}` );
        }
        if ( jindices.bufferView === undefined || jvalues.bufferView === undefined ) {
            throw new Error( `glTF accessor ${index} has sparse indices or values without a bufferView` );
        }

        var sparse = {
            count:          sparse_count,
            indices_type:   jindices.componentType,
            indices_view:   new BufferView( ctx, jindices.bufferView ),
            indices_offset: (jindices.byteOffset !== undefined) ? jindices.byteOffset : 0,
            values_view:    new BufferView( ctx, jvalues.bufferView ),
            values_offset:  (jvalues.byteOffset !== undefined) ? jvalues.byteOffset : 0,
        };

        var checks = [
            [sparse.indices_view, sparse.indices_offset, sparse_count * Accessor._ComponentData[jindices.componentType].bytes, "indices"],
            [sparse.values_view,  sparse.values_offset,  sparse_count * data_size, "values"],
        ];
        for ( var [view, offset, bytes, name] of checks ) {
            if ( !Number.isInteger( offset ) || offset < 0 || offset + bytes > view.byteLength ) {
                throw new Error( `glTF accessor ${index} sparse ${name} (${bytes} bytes at ${offset}) exceeds its bufferView (${view.byteLength} bytes)` );
            }
        }

        return sparse;
    }


    /**
     * バッファ内でのデータ範囲を取得
     *
     * @return {object}  データ範囲 = { first: 先頭オフセット, last: 末尾オフセット + 1 }
     */
    getRangeInBuffer()
    {
        var       view = this._bufferView;
        var compo_size = Accessor._ComponentData[this._componentType].bytes;

        var data_size = compo_size * Accessor._NumComponents[this._type];      // データのバイト数
        var    stride = (view.byteStride == 0) ? data_size : view.byteStride;  // ストライド

        var first_offset = this._byteOffset + view.byteOffset;            // バッファ内での先頭オフセット
        return {
            first: first_offset,
            last:  first_offset + stride * (this._count - 1) + data_size  // バッファ内での末尾オフセット + 1
        };
    }


    /**
     * バイトオーダーを修正
     *
     * @param  {mapray.BitVector} modmap  修正マップ
     */
    modifyByteOrder( modmap )
    {
        var compo_data = Accessor._ComponentData[this._componentType];

        var compo_bytes = compo_data.bytes;
        if ( compo_bytes == 1 || this._count == 0 ) {
            return;  // 1 バイト要素はバイトオーダーがないので処理しない
        }

        var   num_compos = Accessor._NumComponents[this._type];             // 属性の要素数
        var  byte_offset = this._byteOffset + this._bufferView.byteOffset;  // バッファ先頭からのバイト数
        var compo_stride = (this._bufferView.byteStride == 0) ?             // 要素単位のストライド
            num_compos : this._bufferView.byteStride / compo_bytes;

        var arraybuffer = this._bufferView.buffer.binary;
        var    dataview = new DataView( arraybuffer, byte_offset );
        // 長さを明示しないと、バッファ末尾の端数 (.bin の長さが要素の倍数でないファイル) で RangeError になる
        var  typedarray = new compo_data.typedarray( arraybuffer, byte_offset, (this._count - 1) * compo_stride + num_compos );
        var    getCompo = compo_data.getcompo;  // DataView データ取得関数

        var compo_shorts = compo_bytes / 2;  // 1 要素の short 数
        var short_offset = byte_offset / 2;  // バッファ先頭からの short 数
        var short_stride = compo_stride * compo_shorts;  // short 単位のストライド

        for ( var i = 0; i < this._count; ++i ) {
            var short_base_index = short_offset + i * short_stride;
            var compo_base_index = i * compo_stride;
            for ( var c = 0; c < num_compos; ++c ) {
                var short_index = short_base_index + c * compo_shorts;
                if ( modmap.getBit( short_index ) ) {
                    continue;  // すでに修正済みの要素なのでスキップ
                }

                var compo_index = compo_base_index + c;
                // リトルエンディアン (glTF 仕様) を想定して要素を読み込む
                var value = getCompo.call( dataview, compo_index * compo_bytes, true );
                // ネイティブエンディアン (WebGL 仕様) で要素を書き戻す
                typedarray[compo_index] = value;

                modmap.setBit( short_index, true );
            }
        }
    }


    /**
     * 範囲チェック
     *
     * @param  {number} first  バッファに対する開始位置
     * @param  {number} last   バッファに対する終了位置 + 1
     * @return {boolean}       最初のバイトが範囲に含まれるか？
     */
    isIncluded( first, last )
    {
        var byte_offset = this._byteOffset + this._bufferView.byteOffset;
        return (first <= byte_offset) && (byte_offset < last);
    }


    /**
     * バッファ分割用の再構築処理
     *
     * @param {mapray.gltf.Buffer} buffer  部分バッファ
     * @param {number}             first   元バッファに対する buffer の開始位置
     */
    rebuildBySplitter( buffer, first )
    {
        this._index = -1;

        // 元バッファ先頭からのデータのバイト位置
        var old_byte_offset = this._byteOffset + this._bufferView.byteOffset;

        // 部分バッファ先頭からのデータのバイト位置
        this._byteOffset = old_byte_offset - first;

        // bufferView を部分バッファと一致するように更新
        this._bufferView.rebuildBySplitter( buffer );
    }

}


Accessor._NumComponents = {
    'SCALAR': 1,
    'VEC2':   2,
    'VEC3':   3,
    'VEC4':   4,
    'MAT2':   4,
    'MAT3':   9,
    'MAT4':  16
};


Accessor._ComponentData = {
    5120: { bytes: 1, getcompo: DataView.prototype.getInt8,    typedarray: Int8Array    },   // BYTE
    5121: { bytes: 1, getcompo: DataView.prototype.getUint8,   typedarray: Uint8Array   },   // UNSIGNED_BYTE
    5122: { bytes: 2, getcompo: DataView.prototype.getInt16,   typedarray: Int16Array   },   // SHORT
    5123: { bytes: 2, getcompo: DataView.prototype.getUint16,  typedarray: Uint16Array  },   // UNSIGNED_SHORT
    5125: { bytes: 4, getcompo: DataView.prototype.getUint32,  typedarray: Uint32Array  },   // UNSIGNED_INT
    5126: { bytes: 4, getcompo: DataView.prototype.getFloat32, typedarray: Float32Array }    // FLOAT
};


export default Accessor;
