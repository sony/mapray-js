// @ts-ignore: ビルド済みのワーカ (JS) に型宣言が無い
import LoadWorker from "../worker/dist/splat/SplatLoader.js";
import spz_wasm_base64 from "../wasm/spz.wasm";
import { LogCode, LogLevel, MaprayError } from "../MaprayError";
import type { SplatData } from "./SplatData";
import type { SplatFileFormat, SplatLoadRequest, SplatLoadResponse } from "./SplatWorkerProtocol";


/** worker への要求と、その結果の受け取り先 */
interface Job {
    request: SplatLoadRequest;
    resolve: ( data: SplatData ) => void;
    reject:  ( error: unknown ) => void;
    /** 解決か拒否を済ませた (取り消された要求は worker の返事を待たずに拒否する) */
    settled: boolean;
    /** `signal` の監視をやめる */
    detach?: () => void;
}


/**
 * splat の読み込み worker
 *
 * worker は最初の要求で 1 本だけ起動し、要求は順に処理される。SPZ のデコーダ (WASM) の初期化を 1 回で済ませるため。
 * worker には要求を 1 つずつ送る。待っている要求は、取り消せば worker に送らずに済む。
 *
 * @internal
 */
class SplatWorkerClient {

    /**
     * ファイルを内部表現にする
     *
     * `signal` で取り消すと、`signal.reason` で拒否される。worker が読んでいる最中なら、読み終えた結果を捨てる。
     *
     * @param buffer - ファイル全体。worker へ移すので、worker に送った後は呼び出し側で使えなくなる
     */
    load( format: SplatFileFormat, buffer: ArrayBuffer, max_sh_degree: number, signal?: AbortSignal ): Promise<SplatData>
    {
        return new Promise<SplatData>( ( resolve, reject ) => {
            if ( signal?.aborted ) {
                reject( signal.reason );
                return;
            }
            const job: Job = {
                request: { id: this._next_id++, format, buffer, max_sh_degree },
                resolve,
                reject,
                settled: false,
            };
            if ( signal !== undefined ) {
                const onAbort = () => {
                    const index = this._queue.indexOf( job );
                    if ( index >= 0 ) this._queue.splice( index, 1 );
                    this._settle( job, () => reject( signal.reason ) );
                };
                signal.addEventListener( "abort", onAbort, { once: true } );
                job.detach = () => signal.removeEventListener( "abort", onAbort );
            }
            this._queue.push( job );
            this._dispatch();
        } );
    }


    /** worker を止める。処理中と待っている要求は失敗になる */
    terminate(): void
    {
        this._worker?.terminate();
        this._worker = null;
        if ( this._blob_url !== null ) {
            URL.revokeObjectURL( this._blob_url );
            this._blob_url = null;
        }
        this._failAll( new MaprayError( LogCode.MISSING_CAPABILITY, "the splat loader worker was terminated",
                                        { level: LogLevel.ERROR, feature: "Worker" } ) );
    }


    /** worker が空いていれば、次の要求を送る */
    private _dispatch(): void
    {
        if ( this._running !== null ) return;
        const job = this._queue.shift();
        if ( job === undefined ) return;

        // worker を作れない (CSP で blob の worker が禁じられているなど) ときや送れないときも、例外でなく失敗の Promise で返す
        try {
            const worker = this._acquire();
            this._running = job;
            worker.postMessage( job.request, [ job.request.buffer ] );
        }
        catch ( error ) {
            this._running = null;
            this._settle( job, () => job.reject( error ) );
            this._dispatch();
        }
    }


    private _acquire(): Worker
    {
        if ( this._worker !== null ) return this._worker;

        // wasm は worker に埋め込まずこのグローバルで渡す (埋め込むと main 内で 2 重になる)
        const wasm_prelude = `self.__mapray_spz_wasm_base64=${JSON.stringify( spz_wasm_base64 )};\n`;
        const blob_url = URL.createObjectURL( new Blob( [ wasm_prelude, LoadWorker ], { type: "text/javascript" } ) );
        const worker = new Worker( blob_url );
        worker.onmessage = ( event: MessageEvent<SplatLoadResponse> ) => {
            const response = event.data;
            const job = this._running;
            if ( job === null || job.request.id !== response.id ) return;
            this._running = null;
            if ( response.ok ) this._settle( job, () => job.resolve( response.data ) );
            else {
                const { code, message, feature } = response.error;
                this._settle( job, () => job.reject( new MaprayError( code, message, { level: LogLevel.ERROR, feature } ) ) );
            }
            this._dispatch();
        };
        worker.onerror = event => {
            this._failAll( new MaprayError( LogCode.MISSING_CAPABILITY, `the splat loader worker failed: ${event.message}`,
                                            { level: LogLevel.ERROR, feature: "Worker" } ) );
            // 起動時のスクリプトのエラーで止まった worker は、次の要求にも返事をしない。次の読み込みで作り直す
            this.terminate();
        };
        this._worker   = worker;
        this._blob_url = blob_url;
        return worker;
    }


    private _failAll( error: MaprayError ): void
    {
        const jobs = this._running !== null ? [ this._running, ...this._queue ] : [ ...this._queue ];
        this._running = null;
        this._queue.length = 0;
        for ( const job of jobs ) this._settle( job, () => job.reject( error ) );
    }


    /** 要求を 1 回だけ解決か拒否する */
    private _settle( job: Job, settle: () => void ): void
    {
        if ( job.settled ) return;
        job.settled = true;
        job.detach?.();
        settle();
    }


    private _worker: Worker | null = null;
    private _blob_url: string | null = null;
    private _next_id = 1;
    private readonly _queue: Job[] = [];
    /** worker に送って返事を待っている要求 */
    private _running: Job | null = null;

}


/** 全 viewer で共有する読み込み worker */
export const splat_worker_client = new SplatWorkerClient();


export default SplatWorkerClient;
