import { ExtraTexture } from "./ExtraRenderer";
import { WaterBakeRenderer } from "./WaterBakeRenderer";
import GeoMath, { Vector2 } from "./GeoMath";
import GLEnv from "./GLEnv";
import Viewer from "./Viewer";
import WaterFoamMaterial from "./WaterFoamMaterial";
import WaterFoamPipeline from "./WaterFoamPipeline";
import FrameBuffer from "./FrameBuffer";
import DrawPass from "./DrawPass";
import type GpuTexture from "./gpu/GpuTexture";
import RenderState from "./gpu/RenderState";


/** 全面の四角形を深度なし・合成なし・両面で描く */
const FOAM_STATE = new RenderState( {
    blend: null,
    depth_test: false,
    depth_write: false,
    cull: RenderState.CullMode.NONE,
} );


/**
 * 泡を状態として保持する追加パス。
 *
 * 水面シェーダーで毎フレーム砕波条件を判定するだけでは、波が去った瞬間に泡も
 * 消えるので「砕けた跡」が残らない。ここでは泡の量をテクスチャに持ち、毎フレーム
 * 移流・生成・減衰させる。砕波の後ろに引きずられる帯は、この履歴でしか出せない。
 *
 * 前フレームの結果を読みながら書くので、テクスチャを 2 枚持って交互に使う。
 * {@link ExtraRenderer} は 1 枚しか持たないので、書き込み先を毎フレーム差し替えている。
 *
 * 書き込む範囲はカメラ周辺のパッチに限る。広い水域を一枚で覆うと解像度が
 * 足りず、泡の粒より粗いテクセルになって帯が階段に見える。
 *
 * 間引きと失敗の扱いは {@link WaterBakeRenderer} にある。
 *
 * @internal
 */
export class WaterFoamRenderer extends WaterBakeRenderer<WaterFoamRenderer.Setup> {

    private _material?: WaterFoamMaterial;

    /** ping-pong の 2 枚。片方が書き込み先、もう片方が前フレームの結果。 */
    private _pair: Map<GLEnv, [ ExtraTexture, ExtraTexture ]> = new Map();
    private _write_index: number = 0;

    /** 前フレームのパッチ。移流の引き当てに使う。 */
    private _prev_origin: Vector2 = GeoMath.createVector2();
    private _prev_size: number = 0;
    private _has_prev: boolean = false;

    private _last_time_sec: number = 0;

    /**
     * 作り直す間隔 [sec]。
     *
     * このパスは波の場を画面と同じだけ評価するので、頻度と解像度がそのままコストに
     * なる。しかも Visualizer ごとに 1 本走る。泡は秒の時定数で動くので、毎フレーム
     * 作り直す必要はない。
     *
     * 峰が 1 回の書き込みでテクセルより大きく進むと、泡の跡が点線になる。20Hz なら
     * 峰 (位相速度 3m/s 前後) は 0.15m しか進まず、テクセル (0.6m) より細かい。
     */
    private static readonly BAKE_INTERVAL_SEC = 1.0 / 20.0;


    /**
     * 泡マップの一辺 [px]。
     *
     * 1024 では画面と同じ画素数を余分に評価する。泡は m スケールの現象で、
     * パッチ 320m に対して 512 なら 0.6m/テクセルあり、泡の粒より細かい。
     */
    constructor( texture_size: number = 512, priority: number = -2 )
    {
        super( texture_size, texture_size, priority, WaterFoamRenderer.BAKE_INTERVAL_SEC );
    }


    /**
     * 作り直す頻度 [Hz]。
     *
     * 解像度を落としてテクセルが粗くなったときは、頻度も一緒に落としても跡が
     * 点線にならない ({@link BAKE_INTERVAL_SEC})。
     *
     * @internal
     */
    setBakeRateHz( hz: number ): void
    {
        if ( !Number.isFinite( hz ) || hz <= 0.0 ) return;
        this.setBakeHz( hz );
    }


    /**
     * 泡マップの一辺を変える。
     *
     * ping-pong の 2 枚と履歴は、大きさが変わると引き当てが合わないので捨てる。
     *
     * @internal
     */
    override setExtraTextureSize( width: number, height: number ): void
    {
        if ( this.getExtraTextureWidth() === width && this.getExtraTextureHeight() === height ) {
            return;
        }

        super.setExtraTextureSize( width, height );

        for ( const pair of this._pair.values() ) {
            pair[0].destroy();
            pair[1].destroy();
        }
        this._pair.clear();
        this._has_prev = false;
        this._valid = false;
    }


    /** 書き込み済みの泡マップ (未生成なら null)。 */
    getFoamTexture( glenv: GLEnv ): GpuTexture | null
    {
        return this.getBakedTexture( glenv );
    }


    protected override onSetupCleared(): void
    {
        // 泡が無効な間に溜まった履歴は捨てる。再開時に古い泡が復活すると、
        // 何も起きていない水面に帯が出る。
        this._has_prev = false;
    }


    protected override get bake_name(): string { return "water foam"; }


    /**
     * 書き込み先を毎フレーム入れ替える。
     *
     * 基底クラスは cache に入っているテクスチャを bind するので、入れ替えはこの中で
     * 行う必要がある。
     */
    override renderPrepare( viewer: Viewer ): void
    {
        const glenv = viewer.glenv;
        let pair = this._pair.get( glenv );
        if ( !pair ) {
            const w = this.getExtraTextureWidth();
            const h = this.getExtraTextureHeight();
            // 全画面の四角形を深度テストなしで描くだけなので深度は要らない。
            // R が沖の白波、G が岸の砕波。どちらも倍率を掛けずに積み、可視側でそれぞれの倍率を掛ける。
            const opt = { depth: false, channels: 2 as const };
            pair = [ new ExtraTexture( w, h, glenv, opt ), new ExtraTexture( w, h, glenv, opt ) ];
            this._pair.set( glenv, pair );
        }
        this._write_index ^= 1;
        this.extra_texture_cache.set( glenv, pair[this._write_index] );
    }


    /** 前フレームに書いた側 (更新シェーダーの入力)。 */
    private _prevTexture( glenv: GLEnv ): GpuTexture | null
    {
        const pair = this._pair.get( glenv );
        return pair ? pair[this._write_index ^ 1].getColorTexture() : null;
    }


    protected override render( viewer: Viewer, setup: WaterFoamRenderer.Setup ): void
    {
        const glenv  = viewer.glenv;
        const device = glenv.device;

        if ( !this._mesh ) {
            const quad = WaterFoamRenderer.createGridMesh( glenv, 1 );
            this._mesh = quad.mesh;
            this._mesh_buffers = quad.buffers;
        }
        if ( !this._material ) {
            this._material = new WaterFoamMaterial( glenv );
        }
        this._foam_pass ??= new DrawPass( glenv );

        const patch_size = setup.patch_size;

        // 前フレームぶんを控えてから更新する。
        this._prev_origin[0] = this.patch_origin[0];
        this._prev_origin[1] = this.patch_origin[1];
        this._prev_size = this.patch_size;

        // スナップしないと移流のたびに半テクセルずれて泡が滲む。
        const texel = this.snapPatch( setup.center, patch_size );

        const prev_tex = this._prevTexture( glenv );
        // パッチの大きさが変わったフレームは履歴を捨てる。縮尺が違う泡を
        // 引き伸ばして重ねると、帯が二重に見える。
        const has_prev = this._has_prev && !!prev_tex && this._prev_size === patch_size;

        const now = setup.wave.time;
        // 停止・巻き戻し・初回は積分しない。dt が負や巨大だと泡が一瞬で
        // 飽和するか、全部消える。
        const raw_dt = now - this._last_time_sec;
        const dt = ( has_prev && raw_dt > 0.0 ) ? Math.min( raw_dt, 0.25 ) : 0.0;
        this._last_time_sec = now;

        // 描画先は基底の beforeExtraRender が bind した書き込み側の ExtraTexture
        const target = FrameBuffer.getActiveFrameBuffer();
        if ( !target ) {
            throw new Error( "WaterFoamRenderer: no frame buffer is bound" );
        }
        const pass    = target.render_pass;
        const targets = target.targets;

        const material = this._material;
        const mesh     = this._mesh;
        const send     = () => {
            material.setParameters(
                setup.wave,
                {
                    origin:      this.patch_origin,
                    size:        patch_size,
                    prev_origin: this._prev_origin,
                    prev_size:   this._prev_size > 0 ? this._prev_size : patch_size,
                    has_prev,
                    texel,
                },
                setup.basis,
                {
                    dt,
                    flow:  setup.flow,
                    slope: setup.slope,
                    crest: setup.crest,
                    group: setup.group,
                    life:  setup.life,
                    rise:  setup.rise,
                },
                setup.shore );
            if ( setup.noise_texture ) {
                material.bindNoise( setup.noise_texture );
            }
            if ( prev_tex ) {
                material.bindPrev( prev_tex );
            }
        };

        device.clearTargets( pass, targets, [ 0.0, 0.0, 0.0, 1.0 ] );

        const foam_pass = this._foam_pass;
        foam_pass.run( pass, targets, () => {
            foam_pass.encodeMesh( material, mesh, FOAM_STATE, send );
        } );

        this._has_prev = true;
        this._valid = true;
    }


    /** 泡を更新するパス */
    private _foam_pass?: DrawPass;


    protected override releaseOwnedTargets( glenv?: GLEnv ): void
    {
        // {@link ExtraRenderer} は cache に入っている 1 枚しか解放しない。
        for ( const [ env, pair ] of this._pair ) {
            if ( glenv && env !== glenv ) continue;
            pair[0].destroy();
            pair[1].destroy();
            this._pair.delete( env );
        }
        this._has_prev = false;
    }


    protected override disposeOwned(): void
    {
        this._material?.dispose();
        this._material = undefined;
        this._foam_pass = undefined;
    }

}


export namespace WaterFoamRenderer {

export interface Setup extends WaterBakeRenderer.Setup {
    /** 表層の流れ [m/s] (波平面座標) */
    flow: Vector2;
    slope: number;
    crest: number;
    group: number;
    /** 泡が消えるまでの時定数 [sec] */
    life: number;
    /** 砕け続けたときに飽和するまでの時間 [sec] */
    rise: number;
    wave: WaterFoamMaterial.WaveParameter;
    basis: WaterFoamMaterial.BasisParameter;
    /** 浅水砕波の生成源。パッチ中心を覆う汀線マップが無ければ undefined。 */
    shore?: WaterFoamMaterial.ShoreParameter;
    noise_texture: GpuTexture | null;
}

} // namespace WaterFoamRenderer


export default WaterFoamRenderer;
