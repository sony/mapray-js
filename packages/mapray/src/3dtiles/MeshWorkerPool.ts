// @ts-ignore: ビルド済みのワーカ (JS) に型宣言が無い
import LoadWorker from "../worker/dist/3dtiles/MeshLoader.js";
import draco_wasm_base64 from "../wasm/draco_decoder.wasm";
import bc1_wasm_base64 from "../wasm/bc1.wasm";
import etc2_wasm_base64 from "../wasm/etc2.wasm";


/**
 * メッシュ解析ワーカの池。ワーカの生成・停止とスレッド数の変更、ワーカごとの空き / 実行中の管理、
 * 要求の送信と応答の受け口を受け持つ。どの要求を渡すかは `dispatch` に任せる。
 * @internal
 */
class MeshWorkerPool {

    private _tasks: MeshWorkerPool.Task[];

    /** 目標のワーカ本数 (減らした直後は処理中のワーカが一時的に超過する) */
    private _thread_count: number;

    private _next_thread_id: number;

    /** createObjectURL で作った Blob URL (停止時に revoke) */
    private _worker_blob_urls: string[];

    private _dispatch: MeshWorkerPool.Dispatch;


    /**
     * @param thread_count  ワーカの本数
     * @param dispatch  空いたワーカに次の要求を渡す
     */
    constructor( thread_count: number, dispatch: MeshWorkerPool.Dispatch )
    {
        this._tasks = [];
        this._thread_count = thread_count;
        this._next_thread_id = 0;
        this._worker_blob_urls = [];
        this._dispatch = dispatch;

        for ( let i = 0; i < thread_count; ++i ) {
            this._tasks.push( this._createTask() );
        }
    }


    private _createTask(): MeshWorkerPool.Task
    {
        // wasm は worker に埋め込まずこのグローバルで渡す (埋め込むと main 内で 2 重になる)。
        // 名前は worker/rollup.config.js と揃える。
        const wasm_prelude = `self.__mapray_draco_wasm_base64=${JSON.stringify( draco_wasm_base64 )};\n`
                           + `self.__mapray_bc1_wasm_base64=${JSON.stringify( bc1_wasm_base64 )};\n`
                           + `self.__mapray_etc2_wasm_base64=${JSON.stringify( etc2_wasm_base64 )};\n`;

        const blob_url = URL.createObjectURL( new Blob( [wasm_prelude, LoadWorker], { type: "text/javascript" } ) );
        this._worker_blob_urls.push( blob_url );
        return {
            worker: new Worker( blob_url ),
            blob_url,
            thread_id: this._next_thread_id++,
            status: "NONE",
            retiring: false,
        };
    }


    private _retireTask( task: MeshWorkerPool.Task )
    {
        task.worker.terminate();
        this._tasks = this._tasks.filter( t => t !== task );

        if ( typeof URL.revokeObjectURL === "function" ) {
            URL.revokeObjectURL( task.blob_url );
        }
        this._worker_blob_urls = this._worker_blob_urls.filter( url => url !== task.blob_url );
    }


    /**
     * 全ワーカを停止する
     */
    dispose()
    {
        for ( const task of this._tasks ) {
            task.worker.terminate();
        }
        this._tasks = [];

        if ( typeof URL.revokeObjectURL === "function" ) {
            for ( const url of this._worker_blob_urls ) {
                URL.revokeObjectURL( url );
            }
        }
        this._worker_blob_urls = [];
    }


    /**
     * 待機中のワーカに要求を渡す
     */
    assignIdle()
    {
        for ( const task of this._tasks ) {
            if ( task.status === "NONE" ) {
                this._assign( task );
            }
        }
    }


    /**
     * 手元の要求を終えたワーカを次の要求へ回す。停止待ちのワーカはここで停止する
     */
    release( task: MeshWorkerPool.Task )
    {
        this._assign( task );
    }


    /**
     * 渡せる要求が無ければ待機に戻す (戻さないと LOADING のまま漏れる)
     */
    private _assign( task: MeshWorkerPool.Task )
    {
        if ( task.retiring ) {
            this._retireTask( task );
            return;
        }

        if ( !this._dispatch( task ) ) {
            task.status = "NONE";
        }
    }


    /**
     * task を実行中にし、要求 1 件の応答の受け口を設定する。応答かワーカ内の例外のどちらかが届く
     *
     * @param on_reply  ワーカからの応答
     * @param on_error  ワーカ内で捕捉されなかった例外 (応答は来ない)
     */
    begin( task: MeshWorkerPool.Task, on_reply: ( data: MeshWorkerPool.Reply ) => void, on_error: () => void )
    {
        task.status = "LOADING";
        task.worker.onerror = () => {
            on_error();
        };
        task.worker.onmessage = ( event: MessageEvent<MeshWorkerPool.Reply> ) => {
            on_reply( event.data );
        };
    }


    /**
     * task のワーカへ要求を送る
     */
    post( task: MeshWorkerPool.Task, message: object, transfer: Transferable[] )
    {
        task.worker.postMessage( message, transfer );
    }


    /**
     * @returns 使用するスレッド数 (目標値。減らした直後に処理中のワーカが残っていても数えない)
     */
    getThreadCount()
    {
        return this._thread_count;
    }


    /**
     * 使用するスレッド数を変更する。
     *
     * 増やした分のワーカはすぐに要求を受け取る。減らした分のうち待機中の
     * ワーカはすぐに停止し、処理中のワーカは手元の要求を最後まで処理してから
     * 停止する (処理中の要求は捨てない)。
     *
     * @param count  スレッド数 (1 未満は 1 として扱う)
     */
    setThreadCount( count: number )
    {
        count = Math.max( 1, Math.floor( count ) );
        this._thread_count = count;

        let active = this._tasks.filter( task => !task.retiring ).length;

        // 停止待ちのワーカは作り直すより呼び戻すほうが安い
        for ( const task of this._tasks ) {
            if ( active >= count ) {
                break;
            }
            if ( task.retiring ) {
                task.retiring = false;
                ++active;
            }
        }

        const added: MeshWorkerPool.Task[] = [];
        for ( ; active < count; ++active ) {
            const task = this._createTask();
            this._tasks.push( task );
            added.push( task );
        }

        // 待機中のワーカから先に減らす
        for ( const task of this._tasks.filter( t => !t.retiring && t.status === "NONE" ) ) {
            if ( active <= count ) {
                break;
            }
            this._retireTask( task );
            --active;
        }
        for ( const task of this._tasks ) {
            if ( active <= count ) {
                break;
            }
            if ( !task.retiring ) {
                task.retiring = true;
                --active;
            }
        }

        for ( const task of added ) {
            this._assign( task );
        }
    }

}



namespace MeshWorkerPool {


/**
 * 空いた task に次の要求を渡す。渡した ({@link MeshWorkerPool.begin} を呼んだ) ときは true を返す。
 */
export type Dispatch = ( task: Task ) => boolean;


/** ワーカからの応答 (model_data / texture_info / properties / copyright、または error) */
// eslint-disable-next-line
export type Reply = any;


export type TaskStatus = "NONE" | "LOADING";


export interface Task {
    worker: Worker;

    /** worker の生成元 (停止時に revoke) */
    blob_url: string;

    thread_id: number;

    status: TaskStatus;

    /** 手元の要求が終わったら停止する (スレッド数を減らしたときの超過分) */
    retiring: boolean;
}


} // namespace MeshWorkerPool



export default MeshWorkerPool;
