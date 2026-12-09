import Sun from "./Sun";
import Moon from "./Moon";
import RenderEffects from "./RenderEffects";
import { TonemapMode } from "./TonemapMode";
import type Viewer from "./Viewer";


// 持ち主の外から持ち主の値を書く唯一の経路。
//
// 窓口 (Atmosphere・SunVisualizer・MoonVisualizer) は Viewer より先に作られるので、
// 接続前の書き込みは保留するしかない。保留を窓口ごとの専用フィールドで持つと、
// 「接続時に誰が誰より優先か」を窓口ごとに書くことになり、そこが食い違いやすい。
// ここでは保留に全窓口共通の通し番号を付け、接続時に番号順で流すだけにする。


/**
 * 経路の行き先。Viewer が 1 つずつ持つ。
 *
 * @internal
 */
export interface Owners {
    readonly render_effects: RenderEffects;
    readonly sun: Sun;
    readonly moon: Moon;
}


/**
 * 経路ごとの値の型。単位は持ち主の setter と同じ。
 *
 * @internal
 */
export interface Values {
    tonemap_mode: TonemapMode;
    sun_glow_intensity: number;
    moon_illuminance: number;
    moon_glow_intensity: number;
}


/** @internal */
export type Key = keyof Values;


interface Route<T> {
    /** 持ち主の setter と同じ検証。受け付けない値なら undefined (保留もしない)。 */
    sanitize( value: T ): T | undefined;
    write( owners: Owners, value: T ): void;
    read( owners: Owners ): T;
}


const ROUTES: { readonly [K in Key]: Route<Values[K]> } = {
    tonemap_mode: {
        sanitize: v => v,
        write:    ( o, v ) => o.render_effects.setTonemapMode( v ),
        read:     o => o.render_effects.tonemap_mode,
    },
    sun_glow_intensity: {
        sanitize: Sun.sanitizeGlowIntensity,
        write:    ( o, v ) => o.sun.setGlowIntensity( v ),
        read:     o => o.sun.glow_intensity,
    },
    moon_illuminance: {
        sanitize: Moon.sanitizeIlluminance,
        write:    ( o, v ) => o.moon.setIlluminance( v ),
        read:     o => o.moon.illuminance,
    },
    moon_glow_intensity: {
        sanitize: Moon.sanitizeGlowIntensity,
        write:    ( o, v ) => o.moon.setGlowIntensity( v ),
        read:     o => o.moon.glow_intensity,
    },
};


/**
 * 接続前に何も書かれていない経路を読んだときの値の出どころ。既定値を定数で
 * 写すと持ち主の既定値とずれるので、既定状態の持ち主そのものを読む (書かない)。
 */
let default_owners: Owners | undefined;

function getDefaultOwners(): Owners
{
    if ( !default_owners ) {
        default_owners = { render_effects: new RenderEffects(), sun: new Sun(), moon: new Moon() };
    }
    return default_owners;
}


/** 全窓口で共通の書き込みの通し番号。接続時の適用順を決める。 */
let write_sequence = 0;


interface PendingEntry {
    sequence: number;
    value: Values[Key];
}


/**
 * 1 つの窓口が持ち主へ書くための口。
 *
 * 接続中はその場で持ち主へ書き、未接続の間はフィールドごとに最後の 1 値だけを
 * 保留する。保留は {@link connect} でだけ流れる。
 *
 * @internal
 */
export class PendingWrites {

    private _owners: Owners | null = null;

    private readonly _pending = new Map<Key, PendingEntry>();

    /** この窓口から書いたことのあるフィールド。 */
    private readonly _written = new Set<Key>();


    /** 接続先。未接続なら null。 */
    get owners(): Owners | null { return this._owners; }


    write<K extends Key>( key: K, value: Values[K] ): void
    {
        const route = ROUTES[key] as Route<Values[K]>;
        const v = route.sanitize( value );
        if ( v === undefined ) return;
        this._written.add( key );
        if ( this._owners ) {
            route.write( this._owners, v );
        }
        else {
            this._pending.set( key, { sequence: ++write_sequence, value: v } );
        }
    }


    /**
     * 接続中は持ち主の値、未接続なら保留中の値、それも無ければ持ち主の既定値。
     */
    read<K extends Key>( key: K ): Values[K]
    {
        const route = ROUTES[key] as Route<Values[K]>;
        if ( this._owners ) {
            return route.read( this._owners );
        }
        const entry = this._pending.get( key );
        return entry ? entry.value as Values[K] : route.read( getDefaultOwners() );
    }


    /**
     * 接続を切る。
     *
     * @param keep_values  true なら、この窓口から書いたフィールドの持ち主の現在値を保留へ
     *                     戻し、次の接続先へ流す。可視化クラスは Viewer を作り直して使い回され、
     *                     戻さないと既定値に戻る。
     */
    detach( keep_values: boolean = false ): void
    {
        const owners = this._owners;
        this._owners = null;
        if ( !keep_values || !owners ) return;
        for ( const key of this._written ) {
            const value = ( ROUTES[key] as Route<Values[Key]> ).read( owners );
            this._pending.set( key, { sequence: ++write_sequence, value } );
        }
    }


    /** {@link connect} 専用。 */
    __takePending( owners: Owners, dst: [Key, PendingEntry][] ): void
    {
        this._owners = owners;
        for ( const entry of this._pending ) dst.push( entry );
        this._pending.clear();
    }

}


/**
 * 窓口を持ち主へ接続し、各窓口の保留を書いた順に 1 回だけ流す。
 *
 * @param owners   接続先
 * @param writers  接続する窓口 (この持ち主に接続済みの窓口は null)
 *
 * @internal
 */
export function connect( owners: Owners, writers: readonly ( PendingWrites | null | undefined )[] ): void
{
    const entries: [Key, PendingEntry][] = [];
    for ( const writer of writers ) {
        writer?.__takePending( owners, entries );
    }
    entries.sort( ( a, b ) => a[1].sequence - b[1].sequence );
    for ( const [ key, entry ] of entries ) {
        ( ROUTES[key] as Route<Values[Key]> ).write( owners, entry.value );
    }
}


/**
 * 1 つの Viewer でしか使えないもの (Atmosphere・各 Visualizer・ロゴと著作権表示の制御) を、`viewer` が
 * 受け取れるかを確かめる。各クラスの `checkAttachable()` が呼ぶ。
 *
 * @param owner       使っている Viewer (使われていなければ null か undefined)
 * @param viewer      受け取る Viewer
 * @param class_name  例外のメッセージに出すクラス名。ビルドでクラス名が縮められても読めるように文字列で渡す
 * @throws Error `owner` が `viewer` と別の Viewer のとき
 *
 * @internal
 */
export function checkOwner( owner: object | null | undefined, viewer: Viewer, class_name: string ): void
{
    if ( owner != null && owner !== viewer ) {
        throw new Error( `${class_name} is already attached to another Viewer; destroy that Viewer first.` );
    }
}


/**
 * `options` で渡されたもののうち、1 つの Viewer でしか使えないものが、どれも `viewer` で使えるかを、
 * どの状態も変えずに確かめる。Viewer の constructor が canvas や GL の資源を作る前に呼ぶ。
 *
 * @throws Error どれかが、破棄されていない別の Viewer に接続中のとき
 *
 * @internal
 */
export function checkViewer( viewer: Viewer, options: Viewer.Option ): void
{
    for ( const obj of [ options.atmosphere, options.sun_visualizer, options.moon_visualizer,
                         options.cloud_visualizer, options.star_visualizer,
                         options.logo_controller, options.attribution_controller ] ) {
        obj?.checkAttachable( viewer );
    }
}


/**
 * Viewer の constructor が持ち主を作った直後に呼ぶ。
 *
 * 窓口の保留 (= `new Viewer` より前の書き込み) を流してから `options.render_effects` を
 * 当てる。constructor オプションは構築時点の書き込みなので、構築前のプリセットより
 * 後、構築後の setter より前になる。
 *
 * @throws Error 窓口のどれかが別の Viewer に接続中のとき ({@link checkViewer} を先に呼べば起きない)
 *
 * @internal
 */
export function connectViewer( viewer: Viewer, options: Viewer.Option ): void
{
    connect( viewer, [ options.atmosphere, options.sun_visualizer, options.moon_visualizer ].map( writer => writer?.attach( viewer ) ) );
    viewer.render_effects.__applyOptions( options.render_effects );
}
