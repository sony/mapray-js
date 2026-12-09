import type WebGL2SamplerCache from "./WebGL2SamplerCache";


/**
 * テクスチャユニットのバインド状態を管理するクラス
 *
 * ユニットごとにバインド済みの `(ターゲット, テクスチャ)` をキャッシュして、同一であれば WebGL API の呼び出しをスキップする。
 *
 * WebGL コンテキストごとに 1 インスタンス存在し ({@link WebGL2TextureBinder.of})、そのコンテキストの
 * {@link WebGL2Device} が持つ。全マテリアルと gpu レイヤーのバインドがこれを通る。
 *
 * @internal
 */
class WebGL2TextureBinder {

    private readonly _gl: WebGL2RenderingContext;

    /** ユニットごとのバインド済みテクスチャターゲット (`0` は未設定) */
    private readonly _targets: number[] = [];

    /** ユニットごとのバインド済みテクスチャ */
    private readonly _textures: (WebGLTexture | null)[] = [];

    /** ユニットごとのキャッシュ記録時の `_epoch`。現在の `_epoch` と異なるユニットのキャッシュは無効とみなす */
    private readonly _epochs: number[] = [];

    // 全ユニットのキャッシュ一括無効化を O(1) で行うための世代カウンタ
    private _epoch = 0;

    /** 頂点とフラグメントのステージが同時に使えるユニットの数 (`MAX_COMBINED_TEXTURE_IMAGE_UNITS`) */
    readonly max_units: number;

    /** 作業用のユニットの番号。描画のバインドが使えるのは、これより小さい番号 */
    readonly work_unit: number;

    private _sampler_cache: WebGL2SamplerCache | null = null;


    private static readonly _binders = new WeakMap<WebGL2RenderingContext, WebGL2TextureBinder>();


    /**
     * WebGL コンテキストに対応する `WebGL2TextureBinder` を取得する (未生成の場合は新規生成)。
     * ドローコールごとに呼び出すのではなく、利用側の初期化時に 1 回取得して保持すること。
     *
     * @param gl  WebGL コンテキスト
     */
    static of( gl: WebGL2RenderingContext ): WebGL2TextureBinder
    {
        let binder = WebGL2TextureBinder._binders.get( gl );
        if ( binder === undefined ) {
            binder = new WebGL2TextureBinder( gl );
            WebGL2TextureBinder._binders.set( gl, binder );
        }
        return binder;
    }


    /**
     * @param gl  WebGL コンテキスト
     */
    private constructor( gl: WebGL2RenderingContext )
    {
        this._gl = gl;

        // 描画のバインドが先頭から使うユニット番号と衝突しないよう、末尾のユニットを作業用とする
        const max_units = gl.getParameter?.( gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS );
        this.max_units = typeof max_units === "number" && max_units > 0 ? max_units : 16;
        this.work_unit = this.max_units - 1;
    }


    /**
     * 指定ユニットへテクスチャをバインドする。
     * キャッシュされた状態と同一であれば WebGL API の呼び出しをスキップする。
     */
    bindUnit( unit: number, target: number, texture: WebGLTexture ): void
    {
        // 別の描画が残したサンプラは、テクスチャ側の設定より優先される。
        const samplers = this._sampler_cache;
        if ( samplers !== null && samplers.boundToUnit( unit ) !== null ) samplers.bindToUnit( unit, null );

        this.bindUnitWithSampler( unit, target, texture );
    }


    /**
     * {@link bindUnit} と同じだが、ユニットのサンプラを調べない
     *
     * 呼び出し側がこの直後にそのユニットのサンプラをバインドするとき (バインドグループのテクスチャとサンプラの組) に使う。
     */
    bindUnitWithSampler( unit: number, target: number, texture: WebGLTexture ): void
    {
        if ( this._epochs[unit] === this._epoch && this._targets[unit] === target && this._textures[unit] === texture ) return;

        const gl = this._gl;
        gl.activeTexture( gl.TEXTURE0 + unit );
        gl.bindTexture( target, texture );
        this.noteExternalBind( unit, target, texture );
    }


    /**
     * ユニットのサンプラの記録を参照するサンプラキャッシュを設定する
     *
     * 設定すると {@link bindUnit} はユニットのサンプラを外してからバインドする。
     */
    setSamplerCache( cache: WebGL2SamplerCache ): void
    {
        this._sampler_cache = cache;
    }


    /** `TextureBinder` を経由せずに `bindTexture` を行った結果をキャッシュへ反映する (呼び出し直前に当該ユニットがアクティブであること)。 */
    noteExternalBind( unit: number, target: number, texture: WebGLTexture | null ): void
    {
        const previous = this._epochs[unit] === this._epoch ? this._targets[unit] : 0;
        if ( previous && previous !== target ) {
            // 同一ユニットの別ターゲットにバインドが残ると、キャッシュ (1 ユニットにつき 1 ターゲットを記録) と実 WebGL ステートが不整合になるためアンバインドする
            this._gl.bindTexture( previous, null );
        }
        this._targets[unit]  = target;
        this._textures[unit] = texture;
        this._epochs[unit]   = this._epoch;
    }


    /**
     * 指定ユニットの `target` のバインドを解除し、キャッシュにも反映する。
     * 呼び出し後のアクティブテクスチャユニット (`ACTIVE_TEXTURE`) は指定したユニットになる。
     */
    unbindUnit( unit: number, target: number ): void
    {
        const gl = this._gl;
        gl.activeTexture( gl.TEXTURE0 + unit );
        gl.bindTexture( target, null );
        this.noteExternalBind( unit, target, null );
    }


    /**
     * 指定ユニットのキャッシュを無効化する。次回のバインド時に必ず WebGL API が発行される。
     */
    invalidate( unit: number ): void
    {
        this._targets[unit]  = 0;
        this._textures[unit] = null;
    }


    /**
     * 全ユニットのキャッシュを一括無効化する。次回のバインド時に必ず WebGL API が発行される。
     *
     * WebGL の実ステートとキャッシュの整合性が保証できなくなった場合 (アプリケーション側のコードが WebGL API を直接呼び出しうる箇所) に使用する。
     * 通常は `GLEnv.invalidateStateCache()` 経由で呼び出される。
     */
    invalidateAll(): void
    {
        ++this._epoch;
    }


    /**
     * 削除対象のテクスチャを保持しているユニットのキャッシュを無効化する。
     */
    forget( texture: WebGLTexture ): void
    {
        for ( let unit = 0; unit < this._textures.length; ++unit ) {
            if ( this._textures[unit] === texture ) this.invalidate( unit );
        }
    }

    /** テクスチャを削除し、そのテクスチャを保持しているユニットのキャッシュを無効化する。 */
    deleteTexture( texture: WebGLTexture | null ): void
    {
        if ( texture !== null ) this.forget( texture );
        this._gl.deleteTexture( texture );
    }


    /**
     * テクスチャの生成・更新 (アップロード) 前に、作業用ユニットへバインドする。
     * 作業用ユニットは `TextureBinder` を経由しない `bindTexture` でも変更される可能性があるため、キャッシュの値にかかわらず毎回バインドを行う。
     */
    bindForUpload( target: number, texture: WebGLTexture ): void
    {
        const gl = this._gl;
        gl.activeTexture( gl.TEXTURE0 + this.work_unit );
        gl.bindTexture( target, texture );
        this.noteExternalBind( this.work_unit, target, texture );
    }


    /**
     * キャッシュと WebGL の実ステートを照合する (開発・テスト時の検証専用。通常の描画パスでは呼び出さない)。
     *
     * @throws `TextureBinder` を経由しないバインドによってキャッシュと WebGL の実ステートが不一致のユニットが存在する場合
     */
    verify(): void
    {
        const gl = this._gl;
        const active = gl.getParameter( gl.ACTIVE_TEXTURE ) as number;
        try {
            for ( let unit = 0; unit < this._targets.length; ++unit ) {
                // キャッシュが無効化されているユニットは、次回の bind で再設定されるため照合対象外とする。
                // 一度もバインドしていないユニットは、invalidateAll() が呼ばれるまでは WebGL 側も未バインドのはずなので照合する
                if ( ( this._epochs[unit] ?? 0 ) === this._epoch ) this._verifyUnit( unit );
            }
        }
        finally {
            gl.activeTexture( active );
        }
    }


    /**
     * キャッシュを破棄し、コンテキストとの関連付けを解除する。
     */
    dispose(): void
    {
        this._targets.length = 0;
        this._textures.length = 0;
        this._epochs.length = 0;
        WebGL2TextureBinder._binders.delete( this._gl );
    }


    private _verifyUnit( unit: number ): void
    {
        const gl = this._gl;
        gl.activeTexture( gl.TEXTURE0 + unit );
        for ( const target of [ gl.TEXTURE_2D, gl.TEXTURE_3D, gl.TEXTURE_2D_ARRAY, gl.TEXTURE_CUBE_MAP ] ) {
            const expected = this._targets[unit] === target ? this._textures[unit] : null;
            if ( gl.getParameter( this._bindingOf( target ) ) !== expected ) {
                throw new Error( `texture unit ${unit}: cache and GL state differ (a bind bypassed TextureBinder)` );
            }
        }
    }


    private _bindingOf( target: number ): number
    {
        const gl = this._gl;
        switch ( target ) {
        case gl.TEXTURE_3D:       return gl.TEXTURE_BINDING_3D;
        case gl.TEXTURE_2D_ARRAY: return gl.TEXTURE_BINDING_2D_ARRAY;
        case gl.TEXTURE_CUBE_MAP: return gl.TEXTURE_BINDING_CUBE_MAP;
        default:                  return gl.TEXTURE_BINDING_2D;
        }
    }

}


export default WebGL2TextureBinder;
