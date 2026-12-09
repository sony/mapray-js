/**
 * サンプラの共有キャッシュ (WebGL2)
 *
 * WebGPU と同じ形で扱えるよう、WebGL2 のサンプラオブジェクトを状態ごとに 1 つ作って共有する。
 *
 * @internal
 */

import SamplerState from "../SamplerState";
import { lookup } from "../lookup";
import { compareFuncTable } from "./WebGL2RenderState";


class WebGL2SamplerCache {

    /**
     * @param gl        - WebGL2 コンテキスト
     * @param aniso_ext - デバイスで有効化した異方性フィルタ拡張
     */
    constructor( gl: WebGL2RenderingContext, aniso_ext: EXT_texture_filter_anisotropic | null = null )
    {
        this._gl       = gl;
        this._aniso_ext = aniso_ext;
        this._samplers = new Map<string, WebGLSampler>();
        this._bound    = [];
        this._bound_units = new Set<number>();

        this._filter = {
            "@@_SS_NEAREST": gl.NEAREST,
            "@@_SS_LINEAR":  gl.LINEAR,
        };

        // GL は縮小フィルタとミップフィルタを 1 つの列挙値にまとめている
        this._min_filter = {
            "@@_SS_NEAREST|@@_SS_MIP_NONE":    gl.NEAREST,
            "@@_SS_NEAREST|@@_SS_MIP_NEAREST": gl.NEAREST_MIPMAP_NEAREST,
            "@@_SS_NEAREST|@@_SS_MIP_LINEAR":  gl.NEAREST_MIPMAP_LINEAR,
            "@@_SS_LINEAR|@@_SS_MIP_NONE":     gl.LINEAR,
            "@@_SS_LINEAR|@@_SS_MIP_NEAREST":  gl.LINEAR_MIPMAP_NEAREST,
            "@@_SS_LINEAR|@@_SS_MIP_LINEAR":   gl.LINEAR_MIPMAP_LINEAR,
        };

        this._address_mode = {
            "@@_SS_CLAMP_TO_EDGE": gl.CLAMP_TO_EDGE,
            "@@_SS_REPEAT":        gl.REPEAT,
            "@@_SS_MIRROR_REPEAT": gl.MIRRORED_REPEAT,
        };

        this._compare_func = compareFuncTable( gl );
    }


    /** 作成済みのサンプラ数 */
    get size(): number { return this._samplers.size; }


    /**
     * 状態に対応するサンプラを取得する
     *
     * 同じ状態なら同じインスタンスを返す。
     *
     * @param state     - サンプラの状態
     * @param aniso_ext - 異方性フィルタの拡張。省略時はデバイスで有効化した拡張を使う
     */
    get( state:     SamplerState,
         aniso_ext: EXT_texture_filter_anisotropic | null = this._aniso_ext ): WebGLSampler
    {
        let sampler = this._samplers.get( state.key );
        if ( sampler ) return sampler;

        const gl = this._gl;
        sampler = gl.createSampler();
        if ( !sampler ) {
            throw new Error( "mapray: failed to create a sampler" );
        }

        this._write( state, aniso_ext,
                     ( name, value ) => gl.samplerParameteri( sampler as WebGLSampler, name, value ),
                     ( name, value ) => gl.samplerParameterf( sampler as WebGLSampler, name, value ) );

        this._samplers.set( state.key, sampler );
        return sampler;
    }


    /**
     * バインディング済みのテクスチャに同じ状態を当てる
     *
     * サンプラのバインドがない場合にも、GL の既定値でなく指定された状態でテクスチャを読めるようにする。
     *
     * @param target    - テクスチャの種類
     * @param state     - サンプラの状態
     * @param aniso_ext - 異方性フィルタの拡張。省略時はデバイスで有効化した拡張を使う
     */
    applyToBoundTexture( target:    GLenum,
                         state:     SamplerState,
                         aniso_ext: EXT_texture_filter_anisotropic | null = this._aniso_ext ): void
    {
        const gl = this._gl;
        this._write( state, aniso_ext,
                     ( name, value ) => gl.texParameteri( target, name, value ),
                     ( name, value ) => gl.texParameterf( target, name, value ) );
    }


    /**
     * 状態を書き出す
     *
     * サンプラとテクスチャで setter だけが変わる。
     */
    private _write( state:     SamplerState,
                    aniso_ext: EXT_texture_filter_anisotropic | null,
                    setI:      ( name: GLenum, value: number ) => void,
                    setF:      ( name: GLenum, value: number ) => void ): void
    {
        const gl = this._gl;

        setI( gl.TEXTURE_MAG_FILTER, lookup( this._filter, state.mag_filter, "filter" ) );
        setI( gl.TEXTURE_MIN_FILTER,
              lookup( this._min_filter, `${state.min_filter}|${state.mip_filter}`, "min filter" ) );
        setI( gl.TEXTURE_WRAP_S, lookup( this._address_mode, state.address_u, "address mode" ) );
        setI( gl.TEXTURE_WRAP_T, lookup( this._address_mode, state.address_v, "address mode" ) );
        setI( gl.TEXTURE_WRAP_R, lookup( this._address_mode, state.address_w, "address mode" ) );

        // TEXTURE_MAX_LOD は触らない。非ミップの min フィルタは元から常にレベル 0 をサンプリングするので
        // 不要で、MAX_LOD = 0 を付けると縮小時に mag フィルタが使われる
        if ( state.max_anisotropy > 1 && aniso_ext ) {
            setF( aniso_ext.TEXTURE_MAX_ANISOTROPY_EXT, state.max_anisotropy );
        }
        if ( state.compare !== null ) {
            setI( gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE );
            setI( gl.TEXTURE_COMPARE_FUNC,
                  lookup( this._compare_func, state.compare, "compare function" ) );
        }
    }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        for ( const sampler of this._samplers.values() ) {
            this._gl.deleteSampler( sampler );
        }
        this._samplers.clear();
    }


    /**
     * テクスチャユニットへサンプラをバインドする
     *
     * サンプラをバインドする経路はここだけにする。追跡が実際の GL と食い違うと、
     * 前のマテリアルのフィルタでサンプリングしてサイレントに絵が変わる。
     *
     * @param unit    - テクスチャユニット番号
     * @param sampler - バインドするサンプラ。`null` はテクスチャ側のパラメータを使う
     */
    bindToUnit( unit: number, sampler: WebGLSampler | null ): void
    {
        // 今の世代の記録が無いユニットは不明として送る
        if ( this._epochs[unit] === this._epoch && this._bound[unit] === sampler ) return;
        this._bound[unit]  = sampler;
        this._epochs[unit] = this._epoch;
        if ( sampler === null ) this._bound_units.delete( unit );
        else                    this._bound_units.add( unit );
        this._gl.bindSampler( unit, sampler );
    }


    /**
     * バインドしたと分かっているサンプラをすべて外す
     *
     * パスの終わりに呼ぶ。サンプラの設定はテクスチャの設定より優先されるため、バインドしたままだと
     * GL を直接呼ぶ描画 ({@link applyToBoundTexture}) が前のマテリアルのフィルタでサンプリングする。
     * 記録が不明なユニット ({@link forgetBindings}) は外さない。それは `WebGL2TextureBinder.bindUnit` が
     * テクスチャをバインドするときに外す。
     */
    unbindAll(): void
    {
        for ( const unit of this._bound_units ) {
            this._bound[unit]  = null;
            this._epochs[unit] = this._epoch;
            this._gl.bindSampler( unit, null );
        }
        this._bound_units.clear();
    }


    /**
     * バインドの記録を不明にする (GL は呼ばない)
     *
     * `gl.bindSampler` がキャッシュを経由せずに呼ばれた可能性がある場合に使う。次の {@link bindToUnit} は必ず再設定する。
     * {@link unbindAll} は不明なユニットを外さない (全ユニットを外すと呼び出しのたびに数十本になる)。
     */
    forgetBindings(): void
    {
        // 点群のバウンディングボックスごとに呼ばれるため、全ユニットの無効化を世代番号の更新で済ませる。
        ++this._epoch;
        this._bound_units.clear();
    }


    /** 追跡しているバインド。実際の GL と食い違っていないかの検査に使う。不明は `undefined` */
    boundToUnit( unit: number ): WebGLSampler | null | undefined
    {
        if ( this._epochs[unit] === this._epoch ) return this._bound[unit];
        // 一度も記録を捨てていなければ、バインドしていないユニットは GL の既定 (null)
        return this._epoch === 0 ? null : undefined;
    }


    private readonly _gl:           WebGL2RenderingContext;
    private readonly _aniso_ext:    EXT_texture_filter_anisotropic | null;
    private readonly _samplers:     Map<string, WebGLSampler>;

    /** ユニットごとに今バインドしているサンプラ。{@link _epochs} が今の世代でない記録は不明 */
    private readonly _bound:        ( WebGLSampler | null )[];

    /** ユニットごとの記録の世代 */
    private readonly _epochs:       number[] = [];

    /** {@link forgetBindings} が進める世代 */
    private _epoch = 0;

    /** サンプラをバインドしているユニット。{@link unbindAll} が余分な呼び出しを出さないため */
    private readonly _bound_units:  Set<number>;

    private readonly _filter:       { [key: string]: GLenum };
    private readonly _min_filter:   { [key: string]: GLenum };
    private readonly _address_mode: { [key: string]: GLenum };
    private readonly _compare_func: { [key: string]: GLenum };

}


export default WebGL2SamplerCache;
