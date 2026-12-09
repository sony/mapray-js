import { cfa_assert } from "./util/assertion";
import Shader from "./Shader";
import GLEnv from "./GLEnv";
import TextureBinder from "./TextureBinder";
import type GpuTexture from "./gpu/GpuTexture";
import type WebGL2Texture from "./gpu/webgl2/WebGL2Texture";
import type DynamicBuffers from "./gpu/DynamicBuffers";
import Device from "./gpu/Device";
import GeoMath, { Vector2, Vector3, Vector4, Matrix } from "./GeoMath";
import RenderStage from "./RenderStage";
import Primitive from "./Primitive";
import Text from "./util/Text";
import WebGL2UniformBlockBindings from "./gpu/webgl2/WebGL2UniformBlockBindings";
import type UniformBuffer from "./gpu/UniformBuffer";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type { UniformFormat } from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type MaterialHook from "./MaterialHook";
import type RenderState from "./gpu/RenderState";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import type WebGL2UniformWriter from "./gpu/webgl2/WebGL2UniformWriter";



// コンストラクタの引数と公開範囲は派生クラスごとに違うので、prototype だけでマテリアルクラスとみなす
type MaterialClass = { readonly prototype: Material };


const BUILTIN_MATERIAL_CLASSES = new WeakSet<MaterialClass>();


/**
 * マテリアルクラスを mapray の内蔵として登録する。そのクラスの直接のインスタンスだけが {@link Material.is_builtin} を真にする
 *
 * @internal
 */
export function registerBuiltinMaterial( material_class: MaterialClass ): void
{
    BUILTIN_MATERIAL_CLASSES.add( material_class );
}


/**
 * マテリアル
 *
 * テクスチャのバインドには {@link Material.bindTexture2D} / {@link Material.bindTexture3D} を使用する。
 * これらのメソッドは、指定したユニットに同じテクスチャがすでにバインドされている場合、WebGL API の呼び出しをスキップする。
 *
 * シェーダには Mapray 内部で `MAPRAY_` プレフィックスのマクロが自動定義されるため、
 * このクラスとその派生クラスに渡すシェーダでは `MAPRAY_` で始まる識別子を使用しないこと。
 */
class Material {

    /**
     * mapray の内蔵のマテリアルクラスそのものか (アプリの派生クラスは偽)
     *
     * @internal
     */
    get is_builtin(): boolean { return this._is_builtin; }

    private readonly _is_builtin: boolean;

    /**
     * @internal
     * @param glenv   - WebGL 環境
     * @param vs_code - 頂点シェーダのソースコード
     * @param fs_code - フラグメントシェーダのソースコード
     */
    constructor( glenv: GLEnv, vs_code: string, fs_code: string );

    /**
     * 内蔵のマテリアル用。描くプログラムはパイプラインのディスクリプタから作るので、シェーダを渡さなければ GL のプログラムを作らない
     *
     * @param glenv   - WebGL 環境
     * @param vs_code - 頂点シェーダのソースコード
     * @param fs_code - フラグメントシェーダのソースコード
     *
     * @internal
     */
    constructor( glenv: GLEnv, vs_code?: string, fs_code?: string );

    constructor( glenv:    GLEnv,
                 vs_code?: string,
                 fs_code?: string )
    {
        this.glenv = glenv;
        // 内蔵のマテリアルは生の GL で VAO・divisor を触らないので、前後の後始末を軽くできる。派生したアプリのマテリアルは new.target が違う
        this._is_builtin = BUILTIN_MATERIAL_CLASSES.has( new.target );

        // WebGPU はパイプラインが WGSL を持つので GLSL は組まない。uniform の位置が
        // 空になり、値は `beginRecording` の記録先だけへ届く
        const is_webgpu = glenv.backend === Device.Backend.WEBGPU;
        // WebGPU に GL のテクスチャユニットは無い。バインドは記録先へ届くので持たない
        this.texture_binder = is_webgpu ? null as unknown as TextureBinder
                                        : TextureBinder.of( glenv.context as WebGL2RenderingContext );
        // シェーダのコンパイルエラーを同期的に通知できるよう、描画に使うかどうかにかかわらずプログラムを生成する。
        const shader_unit = ( is_webgpu || vs_code === undefined || fs_code === undefined ) ? null : this._build_shaders( vs_code, fs_code );
        // `_program` の型は公開の d.ts に出るので広げない。WebGPU と、シェーダを渡さないマテリアルが null を持つ
        this._program          = shader_unit?.program ?? null as unknown as WebGLProgram;
        this._vertex_attribs   = shader_unit?.vertex_attribs ?? [];
        this._uniform_location = shader_unit?.uniform_location ?? {};
        this._shader_units     = shader_unit ? { DEFAULT_KEY: shader_unit } : {};
        this.parameters = new Map<string, Material.Parameter>();
        // シェーダ頂点属性名 → メッシュ側のバインドキー。ドローコールごとの Map 全走査を避けるためのキャッシュ
        this._attrib_bind_names = new Map<string, string>();
    }


    /**
     * 指定されたシェーダが定義済みであるかを返却します。
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param key - キー
     * @return シェーダが定義されている場合に `true`
     */
    protected isShaderAvailable( key: string ): boolean
    {
        return !!this._shader_units[key];
    }


    /**
     * シェーダを切り替える。
     * 事前にシェーダを登録しておく（{@link Material.registerShader} ）。
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param key - キー
     */
    protected useShader( key: string ): void
    {
        // WebGPU に GLSL のプログラムは無い。落とすと点群のような variant を切り替える
        // マテリアルが WebGPU で 1 フレームも描けない (`registerShader` も何も登録しない)
        if ( this.glenv.backend === Device.Backend.WEBGPU ) return;

        const shader_unit = this._shader_units[key];
        if ( !shader_unit ) {
            throw new Error( "shader not found" );
        }
        this._program = shader_unit.program;
        this._vertex_attribs = shader_unit.vertex_attribs;
        this._uniform_location = shader_unit.uniform_location;
    }


    /**
     * シェーダを登録する
     *
     * シェーダでは `MAPRAY_` で始まる識別子を使用しないこと (Mapray 内部で同プレフィックスのマクロが定義されるため)。
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param key - キー
     * @param vs_code - 頂点シェーダのソースコード
     * @param fs_code - フラグメントシェーダのソースコード
     */
    protected registerShader( key: string, vs_code: string, fs_code: string ): void
    {
        if ( this.glenv.backend === Device.Backend.WEBGPU ) return;

        const shader_unit = this._shader_units[key];
        if ( shader_unit ) {
            const gl = this.glenv.context;
            gl.deleteProgram( shader_unit.program );
        }
        const unit = this._build_shaders( vs_code, fs_code );
        Material.applyUniformAliases( unit.uniform_location, this.parameters );
        this._shader_units[key] = unit;
    }


    /**
     * シェーダを破棄する
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param key - キー
     */
    protected disposeShader( key: string ): void
    {
        // `registerShader` が WebGPU で何も登録しないので、対になるこちらも
        // 何もしない。`glenv.context` を参照すると例外になる
        if ( this.glenv.backend === Device.Backend.WEBGPU ) return;

        const gl = this.glenv.context;
        const shader_unit = this._shader_units[key];
        gl.deleteProgram( shader_unit.program );
        delete this._shader_units[key];
    }


    /**
     * シェーダをビルドする
     *
     * @param vs_code - 頂点シェーダのソースコード
     * @param fs_code - フラグメントシェーダのソースコード
     *
     * @return リンク済みのプログラムオブジェクト
     */
    private _build_shaders( vs_code: string, fs_code: string ): ShaderUnit
    {
        const shader  = new Shader( this.glenv, vs_code, fs_code );
        const program = this._link_shaders( shader.vs_object, shader.fs_object );
        const vertex_attribs = this._create_vertex_attribs( program );
        const uniform_location = this._create_uniform_location( program );
        this._bind_uniform_blocks( program );
        shader.dispose();
        const source_code = {
            vs: vs_code,
            fs: fs_code,
        };
        return { program, vertex_attribs, uniform_location, source_code };
    }


    /**
     * シェーダをリンク
     *
     * @param vs - 頂点シェーダ
     * @param fs - フラグメントシェーダ
     *
     * @return リンクされたプログラムオブジェクト
     *
     * @throws {Error} リンクエラー
     */
    private _link_shaders( vs: WebGLShader,
                           fs: WebGLShader ): WebGLProgram
    {
        const gl = this.glenv.context;
        const program = gl.createProgram();
        if ( !program ) {
            throw new Error( "Failed to create a program object" );
        }

        try {
            gl.attachShader( program, vs );
            gl.attachShader( program, fs );
            gl.linkProgram( program );
            if ( !gl.getProgramParameter( program, gl.LINK_STATUS ) ) {
                // リンクエラー
                const log = gl.getProgramInfoLog( program );
                gl.detachShader( program, fs );
                gl.detachShader( program, vs );
                throw new Error( "Failed to link shader objects: " + log );
            }
        }
        catch ( e ) {
            gl.deleteProgram( program );
            throw e;
        }

        return program;
    }


    /**
     * 頂点属性情報を作成
     *
     * @return 頂点属性名前とロケーションの配列
     */
    private _create_vertex_attribs( program: WebGLProgram ): VertexAttributeEntry[]
    {
        const      gl = this.glenv.context;
        const attribs = [];

        const num_items = gl.getProgramParameter( program, gl.ACTIVE_ATTRIBUTES );
        cfa_assert( typeof num_items === 'number' );  // このパラメータは整数を返す

        for ( let i = 0; i < num_items; ++i ) {
            const info = gl.getActiveAttrib( program, i );
            cfa_assert( info !== null );  // 個数範囲内なら存在すると仮定

            const attrib = {
                name:     info.name,
                location: gl.getAttribLocation( program, info.name ),
                type:     info.type,
            };

            attribs.push( attrib );
        }

        // getActiveAttrib の列挙順はドライバ依存。enableAndDisableVertexAttribArray は昇順前提なので location 順にしておく
        attribs.sort( ( a, b ) => a.location - b.location );

        return attribs;
    }


    /** 対応表 ({@link WebGL2UniformBlockBindings.POINTS}) のブロックをバインドポイントへ関連付ける。バッファは管理クラスが {@link WebGL2UniformBlockBindings.bind} でバインドする */
    private _bind_uniform_blocks( program: WebGLProgram ): void
    {
        WebGL2UniformBlockBindings.linkDeclaredBlocks( this.glenv.context, program );
    }


    /**
     * uniform 変数のロケーション辞書を作成
     *
     * @return ロケーション辞書
     */
    private _create_uniform_location( program: WebGLProgram ): UniformLocationDict
    {
        const gl      = this.glenv.context;
        const dict: UniformLocationDict = {};

        // Uniform 変数のロケーション
        const num_items = gl.getProgramParameter( program, gl.ACTIVE_UNIFORMS );
        cfa_assert( typeof num_items === 'number' );  // このパラメータは整数を返す

        for ( let i = 0; i < num_items; ++i ) {
            const info = gl.getActiveUniform( program, i );
            cfa_assert( info !== null );  // 個数範囲内なら存在すると仮定

            const location = gl.getUniformLocation( program, info.name );
            if ( location ) {
                dict[info.name] = location;
            }
            else {
                // console.warn( this.constructor.name + ".shader." +  info.name + " is missing." );
            }

            // 配列の uniform は ACTIVE_UNIFORMS に先頭要素 "name[0]" のみが返るため、
            // 後続要素のロケーションも取得して setXxx( "name[i]" ) で個別に設定できるようにする
            if ( info.size > 1 && info.name.endsWith( "[0]" ) ) {
                const base = info.name.slice( 0, -3 );
                for ( let k = 1; k < info.size; ++k ) {
                    const element = `${base}[${k}]`;
                    const element_location = gl.getUniformLocation( program, element );
                    if ( element_location ) {
                        dict[element] = element_location;
                    }
                }
            }
        }

        return dict;
    }

    /**
     * 描画ごとの uniform ブロック
     *
     * `*Pipeline.DRAW_UNIFORMS` を返す。エンコーダで描くときの書き込み先になる。
     * `null` を返すマテリアルはエンコーダで描けない。
     *
     * @internal
     */
    get draw_uniforms(): UniformBufferFormat | null { return null; }


    /**
     * エンコーダで描くためのパイプラインのディスクリプタ
     *
     * ディスクリプタを持たないマテリアルは `null` を返し、呼び出し側はエンコーダで描かない。
     * ディスクリプタは {@link pipeline_variant}・描画先・レンダーステートの組ごとに 1 つで、バリアントが同じマテリアルどうしは同じディスクリプタを返す。
     * `EntityMaterial` ではなくここに置くのは、3D Tiles・雲・太陽などのマテリアルが `Material` を直継承するため。
     *
     * @param pass         - 描画先
     * @param render_state - レンダーステート
     *
     * @internal
     */
    pipelineOption( pass:         RenderPass,
                    render_state: RenderState ): RenderPipeline.Option | null
    {
        const variant = this.pipeline_variant;
        const known = PipelineOptionCache.find( variant, pass, render_state );
        if ( known !== undefined ) return known;

        const made = this.describePipeline( pass, render_state );
        PipelineOptionCache.store( variant, pass, render_state, made );
        return made;
    }


    /**
     * {@link pipelineOption} で取得したディスクリプタを描画に使用できるかを返す。
     * ユーザーのフックを含むパイプラインは `Device.checkPipeline` で検証し、確認済みのステージを
     * `MaterialHook.markStagesVerified` で記録する。検証中でも、すべてのステージを別のパイプラインで
     * 確認できていれば描画する。失敗は `MaterialHook.markCompileFailed` で記録し、以降は同じ GLEnv でフックを無効にする。
     *
     * @param option    - 描くディスクリプタ (頂点の形を解決した後のもの)
     * @param draw_hook - 描くフック。同じソースのフックはバリアントを共有するので、バリアントを作ったフックとは限らない。呼び手が持たない経路では省略し、マテリアルが答える ({@link linked_hook})
     *
     * @internal
     */
    isPipelineReady( option: RenderPipeline.Option, draw_hook?: MaterialHook ): boolean
    {
        const stages = this.linked_stages;
        if ( stages === 0 ) return true;
        const hook = draw_hook ?? this.linked_hook;
        cfa_assert( hook !== undefined );
        const glenv  = this.glenv;
        const errors = glenv.device.checkPipeline( option );
        if ( errors === null ) return hook.areStagesVerified( glenv, stages );
        if ( errors.length === 0 ) {
            hook.markStagesVerified( glenv, stages );
            return true;
        }
        hook.markCompileFailed( glenv, errors.join( "\n" ) );
        return false;
    }


    /**
     * ディスクリプタに連結したユーザーのフックのステージ (`STAGE_FRAGMENT` / `STAGE_VERTEX` のビット和)。無ければ 0
     *
     * @internal
     */
    protected get linked_stages(): number { return 0; }


    /**
     * 呼び出し元がフックを指定しない場合にマテリアルが使用するフック。{@link isPipelineReady} を参照。
     *
     * @internal
     */
    protected get linked_hook(): MaterialHook | undefined { return undefined; }


    /**
     * ディスクリプタを作る
     *
     * ディスクリプタを持たないマテリアルは `null` を返す。戻り値は {@link pipelineOption} が使い回すので、後から書き換えてはいけない。
     * 読んでよいのは {@link pipeline_variant} が区別するものと引数だけ。
     *
     * @param _pass         - 描画先
     * @param _render_state - レンダーステート
     *
     * @internal
     */
    protected describePipeline( _pass:         RenderPass,
                                _render_state: RenderState ): RenderPipeline.Option | null
    {
        return null;
    }


    /**
     * {@link describePipeline} が参照する設定を含むバリアント。同じ設定には同じオブジェクトを返す。
     * 既定ではマテリアル自身を返す。点群や B3D など、描画ごとにバリアントが変わるマテリアルはオーバーライドする。
     * `PolygonMaterial` でもオーバーライドできるよう、可視性は `protected` にしない。
     *
     * @internal
     */
    get pipeline_variant(): object { return this; }


    /**
     * uniform ブロックを組み立てて送る
     *
     * 名前はシェーダの uniform 名そのもので、ブロックに無い名前を渡すと例外になる。
     * 事前に `bindProgram()` すること。
     *
     * @param format - ブロックの並び
     * @param values - uniform 名から値
     *
     * @internal
     */
    sendUniforms( format: UniformBufferFormat,
                  values: UniformBufferFormat.Values ): void
    {
        if ( this._recording !== null ) {
            // エンコーダ経由で描くときは GL へ送らず、動的バッファの領域へ積む
            const target = this._recordingTarget( format );
            format.writeValues( target.f32, target.i32, values );
            ++target.generation;
            return;
        }

        const scratch = Material._scratchBlock( format );
        format.writeValues( scratch.f32, scratch.i32, values );
        this.sendPackedUniforms( format, scratch.f32, scratch.i32, values );
    }


    /**
     * 詰めたブロックのうち、`values` が持つ名前だけを GL のプログラムへ送る
     *
     * GL を直接呼ぶ描画が、ステージごとの uniform ブロックの値 (`StageUniforms`) を送るのにも使う。
     * 事前に `bindProgram()` すること。
     *
     * @param format - ブロックの並び
     * @param f32    - 詰めたブロックの float ビュー
     * @param i32    - 同じバイト列の int ビュー
     * @param values - 送る uniform を名前に持つ辞書。値は見ない
     *
     * @internal
     */
    sendPackedUniforms( format: UniformBufferFormat,
                        f32:    Float32Array,
                        i32:    Int32Array,
                        values: UniformBufferFormat.Values ): void
    {
        // 指定された uniform だけを送る。ブロック全体を送ると、`setObjToClip` などで設定済みの値を
        // 上書きする。他のメソッドから同じ uniform を変更できるため、直前と同じ値でも送る。
        this._uniformWriter( format ).writeNamesAlways( f32, i32, values );
    }


    /**
     * uniform を一つ送る。位置は {@link UniformBufferFormat.require} で読み込み時に取得する。
     * 呼び出す前に `bindProgram()` でプログラムをバインドする。
     *
     * @param format  - ブロックの並び
     * @param uniform - 送る uniform の位置
     * @param value   - 値。数値かその配列
     *
     * @internal
     */
    sendUniform( format:  UniformBufferFormat,
                 uniform: UniformFormat,
                 value:   number | ArrayLike<number> ): void
    {
        if ( this._recording !== null ) {
            const target = this._recordingTarget( format );
            uniform.writeTo( target.f32, target.i32, value );
            ++target.generation;
            return;
        }

        const scratch = Material._scratchBlock( format );
        uniform.writeTo( scratch.f32, scratch.i32, value );
        this._uniformWriter( format ).writeIndex( scratch.f32, scratch.i32, uniform.index );
    }


    /**
     * 記録中のブロックの書き込み先
     *
     * 記録先の無いブロックへ送ろうとしたら例外にする。エラーを出さずに GL へ落とすと、
     * バインドしていないプログラムへ書き込んで原因が分からなくなる。
     */
    private _recordingTarget( format: UniformBufferFormat ): DynamicBuffers.Allocation
    {
        // 1 描画の記録は同じブロックへ何本も続けて送るので、直前のルックアップの結果を使う
        if ( format === this._last_target_format ) return this._last_target!;
        const target = this._recording!.uniforms.get( format );
        if ( target === undefined ) {
            throw new Error( "mapray: this uniform block has no recording target" );
        }
        this._last_target_format = format;
        this._last_target = target;
        return target;
    }


    /** GL を直接呼ぶ描画の組み立て用。並びが同じなら使い回す */
    private static _scratchBlock( format: UniformBufferFormat ): UniformBlock
    {
        let scratch = Material._scratch_blocks.get( format );
        if ( scratch === undefined ) {
            const f32 = new Float32Array( format.byte_size / 4 );
            scratch = { f32, i32: new Int32Array( f32.buffer ) };
            Material._scratch_blocks.set( format, scratch );
        }
        return scratch;
    }


    /**
     * {@link sendUniforms} と {@link bindTexture2D} の呼び出しを、WebGL に送らず記録する。
     * uniform はブロックごとの領域に書き、テクスチャと {@link bindUniformBuffer} のバッファは {@link endRecording} で返す。
     * 記録先を指定していないブロックに uniform を送ると例外を投げる。
     * 描画ごとの uniform ブロックを記録する。ステージ共通のブロックはマテリアルから書き込まない。
     *
     * @param uniforms - uniform ブロックごとの書き込み先
     *
     * @internal
     */
    beginRecording( uniforms: Map<UniformBufferFormat, DynamicBuffers.Allocation> ): void
    {
        if ( this._recording !== null ) {
            throw new Error( "mapray: beginRecording was called while recording" );
        }

        const resources = this._draw_resources;
        resources.clear();

        this._recording = { uniforms, resources };
        this._last_target_format = null;
    }


    /**
     * {@link beginRecording} を終え、記録したリソースを返す
     *
     * **戻り値は描画ごとに使い回す。** 次の記録を始める前に使い切ること。
     *
     * @return テクスチャはユニット番号から、{@link bindUniformBuffer} のバッファはエントリの名前から取得する
     *
     * @internal
     */
    endRecording(): Map<Material.RecordedKey, Material.RecordedResource>
    {
        const textures = this._recording?.resources ?? new Map<Material.RecordedKey, Material.RecordedResource>();
        this._recording = null;
        this._last_target_format = null;
        this._last_target = null;
        return textures;
    }


    /** {@link beginRecording} と {@link endRecording} の間か @internal */
    get is_recording(): boolean { return this._recording !== null; }


    /**
     * 記録中に直接 setter を呼んでいないか
     *
     * 記録中は別のプログラムがバインドされていて、書いても GL は INVALID_OPERATION を出すだけで値が消える。
     * uniform がプログラムに在るかは見ない。在れば値が記録先へ届かず、無ければ効かない呼び出しで、
     * どちらもバグなので WebGPU (位置が常に空) でも捕まえる。
     */
    private _assertNotRecording( name: string ): void
    {
        if ( this._recording !== null ) {
            throw new Error( `mapray: '${name}' was set directly while recording` );
        }
    }


    /**
     * ライターを取得する
     *
     * uniform の位置はプログラムと並びの両方で決まる。1 つのマテリアルが
     * 2 つのブロックを送ることがあるので、片方だけをキーにしてはいけない。
     */
    private _uniformWriter( format: UniformBufferFormat ): WebGL2UniformWriter
    {
        const program = this._program;
        if ( program === null ) {
            // WebGPU のマテリアルは GLSL を組まない。uniform は記録先へ送ること
            throw new Error( "mapray: this material has no GLSL program" );
        }

        // 書き出しは device が持つものを使う。マテリアルとバインドグループが別々に
        // 持つと、同じプログラムへ書く相手が 2 つになる
        return this.glenv.webgl2_device.uniform_writer_cache.get( program, format );
    }




    /**
     * RID を色成分へ詰める
     *
     * 返す配列は使い回しの一時領域なので、次の呼び出しまでに使い切ること。
     *
     * @param id - RID
     *
     * @internal
     */
    protected _ridVector( id: number ): Vector4
    {
        return Material.ridColor( id, Material._rid );
    }


    /**
     * RID を色成分 (RGBA、各 0〜1) へ詰める。`PickTool.readRid` が戻す形
     *
     * @param id  - RID
     * @param dst - 結果を入れる先
     *
     * @internal
     */
    static ridColor( id: number, dst: Vector4 ): Vector4
    {
        dst[0] = ( id >> 12 & 0xF ) / 0xF;
        dst[1] = ( id >>  8 & 0xF ) / 0xF;
        dst[2] = ( id >>  4 & 0xF ) / 0xF;
        dst[3] = ( id       & 0xF ) / 0xF;
        return dst;
    }

    private static readonly _rid = GeoMath.createVector4();  // 計算用一時領域

    /**
     * リソースを破棄
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     */
    dispose(): void
    {
        if ( this.glenv.backend !== Device.Backend.WEBGPU ) {
            // 既定のプログラムと useShader で選んだプログラムは _shader_units にも入っているので、二度消さない
            const deleted = Object.values( this._shader_units ).some( unit => unit.program === this._program );
            for ( const key of Object.keys( this._shader_units ) ) {
                this.disposeShader( key );
            }
            if ( !deleted ) this.glenv.context.deleteProgram( this._program );
        }
        // @ts-ignore
        this._shader_units = {};
        // これ以降 this にはアクセスされないので null でも構わない
        // @ts-ignore
        this._program = null;
    }


    /**
     * マテリアルを更新
     * フレーム毎に呼ばれる
     * @internal
     */
    updateMaterial( stage: RenderStage, primitive: Primitive ): void
    {
    }


    /**
     * プログラムを束縛
     * フレーム毎に呼ばれる
     * @internal
     */
    bindProgram(): void
    {
        if ( this.glenv.backend !== Device.Backend.WEBGL2 ) return;
        const gl = this.glenv.context;
        gl.useProgram( this._program );
    }


    /**
     * 真偽値パラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 真偽値
     */
    setBoolean( name:  string,
                value: boolean ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform1i( location, value ? 1 : 0 );
        }
    }


    /**
     * 整数パラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 整数値
     */
    setInteger( name:  string,
                value: number ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform1i( location, value );
        }
    }


    /**
     * 整数パラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 整数値
     */
    setIntegerArray( name:  string,
                     value: Int32Array | number[] ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform1iv( location, value );
        }
    }


    /**
     * 整数ベクトルパラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 整数配列
     */
    setIVector3( name:  string,
                 value: Int32List ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform3iv( location, value );
        }
    }


    /**
     * 整数ベクトルパラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 整数配列
     */
    setIVector3Array( name:  string,
                      value: Int32Array | number[] ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform3iv( location, value );
        }
    }


    /**
     * float パラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name   変数名
     * @param value  float 値
     */
    setFloat( name:  string,
              value: number ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform1f( location, value );
        }
    }


    /**
     * float 配列 (uniform float[N]) パラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名 (配列の場合は "name[0]" の形式)
     * @param value - float 配列
     */
    setFloatArray( name:  string,
                   value: Float32Array | number[] ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform1fv( location, value );
        }
    }


    /**
     * 2次ベクトルパラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 2次ベクトル
     */
    setVector2( name:  string,
                value: Vector2 ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            if ( value instanceof Float64Array ) {
                GeoMath.copyVector2( value, temp_vector2 );
                gl.uniform2fv( location, temp_vector2 );
            }
            else {
                gl.uniform2fv( location, value );
            }
        }
    }


    /**
     * 2次ベクトルパラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 2次ベクトル
     */
    setVector2Array( name:  string,
                     value: Float32Array | number[] ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniform2fv( location, value );
        }
    }


    /**
     * 3次ベクトルパラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 3次ベクトル
     */
    setVector3( name:  string,
                value: Readonly<Vector3> ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            if ( value instanceof Float64Array ) {
                GeoMath.copyVector3( value, temp_vector3 );
                gl.uniform3fv( location, temp_vector3 );
            }
            else {
                gl.uniform3fv( location, value );
            }
        }
    }


    /**
     * 4次ベクトルパラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 4次ベクトル
     */
    setVector4( name:  string,
                value: Vector4 ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            if ( value instanceof Float64Array ) {
                GeoMath.copyVector4( value, temp_vector4 );
                gl.uniform4fv( location, temp_vector4 );
            }
            else {
                gl.uniform4fv( location, value );
            }
        }
    }


    /**
     * 3×3 行列パラメータ (uniform mat3) を設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 列優先の 9 要素の行列
     */
    setMatrix3( name:  string,
                value: Float32Array | number[] ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniformMatrix3fv( location, false, value );
        }
    }


    /**
     * 行列パラメータを設定
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param name  - 変数名
     * @param value - 行列
     */
    setMatrix( name:  string,
               value: Matrix ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            if ( value instanceof Float64Array ) {
                GeoMath.copyMatrix( value, temp_matrix );
                gl.uniformMatrix4fv( location, false, temp_matrix );
            }
            else {
                gl.uniformMatrix4fv( location, false, value );
            }
        }
    }


    /**
     * 4×4 行列配列パラメータ (uniform mat4[]) を設定
     *
     * @param name  - 変数名 ("name[0]" の形式)
     * @param value - 列優先の 16×N 要素の Float32Array
     * @internal
     */
    setMatrixArray( name:  string,
                    value: Float32Array ): void
    {
        this._assertNotRecording( name );
        const location = this._getUniformLocation( name );
        if ( location !== undefined ) {
            const gl = this.glenv.context;
            gl.uniformMatrix4fv( location, false, value );
        }
    }


    /**
     * uniform location 取得
     *
     * 別名 (alias_name) は登録時に {@link Material.applyUniformAliases} で
     * ロケーション辞書へ展開済みのため、辞書検索 1 回で解決できる
     * (毎フレーム全 uniform が通るホットパスで Map.get や instanceof を実行しない)。
     *
     * @param name  uniform 名
     */
    private _getUniformLocation( name: string )
    {
        return this._uniform_location[name];
    }


    /**
     * 頂点属性データを束縛
     * @internal
     *
     * @param mesh_attribs - メッシュ側の頂点属性データ
     */
    bindVertexAttribs( mesh_attribs: AttributeBindInfoDict ): void
    {
        // _vertex_attribs は location 順なので、required_locations も昇順になる
        const locations = this._pointVertexAttribs( mesh_attribs );
        this.glenv.enableAndDisableVertexAttribArray( locations );

        // 生の gl.vertexAttribDivisor が残したかもしれない divisor で描くと全頂点が 1 頂点目になるので、記録が不明なら 0 へ戻す
        const vertex_attribs = this.glenv.webgl2_device.vertex_attribs;
        for ( const location of locations ) {
            if ( vertex_attribs.divisorOf( location ) === undefined ) vertex_attribs.setDivisor( location, 0 );
        }
    }


    /** 各頂点属性のバッファバインドおよびポインタ設定を行い、設定した location の配列を返す (有効化は行わない) */
    private _pointVertexAttribs( mesh_attribs: AttributeBindInfoDict ): number[]
    {
        const gl = this.glenv.context;
        const mtl_attribs = this._vertex_attribs;  // マテリアル側の頂点属性データ配列
        const num_attribs = mtl_attribs.length;
        const required_locations: number[] = [];

        for ( let i = 0; i < num_attribs; ++i ) {
            const mtl_attrib  = mtl_attribs[i];

            // 事前構築した逆引きを使う (parameters 全走査は hot path に載せない)
            const attrib_name = this._attrib_bind_names.get( mtl_attrib.name ) ?? mtl_attrib.name;

            const mesh_attrib = mesh_attribs[attrib_name];
            const location    = mtl_attrib.location;

            if ( mesh_attrib !== undefined ) {
                required_locations.push( location );
                // 頂点属性データを束縛
                gl.bindBuffer( gl.ARRAY_BUFFER, mesh_attrib.buffer );
                if ( this._isIntegerType( mesh_attrib.component_type ) && this._isIntegerType( mtl_attrib.type ) ) {
                    gl.vertexAttribIPointer( location,
                        mesh_attrib.num_components,
                        mesh_attrib.component_type,
                        mesh_attrib.byte_stride,
                        mesh_attrib.byte_offset );
                }
                else {
                    gl.vertexAttribPointer( location,
                        mesh_attrib.num_components,
                        mesh_attrib.component_type,
                        mesh_attrib.normalized,
                        mesh_attrib.byte_stride,
                        mesh_attrib.byte_offset );
                }
            }
        }
        return required_locations;
    }


    /**
     * 頂点属性のロケーションを取得
     *
     * @param name - シェーダ側の属性名
     * @return ロケーション (プログラムに無い属性は -1)
     * @internal
     */
    getVertexAttribLocation( name: string ): number
    {
        const mtl_attribs = this._vertex_attribs;
        for ( let i = 0; i < mtl_attribs.length; ++i ) {
            if ( mtl_attribs[i].name === name ) {
                return mtl_attribs[i].location;
            }
        }
        return -1;
    }


    /**
     * type が整数頂点属性か
     */
    private _isIntegerType( type: GLenum )
    {
        const gl = this.glenv.context;
        return type === gl.BYTE ||
        type === gl.UNSIGNED_BYTE ||
        type === gl.SHORT ||
        type === gl.UNSIGNED_SHORT ||
        type === gl.INT ||
        type === gl.UNSIGNED_INT ||
        type === gl.INT_VEC2 ||
        type === gl.INT_VEC3 ||
        type === gl.INT_VEC4 ||
        type === gl.UNSIGNED_INT_VEC2 ||
        type === gl.UNSIGNED_INT_VEC3 ||
        type === gl.UNSIGNED_INT_VEC4;
    }


    /**
     * テクスチャをバインド
     *
     * 指定したユニットに同じテクスチャがすでにバインドされている場合は WebGL API の呼び出しをスキップする。
     * 呼び出し後のアクティブテクスチャユニット (`ACTIVE_TEXTURE`) は保証されないため、直後に WebGL のテクスチャ操作を直接行ってはならない。
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param unit    - テクスチャユニット番号
     * @param texture - テクスチャオブジェクト
     * @throws Error  WebGPU で呼んだとき
     */
    bindTexture2D( unit:    number,
                   texture: WebGLTexture )
    {
        this._assertTextureUnitAvailable( "bindTexture2D" );
        this._assertNotRecording( `texture unit ${unit}` );
        this.texture_binder.bindUnit( unit, this.glenv.context.TEXTURE_2D, texture );
    }


    /**
     * 3Dテクスチャをバインド
     *
     * 指定したユニットに同じテクスチャがすでにバインドされている場合は WebGL API の呼び出しをスキップする。
     * 呼び出し後のアクティブテクスチャユニット (`ACTIVE_TEXTURE`) は保証されないため、直後に WebGL のテクスチャ操作を直接行ってはならない。
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     *
     * @param unit    - テクスチャユニット番号
     * @param texture - テクスチャオブジェクト
     * @throws Error  WebGPU で呼んだとき
     */
    bindTexture3D( unit: number, texture: WebGLTexture )
    {
        this._assertTextureUnitAvailable( "bindTexture3D" );
        this._assertNotRecording( `texture unit ${unit}` );
        this.texture_binder.bindUnit( unit, this.glenv.context.TEXTURE_3D, texture );
    }


    /**
     * 2D 配列テクスチャをバインド
     *
     * @param unit    - テクスチャユニット番号
     * @param texture - バインドするテクスチャオブジェクト
     * @internal
     */
    bindTexture2DArray( unit: number, texture: WebGLTexture )
    {
        this._assertNotRecording( `texture unit ${unit}` );
        this.texture_binder.bindUnit( unit, this.glenv.context.TEXTURE_2D_ARRAY, texture );
    }


    /**
     * GPU テクスチャをバインド
     *
     * テクスチャの次元 (2D・3D・2D 配列) に合うターゲットへバインドする。
     * それ以外は {@link bindTexture2D} と同じ。
     *
     * @param unit    - テクスチャユニット番号
     * @param texture - テクスチャ
     * @internal
     */
    bindGpuTexture( unit: number, texture: GpuTexture ): void
    {
        if ( this._recordTexture( unit, texture ) ) return;
        const gl_texture = texture as WebGL2Texture;
        this.texture_binder.bindUnit( unit, gl_texture.target, gl_texture.handle );
    }


    /**
     * マテリアルのグループの uniform ブロックへバッファをバインドする
     *
     * 記録の中でだけ呼べる。バインドしたバッファは {@link endRecording} が返す。
     *
     * @param name   - レイアウトのエントリの名前
     * @param buffer - バインドするバッファ
     * @internal
     */
    bindUniformBuffer( name: string, buffer: UniformBuffer ): void
    {
        if ( this._recording === null ) {
            throw new Error( `mapray: '${name}' can only be bound to a UniformBuffer while recording` );
        }
        this._recording.resources.set( name, buffer );
    }


    /**
     * 指定ユニットのテクスチャバインドを解除する。
     *
     * 注意: アクティブテクスチャユニット (`ACTIVE_TEXTURE`) も変更される。
     *
     * @param unit    - テクスチャユニット番号
     * @param target  - バインド解除対象のテクスチャターゲット
     * @internal
     */
    unbindTexture( unit: number, target: number ): void
    {
        this.texture_binder.unbindUnit( unit, target );
    }


    /**
     * 記録の中のバインドを覚える
     *
     * @return 記録中で、GL へ送ってはいけないとき `true`
     */
    private _recordTexture( unit: number, texture: GpuTexture ): boolean
    {
        if ( this._recording !== null ) {
            this._recording.resources.set( unit, texture );
            return true;
        }
        return false;
    }


    /**
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     */
    public registerVertexAttribute( option: Material.VertexAttributeOption ): void
    {
        this._assertRuntimeParameterAvailable( "registerVertexAttribute" );
        this.parameters.set( option.alias_name ?? option.name, new Material.VertexAttribute( option ));
        this._attrib_bind_names = Material.buildAttribBindNameMap( this.parameters );
    }

    /**
     * Uniformパラメータを登録します
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     */
    public registerUniform( option: Material.UniformOption ): void
    {
        this._assertRuntimeParameterAvailable( "registerUniform" );
        this.parameters.set( option.alias_name ?? option.name, new Material.Uniform( option ));
        // 別名を全シェーダのロケーション辞書へ展開する (setXxx のホットパスで解決しない)
        for ( const unit of Object.values( this._shader_units ) ) {
            Material.applyUniformAliases( unit.uniform_location, this.parameters );
        }
    }

    /**
     * 実行時にパラメータを足せるか確かめる
     *
     * WebGPU のパイプラインは頂点レイアウトと uniform ブロックの並びを生成時に固定するので、実行時に足せない。
     */
    private _assertRuntimeParameterAvailable( what: string ): void
    {
        this.glenv.assertWebGL2Only( what, "A pipeline fixes its vertex layout and uniform block when it is created." );
    }


    /**
     * GL のテクスチャユニットへ直接バインドできるか確かめる
     *
     * WebGPU のテクスチャはバインドグループで渡すので、ユニットが無い。
     */
    private _assertTextureUnitAvailable( what: string ): void
    {
        this.glenv.assertWebGL2Only( what, "A pipeline takes its textures from a bind group and has no texture units." );
    }

    /**
     * Uniformパラメータの値を更新します
     *
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     */
    public setUniformValue( name: string, value: any ): void {
        const parameter = this.parameters.get( name );
        if ( !(parameter instanceof Material.Uniform) ) {
            throw new Error( "unsupported value: " + name );
        }
        parameter.value = value;
    }


    /**
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     */
    protected readonly glenv:       GLEnv;
    /** @internal */
    protected readonly texture_binder: TextureBinder;
    private readonly _shader_units: { [id: string]: ShaderUnit };
    /** @internal */
    protected _program:             WebGLProgram;


    /** {@link beginRecording} が設定する記録先 */
    private _recording: {
        uniforms: Map<UniformBufferFormat, DynamicBuffers.Allocation>,
        resources: Map<Material.RecordedKey, Material.RecordedResource>,
    } | null = null;

    /** {@link _recordingTarget} が直前に取得したブロックとその領域 */
    private _last_target_format: UniformBufferFormat | null = null;
    private _last_target: DynamicBuffers.Allocation | null = null;

    /** ブロックの組み立て用。並びが同じなら使い回す */
    private static readonly _scratch_blocks =
        new WeakMap<UniformBufferFormat, UniformBlock>();

    /** {@link endRecording} が返すリソース。描画ごとに使い回す */
    private readonly _draw_resources = new Map<Material.RecordedKey, Material.RecordedResource>();

    private _vertex_attribs:        VertexAttributeEntry[];
    private _uniform_location:      UniformLocationDict;

    /**
     * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
     * @experimental
     */
    protected readonly parameters: Map<string, Material.Parameter>;

    /**
     * shader 頂点属性名 → メッシュ側の bind キー
     */
    private _attrib_bind_names: Map<string, string>;

}



/**
 * リンク済みみシェーダ及び関連情報
 */
export interface ShaderUnit {

    /**
     * プログラムオブジェクト
     */
    program: WebGLProgram;

    /**
     * マテリアル側の頂点属性データ配列
     */
    vertex_attribs: VertexAttributeEntry[];

    /**
     * uniform 変数のロケーション辞書
     */
    uniform_location: UniformLocationDict;

    /**
     * ソースコード（デバッグ用）
     */
    source_code?: {
        vs: string;
        fs: string;
    };
}



/**
 * uniform ブロック 1 個分の書き込み用ビュー
 */
interface UniformBlock {

    f32: Float32Array;

    i32: Int32Array;

}


/**
 * {@link Material._vertex_attribs} のエントリー
 */
interface VertexAttributeEntry {

    /**
     * 頂点属性の名前
     */
    name: string;


    /**
     * 頂点属性の配置
     */
    location: number;

    /**
     * 頂点属性
     */
    type: GLenum;

}


const temp_vector2 = new Float32Array( 2 );
const temp_vector3 = new Float32Array( 3 );
const temp_vector4 = new Float32Array( 4 );
const temp_matrix  = new Float32Array( 16 );


/**
 * 辞書: uniform 変数名 -> ロケーション
 */
interface UniformLocationDict {

    [name: string]: WebGLUniformLocation | undefined;

}


/**
 * 頂点属性の束縛情報
 *
 * @see {@link AttribDataDict}, {@link Material.bindVertexAttribs}
 */
export interface AttributeBindInfo {

    buffer: WebGLBuffer;

    num_components: number;

    component_type: GLenum;

    normalized: boolean;

    byte_stride: number;

    byte_offset: number;

}


/**
 * 辞書: 頂点属性名 -> 頂点属性の束縛情報
 *
 * @see {@link Material.bindVertexAttribs}
 */
export interface AttributeBindInfoDict {

    [name: string]: AttributeBindInfo | undefined;

}


const DEFAULT_KEY: string = "DEFAULT";


namespace Material {


/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export type UniformType = "float" | "int" | "vec3" | "ivec3";

/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export type AttributeType = "float" | "vec3" | "vec4";


/** {@link Material.endRecording} のキー。テクスチャはユニット番号、uniform バッファはエントリの名前 @internal */
export type RecordedKey = number | string;

/** {@link Material.endRecording} が返すリソース @internal */
export type RecordedResource = GpuTexture | UniformBuffer;


/**
 * parameters から shader attrib 名 → bind キーの逆引きを構築する
 *
 * {@link Material.bindVertexAttribs} の毎 draw 全走査を避けるために使う。
 * @internal
 */
export function buildAttribBindNameMap( parameters: Map<string, Parameter> ): Map<string, string>
{
    const map = new Map<string, string>();

    for ( const [key, value] of parameters ) {
        if ( value instanceof Material.VertexAttribute ) {
            map.set( value.name, key );
        }
    }

    return map;
}


/**
 * uniform の別名 (alias_name) をロケーション辞書へ焼き込む
 *
 * 別名は登録時に確定するので、{@link Material._getUniformLocation} で
 * 毎回引き直す必要はない。別名のキーへ実 uniform 名のロケーションを写して
 * おけば、setXxx 側は辞書 1 回引きになる。
 * @internal
 */
export function applyUniformAliases( uniform_location: UniformLocationDict,
                                     parameters: Map<string, Parameter> ): void
{
    for ( const [key, value] of parameters ) {
        if ( value instanceof Material.Uniform && key !== value.name ) {
            // 配列の uniform は辞書に "name[0]" "name[1]" … でしか入らないので、実名で見つからなければ
            // 先頭要素を写し、残りの要素も別名側 "key[i]" へ写す
            uniform_location[key] = uniform_location[value.name] ?? uniform_location[`${value.name}[0]`];
            const prefix = `${value.name}[`;
            for ( const name of Object.keys( uniform_location ) ) {
                if ( name.startsWith( prefix ) ) {
                    uniform_location[key + name.slice( value.name.length )] = uniform_location[name];
                }
            }
        }
    }
}


/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export class Parameter {
    constructor() {
    }
}


/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export interface UniformOption {
    /**
     * シェーダーに定義されている uniform 名
     */
    name: string;
    /**
     * 設定時に使用する uniform 名
     */
    alias_name?: string;
    type: UniformType;
    initialValue: any;
}


/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export class Uniform extends Parameter {
    name: string;
    type: UniformType;
    value: any;

    constructor( option: UniformOption ) {
        super();
        this.name = option.name;
        this.value = option.initialValue;
        this.type = option.type;
    }
}


/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export interface VertexAttributeOption {
    /**
     * シェーダーに定義されている attribute 名
     */
    name: string;
    /**
     * 設定時に使用する attribute 名
     */
    alias_name?: string;
    type: AttributeType;
}


/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export class VertexAttribute extends Parameter {
    name: string;
    type: AttributeType;

    constructor( option: VertexAttributeOption ) {
        super();
        this.name = option.name;
        this.type = option.type;
    }
}



/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export interface ShaderHookOption {
    name: string;
    vs_decl?: string;
    vs_funcs?: FuncOption[];
    vs_injects?: {
        [name: string]: FuncInjectOption;
    };
    fs_decl?: string;
    fs_funcs?: FuncOption[];
    fs_injects?: {
        [name: string]: FuncInjectOption;
    };

    // `*_wgsl` は WebGPU が読む。WGSL は型名も組み込みも違うので、GLSL から変換せず断片を書いた人が両方書く
    /** 頂点ステージの宣言 (WGSL) @internal */
    vs_decl_wgsl?: string;

    /** 頂点ステージの関数 (WGSL)。`fn 名( 引数 ) -> 戻り値 { ... }` @internal */
    vs_funcs_wgsl?: FuncOption[];

    /** 頂点ステージの関数への差し込み (WGSL) @internal */
    vs_injects_wgsl?: {
        [name: string]: FuncInjectOption;
    };

    /** フラグメントステージの宣言 (WGSL) @internal */
    fs_decl_wgsl?: string;

    /** フラグメントステージの関数 (WGSL) @internal */
    fs_funcs_wgsl?: FuncOption[];

    /** フラグメントステージの関数への差し込み (WGSL) @internal */
    fs_injects_wgsl?: {
        [name: string]: FuncInjectOption;
    };
}


/**
 * @internal
 */
export class ShaderSourceBuilder {

    _decl: string;

    _funcs: Func[];

    _funcMap: Map<string, Func>;

    _main?: Func;

    _language: Device.ShaderLanguage;


    constructor( language: Device.ShaderLanguage = Device.ShaderLanguage.GLSL ) {
        this._decl = "";
        this._funcs = [];
        this._funcMap = new Map<string, Func>();
        this._language = language;
    }


    /**
     * フックの断片を積む
     *
     * 言語ごとにフィールドが分かれているので、どちらを読むかはここで決める。
     * WGSL の断片を持たないフックは WebGPU で何も足さない。マテリアルがそれで描けるかは呼び出し側が担保する。
     *
     * @param hooks - フックの並び
     * @param stage - 頂点ステージかフラグメントステージか
     */
    addHooks( hooks: ShaderHookOption[], stage: "vertex_shader" | "fragment_shader" ): void
    {
        const wgsl = this._language === Device.ShaderLanguage.WGSL;
        const vertex = stage === "vertex_shader";

        for ( const hook of hooks ) {
            const name = hook.name;

            const decl = wgsl ? ( vertex ? hook.vs_decl_wgsl : hook.fs_decl_wgsl )
                              : ( vertex ? hook.vs_decl      : hook.fs_decl );
            if ( decl ) this.addDeclaration( decl, { defInfo: name } );

            const funcs = wgsl ? ( vertex ? hook.vs_funcs_wgsl : hook.fs_funcs_wgsl )
                               : ( vertex ? hook.vs_funcs      : hook.fs_funcs );
            if ( funcs ) {
                for ( const option of funcs ) {
                    this.addFunc( Func.fromOption( option, this._language ), { defInfo: name } );
                }
            }

            const injects = wgsl ? ( vertex ? hook.vs_injects_wgsl : hook.fs_injects_wgsl )
                                 : ( vertex ? hook.vs_injects      : hook.fs_injects );
            if ( injects ) {
                for ( const key of Object.keys( injects ) ) {
                    this.injectFunc( key, injects[key], { defInfo: name } );
                }
            }
        }
    }


    addDeclaration( decl: string, option: { defInfo?: string }={} ) {
        this._decl += Text.indent(decl);
        DEBUG: {
            if ( option.defInfo ) {
                this._decl += `  //<< defined in [${option.defInfo}]` + Text.LINE_BREAK;
            }
        }
        this._decl += Text.LINE_BREAK;
    }


    addFunc( func: Func, option: { defInfo?: string }={} ) {
        if ( this._funcMap.get( func.name ) ) {
            throw new Error( `func already exists: ${func.name}` );
        }
        DEBUG: {
            func.defInfo = option.defInfo;
        }

        if ( func.name === "main" ) {
            this._main = func;
        }
        else {
            this._funcs.push( func );
        }

        this._funcMap.set( func.name, func );
    }


    injectFunc( name: string, injectOption: FuncInjectOption, option: { defInfo?: string }={} ) {
        const func = this._funcMap.get( name );
        if ( !func ) throw new Error( `func not found: ${name}` );

        if ( injectOption.override ) {
            func.setInnerCode( injectOption.override );
        }

        if ( injectOption.preamble ) {
            if ( option.defInfo ) {
                func.pushPreambleCode( injectOption.preamble.replace(new RegExp("(\\S)\n", "g"), `$1  //<< inject[${option.defInfo}]\n` ) );
            }
            else {
                func.pushPreambleCode( injectOption.preamble );
            }
        }

        if ( injectOption.postamble ) {
            if ( option.defInfo ) {
                func.pushPostambleCode( injectOption.postamble.replace(new RegExp("(\\S)\n", "g"), `$1  //<< inject[${option.defInfo}]\n` ) );
            }
            else {
                func.pushPostambleCode( injectOption.postamble );
            }
        }

        if ( injectOption.transform ) {
            const code = injectOption.transform( func.getInnerCode() )
            func.setInnerCode( code );
        }
    }


    createSource() {
        if ( !this._main ) {
            throw new Error( "main function is not defined" );
        }
        return [
            this._decl,
            this._funcs.map( func => func.getDefCode() ).filter( code => code !== "" )
                       .join( Text.LINE_BREAK ),
            this._funcs.map( func => func.getOuterCode() ).join( Text.LINE_BREAK + Text.LINE_BREAK ),
            Text.indent( this._main.getOuterCode() ),
        ].filter( part => part !== "" ).join( Text.LINE_BREAK + Text.LINE_BREAK )
    }
}



type FuncOption = [ string, string[], string ] | string;



/**
 * 点群のマテリアルの継承に使う ({@link mapray.PointCloudMaterial})。
 * @experimental
 */
export interface FuncInjectOption {
    preamble?: string;
    override?: string;
    postamble?: string;
    transform?: (parentCode: string) => string;
}



/**
 * @internal
 */
export class Func {
    private _returnType: string;
    private _name: string;
    private _args: string[];
    private _innerCode: string;
    private _defInfo?: string;
    private _language: Device.ShaderLanguage;
    private _prefix: string;

    /**
     * @param prefix - 定義の前に置くもの。WGSL の `@vertex` / `@fragment` など
     */
    constructor( returnType: string, name: string, args: string[], innerCode: string,
                 language: Device.ShaderLanguage = Device.ShaderLanguage.GLSL,
                 prefix: string = "" ) {
        this._returnType = returnType;
        this._name = name;
        this._args = args;
        this._innerCode = "";
        this._language = language;
        this._prefix = prefix;

        this.setInnerCode( innerCode );
    }

    get name(): string { return this._name; }

    get returnType(): string { return this._returnType; }

    get defInfo(): string | undefined { return this._defInfo; }

    set defInfo( value: string | undefined ) { this._defInfo = value; }

    getInnerCode(): string { return this._innerCode }

    setInnerCode( innerCode: string ): void {
        this._innerCode = Text.indent(innerCode);
    }

    pushPreambleCode( preambleCode: string ): void {
        this._innerCode = Text.indent(preambleCode) + Text.LINE_BREAK + this._innerCode;
    }

    pushPostambleCode( postamble: string ): void {
        this._innerCode = this._innerCode + Text.LINE_BREAK + Text.indent( postamble );
    }

    getDefCode(): string {
        // WGSL に前方宣言は無い。定義の順で解決する
        if ( this._language === Device.ShaderLanguage.WGSL ) return "";

        const args = this._args.length === 0 ? "" : " " + this._args.join(", ") + " ";
        return `${this._returnType} ${this._name}(${args});` + (this._defInfo ? `  //<< defined in [${this._defInfo}]` : "");
    }

    getOuterCode(): string {
        const args = this._args.length === 0 ? "" : " " + this._args.join(", ") + " ";
        let devInfo = "";
        DEBUG: {
            if ( this._defInfo ) {
                devInfo += `//<< defined in [${this._defInfo}]\n`;
            }
        }
        if ( this._language === Device.ShaderLanguage.WGSL ) {
            const ret = this._returnType === "" ? "" : ` -> ${this._returnType}`;
            const pre = this._prefix === "" ? "" : this._prefix + "\n";
            return `${devInfo}${pre}fn ${this._name}(${args})${ret} {\n${Text.indent1(this._innerCode)}\n}`;
        }
        return `${devInfo}${this._returnType} ${this._name}(${args}) {\n${Text.indent1(this._innerCode)}\n}`
    }

    static fromOption( option: FuncOption, language: Device.ShaderLanguage = Device.ShaderLanguage.GLSL ): Func {
        if ( language === Device.ShaderLanguage.WGSL ) return Func._fromWgslOption( option );

        let typeAndName: string;
        let args: string[];
        let content: string;
        if ( typeof( option ) === "string" ) {
            option = Text.indent(option);
            const g = (text: string) => `(${text})`;

            /*
            "   returnType funcName( args ) {  gl_Position = ...  }       "
            ^|<--------- firstLine ------->|{|<---- content ---->|}|<--->|$
            */
            let m = option.match( new RegExp("^" + g("[^{]*") + "\\{" + g(".*") + "\\}" + "[^}]*$", "s") );
            if ( !m ) throw new Error( "parse error: " + option );
            const firstLine = m[1].trim();
            content = Text.indent(m[2]);

            /*
            "returnType funcName( arg1, arg2, ..., arg )       "
            ^|<- typeAndName ->| |<------ args ------>| |<--->|$
            */
            m = firstLine.match( new RegExp("^" + g("[^(]*") + "\\(" + g(".*") + "\\)" + "[^)]*$", "s") );
            if ( !m ) throw new Error( "parse error: " + firstLine );
            typeAndName = m[1].trim();
            args = m[2].trim().split(",").map(arg => arg.trim());
        }
        else {
            typeAndName = option[0];
            args = option[1];
            content = option[2];
        }
        const [ returnType, name ] = typeAndName.split(new RegExp("\\s+"));
        return new Func(returnType, name, args, content);
    }


    /**
     * WGSL の関数を読む
     *
     * `fn 名( 引数 ) -> 戻り値 { 本体 }`。戻り値は省略できる。GLSL と構文が
     * 違うので解析も分ける (`->` と `fn`、引数が `名 : 型`)。
     */
    private static _fromWgslOption( option: FuncOption ): Func {
        if ( typeof( option ) !== "string" ) {
            const [ typeAndName, args, content ] = option;
            const [ name, returnType ] = typeAndName.split( "->" ).map( t => t.trim() );
            return new Func( returnType ?? "", name.replace( /^fn\s+/, "" ), args, content,
                             Device.ShaderLanguage.WGSL );
        }

        const text = Text.indent( option );
        const m = text.match( new RegExp(
            "^\\s*fn\\s+(\\w+)\\s*\\(([^)]*)\\)\\s*(?:->\\s*([^{]+?))?\\s*\\{(.*)\\}[^}]*$", "s" ) );
        if ( !m ) throw new Error( "parse error: " + option );

        const args = m[2].trim() === "" ? [] : m[2].split( "," ).map( a => a.trim() );
        return new Func( ( m[3] ?? "" ).trim(), m[1], args, Text.indent( m[4] ),
                         Device.ShaderLanguage.WGSL );
    }
}



} // namespace Material


export default Material;
