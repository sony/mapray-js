import { Vector3, Matrix } from "./GeoMath";


/**
 * CSM シャドウマップの再ベイク要否を判定する dirty トラッカー
 *
 * {@link Viewer} が毎フレーム、シャドウマップの入力になる状態
 * (カメラ / ライト方向 / シャドウ設定 / キャスタ集合) のスナップショットを
 * 渡し、前回ベイク時と完全一致すれば焼き直しをスキップする。
 *
 * 判定は保守的に倒す設計である。比較はすべて値の厳密一致 (===) で行い、
 * 一致しなければ必ず再ベイクする (over-invalidate は正しさに影響しないが、
 * under-invalidate は影の凍結になるため)。キャスタ集合の変化は
 * {@link ShadowDirtyState.CasterHasher} で作った安価なハッシュ値の比較で検出する。
 *
 * @internal
 */
class ShadowDirtyState {

    private _valid: boolean;

    /** 前回ベイク時のカメラビュー行列 (view_to_gocs) */
    private readonly _view: Float64Array;

    private _near: number;
    private _far: number;
    private _fov: number;
    private _width: number;
    private _height: number;

    /** 前回ベイク時のライト方向 (GOCS, ライト→物体) */
    private readonly _dir: Float64Array;

    /** 前回ベイク時の LightShadow パラメータ世代 */
    private _params_revision: number;

    /** 前回ベイク時のキャスタ集合ハッシュ */
    private _caster_hash: number;


    constructor()
    {
        this._valid  = false;
        this._view   = new Float64Array( 16 );
        this._near   = 0.0;
        this._far    = 0.0;
        this._fov    = 0.0;
        this._width  = 0;
        this._height = 0;
        this._dir    = new Float64Array( 3 );
        this._params_revision = -1;
        this._caster_hash     = 0;
    }


    /**
     * 今フレームの状態を前回ベイク時と比較し、再ベイクが必要かどうかを返す。
     *
     * 再ベイクが必要 (true) の場合は内部スナップショットを今フレームの値へ
     * 更新するので、呼び出し側は必ずベイクを実行すること。
     * false の場合は状態を変更しない (スキップしてよい)。
     *
     * @param view             メインカメラの view_to_gocs 行列
     * @param near             カメラ near
     * @param far              カメラ far
     * @param fov              カメラ画角 (度)
     * @param width            キャンバス幅 (px)
     * @param height           キャンバス高さ (px)
     * @param dir              ライト方向 (GOCS, ライト→物体)
     * @param params_revision  {@link LightShadow.params_revision} の値
     * @param caster_hash      キャスタ集合のハッシュ ({@link ShadowDirtyState.CasterHasher})
     *
     * @returns 再ベイクが必要なら true
     */
    checkAndUpdate( view: Matrix,
                    near: number, far: number, fov: number,
                    width: number, height: number,
                    dir: Vector3,
                    params_revision: number,
                    caster_hash: number ): boolean
    {
        let dirty = !this._valid
            || near   !== this._near
            || far    !== this._far
            || fov    !== this._fov
            || width  !== this._width
            || height !== this._height
            || dir[0] !== this._dir[0]
            || dir[1] !== this._dir[1]
            || dir[2] !== this._dir[2]
            || params_revision !== this._params_revision
            || caster_hash     !== this._caster_hash;

        if ( !dirty ) {
            for ( let i = 0; i < 16; ++i ) {
                if ( view[i] !== this._view[i] ) {
                    dirty = true;
                    break;
                }
            }
        }

        if ( dirty ) {
            for ( let i = 0; i < 16; ++i ) {
                this._view[i] = view[i];
            }
            this._near   = near;
            this._far    = far;
            this._fov    = fov;
            this._width  = width;
            this._height = height;
            this._dir[0] = dir[0];
            this._dir[1] = dir[1];
            this._dir[2] = dir[2];
            this._params_revision = params_revision;
            this._caster_hash     = caster_hash;
            this._valid = true;
        }

        return dirty;
    }


    /**
     * スナップショットを無効化する。次回の {@link checkAndUpdate} は必ず true を返す。
     */
    invalidate(): void
    {
        this._valid = false;
    }

}


namespace ShadowDirtyState {

/**
 * キャスタ集合の変化検出用ハッシュビルダ
 *
 * オブジェクト識別子 (WeakMap で採番) と数値列を FNV-1a 風に畳み込む。
 * タイルのロード/解放・エンティティの追加/削除・トランスフォーム変化などで
 * 値が変わることを期待する。ハッシュ衝突は理論上あり得るが、連続フレーム間の
 * 32bit 衝突確率は実用上無視できる。
 *
 * @internal
 */
export class CasterHasher {

    private readonly _ids: WeakMap<object, number>;
    private _next_id: number;
    private _hash: number;

    private readonly _f64: Float64Array;
    private readonly _u32: Uint32Array;


    constructor()
    {
        this._ids     = new WeakMap();
        this._next_id = 1;
        this._hash    = 0;
        this._f64     = new Float64Array( 1 );
        this._u32     = new Uint32Array( this._f64.buffer );
    }


    /** ハッシュ値を初期化する (フレーム先頭で呼ぶ) */
    reset(): void
    {
        this._hash = 0x811c9dc5;
    }


    /** 現在のハッシュ値 */
    get value(): number
    {
        return this._hash >>> 0;
    }


    /**
     * オブジェクトの同一性をハッシュへ畳み込む。
     * 同じオブジェクトは常に同じ識別子になり、新しいオブジェクトは新しい識別子になる。
     */
    addObject( obj: object ): void
    {
        let id = this._ids.get( obj );
        if ( id === undefined ) {
            id = this._next_id++;
            this._ids.set( obj, id );
        }
        this._addUint32( id );
    }


    /** 数値 (float64) をハッシュへ畳み込む */
    addNumber( v: number ): void
    {
        this._f64[0] = v;
        this._addUint32( this._u32[0] );
        this._addUint32( this._u32[1] );
    }


    private _addUint32( u: number ): void
    {
        // FNV-1a 風 (word 単位)
        this._hash = Math.imul( ( this._hash ^ u ) >>> 0, 16777619 );
    }

}

}


export default ShadowDirtyState;
