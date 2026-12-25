import B3dScene from "./B3dScene";
import type Viewer from "./Viewer";
import type B3dProvider from "./B3dProvider";
import RenderStage from "./RenderStage";
import type Ray from "./Ray";
import type Material from "./Material";
import type B3dSceneBase from "./B3dSceneBase";
import WasmTool from "./WasmTool";
import b3dtile_base64 from "./wasm/b3dtile.wasm";
import Tiles3DScene from "./3dtiles/Tiles3DScene";
import type TileSplat from "./3dtiles/TileSplat";
import Tiles3DMeshLoader from "./3dtiles/MeshLoader";
import type Tiles3DProvider from "./3dtiles/Tiles3DProvider";
import type { Vector3, Vector4 } from "./GeoMath";
import type ShadowDirtyState from "./ShadowDirtyState";
import { cfa_assert } from "./util/assertion";


/**
 * {@link Viewer} で表示する複数の {@link B3dScene} インスタンスを管理する。
 *
 * @see {@link Viewer.b3d_collection}
 * @see {@link B3dScene}
 * @see {@link B3dProvider}
 *
 * @hideconstructor
 */
class B3dCollection {

    private _viewer: Viewer;

    private _b3d_scenes: Set<B3dSceneBase>;

    /**
     * B3D デバッグ用の非公開プロパティ
     *
     * @internal
     */
    $debug: B3dCollection.Debug;

    private _wa_module: WebAssembly.Module | null;

    private _shader_cache: B3dCollection.ShaderCache;

    private _tiles3d_mesh_loader: Tiles3DMeshLoader | undefined;

    // DeviceProfile 由来の既定値 (undefined なら未設定 = 各シーンの既定値を使用)
    private _default_sse_threshold: number | undefined;      // Tiles3DScene の SSE 閾値
    private _default_max_texture_size: number | undefined;   // Tiles3DScene のテクスチャ上限
    private _default_max_cache_bytes: number | undefined;    // Tiles3DScene の保持量上限
    private _default_max_content_bytes: number | undefined;  // Tiles3DScene の content 1 ファイルのサイズ上限
    private _default_loader_threads: number | undefined;     // 3D Tiles 読み込みワーカの本数
    private _default_b3d_lod_factor: number | undefined;     // B3dScene の表示詳細度係数


    /**
     * @param viewer  this を所有する Viewer インスタンス
     */
    constructor( viewer: Viewer )
    {
        this._viewer = viewer;  // 未完成インスタンスなので構築子から出てから使用

        this._b3d_scenes = new Set();

        this.$debug = {
            render_mode:   0,     // 0: 通常, 1: 立方体空間も表示
            clip_coloring: false  // クリップされたタイルを着色 (途中変更不可)
        };

        this._wa_module = null;

        this._shader_cache = {};

        this._tiles3d_mesh_loader = undefined;

        this._default_sse_threshold     = undefined;
        this._default_max_texture_size  = undefined;
        this._default_max_cache_bytes   = undefined;
        this._default_max_content_bytes = undefined;
        this._default_loader_threads    = undefined;
        this._default_b3d_lod_factor    = undefined;

        this._loadWasmModule();
    }


    /**
     * this を所有するオブジェクト
     */
    get viewer(): Viewer { return this._viewer; }


    /**
     * B3dScene インスタンスの数
     */
    get num_scenes(): number { return this._b3d_scenes.size; }


    /**
     * シェーダをキャッシュするための特殊なプロパティ
     *
     * @internal
     */
    get shader_cache(): B3dCollection.ShaderCache { return this._shader_cache; }


    /**
     * wasm モジュールを取得
     *
     * B3dScene が必要とする wasm モジュールを返す。まだモジュールがロードされていない
     * ときは null を返す。
     *
     * @internal
     */
    getWasmModule(): WebAssembly.Module | null { return this._wa_module; }


    /**
     * b3dtile wasm モジュールの生成
     *
     * b3dtile wasm モジュールの生成を開始する。
     *
     * モジュールの生成が完了したとき this._wa_module を設定する。
     *
     * その後、各 B3dScene インスタンスに通知する。
     */
    private _loadWasmModule(): void
    {
        WasmTool.createModuleByBese64( b3dtile_base64 )
            .then( wa_module => {
                // this に本来のオブジェクトを設定
                this._wa_module = wa_module;

                // wasm ロード中に追加された B3dScene インスタンスに wasm が
                // ロードされたことを通知
                for ( const scene of this._b3d_scenes ) {
                    // 3D Tiles のシーンはこのメソッドを持たない
                    scene.onLoadWasmModule?.();
                }
            } )
            .catch( e => {
                // エラーは想定していない
            } );
    }


    /**
     * B3dScene インスタンスを作成して追加
     *
     * provider に対応する B3dScene インスタンスを生成して this に追加する。
     *
     * @param provider  B3dScene に対応する B3D プロバイダ
     * @param options  シーンオプション
     *
     * @return this に追加された B3dScene インスタンス
     */
    createScene( provider: B3dProvider, options?: B3dScene.Option ): B3dScene
    {
        const scene = new B3dScene( this, provider, options );

        if ( this._default_b3d_lod_factor !== undefined ) {
            scene.setLodFactor( this._default_b3d_lod_factor );
        }

        this._b3d_scenes.add( scene );

        return scene;
    }


    /**
     * Tiles3DScene インスタンスを作成して追加
     *
     * provider に対応する Tiles3DScene インスタンスを生成して this に追加する。
     *
     * @param provider  Tiles3DScene に対応する 3D Tiles プロバイダ
     * @param options  シーンオプション
     *
     * @return this に追加されたインスタンス
     */
    createTiles3DScene( provider: Tiles3DProvider, options?: Tiles3DScene.Option ): Tiles3DScene
    {
        if ( !this._tiles3d_mesh_loader ) {
            const thread_count = this._default_loader_threads ?? 4;   // 既定の読み込みワーカ数
            this._tiles3d_mesh_loader = new Tiles3DMeshLoader( this.viewer.glenv, thread_count, () => this.viewer.rendering_lost );
        }

        const scene = new Tiles3DScene( this, provider, this._tiles3d_mesh_loader, options );

        // DeviceProfile 由来の既定値 (オプションで明示指定された場合はそちらを優先)
        if ( this._default_sse_threshold !== undefined
             && options?.sse_threshold === undefined ) {
            scene.setSseThreshold( this._default_sse_threshold );
        }
        if ( this._default_max_texture_size !== undefined ) {
            scene.setMaxTextureSize( this._default_max_texture_size );
        }
        if ( this._default_max_cache_bytes !== undefined
             && options?.max_cache_bytes === undefined ) {
            scene.setMaxCacheBytes( this._default_max_cache_bytes );
        }
        if ( this._default_max_content_bytes !== undefined
             && options?.max_content_bytes === undefined ) {
            scene.setMaxContentBytes( this._default_max_content_bytes );
        }

        this._b3d_scenes.add( scene );

        return scene;
    }


    /**
     * このフレームの描画で選んだ 3D Tiles のタイルの splat を、そのシーンと組にして 1 つずつ `add` へ渡す
     *
     * @internal
     */
    collectRenderSplats( add: ( scene: Tiles3DScene, splat: TileSplat ) => void ): void
    {
        const splats: TileSplat[] = [];
        for ( const scene of this._b3d_scenes ) {
            if ( !( scene instanceof Tiles3DScene ) ) continue;
            splats.length = 0;
            scene.collectRenderSplats( splats );
            for ( const splat of splats ) add( scene, splat );
        }
    }


    /**
     * Tiles3DScene の ScreenSpaceError 閾値の既定値を設定
     *
     * this に含まれるすべての Tiles3DScene インスタンスに閾値を適用し、
     * 以後 {@link B3dCollection.createTiles3DScene} で生成されるシーン
     * (オプションで閾値を明示しないもの) の既定値としても使用する。
     *
     * @param sse_threshold  ScreenSpaceError の閾値
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultSseThreshold( sse_threshold: number ): void
    {
        this._default_sse_threshold = sse_threshold;

        for ( const scene of this._b3d_scenes ) {
            if ( scene instanceof Tiles3DScene ) {
                scene.setSseThreshold( sse_threshold );
            }
        }
    }


    /**
     * 3D Tiles のタイルテクスチャの 1 辺の上限の既定値を設定
     *
     * 以後 createTiles3DScene で作られるシーンと、既存のシーンの両方に適用する。
     * 0 はアプリ側の上限なし (GPU の上限は常に適用)。詳細は {@link Tiles3DScene.setMaxTextureSize} を参照。
     *
     * @param max_texture_size  1 辺の上限 (画素)。0 はアプリ側の上限なし
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultMaxTextureSize( max_texture_size: number ): void
    {
        this._default_max_texture_size = max_texture_size;

        for ( const scene of this._b3d_scenes ) {
            if ( scene instanceof Tiles3DScene ) {
                scene.setMaxTextureSize( max_texture_size );
            }
        }
    }


    /**
     * 3D Tiles のロード済みタイルデータの保持量上限の既定値を設定
     *
     * this に含まれるすべての Tiles3DScene インスタンスに上限を適用し、
     * 以後 {@link B3dCollection.createTiles3DScene} で生成されるシーン
     * (オプションで上限を明示しないもの) の既定値としても使用する。
     * 詳細は {@link Tiles3DScene.setMaxCacheBytes} を参照。
     *
     * @param max_cache_bytes  保持量の上限 (バイト)
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultMaxCacheBytes( max_cache_bytes: number ): void
    {
        this._default_max_cache_bytes = max_cache_bytes;

        for ( const scene of this._b3d_scenes ) {
            if ( scene instanceof Tiles3DScene ) {
                scene.setMaxCacheBytes( max_cache_bytes );
            }
        }
    }


    /**
     * 3D Tiles の content 1 ファイルのサイズ上限の既定値を設定
     *
     * this に含まれるすべての Tiles3DScene インスタンスに上限を適用し、
     * 以後 {@link B3dCollection.createTiles3DScene} で生成されるシーン
     * (オプションで上限を明示しないもの) の既定値としても使用する。
     * 詳細は {@link Tiles3DScene.setMaxContentBytes} を参照。
     *
     * @param max_content_bytes  1 ファイルの上限 (バイト)
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultMaxContentBytes( max_content_bytes: number ): void
    {
        this._default_max_content_bytes = max_content_bytes;

        for ( const scene of this._b3d_scenes ) {
            if ( scene instanceof Tiles3DScene ) {
                scene.setMaxContentBytes( max_content_bytes );
            }
        }
    }


    /**
     * 3D Tiles の読み込みワーカの本数の既定値を設定
     *
     * 3D Tiles のシーンが共有する読み込みワーカが既にあれば本数を変更し、
     * 以後 {@link B3dCollection.createTiles3DScene} で読み込みワーカを作るときの
     * 本数としても使用する。
     * 詳細は DeviceProfile.Tiles3DSettings の loader_threads を参照。
     *
     * @param count  ワーカの本数
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultLoaderThreads( count: number ): void
    {
        this._default_loader_threads = count;

        if ( this._tiles3d_mesh_loader ) {
            this._tiles3d_mesh_loader.setThreadCount( count );
        }
    }


    /**
     * B3dScene の表示詳細度係数の既定値を設定
     *
     * this に含まれるすべての B3dScene インスタンスに係数を適用し、以後
     * {@link B3dCollection.createScene} で生成されるシーンの初期値としても使用する。
     *
     * @param lod_factor  表示詳細度係数
     *
     * @see {@link Viewer.applyDeviceProfile}
     *
     * @internal
     */
    setDefaultB3dLodFactor( lod_factor: number ): void
    {
        this._default_b3d_lod_factor = lod_factor;

        for ( const scene of this._b3d_scenes ) {
            if ( scene instanceof B3dScene ) {
                scene.setLodFactor( lod_factor );
            }
        }
    }


    /**
     * 各シーンのライトグリッド受光 variant を先行コンパイル
     *
     * Scene に最初のライトが接続された時点で呼ばれ、描画フレームでの
     * 一斉初回コンパイルを避ける。
     *
     * @internal
     */
    precompilePunctualVariants(): void
    {
        for ( const scene of this._b3d_scenes ) {
            ( scene as ShadowCasterScene ).precompilePunctualVariants?.();
        }
    }


    /**
     * CSM 影キャスタ深度パス (エンコーダ)
     *
     * encodeShadowCasters を持つシーン (B3D と 3D Tiles) の可視ジオメトリを、開いているカスケードの影のパスへ積む
     * ({@link RenderStage.runShadowCascade} の `body` の中で呼ぶ)。
     *
     * @param stage     影のパスを開いているレンダリングステージ
     * @param counters  カリング件数の集計先
     *
     * @returns 積んだメッシュ数
     *
     * @internal
     */
    encodeShadowCasters( stage: RenderStage, counters?: { culled: number } ): number
    {
        let drawn = 0;
        for ( const scene of this._b3d_scenes ) {
            drawn += ( scene as ShadowCasterScene ).encodeShadowCasters?.( stage, counters ) ?? 0;
        }
        return drawn;
    }



    /**
     * CSM 影キャスタの収集
     *
     * 各シーンに collectShadowCasters() で、光の方向へ広げた視体積による
     * キャスタ一覧を作らせる。影のベイクの前に Viewer が毎フレーム呼ぶ。
     *
     * @param volume_planes  走査する体積の平面 (視点空間)
     *
     * @internal
     */
    collectShadowCasters( pstage: RenderStage, volume_planes: Vector4[] ): void
    {
        for ( const scene of this._b3d_scenes ) {
            ( scene as ShadowCasterScene ).collectShadowCasters?.( pstage, volume_planes );
        }
    }


    /**
     * シャドウキャスタの一覧をメインカラーパスの可視一覧に戻す
     *
     * @internal
     */
    resetShadowCasters(): void
    {
        for ( const scene of this._b3d_scenes ) {
            ( scene as ShadowCasterScene ).resetShadowCasters?.();
        }
    }


    /**
     * メインカラーパスで可視だった要素の、視点からの距離範囲を range に統合する
     *
     * @param eye    視点 (GOCS)
     * @param range  [最小, 最大] (m)
     *
     * @internal
     */
    accumulateViewDistanceRange( eye: Vector3, range: Float64Array ): void
    {
        for ( const scene of this._b3d_scenes ) {
            ( scene as ShadowCasterScene ).accumulateViewDistanceRange?.( eye, range );
        }
    }


    /**
     * CSM 影キャスタ集合のハッシュへの畳み込み
     *
     * encodeShadowCasters() が描画する内容を決める状態 (可視メッシュ集合など) を
     * hasher に畳み込む。Viewer が「キャスタ集合に変化なし」を検出して
     * シャドウマップの焼き直しをスキップする判定に使う。
     *
     * @internal
     */
    hashShadowCasters( hasher: ShadowDirtyState.CasterHasher ): void
    {
        for ( const scene of this._b3d_scenes ) {
            const caster = scene as ShadowCasterScene;
            if ( caster.hashShadowCasters ) {
                hasher.addObject( scene );
                caster.hashShadowCasters( hasher );
            }
        }
    }


    /**
     * B3dScene インスタンスを削除
     *
     * this に含まれる scene を this から削除する。
     *
     * このメソッドを呼び出した後は scene にアクセスすることはできない。
     *
     * @param scene  削除する B3dScene インスタンス
     */
    removeScene( scene: B3dSceneBase ): void
    {
        cfa_assert( this._b3d_scenes.has( scene ) );

        // 削除する前に後処理
        scene.cancel();

        // コンテナから削除
        this._b3d_scenes.delete( scene );

        // 3D Tiles シーンが残っていなければ共有 MeshLoader も解放する
        this._disposeMeshLoaderIfUnused();
    }


    /**
     * すべての B3dScene インスタンスを削除
     *
     * this に含まれるすべての B3dScene インスタンスを削除する。
     *
     * このメソッドを呼び出した後は、以前に this から取得した B3dScene インスタンスに
     * アクセスすることができない。
     */
    clearScenes(): void
    {
        for ( let scene of Array.from( this._b3d_scenes ) ) {
            this.removeScene( scene );
        }
        this._disposeMeshLoaderIfUnused();

        // マテリアル (ライティングモード別) は全シーンで共有しているため、シーンが無くなった
        // ときに解放する。B3dScene が同じオブジェクトを参照しているので中身だけクリアする。
        const cache = this._shader_cache;
        for ( const key of Object.keys( cache ) ) {
            cache[key]?.dispose?.();
            delete cache[key];
        }
    }


    /**
     * Tiles3DScene が残っていないときだけ共有 MeshLoader を dispose する。
     */
    private _disposeMeshLoaderIfUnused(): void
    {
        if ( !this._tiles3d_mesh_loader ) {
            return;
        }

        for ( const scene of this._b3d_scenes ) {
            if ( scene instanceof Tiles3DScene ) {
                return;
            }
        }

        this._tiles3d_mesh_loader.dispose();
        this._tiles3d_mesh_loader = undefined;
    }


    /**
     * B3dScene インスタンスの反復子を取得
     *
     * このメソッドが返したオブジェクトを it とするとき、example の (A)
     * のコメント位置で、個々の B3dScene インスタンスを取得することができる。
     *
     * このとき B3dScene インスタンスの反復順序は決まっていない。
     *
     * また、反復中に B3dScene インスタンスを追加または削除したときの動作は未定義である。
     *
     * @example
     * while ( it.value !== null ) {
     *     // (A): ここで it.value の値が B3dScene インスタンス
     *     it.next();
     * }
     *
     * @return 反復子
     */
    getIterator(): B3dCollection.SceneIterator
    {
        const it_raw = this._b3d_scenes.values();  // ES6 のイテレータプロトコルに準拠

        const it_wrap: B3dCollection.SceneIterator = {
            next: function() {
                let ito = it_raw.next();
                this.value = ito.done ? null : ito.value;
            },

            value: null
        };

        // 先頭の値に設定
        it_wrap.next();

        return it_wrap;
    }


    /**
     * すべての B3D タイルの描画
     *
     * @param accept  描画するシーンを選ぶ述語 (省略時は全シーン)
     *
     * @internal
     */
    draw( stage: RenderStage, accept?: ( scene: B3dSceneBase ) => boolean ): void
    {
        const translucent_scenes: Tiles3DScene[] = [];
        for ( const scene of this._b3d_scenes ) {
            if ( accept && !accept( scene ) ) continue;
            if ( scene instanceof Tiles3DScene && stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
                scene.draw( stage, false );
                translucent_scenes.push( scene );
            }
            else {
                scene.draw( stage );
            }
        }
        // 半透明は深度を書かないため、別シーンの不透明部分も先に描く。
        for ( const scene of translucent_scenes ) {
            scene.draw( stage, true );
        }
    }


    /**
     * フレーム終了処理
     *
     * @internal
     */
    endFrame(): void
    {
        for ( let scene of this._b3d_scenes ) {
            scene.endFrame();
        }
    }


    /**
     * すべての B3D シーンとレイとの交点を探す
     *
     * 線分 (ray.position を始点とし、そこから ray.direction 方向に limit 距離
     * 未満にある点) と this 全体の三角形との交点の中で、始点から最も近い交点の情
     * 報を返す。ただし線分と交差する三角形が見つからないときは null を返す。
     *
     * feature ID は形式ごとに別のプロパティで返り、b3dtile 形式は feature_id、
     * 3D Tiles 形式は tile_feature_id と tile_content を埋める (両者が同時に入る
     * ことはない)。
     *
     * 戻り値のオブジェクトと、そこから参照できるオブジェクトは変更しても問
     * 題ない。
     *
     * @param ray  半直線を表すレイ (GOCS)
     * @param limit  制限距離 (ray.direction の長さを単位)
     * @param accept  判定するシーンを選ぶ述語 (省略時は全シーン)
     *
     * @return 交点の情報
     *
     * @internal
     */
    getRayIntersection( ray: Ray, limit: number, accept?: ( scene: B3dSceneBase ) => boolean ): Viewer.B3dRayIntersection | null
    {
        let distance = limit;
        let   result: Viewer.B3dRayIntersection | null = null;

        for ( let b3d_scene of this._b3d_scenes ) {

            if ( accept && !accept( b3d_scene ) ) continue;

            // B3dSceneBase は形式ごとに異なる交点の形を object としか宣言していない
            const info = b3d_scene.getRayIntersection( ray, distance ) as Omit<Viewer.B3dRayIntersection, "b3d_scene"> | null;
            if ( info === null ) continue;

            // scene が交差したので更新
            distance = info.distance;
            result   = {
                b3d_scene,
                distance,
                tile_content: info.tile_content,
                feature_id: info.feature_id,  // 複製の必要はない
                tile_feature_id: info.tile_feature_id
            };
        }

        return result;
    }

}


/**
 * 影とライトグリッドに関わるシーンの関数 (B3dScene と Tiles3DScene が持つ)
 */
interface ShadowCasterScene {
    precompilePunctualVariants?(): void;
    encodeShadowCasters?( stage: RenderStage, counters?: { culled: number } ): number;
    collectShadowCasters?( pstage: RenderStage, volume_planes: Vector4[] ): void;
    resetShadowCasters?(): void;
    accumulateViewDistanceRange?( eye: Vector3, range: Float64Array ): void;
    hashShadowCasters?( hasher: ShadowDirtyState.CasterHasher ): void;
}



namespace B3dCollection {



/**
 * B3D デバッグ用のパラメータ
 *
 * @internal
 */
export interface Debug {

    /** 0: 通常, 1: 立方体空間も表示 */
    render_mode: number;

    /** クリップされたタイルを着色 (途中変更不可) */
    clip_coloring: boolean;
}


/**
 * シェーダ (マテリアル) のキャッシュ
 *
 * @internal
 */
export interface ShaderCache {
    [key: string]: Material | undefined;
}


/**
 * {@link B3dCollection.getIterator} が返す反復子
 *
 * 反復が終わると value は null になる。
 */
export interface SceneIterator {

    /** 次の B3dScene へ進む */
    next(): void;

    /** 現在のシーン (反復が終了したとき null) */
    value: B3dSceneBase | null;
}



} // namespace B3dCollection



export default B3dCollection;
