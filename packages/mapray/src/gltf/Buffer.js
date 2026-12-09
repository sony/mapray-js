/**
 * glTF の buffer に対応
 * @memberof mapray.gltf
 * @private
 */
class Buffer {

    /**
     * @param {mapray.gltf.Context} [ctx]    読み込みコンテキスト
     * @param {number}              [index]  buffers 索引
     */
    constructor( ctx, index )
    {
        if ( ctx === undefined ) {
            // 引数なし構築 (特殊インスタンス用)
            this._index      = -1;
            this._byteLength = 0;
            this._uri        = null;
            this._binary     = null;
            this._binary_promise = Promise.resolve();
        }
        else {
            this._index = index;

            // glTF の buffer オブジェクト (specification/2.0/schema/buffer.schema.json)
            var jbuffer = ctx.gjson.buffers[index];
            if ( !jbuffer || !Number.isInteger( jbuffer.byteLength ) || jbuffer.byteLength < 0 ) {
                throw new Error( `glTF buffer ${index} is missing or has an invalid byteLength` );
            }

            this._byteLength = jbuffer.byteLength;

            if ( jbuffer.uri !== undefined ) {
                ctx.onStartLoadBuffer();
                this._binary_promise = ctx.loadBinary( jbuffer.uri )
                .then( buffer => {
                        // 仕様 (Buffers): 参照先のバイト長は byteLength 以上でなければならない
                        if ( !( buffer instanceof ArrayBuffer ) || buffer.byteLength < this._byteLength ) {
                            throw new Error( `glTF buffer ${index}: ${buffer?.byteLength} bytes is shorter than byteLength ${this._byteLength}` );
                        }
                        // バイナリデータの取得に成功
                        this._binary = buffer;
                        ctx.onFinishLoadBuffer();
                } )
                .catch( error => {
                        // バイナリデータの取得に失敗 (load() の reject でも知らせる)
                        if ( !ctx.has_logger ) {
                            console.error( error );
                        }
                        ctx.onFinishLoadBuffer( error );
                } );
            }
            else {
                this._uri = null;
                this._binary = ctx.getBinary( index );
                // uri の無い buffer は GLB の BIN chunk (buffers[0] のみ) が実体。無ければ後段が undefined を読む
                if ( !this._binary ) {
                    throw new Error( `glTF buffer ${index} has no uri and no BIN chunk` );
                }
                // 仕様 (GLB-stored Buffer): BIN chunk の長さは buffer の byteLength 以上でなければならない
                if ( this._binary.byteLength < this._byteLength ) {
                    throw new Error( `glTF buffer ${index}: the BIN chunk (${this._binary.byteLength} bytes) is shorter than byteLength ${this._byteLength}` );
                }
                this._binary_promise = Promise.resolve();
            }
        }
    }


    /**
     * 対応する glTF オブジェクトでの索引を取得
     * @type {number}
     * @readonly
     */
    get index() { return this._index; }


    /**
     * バイナリデータ
     * @type {ArrayBuffer}
     * @readonly
     */
    get binary() { return this._binary; }


    /**
     * バイナリデータのバイト数を取得
     * @type {number}
     * @readonly
     */
    get byteLength() { return this._byteLength; }


    /**
     * バイナリデータの到着を待つ Promise
     *
     * 失敗も resolve するので、待った後に binary の有無で判定する。
     *
     * @type {Promise}
     * @readonly
     */
    get binaryPromise() { return this._binary_promise; }


    /**
     * 0 で埋めたバッファを生成 (glTF の buffers に無い合成バッファ)
     *
     * @param  {number} index        Context 内で他と重ならない索引
     * @param  {number} byte_length  バイト数
     * @return {mapray.gltf.Buffer}
     */
    static
    createZeroFilled( index, byte_length )
    {
        var buffer = new Buffer();

        buffer._index      = index;
        buffer._byteLength = byte_length;
        buffer._binary     = new ArrayBuffer( byte_length );
        buffer._binary_promise = Promise.resolve();

        return buffer;
    }


    /**
     * 部分バッファを生成
     *
     * @param  {number} first  最初のバイト位置
     * @param  {number} last   最後のバイト位置 + 1
     * @return {mapray.gltf.Buffer}  部分バッファ
     */
    createSubBuffer( first, last )
    {
        var subBuffer = new Buffer();

        subBuffer._byteLength = last - first;
        subBuffer._binary     = this._binary.slice( first, last );

        return subBuffer;
    }

}


export default Buffer;
