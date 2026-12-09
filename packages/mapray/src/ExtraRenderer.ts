import type GpuTexture from "./gpu/GpuTexture";
import TextureFormat from "./gpu/TextureFormat";
import FrameBuffer from "./FrameBuffer";

import type Viewer from "./Viewer";
import * as ViewerDefs from "./ViewerDefs";
import GLEnv from "./GLEnv";


/**
 * 追加レンダラー
 */
export abstract class ExtraRenderer {

    protected extra_texture_width: number;       // texture width [px] power of 2
    protected extra_texture_height: number;      // texture height [px] power of 2
    protected priority: number;                  // The higher the value, the higher the drawing priority.
    protected extra_texture_cache: Map<GLEnv, ExtraTexture>;

    constructor( extra_texture_width: number = 1024, extra_texture_height: number = 1024, priority: number = 0 )
    {
        this.extra_texture_width = extra_texture_width;
        this.extra_texture_height = extra_texture_height;
        this.priority = priority;
        this.extra_texture_cache = new Map();
    }


    /**
     * 書き込み先を用意し、{@link extra_texture_cache} に入れる。
     *
     * 描画するフレームごとに呼ばれる。{@link beforeExtraRender} が bind するのは
     * ここで cache に入れたテクスチャ。
     */
    abstract renderPrepare( viewer: Viewer ): void;


    dispose( glenv?: GLEnv )
    {
        if ( glenv ) {
            const extra_texture = this.extra_texture_cache.get( glenv );
            if ( extra_texture ) {
                extra_texture.destroy();
                this.extra_texture_cache.delete( glenv );
            }
        }
        else {
            for ( const extra_texture of this.extra_texture_cache.values() ) {
                extra_texture.destroy();
            }
            this.extra_texture_cache.clear();
        }
    }


    /**
     * 書き込み先のテクスチャの大きさを変える。
     *
     * 確保済みのテクスチャはここで捨て、次の {@link renderPrepare} で新しい
     * 大きさで取り直す。品質プロファイルが FBO の解像度を落とすために使う。
     *
     * @internal
     */
    setExtraTextureSize( width: number, height: number ): void
    {
        if ( this.extra_texture_width === width && this.extra_texture_height === height ) {
            return;
        }

        this.extra_texture_width  = width;
        this.extra_texture_height = height;

        for ( const extra_texture of this.extra_texture_cache.values() ) {
            extra_texture.destroy();
        }
        this.extra_texture_cache.clear();
    }


    getExtraTextureWidth(): number
    {
        return this.extra_texture_width;
    }


    getExtraTextureHeight(): number
    {
        return this.extra_texture_height;
    }


    getPriority(): number
    {
        return this.priority;
    }


    /**
     * 描画するものが無いか？
     * @return 無い true 有る false
     */
    abstract isInvisible(): boolean;


    abstract isSkipFrame( viewer: Viewer ): boolean;


    /**
     * 書き込み先が bind されているか？
     */
    isNowExtraRendering( viewer: Viewer ): boolean
    {
        const extra_texture = this.extra_texture_cache.get( viewer.glenv );
        return extra_texture ? extra_texture.isNowRendering() : false;
    }


    beforeExtraRender( viewer: Viewer )
    {
        if ( viewer.render_mode !== ViewerDefs.RenderMode.SURFACE ) {
            return;
        }

        const extra_texture = this.extra_texture_cache.get( viewer.glenv );
        if ( !extra_texture ) {
            return;
        }

        extra_texture.beforeRender();
    }


    abstract extraRender( viewer: Viewer ): void;


    afterExtraRender( viewer: Viewer )
    {
        const extra_texture = this.extra_texture_cache.get( viewer.glenv );
        if ( !extra_texture ) {
            return;
        }

        if ( !extra_texture.isNowRendering() ) {
            return;
        }

        extra_texture.afterRender();
    }


    getExtraTexture( glenv: GLEnv ): GpuTexture | null
    {
        return this.extra_texture_cache.get( glenv )?.getColorTexture() ?? null;
    }

}


/**
 * {@link ExtraTexture} の構成
 */
export interface ExtraTextureOption {

    /**
     * 深度バッファを持つか。既定 true。
     *
     * シーンを再描画する用途には要るが、深度テストを切って 1 枚の格子や
     * 全画面の四角形を描くだけの用途 (コースティクス、泡) には要らない。
     */
    depth?: boolean;

    /**
     * カラーのチャンネル数。1 は R8、2 は RG8、既定 4 (RGBA8)。
     *
     * 読む側が使うチャンネルだけ持てば、メモリと帯域がその割合で減る。
     */
    channels?: 1 | 2 | 4;
}


/**
 * 追加テクスチャ
 */
export class ExtraTexture {

    private _tex_width: number;     // テクスチャ幅[px] 2のべき乗
    private _tex_height: number;    // テクスチャ高[px] 2のべき乗

    private _glenv: GLEnv;
    private _option: ExtraTextureOption;
    private _frame_buffer: FrameBuffer | null;
    private _is_now_rendering: boolean;


    /**
     * constructor
     * @param tex_width テクスチャ幅[px] 2のべき乗
     * @param tex_height テクスチャ高[px] 2のべき乗
     * @param option 構成。省略時は RGBA8 + 深度
     */
    constructor( tex_width: number, tex_height: number, glenv: GLEnv, option: ExtraTextureOption = {} )
    {
        this._tex_width = tex_width;
        this._tex_height = tex_height;

        this._glenv = glenv;
        this._option = option;
        this._frame_buffer = null;

        // Create FrameBufferObject
        this._createFrameBuffer();

        this._is_now_rendering = false;
    }


    private _createFrameBuffer() {
        this._frame_buffer =
            new FrameBuffer( this._glenv, this._tex_width, this._tex_height, {
                color_containers: [this._createColorContainer()],
                depth_container: this._option.depth === false ? undefined : this._createDepthContainer(),
            } );
    }


    private _createColorContainer(): FrameBuffer.ColorContainerOption
    {
        const channels = this._option.channels ?? 4;
        return {
            type: FrameBuffer.ContainerType.TEXTURE,
            option: {
                format: channels === 1 ? TextureFormat.Format.R8 : channels === 2 ? TextureFormat.Format.RG8 : TextureFormat.Format.RGBA8,
            },
        };
    }


    private _createDepthContainer(): FrameBuffer.DepthContainerOption
    {
        return {
            type: FrameBuffer.ContainerType.RENDER_BUFFER,
            option: {
                format: TextureFormat.Format.DEPTH24,
            },
        };
    }


    destroy()
    {
        if ( this._frame_buffer ) {
            this._frame_buffer.dispose();
            this._frame_buffer = null;
        }
    }


    /** 描き込んだ色テクスチャ。まだ描画先が無ければ `null` */
    getColorTexture(): GpuTexture | null
    {
        return this._frame_buffer?.colorTexture() ?? null;
    }


    isNowRendering(): boolean
    {
        return this._is_now_rendering;
    }


    beforeRender(): void
    {
        if ( this._frame_buffer ) {
            this._frame_buffer.bind();
            this._is_now_rendering = true;
        }
    }


    afterRender(): void
    {
        if ( this._frame_buffer ) {
            this._frame_buffer.unbind();
        }
        this._is_now_rendering = false;
    }

}
