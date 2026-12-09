import Loader from "./Loader";
import GeoMath, { GeoPoint, Matrix, Vector3 } from "./GeoMath";
import Scene from "./Scene";
import Orientation from "./Orientation";
import ModelContainer from "./ModelContainer";
import { MeshoptDecoder } from "./wasm/meshopt_decoder.js";
import Ktx2Transcoder from "./gltf/Ktx2Transcoder";
import Entity from "./Entity";
import MarkerLineEntity from "./MarkerLineEntity";
import PathEntity from "./PathEntity";
import TextEntity from "./TextEntity";
import ModelEntity from "./ModelEntity";
import PolygonEntity from "./PolygonEntity";
import PinEntity from "./PinEntity";
import TextPinEntity from "./TextPinEntity";
import MakiPinEntity from "./MakiPinEntity";
import ImageIconEntity from "./ImageIconEntity";
import GltfTool from "./gltf/Tool";
import { loadGltfBody, createGltfLogger, toGltfLoadError } from "./GltfBody";
import { MaprayError, LogCode, LogLevel, LogSource } from "./MaprayError";
import Resource, { URLResource } from "./Resource";
import { Dataset3DResource } from "./cloud/CloudApiResource";
import { Attributions } from "./Attribution";
import CloudApi from "./cloud/CloudApi";
import StandardPointCloudProvider from "./StandardPointCloudProvider";
import StandardB3dProvider from "./StandardB3dProvider";
import PointCloud from "./PointCloud";
import B3dScene from "./B3dScene";
import DemProvider from "./DemProvider";
import FlatDemProvider from "./FlatDemProvider";
import StandardDemProvider from "./StandardDemProvider";
import DemLayer from "./DemLayer";
import { detectSceneVersion } from "./scenev2/schema";
import { loadFailureCode } from "./scenev2/diagnostics";
import V2SceneBuilder from "./scenev2/V2SceneBuilder";

/** Scene ファイル v2 を読み込み中の Viewer */
const V2_LOADERS = new WeakMap<Scene, SceneLoader>();

/**
 * シーンの読み込み
 */
class SceneLoader extends Loader {
    private _references: Entity.ReferenceMap;
    private readonly _ids = new Map<Entity, string>();

    private _attributions?: Attributions;

    private _cloudApi?: CloudApi;

    private _onLoadDem?: SceneLoader.DemCallback;
    private _onLoadPointcloud?: SceneLoader.PointCloudCallback;
    private _onLoadB3dScene?: SceneLoader.B3dSceneCallback;
    private _camera?: SceneLoader.CameraTarget;
    private _pending_v2?: V2SceneBuilder;
    private _owns_v2_slot = false;

    /**
     * url で指定したシーンデータの読み込みを開始し、scene にエンティティを構築する。
     * 読み込みが終了したとき options.onLoad を呼び出す。
     *
     * Scene ファイル v2 では、options.onEntity は呼ばれず、エンティティはローダーが scene に追加する。
     * @param scene      読み込み先のシーン
     * @param resource   シーンリソース。文字列の URL は "/" を含む形で書く ("./scene.mscene.json" など)
     * @param options    オプション集合
     */
    constructor(scene: Scene, resource: string | Resource | Dataset3DResource, options: SceneLoader.Option = {}) {
        let actualResource: Resource;
        if (resource instanceof Resource) {
            actualResource = resource;
        } else if (typeof resource === "string") {
            actualResource = new URLResource(resource, {
                type: Resource.Type.JSON,
                transform: options.transform,
            });
        } else {
            throw new Error("Unsupported Resource: " + resource);
        }

        super(scene, actualResource, {
            onEntity: options.onEntity,
            onLoad: options.onLoad,
        });

        this._references = Object.create(null);
        this._cloudApi = options.cloudApi;

        this._onLoadDem = options.onLoadDem;
        this._onLoadPointcloud = options.onLoadPointCloud;
        this._onLoadB3dScene = options.onLoadB3dScene;
        this._camera = options.camera;
    }

    /**
     * シーンを読み込み、`mapray_scene` の値に応じて v1 と Scene ファイル v2 に振り分ける。
     */
    protected async _load(): Promise<void> {
        try {
            await this._load_scene();
        } catch (error) {
            // 取り消した後の失敗は取得の中断なので、どの形で届いても取り消しの reject に揃える
            this._check_cancel();
            throw this._toLoadError(error);
        }
    }

    /** @internal */
    protected override _logLoadFailure(error: unknown): void {
        // 取り消しはアプリが望んだ結果なので失敗ではない
        if (this.status === Loader.Status.CANCELED) return;
        const cause = error instanceof MaprayError ? error : this._toLoadError(error);
        this._scene.log(cause, LogSource.SCENE_FILE);
    }

    /**
     * load() を失敗させる理由を {@link MaprayError} にする。source が無ければ SCENE_FILE、url が無ければ Scene ファイルの URL を付け、
     * level は ERROR にする。理由コードの無い失敗は parse_error とみなす
     */
    private _toLoadError(error: unknown): MaprayError {
        const cause = error instanceof MaprayError ? error
            : new MaprayError(LogCode.PARSE_ERROR, MaprayError.messageOf(error));
        return cause.with({ level: LogLevel.ERROR, source: cause.source ?? LogSource.SCENE_FILE, url: cause.url ?? this._sceneUrl() });
    }

    private _sceneUrl(): string | undefined {
        return this._resource instanceof URLResource ? this._resource.url : undefined;
    }

    /** load() を失敗させない問題をログに出す。Scene ファイルの URL を付ける */
    private _log(code: LogCode, message: string, feature: string, target?: MaprayError.Option["target"]): void {
        this._scene.log(new MaprayError(code, message, { feature, url: this._sceneUrl(), target }), LogSource.SCENE_FILE);
    }

    /**
     * 最後の entry だけを使うエンティティの entries が配列でないか、2 件以上あればログに出す
     *
     * @param entries  entity_list[index] の entries
     * @param kind     ログの文でエンティティを指す名詞句 (`"text entity"` など)
     * @param content  entries が無いときに欠ける、位置以外の値 (`"a text"` など)
     * @param index    entity_list での位置
     * @param entity   entity_list[index] から作ったエンティティ
     */
    private _checkSinglePointEntries(entries: unknown, kind: string, content: string, index: number, entity: Entity): void {
        const feature = "entity_list[" + index + "].entries";
        if (!Array.isArray(entries)) {
            this._log(LogCode.INVALID_VALUE, kind + " has entries that are not an array; it is created without " + content + " and a position", feature, entity);
        }
        else if (entries.length >= 2) {
            this._log(LogCode.UNSUPPORTED_FEATURE, kind + " has " + entries.length + " entries; only the last one is used. Create one entity per point.", feature, entity);
        }
    }

    private async _load_scene(): Promise<void> {
        let sceneResource: Resource;
        let json: object;
        try {
            if (this._resource instanceof Dataset3DResource) {
                const dataset = await this._resource.loadDataset();
                this._check_cancel();
                this._attributions = dataset.getAttributions();
                sceneResource = this._resource.resolveSceneResource();
            } else {
                sceneResource = this._resource;
            }
            json = await sceneResource.loadAsJson();
        } catch (error) {
            if (this.status === Loader.Status.CANCELED) throw error;
            throw new MaprayError(loadFailureCode(error), MaprayError.messageOf(error));
        }
        this._check_cancel();
        if (detectSceneVersion(json) === 2) {
            await this._load_v2(json as Record<string, unknown>, sceneResource);
        } else {
            await this._load_object(json as SceneLoader.SceneJson);
        }
    }

    private async _load_v2(json: Record<string, unknown>, baseResource: Resource): Promise<void> {
        const scene = this._scene;
        if (V2_LOADERS.has(scene)) {
            throw new MaprayError(LogCode.INVALID_STATE,
                "another Scene file v2 is still loading into this viewer (a canceled load ends when its load() rejects)",
                { feature: "SceneLoader.load()", level: LogLevel.ERROR },
            );
        }
        if (scene.has_scene_v2) {
            throw new MaprayError(LogCode.INVALID_STATE, "a Scene file v2 is already loaded into this viewer",
                { feature: "SceneLoader.load()", level: LogLevel.ERROR });
        }

        const builder = new V2SceneBuilder(
            {
                scene,
                baseResource,
                cloudApi: this._cloudApi,
                onLoadDem: (layer, prop) => this._onLoadDem?.(this, layer, prop),
                onLoadPointCloud: (pointCloud, prop) => this._onLoadPointcloud?.(this, pointCloud, prop),
                onLoadB3dScene: (b3dScene, prop) => this._onLoadB3dScene?.(this, b3dScene, prop),
                attributions: this._attributions,
                camera: this._camera,
                checkCancel: () => this._check_cancel(),
                isCanceled: () => this.status === Loader.Status.CANCELED || this.status === Loader.Status.ABORTED,
            },
            json,
        );
        V2_LOADERS.set(scene, this);
        this._owns_v2_slot = true;
        await builder.build();
        this._check_cancel();
        this._pending_v2 = builder;
    }

    protected _onLoadSuccess(): void {
        if (this._pending_v2) {
            this._scene.setSceneV2(this._pending_v2);
            this._pending_v2 = undefined;
        }
        if (this._owns_v2_slot) {
            if (V2_LOADERS.get(this._scene) === this) {
                V2_LOADERS.delete(this._scene);
            }
            this._owns_v2_slot = false;
        }
    }

    protected _onLoadFailure(): void {
        if (!this._owns_v2_slot) return;
        this._pending_v2 = undefined;
        if (V2_LOADERS.get(this._scene) === this) {
            V2_LOADERS.delete(this._scene);
        }
        this._owns_v2_slot = false;
    }

    /**
     * オブジェクト参照を取得
     *
     * 注意: シーンの読み込みが終了したことを確認してからこのメソッドを呼び出すこと。
     * Scene ファイル v2 の参照は登録されない。v2 では Scene の取得 API を使う。
     * @param  id  識別子
     * @return オブジェクト
     */
    getReference(id: string): ModelContainer | Entity | null {
        var ref = this._references[id];
        return ref !== undefined ? ref : null;
    }

    /**
     * このローダーが v1 のシーンから作ったエンティティの JSON の id を取得する。
     * id の無いエンティティと v2 のエンティティは undefined。v2 では Scene.getEntityId を使う。
     */
    getId(entity: Entity): string | undefined {
        return this._ids.get(entity);
    }

    /**
     * オブジェクト参照を設定
     *
     * オブジェクト item を識別子 id で参照できるように this に設定する。
     * @param id    識別子
     * @param item  オブジェクト
     */
    private _setReference(id: string, item: ModelContainer | Entity) {
        // 参照を設定
        this._references[id] = item;
        if (item instanceof Entity) this._ids.set(item, id);
    }

    /**
     * JSON シーンオブジェクトを解析
     */
    private _load_object(oscene: SceneLoader.SceneJson): Promise<void> {
        return Promise.resolve()
            .then(() => {
                return this._load_dem(oscene);
            })
            .then(() => {
                return this._load_environment(oscene);
            })
            .then(() => {
                return this._load_model_register(oscene);
            })
            .then(() => {
                return this._load_entity_list(oscene);
            });
    }


    private async _load_dem(oscene: SceneLoader.SceneJson) {
        if (!oscene.dem) return;

        const require_client = oscene.dem.layers.find(
            (v) => v.type == "standard" || v.type == "dataset",
        );
        if (require_client && !this._cloudApi) {
            this._log(LogCode.MISSING_OPTION, "cloudApi is required to load dem", "dem");
            return;
        }

        const demLayers = this._scene.viewer.dem_layers;

        // シーンファイルのDEM Layerを追加
        for await (const layer of oscene.dem.layers) {
            let demProvider: DemProvider | null = null;
            switch (layer.type) {
                case "flat":
                    demProvider = new FlatDemProvider();
                    break;
                case "standard":
                    if (!this._cloudApi) {
                        // unreachable
                        break;
                    }
                    demProvider = new StandardDemProvider(this._cloudApi.getDefaultDemAsResource());
                    break;
                case "dataset":
                    if (layer.dataset_id && this._cloudApi) {
                        demProvider = new StandardDemProvider(
                            this._cloudApi.getDemDatasetAsResource(layer.dataset_id),
                        );
                    }
                    break;
            }
            if (demProvider) {
                let dl: DemLayer;
                try {
                    dl = await demLayers.add(demProvider);
                } catch (error) {
                    if (this.status === Loader.Status.CANCELED || error instanceof MaprayError) throw error;
                    throw new MaprayError(LogCode.FETCH_ERROR, MaprayError.messageOf(error), { feature: "dem" });
                }
                dl.visibility = layer.visibility ?? true;
                try {
                    this._onLoadDem?.(this, dl, layer);
                } catch (error) {
                    this._log(LogCode.CALLBACK_ERROR, "onLoadDem threw an exception: " + MaprayError.stringOf(error), "onLoadDem");
                }
            }
        }
    }

    /**
     * 太陽/月の角度計算
     */
    private _compute_sun_moon_angle(position: Vector3, azimuth: number, angle: number): Vector3 {
        const x = Math.cos(azimuth * GeoMath.DEGREE);
        const y = Math.sin(azimuth * GeoMath.DEGREE);
        const z = Math.sin(angle * GeoMath.DEGREE);
        const w = Math.cos(angle * GeoMath.DEGREE);

        const orig = new GeoPoint().setFromArray(position);
        const local_matrix = orig.getMlocsToGocsMatrix(GeoMath.createMatrix());
        return GeoMath.transformDirection_A(
            local_matrix,
            [x * w, y * w, z],
            GeoMath.createVector3(),
        );
    }

    /**
     *
     */
    private _load_environment(oscene: SceneLoader.SceneJson) {
        if (!oscene.environment) return;

        const env = oscene.environment;
        if (env.atmosphere) {
            if (!this._scene.viewer.atmosphere) {
                this._log(LogCode.MISSING_OPTION, "atmosphere is not set in the viewer", "environment.atmosphere");
            } else {
                const enable = env.atmosphere.enable ?? true;
                this._scene.viewer.atmosphere.setGroundVisibility(enable);
                this._scene.viewer.atmosphere.setSkyVisibility(enable);
            }
        }

        if (env.sun) {
            if (!this._scene.viewer.sunVisualizer) {
                this._log(LogCode.MISSING_OPTION, "sun visualizer is not set in the viewer", "environment.sun");
            } else {
                const visibility = env.sun.visibility ?? true;
                this._scene.viewer.sunVisualizer.setVisibility(visibility);

                // set direction
                const position = oscene.position;
                const azimuth = env.sun.azimuth ?? 0.0;
                const angle = env.sun.angle ?? 45.0;
                const dir = this._compute_sun_moon_angle(position, azimuth, angle);
                this._scene.viewer.sun.setSunDirection(dir);
            }
        }

        if (env.moon) {
            if (!this._scene.viewer.moonVisualizer) {
                this._log(LogCode.MISSING_OPTION, "moon visualizer is not set in the viewer", "environment.moon");
            } else {
                const visibility = env.moon.visibility ?? true;
                this._scene.viewer.moonVisualizer.setVisibility(visibility);

                // set direction
                const position = oscene.position;
                const azimuth = env.moon.azimuth ?? 180.0;
                const angle = env.moon.angle ?? 0.0;
                const dir = this._compute_sun_moon_angle(position, azimuth, angle);
                this._scene.viewer.moon.setMoonDirection(dir);
            }
        }

        if (env.star) {
            if (!this._scene.viewer.starVisualizer) {
                this._log(LogCode.MISSING_OPTION, "star visualizer is not set in the viewer", "environment.star");
            } else {
                const visibility = env.star.visibility ?? true;
                this._scene.viewer.starVisualizer.setVisibility(visibility);
            }
        }
    }

    /**
     *
     */
    private _load_model_register(oscene: SceneLoader.SceneJson) {
        var model_register = oscene.model_register;
        if (!model_register) return;

        var keys = Object.keys(model_register);
        var asyncTasks = [];
        for (var i = 0; i < keys.length; ++i) {
            var id = keys[i];
            var model = model_register[id];
            asyncTasks.push(this._load_model_container(id, model));
        }
        return Promise.all(asyncTasks);
    }

    /**
     *
     */
    private _load_model_container(id: string, model: ModelContainer) {
        // @ts-ignore
        var url = model.link;
        const gltf_resource = this._resource.safeResolveResource(url);
        return (
            // @ts-ignore
            loadGltfBody(gltf_resource)
                .then((json: any) => {
                    // モデルデータの取得に成功
                    this._check_cancel();
                    // データを解析して gltf.Content を構築
                    return GltfTool.load(json, {
                        // @ts-ignore
                        base_resource: gltf_resource,
                        binary_type: Resource.Type.BINARY,
                        image_type: Resource.Type.BINARY,   // HTMLImageElement 経由だと埋め込みのガンマ・ICC が掛かるので、バイト列で受けて Context で復号する
                        meshopt_decoder: MeshoptDecoder,
                        ktx2_transcoder: Ktx2Transcoder.of( this._scene.glenv ),
                        supported_extensions: ModelContainer.getSupportedExtensions_glTF(),
                        decode_buffer_view_image: true,
                        log: createGltfLogger( this._scene, gltf_resource, undefined, () => this.status === Loader.Status.CANCELED ),
                    });
                })
                .then((content: any) => {
                    this._check_cancel();
                    // モデルデータの構築に成功
                    var container = new ModelContainer(this._scene, content);
                    // @ts-ignore
                    if (model.offset_transform) {
                        // @ts-ignore
                        var matrix = SceneLoader.parseOffsetTransform(model.offset_transform);
                        container.setOffsetTransform(matrix);
                    }
                    this._setReference(id, container);
                })
                .catch((error: unknown) => {
                    if (this.status === Loader.Status.CANCELED) throw error;
                    throw toGltfLoadError(error, gltf_resource);
                })
        );
    }

    /**
     *
     */
    private _load_entity_list(oscene: SceneLoader.SceneJson) {
        var entity_list = oscene.entity_list;
        if (!entity_list) return;

        var scene = this._scene;

        for (var i = 0; i < entity_list.length; ++i) {
            var item = entity_list[i];
            var type = item.type;
            var entity = null;

            switch (type) {
                case "markerline":
                    entity = new MarkerLineEntity(scene, {
                        json: item,
                        refs: this._references,
                    } as MarkerLineEntity.Option);
                    break;
                case "path":
                    entity = new PathEntity(scene, {
                        json: item,
                        refs: this._references,
                    } as PathEntity.Option);
                    break;
                case "text": {
                    entity = new TextEntity(scene, {
                        json: item,
                        refs: this._references,
                    } as TextEntity.Option);
                    this._checkSinglePointEntries((item as TextEntity.Json).entries, "text entity", "a text", i, entity);
                    break;
                }
                case "model":
                    entity = new ModelEntity(scene, {
                        json: item,
                        refs: this._references,
                    } as ModelEntity.Option);
                    break;
                case "polygon":
                    entity = new PolygonEntity(scene, {
                        json: item,
                        refs: this._references,
                    } as PolygonEntity.Option);
                    break;
                case "pin": {
                    const pin_entries = (item as PinEntity.Json).entries;
                    const selection = selectV1PinEntry(pin_entries);
                    const pin_entry = selection?.entry;
                    // 使う entry だけを渡し、クラスと entity が使う entry を一致させる
                    const pin_opts = {
                        json: { ...item, entries: pin_entry ? [pin_entry] : [] },
                        refs: this._references,
                    };
                    if (pin_entry?.type === "text") {
                        entity = new TextPinEntity(scene, pin_opts);
                    } else if (pin_entry?.type === "icon" && pin_entry.maki_id) {
                        entity = new MakiPinEntity(scene, pin_opts);
                    } else {
                        entity = new PinEntity(scene, pin_opts);
                    }
                    if (!selection) {
                        this._log(LogCode.INVALID_VALUE, "pin entity has entries that are not an array; it is created without a position", "entity_list[" + i + "].entries", entity);
                        break;
                    }
                    for (const [j, entry_type] of selection.ignored) {
                        this._log(LogCode.INVALID_VALUE, "pin entry type " + JSON.stringify(entry_type) + " is neither \"text\" nor \"icon\"; the entry is ignored", "entity_list[" + i + "].entries[" + j + "].type", entity);
                    }
                    if (pin_entries.length >= 2) {
                        this._log(LogCode.UNSUPPORTED_FEATURE, "pin entity has " + pin_entries.length + " entries; only the last text or icon entry, if any, is used. Create one entity per point.", "entity_list[" + i + "].entries", entity);
                    }
                    break;
                }
                case "imageicon": {
                    entity = new ImageIconEntity(scene, {
                        json: item,
                        refs: this._references,
                    } as ImageIconEntity.Option);
                    this._checkSinglePointEntries((item as ImageIconEntity.Json).entries, "image icon entity", "an image", i, entity);
                    break;
                }
                case "pointcloud":
                case "b3dtile":
                    this._load_cloud_dataset(item);
                    break;
                default:
                    this._log(LogCode.INVALID_VALUE, "unknown entity type: " + type, "entity_list[" + i + "].type");
                    break;
            }

            if (entity) {
                if (this._attributions) {
                    entity.setAttributions(this._attributions);
                }
                try {
                    this._onEntity(this, entity, item);
                } catch (error) {
                    // 読み込みは dev と同じく失敗させ、理由をアプリのコールバックの例外として示す
                    throw new MaprayError(LogCode.CALLBACK_ERROR, "onEntity threw an exception: " + MaprayError.stringOf(error), { feature: "onEntity" });
                }
                var id = item.id;
                if (id) {
                    this._setReference(id, entity);
                }
            }
        }
    }

    private _load_cloud_dataset(item: SceneLoader.EntityJson) {
        if (!this._cloudApi) {
            this._log(LogCode.MISSING_OPTION, "cloudApi is required to load " + item.type, "cloudApi");
            return;
        }
        if (!item.dataset_id) {
            this._log(LogCode.INVALID_VALUE, item.type + " entity requires dataset_id; ignored", item.type + " entity.dataset_id");
            return;
        }

        switch (item.type) {
            case "pointcloud": {
                const resource = this._cloudApi.getPointCloudDatasetAsResource(item.dataset_id);
                const pcProvider = new StandardPointCloudProvider(resource);
                const dataset_id = item.dataset_id;
                this._scene.viewer.point_cloud_collection.add(pcProvider).then((pc) => {
                    try {
                        this._onLoadPointcloud?.(this, pc, item);
                    } catch (error) {
                        this._log(LogCode.CALLBACK_ERROR, "onLoadPointCloud threw an exception: " + MaprayError.stringOf(error), "onLoadPointCloud");
                    }
                }, (error: unknown) => {
                    this._log(MaprayError.codeOf(error, LogCode.FETCH_ERROR),
                        "cannot load pointcloud '" + dataset_id + "': " + MaprayError.messageOf(error),
                        "pointcloud '" + dataset_id + "'");
                });
                break;
            }
            case "b3dtile": {
                const resource = this._cloudApi.getB3dDatasetAsResource(item.dataset_id);
                const b3dProvider = new StandardB3dProvider(resource);
                const b3dScene = this._scene.viewer.b3d_collection.createScene(b3dProvider);
                try {
                    this._onLoadB3dScene?.(this, b3dScene, item);
                } catch (error) {
                    this._log(LogCode.CALLBACK_ERROR, "onLoadB3dScene threw an exception: " + MaprayError.stringOf(error), "onLoadB3dScene");
                }
                break;
            }
        }
    }

    /**
     * スキーマ <OFFSET-TRANSFORM> のオブジェクトを解析
     *
     * @param   offset_transform  <OFFSET-TRANSFORM> オブジェクト
     * @return  オフセット変換行列
     * @internal
     */
    static parseOffsetTransform(offset_transform: SceneLoader.OffsetTransformJson): Matrix {
        var ot = offset_transform;

        // <OFFSET-TRANSFORM-PARAMS>
        var translate = ot.translate || [0, 0, 0];
        var orientation = new Orientation(ot.heading, ot.tilt, ot.roll);
        var s = ot.scale; // <PARAM-SCALE3>
        const scale = (
            s === undefined
                ? [1, 1, 1]
                : typeof s == "number"
                ? [s, s, s] // スケールをベクトルに正規化
                : s
        ) as Vector3;

        // scale -> orientation -> translate 順の変換
        var matrix = GeoMath.createMatrix();

        orientation.getTransformMatrix(scale, matrix);
        matrix[12] = translate[0];
        matrix[13] = translate[1];
        matrix[14] = translate[2];

        return matrix;
    }
}

type V1PinEntryJson = TextPinEntity.PinEntryJson & MakiPinEntity.PinEntryJson;

/**
 * v1 の pin の entries から使う entry を選ぶ
 *
 * type が "text" か "icon" の最後の entry を `entry` に、それ以外の type の entry の位置と type を `ignored` に入れる。
 * entries が配列でなければ undefined を返す。
 */
function selectV1PinEntry(entries: unknown): { entry: V1PinEntryJson | undefined, ignored: [number, unknown][] } | undefined {
    if (!Array.isArray(entries)) {
        return undefined;
    }
    let entry: V1PinEntryJson | undefined;
    const ignored: [number, unknown][] = [];
    entries.forEach((item: V1PinEntryJson | null | undefined, j: number) => {
        if (item?.type === "text" || item?.type === "icon") {
            entry = item;
        } else {
            ignored.push([j, item?.type]);
        }
    });
    return { entry, ignored };
}



namespace SceneLoader {
    export interface Option extends Loader.Option {
        /** リソース要求変換関数 */
        transform?: Resource.TransformCallback;

        /** Mapray Cloud クライアント。v2 の Cloud データは常にこの接続を使う。接続 URL に query と fragment は指定できない。 */
        cloudApi?: CloudApi;

        /**
         * DEM が読み込まれるたびに呼ばれる。Scene ファイル v2 では、terrain.layers の元の定義を prop に渡す。
         */
        onLoadDem?: DemCallback;

        /**
         * PointCloudが読み込まれるたびに呼ばれる
         */
        onLoadPointCloud?: PointCloudCallback;

        /**
         * Scene ファイル v2 の camera セクションの適用先（StandardUIViewer など）。
         *
         * 省略した場合、camera セクションは警告して無視される。
         * environment.lighting が "camera" のとき、読み込み時の光の向きは、この適用先を渡した場合だけ camera.position から決まる。
         */
        camera?: CameraTarget;


        /**
         * B3dSceneが読み込まれるたびに呼ばれる
         */
        onLoadB3dScene?: B3dSceneCallback;
    }

    /** 経度、緯度、高度 */
    export interface CameraPosition {
        longitude: number;
        latitude: number;
        height: number;
    }

    /**
     * Scene ファイル v2 の camera セクションで使うメソッド
     *
     * setCameraPosition、setLookAtPosition、setCameraParameter の順に、camera セクションに書かれていて有効な値の分だけ呼ばれる。
     */
    export interface CameraTarget {
        /** camera.position を設定する。 */
        setCameraPosition(position: CameraPosition): void;
        /** camera.look_at を設定する。 */
        setLookAtPosition(position: CameraPosition): void;
        /** camera の fov、near、far のうち、書かれていて範囲に合うものを設定する。 */
        setCameraParameter(parameter: { fov?: number; near?: number; far?: number }): void;
        /**
         * 現在の fov、near、far を返す（任意）。
         *
         * near と far の片方だけが有効な Scene ファイルでは、有効な値をこの near と far と比べる。
         * このメソッドが無い場合と、比べる値が正の有限の数値でない場合は、片方だけの near と far は警告して無視される。
         */
        getCameraParameter?(): { fov?: number; near?: number; far?: number };
    }

    /**
     * DemLayer読み込みコールバック
     *
     * 読み込み処理の中でDemLayerが生成される際に呼ばれる。
     *
     * @param loader  読み込みを実行したローダー
     * @param layer   生成されたDemLayer
     * @param prop    生成の元となるオブジェクト
     */
    export type DemCallback = (loader: SceneLoader, layer: DemLayer, prop: object) => void;

    /**
     * PointCloud読み込みコールバック
     *
     * 読み込み処理の中でPointCloudが生成される際に呼ばれる。
     *
     * @param loader      読み込みを実行したローダー
     * @param pointCloud  読み込まれたPointCloud
     * @param prop        生成の元となるオブジェクト
     */
    export type PointCloudCallback = (loader: Loader, pointCloud: PointCloud, prop: object) => void;

    /**
     * B3dScene読み込みコールバック
     *
     * 読み込み処理の中でB3dSceneが生成される際に呼ばれる。
     *
     * @param loader    読み込みを実行したローダー
     * @param b3dscene  読み込まれたB3dScene
     * @param prop      生成の元となるオブジェクト
     */
    export type B3dSceneCallback = (loader: Loader, b3dscene: B3dScene, prop: object) => void;

    export interface SceneJson {
        position: [x: number, y: number, z: number];
        dem?: DemJson;
        environment?: EnvironmentJson;
        model_register: ModelRegisterJson;
        entity_list: EntityJson[];
    }

    export interface DemJson {
        layers: DemLayersJson[];
    }

    export interface DemLayersJson {
        type: "flat" | "standard" | "dataset";
        visibility?: boolean;
        dataset_id?: string;
    }

    export interface EnvironmentJson {
        atmosphere?: AtmosphereJson;
        sun?: SunJson;
        moon?: MoonJson;
        star?: StarJson;
    }

    export interface AtmosphereJson {
        enable?: boolean;
    }

    export interface SunJson {
        visibility?: boolean;
        azimuth?: number;
        angle?: number;
    }

    export interface MoonJson {
        visibility?: boolean;
        azimuth?: number;
        angle?: number;
    }

    export interface StarJson {
        visibility?: boolean;
    }

    export interface ModelRegisterJson {
        [id: string]: ModelContainer;
    }

    export interface OffsetTransformJson {
        translate: [x: number, y: number, z: number];
        scale?: [x: number, y: number, z: number];
        heading: number;
        tilt: number;
        roll: number;
    }

    export interface EntityJson extends Entity.Json {
        /** Mapray CloudのDataset ID */
        dataset_id?: string;
    }

    export const _defaultHeaders = {};
} // namespace SceneLoader

export default SceneLoader;
