import type GpuTimings from "../GpuTimings";
import type WebGL2Device from "./WebGL2Device";


/**
 * WebGL2 の GPU 時間の計測 (`EXT_disjoint_timer_query_webgl2`)
 *
 * `begin` から `end` までを `TIME_ELAPSED_EXT` のクエリ 1 本で測り、結果が読めるようになったものを
 * {@link collect} で返す。
 *
 * @internal
 */
class WebGL2GpuTimings implements GpuTimings {

    /**
     * @param gl  - コンテキスト
     * @param ext - {@link WebGL2Device} が取得した拡張。`null` なら何も測らない
     */
    constructor( gl:  WebGL2RenderingContext,
                 ext: WebGL2Device.EXT_disjoint_timer_query_webgl2 | null )
    {
        this._gl  = gl;
        this._ext = ext;
    }


    /** `TIME_ELAPSED_EXT` は同時に 1 本しか測れないので、進行中のクエリがあるときは `false` (入れ子は測らない) */
    begin( label: string ): boolean
    {
        if ( this._ext === null || this._active !== null ) {
            return false;
        }

        const query = this._gl.createQuery();
        if ( !query ) {
            return false;
        }

        this._gl.beginQuery( this._ext.TIME_ELAPSED_EXT, query );
        this._active = { label, query };
        return true;
    }


    /** 同じラベルのクエリが進行中のときだけ閉じる */
    end( label: string ): void
    {
        if ( this._ext === null || this._active === null || this._active.label !== label ) {
            return;
        }

        this._gl.endQuery( this._ext.TIME_ELAPSED_EXT );
        this._pending.push( this._active );
        this._active = null;
    }


    collect(): ReadonlyMap<string, number> | null
    {
        // begin() と end() の間で例外が起きるとクエリが進行中のまま残り、以降の begin() が
        // 全部失敗して計測が止まる。フレームの最初に呼ばれるここで回収して復帰させる
        this._discardActiveQuery();

        const out = new Map<string, number>();
        if ( this._ext === null ) {
            return out;
        }

        // disjoint 区間 (GPU のクロック変更・コンテキスト切替など) を跨いだ計測は
        // GPU 側で無効化されるため、保留中のクエリを全部捨てる
        if ( this._gl.getParameter( this._ext.GPU_DISJOINT_EXT ) ) {
            this.clear();
            return null;
        }

        for ( let i = 0; i < this._pending.length; ) {
            const item = this._pending[i];
            if ( !this._gl.getQueryParameter( item.query, this._gl.QUERY_RESULT_AVAILABLE ) ) {
                ++i;
                continue;
            }

            const elapsed_nanos = this._gl.getQueryParameter( item.query, this._gl.QUERY_RESULT );
            out.set( item.label, Number( elapsed_nanos ) / 1000000.0 );
            this._gl.deleteQuery( item.query );
            this._pending.splice( i, 1 );
        }
        return out;
    }


    clear(): void
    {
        this._discardActiveQuery();
        // 保留中のクエリは endQuery() 済みなので、そのまま解放してよい
        for ( const item of this._pending ) {
            this._gl.deleteQuery( item.query );
        }
        this._pending.length = 0;
    }


    get pending_count(): number
    {
        return this._pending.length + ( this._active !== null ? 1 : 0 );
    }


    /** クエリは GL のリソースなので、{@link clear} と同じく全部解放する */
    dispose(): void
    {
        this.clear();
    }


    /**
     * 進行中のクエリを破棄する
     *
     * `TIME_ELAPSED_EXT` で進行中のクエリを `deleteQuery()` するだけでは、GL の「そのターゲットで計測中」という
     * 状態が解けない (仕様上、削除されたクエリが active のままだと以降の `beginQuery` が INVALID_OPERATION になる)。
     * 必ず `endQuery()` で閉じてから削除する。
     */
    private _discardActiveQuery(): void
    {
        if ( this._active === null || this._ext === null ) {
            return;
        }

        this._gl.endQuery( this._ext.TIME_ELAPSED_EXT );
        this._gl.deleteQuery( this._active.query );
        this._active = null;
    }


    private readonly _gl: WebGL2RenderingContext;

    private readonly _ext: WebGL2Device.EXT_disjoint_timer_query_webgl2 | null;

    /** {@link begin} が始め、{@link end} がまだ閉じていないクエリ */
    private _active: WebGL2GpuTimings.Query | null = null;

    /** {@link end} が閉じ、結果をまだ読めていないクエリ */
    private readonly _pending: WebGL2GpuTimings.Query[] = [];

}


namespace WebGL2GpuTimings {

/**
 * ラベルの付いたクエリ
 */
export interface Query {
    label: string;
    query: WebGLQuery;
}

} // namespace WebGL2GpuTimings


export default WebGL2GpuTimings;
