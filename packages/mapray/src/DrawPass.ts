/**
 * 描画パス 1 本の開閉と、そのパスへ積む描画インタフェース
 *
 * 開く → 描く → 動的バッファを送る → 記録のパス共有の領域を捨てる → `end` → `submit` の順を持つ。
 * 囲む形 ({@link run}) と遅れて開く形 ({@link runDeferred}) は同じオブジェクトの 2 つの使い方。
 * どの種類の描画も {@link encode} を通る。
 *
 * @internal
 */

import DrawRecorder, { type DrawSource } from "./DrawRecorder";
import { MeshDrawSource } from "./DrawSources";
import type GLEnv from "./GLEnv";
import type Material from "./Material";
import type MaterialHook from "./MaterialHook";
import type Mesh from "./Mesh";
import type ComputePassEncoder from "./gpu/ComputePassEncoder";
import type RenderPass from "./gpu/RenderPass";
import type RenderPassEncoder from "./gpu/RenderPassEncoder";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type StageUniforms from "./StageUniforms";


class DrawPass<C extends DrawPass.Counts = DrawPass.Counts> {

    /**
     * @param glenv       - 描画環境。デバイスが差された後に作る
     * @param owner       - パスの持ち主のステージ。持たないパスは、ディスクリプタを {@link run} で開いた描画先で取得し、まだ描けない描画を数えない
     * @param render_pass - ディスクリプタを取得するときに渡す描画先。省略すると `owner` の描画先を積む時点で読む
     */
    constructor( glenv:       GLEnv,
                 owner:       DrawPass.Owner | null = null,
                 render_pass: RenderPass | null = null )
    {
        this._glenv       = glenv;
        this._owner       = owner;
        this._render_pass = render_pass;
        this._open_pass   = null;
        this._encoder     = null;
        this._in_section  = false;
        this._counts      = null;
        this._stage_uniforms = null;
        this.recorder     = new DrawRecorder( glenv.device, glenv.frame_textures, this );
    }


    /** このパスへ積む描画の記録 */
    readonly recorder: DrawRecorder;


    /** 開いているパスのエンコーダ。閉じていれば `null` */
    get encoder(): RenderPassEncoder | null { return this._encoder; }


    /** パスが開いているか */
    get is_open(): boolean { return this._encoder !== null; }


    /** {@link run}・{@link runDeferred} の `body` の中か */
    get in_section(): boolean { return this._in_section; }


    /** いまの区間が積めた描画を数える先。区間の外と、数えない区間では `null` */
    get counts(): C | null { return this._counts; }


    /**
     * 記録する描画が読む、ステージごとの uniform ブロックの値の表
     *
     * 持ち主が在れば、その記録の時点の持ち主の表。持ち主の無いパスは {@link setStageUniforms} で渡した表で、渡さなければ `null`。
     */
    get stage_uniforms(): StageUniforms | null
    {
        return this._owner?.stage_uniforms ?? this._stage_uniforms;
    }


    /**
     * 持ち主の無いパスへ、記録の前に値の表を渡す
     *
     * ステージごとのブロックを読むパイプラインを、持ち主の無いパスで記録する呼び手 (点群の compute) だけが使う。
     *
     * @param values - 値の表
     */
    setStageUniforms( values: StageUniforms ): void
    {
        this._stage_uniforms = values;
    }


    /** 積む描画のディスクリプタを取得するときに渡す描画先 */
    get render_pass(): RenderPass
    {
        const pass = this._render_pass ?? this._owner?.render_pass ?? this._open_pass;
        if ( pass === null ) {
            throw new Error( "mapray: the pass is not open" );
        }
        return pass;
    }


    /**
     * パスを開いて `body` を実行し、例外が出ても必ず閉じる
     *
     * `body` が何も積まなくても開く (消去を持つ描画先は、開くと消去が走る)。
     *
     * @param pass    - 描画先のディスクリプタ
     * @param targets - 描画先のアタッチメント
     * @param body    - 描画本体
     * @param counts  - 積めた描画を数える先
     */
    run( pass:    RenderPass,
         targets: RenderPass.Targets,
         body:    ( encoder: RenderPassEncoder ) => void,
         counts:  C | null = null ): void
    {
        this._enter( counts );
        try {
            this._open_pass = pass;
            body( this._begin( pass, targets ) );
        }
        finally {
            this._leave();
        }
    }


    /**
     * パスを開かずに区間へ入り、`body` を実行する
     *
     * パスは {@link encode} が最初に積むときに開く。描画先は開く時点の `owner` のもの。
     * 区間の中で {@link close} したパスは、次に積むときに開き直す。
     *
     * @param counts - 積めた描画を数える先
     * @param body   - 描画本体
     */
    runDeferred( counts: C, body: () => void ): void
    {
        this._enter( counts );
        try {
            body();
        }
        finally {
            this._leave();
        }
    }


    /**
     * 区間の中で、閉じていればパスを開く
     *
     * @return 開いているパスのエンコーダ
     */
    open(): RenderPassEncoder
    {
        const encoder = this._encoder;
        if ( encoder !== null ) return encoder;
        const owner = this._owner;
        if ( !this._in_section || owner === null ) {
            throw new Error( "mapray: the pass is not open" );
        }
        return this._begin( owner.render_pass, owner.render_targets );
    }


    /**
     * 開いていれば閉じる
     *
     * 動的バッファを送った直後に {@link DrawRecorder.reset} を呼ぶ。パス共有の領域は回収と同時に失効するので、
     * 次のパスを開く前に記録する描画も新しい領域を受け取る。
     */
    close(): void
    {
        const encoder = this._encoder;
        if ( encoder === null ) return;
        this._encoder = null;
        const device = this._glenv.device;
        device.dynamic_buffers.flush();
        this.recorder.reset();
        encoder.end();
        device.submit();
    }


    /**
     * 描画を 1 つ積む
     *
     * ディスクリプタでまだ描けない ({@link Material.isPipelineReady}) ときは積まず、`owner` の `num_unready_draws` に数える。
     *
     * @param material - マテリアル
     * @param option   - 未設定のフィールドを埋め終えたディスクリプタ
     * @param source   - 描画の中身
     * @param hook     - 描くフック。省略するとマテリアルが答える。`null` はまだ描けるかを確かめない (描くフックを答えられない呼び手)
     *
     * @return 積んだとき `true`
     */
    encode( material: Material,
            option:   RenderPipeline.Option,
            source:   DrawSource,
            hook?:    MaterialHook | null ): boolean
    {
        if ( hook !== null && !material.isPipelineReady( option, hook ) ) {
            if ( this._owner !== null ) ++this._owner.num_unready_draws;
            return false;
        }
        if ( !this.recorder.encode( this.open(), material, option, material.draw_uniforms, source ) ) return false;
        if ( this._counts !== null ) ++this._counts.encoded;
        return true;
    }


    /**
     * マテリアルとメッシュだけで決まる描画を 1 つ積む
     *
     * @param material     - マテリアル。パイプラインのディスクリプタを持つこと
     * @param mesh         - メッシュ
     * @param render_state - レンダーステート
     * @param record       - マテリアルへパラメータを送る。`false` を返したら描かない
     *
     * @return 積んだとき `true`
     */
    encodeMesh( material:     Material,
                mesh:         Mesh,
                render_state: RenderState,
                record:       () => boolean | void ): boolean
    {
        const source = this._mesh_draw;
        source.mesh   = mesh;
        source.option = mesh.resolveOption( this.optionFor( material, render_state ) );
        source.send   = record;
        return this.encode( material, source.option, source );
    }


    /**
     * マテリアルのディスクリプタ
     *
     * 描画ごとの uniform ブロックはディスクリプタが決め、持たないものは {@link Material.draw_uniforms} が `null`。
     *
     * @param material     - マテリアル。パイプラインのディスクリプタを持つこと
     * @param render_state - レンダーステート
     */
    optionFor( material: Material, render_state: RenderState ): RenderPipeline.Option
    {
        const option = material.pipelineOption( this.render_pass, render_state );
        if ( option === null ) {
            throw new Error( `mapray: ${material.constructor.name} has no pipeline description` );
        }
        return option;
    }


    /**
     * compute パスを積んで `body` を実行し、例外が出ても必ず `end` して {@link DrawRecorder.reset} を呼ぶ
     *
     * 動的バッファの送り出しと `submit` は、後に続く描画パスの {@link close} が行う。記録の結果 (`Recorded`) は領域とグループを
     * 自分で持つので、捨てた後も次の compute パスで使える (1 回の記録を深度と色の 2 本で使う)。
     * 捨てないと、描画パスを開かない呼び手ではフレームごとの値の表とグループが溜まり続ける。
     *
     * @param label - compute パスの名前
     * @param body  - 積む処理
     */
    runCompute( label: string, body: ( encoder: ComputePassEncoder ) => void ): void
    {
        if ( this._encoder !== null ) {
            throw new Error( "mapray: a compute pass cannot be opened while the render pass is open" );
        }
        const encoder = this._glenv.device.beginComputePass( label );
        try {
            body( encoder );
        }
        finally {
            encoder.end();
            this.recorder.reset();
        }
    }


    private _enter( counts: C | null ): void
    {
        if ( this._in_section || this._encoder !== null ) {
            throw new Error( "mapray: the pass is already open" );
        }
        this._in_section = true;
        this._counts     = counts;
    }


    private _leave(): void
    {
        try {
            this.close();
        }
        finally {
            this._in_section = false;
            this._counts     = null;
            this._open_pass  = null;
        }
    }


    private _begin( pass: RenderPass, targets: RenderPass.Targets ): RenderPassEncoder
    {
        const encoder = this._glenv.device.beginRenderPass( pass, targets );
        this._encoder = encoder;
        return encoder;
    }


    private readonly _glenv: GLEnv;

    private readonly _owner: DrawPass.Owner | null;

    private readonly _render_pass: RenderPass | null;

    /** {@link run} で開いた描画先 */
    private _open_pass: RenderPass | null;

    private _encoder: RenderPassEncoder | null;

    private _in_section: boolean;

    private _counts: C | null;

    /** {@link setStageUniforms} で渡した表 */
    private _stage_uniforms: StageUniforms | null;

    /** {@link encodeMesh} が使い回す描画の中身 */
    private readonly _mesh_draw = new MeshDrawSource();

}


namespace DrawPass {

/**
 * 積めた描画の数を足す先
 *
 * @internal
 */
export interface Counts {
    encoded: number;
}


/**
 * パスの持ち主のステージ
 *
 * @internal
 */
export interface Owner {

    /** ディスクリプタの描画先。積む時点で読む */
    readonly render_pass: RenderPass;

    /** {@link render_pass} と対になる描画先。遅れて開くパスが開く時点で読む */
    readonly render_targets: RenderPass.Targets;

    /** ディスクリプタでまだ描けなかった描画の数 */
    num_unready_draws: number;

    /** 記録する描画が読む、ステージごとの uniform ブロックの値の表。持たないなら省く */
    readonly stage_uniforms?: StageUniforms;

}

} // namespace DrawPass


export default DrawPass;
