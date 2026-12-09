import Device from "../gpu/Device";
import WasmTool from "../WasmTool";
import { transcodeKtx2 } from "./Ktx2Transcode";
import basis_factory from "../wasm/basis_transcoder.js";
import basis_base64 from "../wasm/basis_transcoder.wasm";
import Ktx2Worker from "../worker/dist/ktx2/Ktx2Worker.js";


// 2048² の変換は 10〜70 ms かかるので、ワーカで行う。本数の上限は 3D Tiles のワーカ既定数と同じ 4、CPU 数が取れなければ 2
const MAX_WORKERS = 4;
// 1 モデルのテクスチャは数十 ms 間隔で続くので 5 秒は空かない。空いたら止めて wasm のヒープ (1 本 10 MB 級) を返す
const IDLE_TIMEOUT_MS = 5000;

const transcoders = new WeakMap();

/** 圧縮の種類を選ぶオプション ({@link mapray.Device#selectTextureCompression}) */
const COMPRESSION_OPTION = Object.freeze( { srgb: true } );


/**
 * KHR_texture_basisu (KTX2 + Basis Universal) の画像を GPU 圧縮テクスチャフォーマットへトランスコードする
 *
 * 出力フォーマットは、GPU が sRGB のフォーマットまで対応している圧縮の種類 ({@link mapray.Device#selectTextureCompression}) から決める。
 * BC なら BC1 / BC3、ETC2 なら ETC2 / EAC、どちらも使えなければ非圧縮 RGBA8 ピクセルデータ (ミップマップは generateMipmap で生成) とする。
 * 色空間はマテリアル側の用途で決まるため、ここではリニアフォーマットを返し Texture 側で sRGB フォーマットへ読み替える。
 * トランスコードは Web Worker で実行し、Worker が利用できない環境 (blob: が CSP で禁止されている場合など) ではメインスレッドへフォールバックする。
 *
 * @memberof mapray.gltf
 * @private
 */
class Ktx2Transcoder
{

    /**
     * @param {mapray.GLEnv} glenv
     */
    constructor( glenv )
    {
        this._glenv = glenv;
        // undefined はまだ選んでいない
        this._compression = undefined;
    }


    /**
     * glenv のトランスコーダを取得する (glenv ごとに 1 インスタンス)
     *
     * KTX2 を含まない glTF でも呼ばれ、WebGPU ではデバイスを付ける前にも呼ばれうるので、ここでは圧縮を選ばない。
     *
     * @param {mapray.GLEnv} glenv
     * @return {Ktx2Transcoder}
     */
    static of( glenv )
    {
        let transcoder = transcoders.get( glenv );
        if ( transcoder === undefined ) {
            transcoder = new Ktx2Transcoder( glenv );
            transcoders.set( glenv, transcoder );
        }
        return transcoder;
    }


    /** トランスコード可能な環境か (WebAssembly が無効な環境ではコア画像へフォールバックする) */
    get supported() { return typeof WebAssembly === "object"; }


    /**
     * いずれかの GPU 圧縮フォーマットが利用可能か (false の場合はすべて非圧縮 RGBA8 ピクセルデータへ変換される)
     *
     * 最初の {@link transcode} が圧縮を選ぶまでは false。
     */
    get compresses() { return this._compression != null; }


    /** {@link compresses} が false のときの原因の句 */
    get no_compression_cause() { return Device.describeNoTextureCompression( COMPRESSION_OPTION ); }


    /** Worker が利用できずメインスレッドでトランスコードしているか */
    get transcodes_on_main_thread() { return pool.workers_unusable; }


    /**
     * KTX2 のバイナリデータをトランスコードする
     *
     * 最初の呼び出しで圧縮の種類を選ぶ。WebGPU でデバイスを付ける前は `glenv.device` の例外で reject し、次の呼び出しで選び直す。
     *
     * @param  {Uint8Array} bytes
     * @return {Promise<mapray.Texture.CompressedData | mapray.Texture.PixelData>}  破損データや非対応フォーマットの場合は reject
     */
    async transcode( bytes )
    {
        if ( this._compression === undefined ) {
            this._compression = this._glenv.device.selectTextureCompression( COMPRESSION_OPTION );
        }
        return pool.transcode( bytes, this._compression );
    }


    /** @private ユニットテストで Worker を差し替えるために、既存の Worker とアイドルタイマーを破棄する */
    static resetWorkers()
    {
        pool.reset();
    }

}


/** メインスレッドでトランスコードする (Worker 非対応時および Worker 起動失敗時のフォールバック) */
let basis_module_promise = undefined;

function transcodeInline( bytes, compression )
{
    if ( basis_module_promise === undefined ) {
        // 失敗した Promise はそのまま保持する (同じ wasm なので再生成しても同じ結果)
        basis_module_promise = WasmTool.createEmObjectByBese64( basis_base64, basis_factory )
            .then( basis => { basis.initializeBasis(); return basis; } );
    }
    return basis_module_promise.then( basis => transcodeKtx2( basis, bytes, compression ) );
}


/**
 * 変換ワーカの組 (ページで 1 つ)
 *
 * ワーカは最初の要求で作り、要求が無くなって IDLE_TIMEOUT_MS 経てば止める。
 * ワーカが作れない、または 1 件も返さずに異常終了したら、以後はこのスレッドで変換する。
 * @private
 */
class Ktx2WorkerPool
{

    constructor()
    {
        this._slots = [];           // { worker, blob_url, busy, served }
        this._pending = new Map();  // id → { slot, bytes, compression, resolve, reject }
        this._next_id = 1;
        this._idle_timer = undefined;
        this._workers_unusable = typeof Worker === "undefined";
    }


    get workers_unusable() { return this._workers_unusable; }


    transcode( bytes, compression )
    {
        if ( this._workers_unusable ) {
            return transcodeInline( bytes, compression );
        }
        if ( this._idle_timer !== undefined ) {
            clearTimeout( this._idle_timer );
            this._idle_timer = undefined;
        }
        let slot;
        try {
            slot = this._acquire();
        }
        catch ( error ) {
            this._workers_unusable = true;
            return transcodeInline( bytes, compression );
        }
        return new Promise( ( resolve, reject ) => {
            const id = this._next_id++;
            // glb の bufferView は親のバッファを指すので、転送する前に写す (転送元は切り離される)
            const payload = new Uint8Array( bytes );
            try {
                slot.worker.postMessage( { id, bytes: payload, compression }, [ payload.buffer ] );
            }
            catch ( error ) {
                reject( error );
                this._armIdleTimer();
                return;
            }
            this._pending.set( id, { slot, bytes, compression, resolve, reject } );
            slot.busy += 1;
        } );
    }


    reset()
    {
        if ( this._idle_timer !== undefined ) {
            clearTimeout( this._idle_timer );
        }
        this._retireAll();
        this._pending.clear();
        this._workers_unusable = typeof Worker === "undefined";
    }


    /** @private 最も空いているワーカ (上限までは新しく作る) */
    _acquire()
    {
        const limit = Math.min( MAX_WORKERS, ( typeof navigator !== "undefined" && navigator.hardwareConcurrency ) || 2 );
        let slot = this._slots.length < limit ? undefined : this._slots[0];
        for ( const candidate of this._slots ) {
            if ( candidate.busy === 0 ) { return candidate; }
            if ( slot !== undefined && candidate.busy < slot.busy ) { slot = candidate; }
        }
        return slot ?? this._spawn();
    }


    /** @private */
    _spawn()
    {
        // ワーカのバンドルは wasm を持たず、このグローバル経由で受け取る (worker/rollup.config.js の wasmFromHost と対)
        const prelude = `self.__mapray_basis_wasm_base64=${JSON.stringify( basis_base64 )};\n`;
        const blob_url = URL.createObjectURL( new Blob( [ prelude, Ktx2Worker ], { type: "text/javascript" } ) );
        let worker;
        try {
            worker = new Worker( blob_url );
        }
        catch ( error ) {
            revokeObjectURL( blob_url );
            throw error;
        }
        const slot = { worker, blob_url, busy: 0, served: 0 };
        worker.onmessage = event => this._settle( event.data.id, event.data );
        worker.onerror = worker.onmessageerror = event => this._onWorkerFailure( slot, event );
        this._slots.push( slot );
        return slot;
    }


    /** @private ワーカが異常終了すると応答は来ない。待っている要求を引き取り、1 件も返していないワーカならこのスレッドへ切り替える */
    _onWorkerFailure( slot, event )
    {
        const entries = [];
        for ( const [ id, entry ] of this._pending ) {
            if ( entry.slot === slot ) {
                this._pending.delete( id );
                entries.push( entry );
            }
        }
        this._retire( slot );
        if ( slot.served === 0 ) {
            this._workers_unusable = true;
            for ( const entry of entries ) {
                transcodeInline( entry.bytes, entry.compression ).then( entry.resolve, entry.reject );
            }
        }
        else {
            const message = ( event && event.message ) || "KTX2 worker failed";
            for ( const entry of entries ) {
                entry.reject( new Error( message ) );
            }
        }
        this._armIdleTimer();
    }


    /** @private */
    _settle( id, data )
    {
        const entry = this._pending.get( id );
        if ( entry === undefined ) { return; }
        this._pending.delete( id );
        entry.slot.busy -= 1;
        entry.slot.served += 1;
        if ( data.error !== undefined ) {
            entry.reject( new Error( data.error ) );
        }
        else {
            entry.resolve( data.image );
        }
        this._armIdleTimer();
    }


    /** @private */
    _armIdleTimer()
    {
        if ( this._pending.size === 0 && this._slots.length > 0 && this._idle_timer === undefined ) {
            this._idle_timer = setTimeout( () => { this._idle_timer = undefined; this._retireAll(); }, IDLE_TIMEOUT_MS );
        }
    }


    /** @private */
    _retire( slot )
    {
        slot.worker.terminate();
        revokeObjectURL( slot.blob_url );
        this._slots = this._slots.filter( s => s !== slot );
    }


    /** @private */
    _retireAll()
    {
        for ( const slot of this._slots.slice() ) {
            this._retire( slot );
        }
    }

}


function revokeObjectURL( url )
{
    if ( typeof URL.revokeObjectURL === "function" ) {
        URL.revokeObjectURL( url );
    }
}


const pool = new Ktx2WorkerPool();


export default Ktx2Transcoder;
