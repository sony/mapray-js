import { ExtraRenderer } from "./ExtraRenderer";
import GeoMath, { Vector2, Vector3 } from "./GeoMath";
import GLEnv from "./GLEnv";
import Mesh from "./Mesh";
import MeshBuffer from "./MeshBuffer";
import type GpuTexture from "./gpu/GpuTexture";
import Viewer from "./Viewer";


/**
 * 水面の値をカメラ周辺のパッチのテクスチャへ書き込む追加パスの共通部分。
 *
 * シーン描画より前に 1 枚描き、間引き、失敗したら止まり、パッチ原点をテクセルへ
 * 丸める。
 *
 * {@link ExtraRenderer} を使うのは FBO の bind/unbind とフレーム内の実行位置が
 * そのまま欲しいから。
 *
 * **1 つの Viewer からのみ使える。** テクスチャは GLEnv ごとに持つが、書き込み先や
 * パッチの位置といったフレームごとの状態は 1 組しかない。基底の {@link ExtraRenderer}
 * がこの形なので、ここだけ直しても揃わない。
 *
 * @internal
 */
export abstract class WaterBakeRenderer<S extends WaterBakeRenderer.Setup> extends ExtraRenderer {

    /** 波平面の基底と水面の設定。可視の水面側から毎フレーム渡される。 */
    private _setup?: S;

    /** このフレームに設定が積まれたか ({@link isSkipFrame} を参照)。 */
    private _setup_fresh: boolean = false;

    /**
     * 前回書き込んだ時刻 [秒]。
     *
     * 初回は必ず書き込みたいので、どんな間隔より古い値から始める。0 近くにすると、
     * 間隔を秒単位まで伸ばしたときに初回が遅れる。
     */
    private _last_bake_sec: number = -1e9;

    /** 一度失敗したら以降は書き込まない (毎フレーム同じ例外を投げ続けないため)。 */
    private _failed: boolean = false;

    /** 作り直しの間隔 [秒]。 */
    private _bake_interval_sec: number;

    /** 1 度でも書き込めたか。書き込む前のテクスチャを読ませない。 */
    protected _valid: boolean = false;

    protected _mesh?: Mesh;

    /** 格子の VBO / IBO。Mesh.dispose() は GL バッファを削除しないので、ここで持って消す。 */
    protected _mesh_buffers: MeshBuffer[] = [];

    /** 今フレームのパッチ (水面シェーダーが引き当てに使う)。 */
    private _patch_origin: Vector2 = GeoMath.createVector2();
    private _patch_size: number = 0;

    /** 書き込んだときの align 原点。パッチと歩調を合わせるため別に控える。 */
    private _bake_align_origin: Vector3 | null = null;
    private readonly _bake_align_origin_buf: Vector3 = GeoMath.createVector3();


    protected constructor( width: number, height: number, priority: number, bake_interval_sec: number )
    {
        super( width, height, priority );
        this._bake_interval_sec = bake_interval_sec;
    }


    /**
     * 波平面の基底と波の設定を渡す。
     *
     * 可視の水面と同じ値でなければ書き込む模様がずれるため、水面側が持っている
     * 値をそのまま渡す。
     */
    setup( setup: S | undefined ): void
    {
        this._setup = setup;
        this._setup_fresh = setup !== undefined;
        if ( !setup ) {
            this._valid = false;
            this.onSetupCleared();
        }
    }


    /** 設定が外れたときに派生側が捨てるもの。 */
    protected onSetupCleared(): void {}


    /**
     * 書き込みに失敗して止まったか。
     *
     * 失敗はビューア全体を止めないよう飲み込むので、外から見えないと機能が無効の
     * まま気付けない。
     *
     * @internal
     */
    get failed(): boolean { return this._failed; }


    /** 書き込み済みのマップ (未生成なら null)。 */
    getBakedTexture( glenv: GLEnv ): GpuTexture | null
    {
        return this._valid ? this.getExtraTexture( glenv ) : null;
    }


    /** 今フレームのパッチ原点 (波平面座標 [m])。 */
    get patch_origin(): Vector2 { return this._patch_origin; }

    /** 今フレームのパッチの一辺 [m]。 */
    get patch_size(): number { return this._patch_size; }

    /**
     * 書き込んだときの align 原点 (GOCS)。まだ書き込んでいなければ null。
     *
     * 読む側はこれと {@link patch_origin} / {@link patch_size} を 1 組の座標系として
     * 使う。最新の設定から返すと、書き込みを間引いているあいだ原点だけが先に動き、
     * 模様が最大 align_size ぶんずれて滑る。
     */
    get align_origin(): Vector3 | null { return this._bake_align_origin; }


    /** 作り直しの間隔を変える [Hz]。 */
    protected setBakeHz( hz: number ): void
    {
        this._bake_interval_sec = 1.0 / hz;
    }


    override isInvisible(): boolean
    {
        return !this._setup;
    }


    /**
     * 書き込むフレームを間引く。
     *
     * 設定が来ていないフレーム (水面が無い・機能が無効・水面が画面外) は書き込まない。
     * 設定は水面プリミティブを描くときに積まれるので、水面が画面外へ出ると更新が
     * 来なくなり、前フレームの設定が残るだけになる。これを見ないと、画面に映って
     * いない水面のために毎フレーム書き込み続ける。
     */
    override isSkipFrame( viewer: Viewer ): boolean
    {
        if ( !this._setup_fresh ) {
            return true;
        }
        this._setup_fresh = false;

        const now = viewer.water_resource.getElapsedTimeSec();
        const dt = now - this._last_bake_sec;
        // dt < 0 は時刻が巻き戻ったとき。追従させる。
        // 描画先を作り直した直後は、時刻が止まっていても 1 回書き込む (履歴の無い書き込みは積分しない)。
        if ( dt >= this._bake_interval_sec || dt < 0.0 || ( !this._valid && !this._failed ) ) {
            this._last_bake_sec = now;
            return false;
        }
        return true;
    }


    override extraRender( viewer: Viewer ): void
    {
        const setup = this._setup;
        // 描画先が bind されていないまま描くと、書き込む矩形がそのまま画面に出る。
        if ( !setup || this._failed || !this.isNowExtraRendering( viewer ) ) {
            return;
        }
        try {
            this.render( viewer, setup );
        }
        catch ( e ) {
            // 1 つのパスの失敗でビューア全体を止めない。例外がここから出ると FBO が
            // bind されたまま残り、以降のフレームで別のパスが落ちる。
            this._failed = true;
            this._valid = false;
            console.error( this.bake_name + " disabled:", e );
        }
    }


    /** 書き込みの本体。例外は {@link extraRender} が捕まえる。 */
    protected abstract render( viewer: Viewer, setup: S ): void;

    /** 失敗を報せるときの名前。 */
    protected abstract get bake_name(): string;


    /**
     * パッチ原点をテクセルに丸める。返値はそのテクセルの大きさ [m]。
     *
     * カメラが動いたときのちらつきを抑える (シャドウマップの安定化と同じ考え方)。
     */
    protected snapPatch( center: Vector2, patch_size: number ): number
    {
        // パッチと同じフレームの align 原点を控える。読む側が 1 組として使うため。
        const origin = this._setup ? this._setup.align_origin : null;
        if ( origin ) {
            this._bake_align_origin = GeoMath.copyVector3( origin, this._bake_align_origin_buf );
        }

        const texel = patch_size / this.getExtraTextureWidth();
        this._patch_origin[0] = Math.floor( ( center[0] - 0.5 * patch_size ) / texel ) * texel;
        this._patch_origin[1] = Math.floor( ( center[1] - 0.5 * patch_size ) / texel ) * texel;
        this._patch_size = patch_size;
        return texel;
    }


    /**
     * 書き込み先 (FBO とテクスチャ) だけを手放し、設定も外す。
     *
     * 機能が止まったとき (品質・setter で 0・水域の種類) に呼ぶ。シェーダーとメッシュは
     * 残すので、再開してもリンクし直さない。波の場の glsl は 1000 行を超え、
     * コンパイルし直すとそのフレームが目に見えて止まる。
     *
     * @internal
     */
    releaseTargets(): void
    {
        if ( this._setup === undefined && this.extra_texture_cache.size === 0 ) {
            return;
        }
        this.setup( undefined );
        this.releaseOwnedTargets();
        super.dispose();
        this._bake_align_origin = null;
    }


    override dispose( glenv?: GLEnv ): void
    {
        // {@link ExtraRenderer} は FBO しか解放しない。メッシュとシェーダーはここで解放する。
        // 最後の水面エンティティを外すたびに painter.dispose() が来るので、放置すると
        // attach と detach を繰り返すぶんだけ積み上がる。
        this._mesh?.dispose();
        this._mesh = undefined;
        for ( const buffer of this._mesh_buffers ) buffer.dispose();
        this._mesh_buffers = [];
        this.releaseOwnedTargets( glenv );
        this.disposeOwned();
        super.dispose( glenv );

        // 確保したものを捨てたので、状態も捨てる。残すと次のようになる。
        // - 失敗の記録: 品質の切り替えや文脈の復帰で作り直しても、以降一度も書き込まない。
        // - 書き込み済みの印と派生側の履歴: 作り直した空のテクスチャを前フレームの結果として読む。
        // - 設定: 捨てたテクスチャへ次のフレームで書き込み、FBO を確保し直す。
        this._setup = undefined;
        this._setup_fresh = false;
        this._failed = false;
        this._valid = false;
        this._bake_align_origin = null;
        this.onSetupCleared();
    }


    /** 派生側が自分で確保した書き込み先 (基底の FBO 以外) を解放する。 */
    protected releaseOwnedTargets( _glenv?: GLEnv ): void {}


    /** 派生側が自分で確保したマテリアルを解放する。 */
    protected abstract disposeOwned(): void;


    /** [0,1]^2 を覆う三角形格子。div = 1 なら四角形 1 枚になる。 */
    protected static createGridMesh( glenv: GLEnv, div: number ): { mesh: Mesh, buffers: MeshBuffer[] }
    {
        const stride = div + 1;
        const num_vertices = stride * stride;
        const vertices = new Float32Array( num_vertices * 2 );
        for ( let j = 0; j <= div; ++j ) {
            for ( let i = 0; i <= div; ++i ) {
                const k = ( j * stride + i ) * 2;
                vertices[k    ] = i / div;
                vertices[k + 1] = j / div;
            }
        }
        const indices = new Uint32Array( div * div * 6 );
        let n = 0;
        for ( let j = 0; j < div; ++j ) {
            for ( let i = 0; i < div; ++i ) {
                const a = j * stride + i;
                const b = a + 1;
                const c = a + stride;
                const d = c + 1;
                indices[n++] = a; indices[n++] = b; indices[n++] = d;
                indices[n++] = a; indices[n++] = d; indices[n++] = c;
            }
        }
        const vbuf = new MeshBuffer( glenv, vertices );
        const ibuf = new MeshBuffer( glenv, indices, { target: MeshBuffer.Target.INDEX } );
        const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, num_vertices );
        init.addAttribute( "a_grid", vbuf, 2, Mesh.ComponentType.FLOAT );
        init.addIndex( ibuf, indices.length, Mesh.ComponentType.UNSIGNED_INT );
        return { mesh: new Mesh( glenv, init ), buffers: [ vbuf, ibuf ] };
    }

}


export namespace WaterBakeRenderer {

/** 書き込むパスが共通で要る設定。 */
export interface Setup {
    /** パッチの一辺 [m] */
    patch_size: number;

    /** パッチの中心 (波平面座標 [m]) */
    center: Vector2;

    /**
     * 波平面座標の基準にした align 原点 (GOCS)。
     *
     * 可視の水面側は primitive のモデル原点から align 原点を作るため、こちらと
     * 一致しない。読み手はこの差を足して座標系を合わせる。
     */
    align_origin: Vector3;
}

} // namespace WaterBakeRenderer


export default WaterBakeRenderer;
