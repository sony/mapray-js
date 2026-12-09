import { LogLevel, type LogItem } from "./MaprayError";


/**
 * Mapray のログ (エラー・警告・情報) をアプリケーションへ配信するロガー
 *
 * - 重複ログの抑制は呼び出し元の責務とし、本クラスでは間引きを行わない。
 * - フレーム描画中・pick の実行中・Scene ファイル v2 の時計とアニメーションがトラックを反映する間、またはリスナー実行中に記録されたログはいったんキューに保留し、それぞれの終了後にまとめて配信する。
 * - リスナー内からさらにログが記録される再帰的な連鎖については、ネスト深度が {@link Logger.MAX_NESTING} を超えた分を破棄する。
 * - リスナーが未登録の場合は、`level` に応じて `console` へ出力する。
 *
 * @internal
 */
class Logger {

    private readonly _listeners: (( item: LogItem ) => void)[] = [];

    private _buffering = false;

    private _dispatching = false;

    private _pending: LogItem[] = [];

    /** `_pending` 内の各ログの再帰ネスト深度 (通常のログは 0、深度 d のログ配信中にリスナー内で発生したログは d + 1) */
    private _pending_depths: number[] = [];

    /** 現在配信中のログの再帰ネスト深度 */
    private _dispatch_depth = 0;

    private _reported_nesting = false;


    /** 同一リスナーが複数回登録されても、各ログの配信は 1 回のみ行う */
    addListener( listener: ( item: LogItem ) => void ): void
    {
        if ( !this._listeners.includes( listener ) ) this._listeners.push( listener );
    }


    removeListener( listener: ( item: LogItem ) => void ): void
    {
        const index = this._listeners.indexOf( listener );
        if ( index >= 0 ) this._listeners.splice( index, 1 );
    }


    log( item: LogItem ): void
    {
        const depth = this._dispatching ? this._dispatch_depth + 1 : 0;
        if ( depth > Logger.MAX_NESTING ) {
            // リスナーがログ受信のたびに新たなログを出力すると無限再帰になるため、上限を超えた分は破棄する
            if ( !this._reported_nesting ) {
                this._reported_nesting = true;
                console.error( `mapray: logs made inside log listeners nested more than ${Logger.MAX_NESTING} levels deep are dropped; a listener may be logging every log it receives` );
            }
            return;
        }
        this._pending.push( item );
        this._pending_depths.push( depth );
        if ( !this._buffering ) this._flush();
    }


    /** フレーム描画を開始する。前フレームが例外で中断し未配信のログが残っている場合は先にフラッシュする */
    beginFrame(): void
    {
        this._buffering = false;
        this._flush();
        this._buffering = true;
    }


    /** フレーム描画を終了し、保留中のログを配信する */
    endFrame(): void
    {
        this._buffering = false;
        this._flush();
    }


    /**
     * `action` の実行中に記録されたログを保留し、`action` の終了後 (例外で終わった場合を含む) に配信する。
     * フレーム描画中に呼ばれた場合は保留を解かず、フレーム終了時に配信する
     */
    runBuffered<T>( action: () => T ): T
    {
        const outer_buffering = this._buffering;
        this._buffering = true;
        try {
            return action();
        }
        finally {
            this._buffering = outer_buffering;
            if ( !outer_buffering ) this._flush();
        }
    }


    private _flush(): void
    {
        // リスナー内で記録されたログは外側のループで順次配信する
        if ( this._dispatching ) return;
        this._dispatching = true;
        // 1 件ずつ shift() すると O(N^2) になるため、処理済みインデックスまで最後に一括削除する
        let head = 0;
        try {
            while ( head < this._pending.length ) {
                this._dispatch_depth = this._pending_depths[head];
                this._dispatch( this._pending[head++] );
            }
        }
        finally {
            this._pending.splice( 0, head );
            this._pending_depths.splice( 0, head );
            this._dispatching = false;
            this._dispatch_depth = 0;
        }
    }


    private _dispatch( item: LogItem ): void
    {
        if ( this._listeners.length === 0 ) {
            const text = "mapray: " + item.message;
            switch ( item.level ) {
            case LogLevel.ERROR:   console.error( text ); break;
            case LogLevel.WARNING: console.warn( text ); break;
            default:               console.info( text ); break;
            }
            return;
        }
        for ( const listener of this._listeners.slice() ) {
            // 先行リスナーの実行中に登録解除されたリスナーはスキップする
            if ( !this._listeners.includes( listener ) ) continue;
            try {
                listener( item );
            }
            catch ( error ) {
                // リスナー例外を再度ログ配信に流すと無限ループになるため console.error に直接出力する
                console.error( "mapray: a log listener threw an exception", error );
            }
        }
    }

}


namespace Logger {

/** リスナー内で発生したログの再帰配信を許容する最大ネスト深度 */
export const MAX_NESTING = 16;

} // namespace Logger


export default Logger;
