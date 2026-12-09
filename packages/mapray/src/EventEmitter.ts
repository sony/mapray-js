/**
 * EventEmitter
 *
 * @internal
 *
 * @example
 *
 * ```ts
 * const emitter = new EventEmitter<{
 *     "add": { added: string },
 *     "remove": { removed: string },
 * }>();
 *
 * // Register Listeners
 * emitter.on( "add",    event => { console.log( "Added: " + event.added ); } );
 * emitter.on( "remove", event => { console.log( "Removed: " + event.removed ); } );
 *
 * // Emit Events
 * emitter.emit( "add", { added: "a" } );
 * emitter.emit( "add", { added: "b" } );
 * emitter.emit( "remove", { removed: "b" } );
 *
 * // Unregister Listeners
 * const callback = emitter.on( "add", event => { console.log( "Added 2: " + event.added ); } );
 * emitter.off( "add", callback );
 * ```
 *
 * @example
 * ```ts
 * // define Event & EventMap & EventEmitter example
 * type TestEvent1 = {
 *     arg1: number;
 *     arg2: number;
 * }
 *
 * type TestEvent2 = {
 *     arg1: string;
 *     arg2: string;
 * }
 *
 * type TestEventMap = {
 *     test1: TestEvent1;
 *     test2: TestEvent2;
 * };
 *
 * class TestEventEmitter extends EventEmitter<TestEventMap>{};
 *
 *
 * // create EventEmitter example
 * const test_event_emitter = new TestEventEmitter();
 *
 * const fn1 = ( test_event1: TestEvent1 ) => {
 *     console.log( "test_event1.arg1 :" + test_event1.arg1 );
 *     console.log( "test_event1.arg2 :" + test_event1.arg2 );
 * };
 * const fn2 = ( test_event2: TestEvent2 ) => {
 *     console.log( "test_event2.arg1 :" + test_event2.arg1 );
 *     console.log( "test_event2.arg2 :" + test_event2.arg2 );
 * };
 *
 * // set EventListener example
 * test_event_emitter.on( "test1", fn1 );
 * test_event_emitter.on( "test2", fn2 );
 *
 * // emit Event example
 * test_event_emitter.emit( "test1", { arg1: 1, arg2: 2 } );
 * test_event_emitter.emit( "test2", { arg1: "1", arg2: "2" } );
 * ```
 */
export class EventEmitter<T extends EventEmitter.EventMap<E>, E=unknown> {

    protected _listenersMap: {
        [K in keyof T]?: EventEmitter.EventListener<T[K]>[];
    } = {};


    /**
     * イベント関数の追加
     * @param eventKey イベントキー EventMap の派生 タイプ
     * @param fn イベント関数 EventReceiver の派生 タイプ
     */
    on<K extends keyof T>( eventKey: K, fn: EventEmitter.EventListener<T[K]> ): EventEmitter.EventListener<T[K]>
    {
        ( this._listenersMap[eventKey] ?? ( this._listenersMap[eventKey] = [] ) ).push( fn );
        return fn;
    }


    /**
     * イベント関数の削除
     * @param eventKey イベントキー EventMap の派生 タイプ
     * @param fn イベント関数 EventReceiver の派生 タイプ
     */
    off<K extends keyof T>( eventKey: K, fn: EventEmitter.EventListener<T[K]> ): void
    {
        const listeners = this._listenersMap[eventKey];
        if ( !listeners ) return;
        const index = listeners.indexOf( fn );
        if ( index !== -1 ) {
            listeners.splice( index, 1 );
        }
    }


    /**
     * イベントの発生
     * @param eventKey イベントキー EventMap の派生 タイプ
     * @param event イベント関数の引数 EventKey の派生 タイプ
     */
    emit<K extends keyof T>( eventKey: K, event: T[K] ): void
    {
        const listeners = this._listenersMap[eventKey];
        if ( !listeners ) return;
        listeners.forEach( fn => fn( event ) );
    }


    /**
     * イベント関数の数
     * @return イベント関数の数
     */
    countAll(): number
    {
        let ret = 0;
        for ( const listeners of Object.values( this._listenersMap ) ) {
            ret += listeners.length;
        }
        return ret;
    }


    /**
     * イベント関数の数
     * @param eventKey イベントキー EventMap の派生 タイプ
     * @return イベント関数の数
     */
    count<K extends keyof T>( eventKey: K ): number
    {
        const listeners = this._listenersMap[eventKey];
        return listeners ? listeners.length : 0;
    }


    /**
     * イベント関数の削除
     */
    clearAll(): void
    {
        this._listenersMap = {};
    }


    /**
     * イベント関数の削除
     * @param eventKey イベントキー EventMap の派生 タイプ
     */
    clear<K extends keyof T>( eventKey: K ): void
    {
        this._listenersMap[eventKey] = [];
    }


    /**
     * EventEmitterの簡易生成関数
     *
     * 全てのイベントに対して一つのリスナーが設定されているような EventEmitter を生成することができます。
     *
     * @exameple
     * ```ts
     *     const emitter2 = EventEmitter.createWithSingleListeners({
     *         "add":    (event: { added: string   }) => { console.log("Added: " + event.added ); },
     *         "remove": (event: { removed: string }) => { console.log("Removed: " + event.removed ); },
     *     });
     *
     *     emitter2.emit( "add", { added: "aaa" } );
     *     emitter2.emit( "remove", { removed: "aaa" } );
     * ```
     * @param listenersMap マップの実体 
     */
    static createWithSingleListeners<T extends EventEmitter.EventMap>( listenerMap: {
            [K in keyof T]: EventEmitter.EventListener<T[K]>;
        }) {
        const emitter = new EventEmitter<T>();
        for ( const key in listenerMap ) {
            emitter.on( key, listenerMap[key] );
        }
        return emitter;
    }
}



/**
 * @internal
 */
export namespace EventEmitter {


/**
 * イベント名 => イベントリスナーに通知されるオブジェクト型のマッピング
 */
export interface EventMap<T = unknown> {
    [key: string]: T;
}

/**
 * イベントリスナー関数
 *
 * イベント発生時に呼ばれる
 */
export interface EventListener<T> {
    ( event: T ): void;
}


} // namespace EventEmitter


export default EventEmitter;
