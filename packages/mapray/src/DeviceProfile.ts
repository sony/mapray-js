import { Enum, type EnumType } from "./util/type";
import type Atmosphere from "./Atmosphere";
import type RenderEffects from "./RenderEffects";
import type WaterPolygonEntityVisualizer from "./WaterPolygonEntityVisualizer";
import type Scene from "./Scene";
import type LightShadow from "./LightShadow";
import Device from "./gpu/Device";


/**
 * デバイス / 用途別の描画品質プロファイル。
 *
 * - 端末ごとに、各サブシステム (大気・ポストプロセス・水面・PBR・局所光源・シャドウ・雲・3D Tiles・B3D・地形・点群・
 *   シーングラフ) の品質設定を束ねたもの。各サブシステムは個別の品質設定 API を持ち、プロファイルはそれらを一括で設定する。
 * - {@link Viewer.applyDeviceProfile} に渡すと、大気・ポストプロセス・水面・PBR・局所光源・シャドウ・雲・解像度・
 *   既存の 3D Tiles・B3D・地形・点群・シーングラフが、そのプロファイルの値に更新される (水面は次フレームの描画から反映される)。
 *   その後、個別の API で特定の項目を変更した場合は、その項目のみが上書きされる。
 *   再度 {@link Viewer.applyDeviceProfile} を呼び出すと、個別の変更はリセットされ、プロファイルの値に戻る。
 * - プロファイルは、各機能が有効なときにどの品質・設定で動作するかを規定するものであり、機能の有効・無効 (シャドウの {@link LightShadow.setEnabled}、
 *   雲の {@link CloudVisualizer.setVisibility}、局所光源の {@link Scene.setPunctualQuality} など) は変更しない。無効な機能には作用しない。
 * - 通常用途は既製プロファイル ({@link IOS_MOBILE} 等) または {@link Viewer.applyAutoDeviceProfile}
 *   で十分である。1 項目のみ変更する場合は {@link Viewer.overrideDeviceProfile} を使用する。
 * - {@link Viewer.device_capabilities} は、プロファイルを
 *   適用せずに「この端末で何が利用できるか」の判定材料 (区分・確度・根拠・機能ごとの対応状況)
 *   のみを返す。適用するかどうかはアプリケーション側が決定する (例外の送出や自動的な無効化は行わない)。
 *
 * @example
 * ```ts
 * viewer.applyDeviceProfile( mapray.DeviceProfile.IOS_MOBILE );
 * // または
 * await viewer.init_promise;
 * viewer.applyAutoDeviceProfile();
 * ```
 *
 * @example
 * ```ts
 * await viewer.init_promise;
 * const caps = viewer.device_capabilities;
 * if ( caps.features.tiles3d.status !== "supported" ) {
 *     showNotice( `この端末では 3D 都市モデルを表示しません (${caps.features.tiles3d.reasons.join( ", " )})` );
 * }
 * ```
 */
namespace DeviceProfile {

/**
 * 端末ごとの品質の設定。オブジェクトごとに項目を分ける。
 *
 * {@link Viewer.applyDeviceProfile} に渡すときは全項目を書く。
 * 1 項目だけ変えるときは {@link Viewer.overrideDeviceProfile} に {@link ProfileOverride} を渡す。
 */
export interface Profile {
    /**
     * CSS ピクセルとキャンバスピクセルの解像度比 ({@link Viewer.pixel_ratio})。
     *
     * 1 未満にすると描画解像度が下がり、描画負荷がほぼ二乗で減る。
     */
    readonly pixel_ratio: number;

    /** 大気の品質 ({@link Atmosphere.setQuality})。`"minimal"` は HDR の経路そのものを止める */
    readonly atmosphere: AtmosphereQuality;

    /** 後処理 (HDR・bloom・sun shafts・tonemap) の品質 ({@link RenderEffects.setPostProcessQuality}) */
    readonly post_process: PostProcessQuality;

    /**
     * 水面の既定の品質 ({@link WaterPolygonEntityVisualizer.setQuality})。
     *
     * 適用すると、次フレームの描画から、既存の水面も含めて全水面がこの品質で描画される。
     * 適用後に水面ごとに `setQuality` を呼び出せば、その水面のみ個別の設定が優先される。
     */
    readonly water: WaterQuality;

    /** PBR モデル描画の設定 */
    readonly pbr: PbrSettings;

    /** シーングラフのライト ({@link PointLight} / {@link SpotLight} / {@link DirectionalLight}) の設定 */
    readonly punctual: PunctualSettings;

    /** CSM シャドウ ({@link LightShadow}) の設定 */
    readonly shadow: ShadowSettings;

    /** 雲 ({@link CloudVisualizer}) の品質。表示・非表示は変えない (今は品質による違いは無い) */
    readonly cloud: CloudQuality;

    /** 3D Tiles ({@link Tiles3DScene}) の設定。既存のシーンおよび以降に生成するシーンの既定値の双方に適用する */
    tiles3d: Tiles3DSettings;

    /** B3D ({@link B3dScene}) の設定。既存のシーンおよび以降に生成するシーンの既定値の双方に適用する */
    b3d: B3dSettings;

    /** 地形の設定 */
    readonly terrain: TerrainSettings;

    /** 点群 ({@link PointCloud}) の設定。既存の点群および以降に生成する点群の既定値の双方に適用する */
    readonly point_cloud: PointCloudSettings;

    /** シーングラフ ({@link Scene} のノードツリー) の設定 */
    readonly scene_graph: SceneGraphSettings;
}


/**
 * {@link Profile.pbr} の項目
 */
export interface PbrSettings {
    /**
     * PBR モデル描画の機能 tier ({@link Scene.setPbrQuality}、シーンの既定値は `full`)。
     * - `essential`  — baseColor / metallic-roughness / normal / occlusion / emissive のみ (最も軽い)
     * - `standard`   — essential + clearcoat / sheen / diffuse roughness / specular のテクスチャ
     * - `full`       — standard + iridescence / anisotropy / transmission / volume / dispersion (Desktop 推奨)
     *
     * 拡張マップは fragment shader の sampler 数を増やす。GPU のテクスチャユニットが足りないときは、
     * この tier とは別に機能を落とし、ログを出す。
     */
    readonly quality: PbrQuality;

    /**
     * mapray_generated (大気 SkyView LUT 連動) cubemap の自動再焼成間隔の下限 (フレーム単位)。
     *
     * アプリが有効化した atmosphere-driven bake の更新間隔をこの値以上に
     * 抑制する (アプリの設定がより疎ならそちらを維持する)。1 は抑制しない。
     * プロファイルが bake を有効・無効にすることはない。
     */
    readonly env_map_stride: 1 | 4 | 16;
}


/**
 * {@link Profile.punctual} の項目
 */
export interface PunctualSettings {
    /**
     * 局所光源が届く最大距離 (単位メートル、{@link Scene.setPunctualDistance}、シーンの既定値は 200)。
     *
     * 大きくすると遠方の局所光源も照明計算の対象になり、ライトグリッドの負荷が増える。
     */
    readonly distance: number;
}


/**
 * {@link Profile.shadow} の項目
 */
export interface ShadowSettings {
    /**
     * 品質プリセット ({@link LightShadow.setQualityPreset})。
     *
     * カスケード数は常に 4 段で、プリセットは PCF のカーネルなどの
     * サンプリングパラメータのみを切り替える (解像度は {@link resolution} で別途指定する)。
     * 影の有効・無効は変えない (影は opt-in)。
     *
     * - `low`    — 軽量 (PCF のカーネル 1、カスケード間フェード狭め)
     * - `medium` — 標準 (PCF のカーネル 3)
     * - `high`   — 高品質 (PCF のカーネル 5、カスケード間フェード広め)
     */
    readonly quality: ShadowQuality;

    /**
     * 1 カスケードあたりの解像度 (Pixels、{@link LightShadow.setResolution}、既定値は 2048)。
     *
     * 小さくすると影マップの描画・サンプリング負荷とメモリ使用量が減る。
     */
    readonly resolution: number;
}


/**
 * {@link Profile.tiles3d} の項目
 */
export interface Tiles3DSettings {
    /**
     * ScreenSpaceError の閾値 (ピクセル、縦の画角で測る。{@link Tiles3DScene.setSseThreshold})。
     *
     * 値が大きいほど粗いタイルで細分を打ち切るため、タイル数・通信量・メモリ使用量が減る
     * (シーンの既定値は {@link Tiles3DScene.DEFAULT_SSE_THRESHOLD})。
     */
    readonly sse_threshold: number;

    /**
     * タイルテクスチャの 1 辺の上限 (画素、{@link Tiles3DScene.setMaxTextureSize})。0 はアプリ側の上限なし (GPU の上限は常に適用)。
     *
     * タイルに含まれる画像がこの値より大きい場合、縦横比を保ったまま収まるように
     * 縮小してから GPU へ転送する。PLATEAU の LOD2 テクスチャ付きデータセットには
     * 4096x4096 の画像が含まれる。データセットが実際に持つ解像度は
     * {@link Tiles3DScene.getTextureSizeInfo} で確認できる。
     */
    readonly max_texture_size: number;

    /**
     * ロード済みタイルデータの保持量上限 (バイト、{@link Tiles3DScene.setMaxCacheBytes})。
     *
     * 保持量がこの値を超えると、しばらく使われていないタイルから解放する。表示中のタイルは解放しないため、
     * 表示に必要な常駐量より小さい上限は守れない (絵を壊さないことを優先する)。
     */
    readonly max_cache_bytes: number;

    /**
     * content 1 ファイルのサイズ上限 (バイト、{@link Tiles3DScene.setMaxContentBytes})。
     *
     * これより大きいタイル・外部 tileset・glTF の外部リソースは解析せずに捨てる。第三者の
     * データが巨大なファイルを返したとき、メモリの少ない端末でタブが落ちる前に止める安全弁。
     * 上限を持つ既製プロファイルの値 (32〜128 MiB) は、通常のデータには掛からない大きさにしてある。
     */
    readonly max_content_bytes: number;

    /**
     * タイルの解析を並列に行う本数 (1 以上、既定値は 4)。
     *
     * 本数ぶんだけ読み込み中の一時メモリが増える。メモリの厳しい端末では本数を減らすと
     * タブが落ちにくくなり、代わりに読み込みが遅くなる。
     */
    readonly loader_threads: number;
}


/**
 * {@link Profile.b3d} の項目
 */
export interface B3dSettings {
    /** 表示詳細度係数 ({@link B3dScene.setLodFactor})。値が大きいほど詳細度が低い (既定値は 2) */
    readonly lod_factor: number;
}


/**
 * {@link Profile.terrain} の項目
 */
export interface TerrainSettings {
    /** 地形のメッシュの細分の上限 ({@link Viewer.setOmegaLimit}、0〜6、既定値は 6) */
    readonly omega_limit: number;

    /** 地形の細かさ ({@link Viewer.setDotsPerPixel}、0.1〜4、既定値は 1)。値が大きいほど粗い */
    readonly dots_per_pixel: number;
}


/**
 * {@link Profile.point_cloud} の項目
 */
export interface PointCloudSettings {
    /** 1 画素あたりの点の数 ({@link PointCloud.setPointsPerPixel}、既定値は 0.7)。値が小さいほど点が少ない */
    readonly points_per_pixel: number;
}


/**
 * {@link Profile.scene_graph} の項目
 */
export interface SceneGraphSettings {
    /**
     * スクリーン空間誤差の許容係数 ({@link Scene.setLodFactor}、0 より大きい有限値、既定値: 1)。値が大きいほど粗い LOD レベルが選択される。
     * 適用した値は、アプリケーションが {@link Scene.setLodFactor} に `undefined` を渡した際の復帰値としても保持される。
     * 0 以下または有限でない値は、{@link Scene.setLodFactor} と同じく係数 1 として LOD を選択する。
     */
    readonly lod_factor: number;
}


/**
 * {@link Viewer.overrideDeviceProfile} に渡す、一部だけの指定。
 *
 * オブジェクトごとの項目は、書いた数値だけを渡せる。
 */
export interface ProfileOverride {
    readonly pixel_ratio?: number;
    readonly atmosphere?: AtmosphereQuality;
    readonly post_process?: PostProcessQuality;
    readonly water?: WaterQuality;
    readonly pbr?: Partial<PbrSettings>;
    readonly punctual?: Partial<PunctualSettings>;
    readonly shadow?: Partial<ShadowSettings>;
    readonly cloud?: CloudQuality;
    tiles3d?: Partial<Tiles3DSettings>;
    b3d?: Partial<B3dSettings>;
    readonly terrain?: Partial<TerrainSettings>;
    readonly point_cloud?: Partial<PointCloudSettings>;
    readonly scene_graph?: Partial<SceneGraphSettings>;
}


// 値域は各オブジェクトの品質と同じ (Atmosphere.Quality、RenderEffects.PostProcessQuality、WaterPolygonEntityVisualizer.Quality、
// Scene.PbrQuality、LightShadow.QualityPreset)。機能を無効にする "off" は含めない。
export type AtmosphereQuality  = Atmosphere.Quality;
export type PostProcessQuality = RenderEffects.PostProcessQuality;
export type WaterQuality       = WaterPolygonEntityVisualizer.Quality;
export type PbrQuality         = Exclude<Scene.PbrQuality, "off">;
export type ShadowQuality      = Exclude<LightShadow.QualityPreset, "off">;
export type CloudQuality       = "low" | "medium" | "high";


/**
 * 端末の区分
 *
 * Web から確実に分かる情報は少ないため、`UNKNOWN` も正規の判定結果である。
 */
export const Tier = Enum({

    /** 3D Tiles など重い機能の既定を切るべき端末 */
    WEAK: "weak",

    /** 標準的な端末 */
    STANDARD: "standard",

    /** 高性能な端末 ({@link Viewer.device_capabilities} は機種特定が困難なため自動では返さない) */
    HIGH: "high",

    /** 判定材料が無い、または決定的でない */
    UNKNOWN: "unknown",

});

/** @hidden */
export type Tier = EnumType<typeof Tier>;


/**
 * 判定の確度
 *
 * `LOW` は「弱い機種と、古い OS のままの新しい機種を区別できない」など、判定条件に
 * 当たる端末の範囲が広いことを表す。
 */
export const Confidence = Enum({
    HIGH: "high",
    LOW:  "low",
});

/** @hidden */
export type Confidence = EnumType<typeof Confidence>;


/**
 * 判定の根拠
 */
export const Evidence = Enum({

    /** UA が iPhone / iPod */
    IOS: "ios",

    /** UA が iPad、または Macintosh UA + maxTouchPoints で判定した iPadOS (Mac 偽装) */
    IPAD: "ipad",

    /** UA の Safari 版数が 16 以下、または読めない。古い iPad と M シリーズの iPad を見分けられない */
    IOS_SAFARI_16_OR_OLDER: "ios_safari_16_or_older",

    /** UA の Safari 版数が 17 以上。iPad Pro 9.7 (A9X) は iPadOS 17 の対象外のため除外できる */
    IOS_SAFARI_17_OR_NEWER: "ios_safari_17_or_newer",

    /** WebGL2 の MAX_TEXTURE_SIZE が 4096 未満 */
    MAX_TEXTURE_SIZE_BELOW_4096: "max_texture_size_below_4096",

    /** WebGL2 の MAX_COMBINED_TEXTURE_IMAGE_UNITS が少ない (25 未満) */
    FEW_TEXTURE_UNITS: "few_texture_units",

    /** WEBGL_compressed_texture_s3tc 拡張が無い */
    NO_S3TC: "no_s3tc",

    /** WebGL2 コンテキストが無い (`canvas.getContext( "webgl2" )` が失敗した) */
    WEBGL2_MISSING: "webgl2_missing",

});

/** @hidden */
export type Evidence = EnumType<typeof Evidence>;


/**
 * 機能ごとの対応状況
 */
export const FeatureStatus = Enum({

    /** 制限なく使える */
    SUPPORTED: "supported",

    /** 使えるが、量や品質を絞ることを推奨する */
    LIMITED: "limited",

    /** 使えない、または使うべきでない */
    UNSUPPORTED: "unsupported",

});

/** @hidden */
export type FeatureStatus = EnumType<typeof FeatureStatus>;


/**
 * 機能ごとの対応状況と理由
 */
export interface FeatureSupport {
    status: FeatureStatus;

    /** 機械が読める理由。空なら制限なし */
    reasons: readonly Evidence[];
}


/**
 * {@link Viewer.device_capabilities} が返す、端末の能力の判定結果
 */
export interface Capabilities {
    tier:       Tier;
    confidence: Confidence;
    evidence:   readonly Evidence[];

    /** {@link Viewer.applyAutoDeviceProfile} が当てるプロファイル (同一参照)。アプリが当てるかどうかは任意 */
    suggested_profile: Profile;

    /** 機能ごとの対応状況。現在は tiles3d のみ */
    features: Readonly<{ tiles3d: FeatureSupport }>;
}


// 利用側が既製プロファイルを書き換えて他の Viewer に影響しないよう、入れ子の項目まで凍結する
function freezeProfile( profile: Profile ): Profile
{
    for ( const key of [ "pbr", "punctual", "shadow", "tiles3d", "b3d", "terrain", "point_cloud", "scene_graph" ] as const ) {
        const value = profile[key];
        if ( value ) Object.freeze( value );
    }
    return Object.freeze( profile );
}


// 既製プロファイルは Profile の全項目を持つ。
// b3d・地形・点群・シーングラフは端末ごとの値が未計測なので、各オブジェクトの既定値 (B3dScene.DEFAULT_LOD_FACTOR、
// Viewer の omega_limit 6 と dots_per_pixel 1、PointCloud の 0.7、Scene の lod_factor 1) を全プロファイルで使う。
const UNTUNED_SETTINGS = {
    b3d:         { lod_factor: 2 },
    terrain:     { omega_limit: 6, dots_per_pixel: 1 },
    point_cloud: { points_per_pixel: 0.7 },
    scene_graph: { lod_factor: 1 },
} as const;

// 局所光源の距離も未計測なので、Scene の既定値 (200 m) を全プロファイルで使う。
const PUNCTUAL = { distance: 200 } as const;

// 表示中のタイルは解放しないため、A16 の iPad 実機ではどのプロファイルでも max_cache_bytes の
// 2〜3 倍まで常駐した。iPad で効くのは tiles3d.sse_threshold・tiles3d.max_texture_size・pixel_ratio の方。

// iPad の段の名前は機種名やチップ名ではなく品質で付ける (製品ラインは世代を表さず、チップ名は新機種で実態からずれる)。
// autoDetect はどの段も返さない。Safari は iPad の機種を特定できる情報を公開しないため。

// A16 の iPad 実機では、大気を medium にすると 60fps を保てず、後処理を medium にすると
// WebGL のコンテキストが失われる回があったので、IPAD_STANDARD 以上は low。
// PBR は standard。影の解像度と雲の品質は IPAD_HIGH だけ上げる。

/**
 * iPad の旧世代 (A9X / A10X の iPad Pro など、iPadOS 17 以前で止まった機種)。
 * 大気・後処理・水面は最も軽い minimal。メモリが厳しいため、読み込みの並列数も 1 本にしている。
 */
export const IPAD_LOW: Profile = freezeProfile({
    atmosphere:     "minimal",
    post_process:   "minimal",
    water:          "minimal",
    pbr:            { quality: "standard", env_map_stride: 16 },
    punctual:       PUNCTUAL,
    shadow:         { quality: "low", resolution: 1024 },
    cloud:          "low",
    pixel_ratio:    0.75,
    tiles3d: { sse_threshold: 60, max_texture_size: 1024, max_cache_bytes: 256 * 1024 * 1024, max_content_bytes: 32 * 1024 * 1024, loader_threads: 1 },
    ...UNTUNED_SETTINGS,
});


/**
 * iPad の現行の A シリーズ世代 (A12〜A16、A17 Pro の iPad mini を含む)。
 * {@link IPAD_LOW} より品質・解像度比・SSE・読み込みの並列数を 1 段上げる。
 */
export const IPAD_STANDARD: Profile = freezeProfile({
    atmosphere:     "low",
    post_process:   "low",
    water:          "low",
    pbr:            { quality: "standard", env_map_stride: 16 },
    punctual:       PUNCTUAL,
    shadow:         { quality: "low", resolution: 1024 },
    cloud:          "low",
    pixel_ratio:    0.8,
    tiles3d: { sse_threshold: 53, max_texture_size: 1024, max_cache_bytes: 384 * 1024 * 1024, max_content_bytes: 64 * 1024 * 1024, loader_threads: 2 },
    ...UNTUNED_SETTINGS,
});


/**
 * iPad の M シリーズ世代 (M1 以降の iPad Pro / iPad Air)。
 * {@link IPAD_STANDARD} より解像度比・SSE・常駐量・影の解像度 (2048)・雲 (medium) を 1 段上げる。
 * 値は M シリーズの iPad 実機では未計測。
 */
export const IPAD_HIGH: Profile = freezeProfile({
    atmosphere:     "low",
    post_process:   "low",
    water:          "low",
    pbr:            { quality: "standard", env_map_stride: 16 },
    punctual:       PUNCTUAL,
    shadow:         { quality: "low", resolution: 2048 },
    cloud:          "medium",
    pixel_ratio:    0.85,
    tiles3d: { sse_threshold: 45, max_texture_size: 1024, max_cache_bytes: 512 * 1024 * 1024, max_content_bytes: 128 * 1024 * 1024, loader_threads: 2 },
    ...UNTUNED_SETTINGS,
});


/**
 * iPhone / iPod / iPad 用 ({@link Viewer.applyAutoDeviceProfile} が iOS で当てる唯一のもの)。値は {@link IPAD_STANDARD} と同じ。
 *
 * 自動判定は iPad の世代を見分けられないので、多数を占める現行の世代に合わせる。
 */
export const IOS_MOBILE: Profile = freezeProfile({
    ...IPAD_STANDARD,
    pbr:     { ...IPAD_STANDARD.pbr },
    shadow:  { ...IPAD_STANDARD.shadow },
    tiles3d: { ...IPAD_STANDARD.tiles3d },
});


/**
 * 一般 Win11 PC / Mac (ディスクリート GPU または新しめの内蔵 GPU)。
 * 中品質。PBR は full、影は medium。解像度比 1。3D Tiles の SSE と読み込みの並列数はシーンの既定値 (19、4 本)、
 * 常駐量と content 1 ファイルのサイズは無制限。
 *
 * 解像度比は端末に関係なく 1 に固定している。`window.devicePixelRatio` はブラウザのズームや
 * モニタの移動で変わるため、既製プロファイルの定数には持たせない。画面の本来の解像度で描くなら、
 * `{ ...DESKTOP_STANDARD, pixel_ratio: window.devicePixelRatio }` のように派生させ、値が変わったら
 * アプリが当て直す。
 */
export const DESKTOP_STANDARD: Profile = freezeProfile({
    atmosphere:     "medium",
    post_process:   "medium",
    water:          "medium",
    pbr:            { quality: "full", env_map_stride: 1 },
    punctual:       PUNCTUAL,
    shadow:         { quality: "medium", resolution: 2048 },
    cloud:          "medium",
    pixel_ratio:    1,
    tiles3d: {
        sse_threshold: 19, max_texture_size: 2048,
        max_cache_bytes: Number.POSITIVE_INFINITY, max_content_bytes: Number.POSITIVE_INFINITY, loader_threads: 4,
    },
    ...UNTUNED_SETTINGS,
});


/**
 * ハイエンド discrete GPU。
 * 大気・後処理・水面・影・雲は high。環境マップの自動再焼成は抑えない。解像度比・3D Tiles の項目は {@link DESKTOP_STANDARD} と同じ
 * (解像度比を端末に合わせる方法も {@link DESKTOP_STANDARD} を参照)。
 */
export const DESKTOP_ULTRA: Profile = freezeProfile({
    atmosphere:     "high",
    post_process:   "high",
    water:          "high",
    pbr:            { quality: "full", env_map_stride: 1 },
    punctual:       PUNCTUAL,
    shadow:         { quality: "high", resolution: 2048 },
    cloud:          "high",
    pixel_ratio:    1,
    tiles3d: {
        sse_threshold: 19, max_texture_size: 2048,
        max_cache_bytes: Number.POSITIVE_INFINITY, max_content_bytes: Number.POSITIVE_INFINITY, loader_threads: 4,
    },
    ...UNTUNED_SETTINGS,
});


/**
 * 最低限の表示しか保証しないフェイルセーフプロファイル。
 * 動作確認用 / 古い iGPU 用 / WebGL2 が極端に貧弱な環境向け。
 * 解像度比 0.7 と 3D Tiles SSE 91 まで落とし、3D Tiles の常駐量を 256 MiB、
 * content 1 ファイルを 32 MiB に、読み込みの並列数を 1 本に抑える。
 */
export const MINIMAL: Profile = freezeProfile({
    atmosphere:     "minimal",
    post_process:   "minimal",
    water:          "minimal",
    pbr:            { quality: "essential", env_map_stride: 16 },
    punctual:       PUNCTUAL,
    shadow:         { quality: "low", resolution: 1024 },
    cloud:          "low",
    pixel_ratio:    0.7,
    tiles3d: { sse_threshold: 91, max_texture_size: 1024, max_cache_bytes: 256 * 1024 * 1024, max_content_bytes: 32 * 1024 * 1024, loader_threads: 1 },
    ...UNTUNED_SETTINGS,
});


/**
 * UserAgent と GPU のデバイスの上限・能力から、端末の能力の判定材料を返す。
 *
 * 優先度:
 *   1. `device` に `null` (WebGL2 コンテキスト生成に失敗) → weak / high (`webgl2_missing`)。{@link MINIMAL}
 *      (iOS でも同じ。UA より確かな事実なので先に見る)
 *   2. iPhone / iPod        → weak / high (`ios`)。{@link IOS_MOBILE}
 *   3. iPad (iPadOS Mac 偽装含む)。Safari 版数が 17 以上なら standard / low (`ios_safari_17_or_newer`)、
 *      それ以外 (16 以下・不明) は weak / low (`ios_safari_16_or_older`)。どちらも {@link IOS_MOBILE}
 *      (古い iPad と M シリーズの iPad を見分けられないため、多数を占める現行の世代に合わせる)
 *   4. 同時に使えるテクスチャ数が 18 未満 ({@link Device.Limits.max_combined_textures})
 *      → weak / high (`few_texture_units`)。{@link IOS_MOBILE} 相当
 *   5. WebGL2 が極端に貧弱 (max texture size < 4096 等) → weak / high (`max_texture_size_below_4096`)。{@link MINIMAL}
 *   6. 同時に使えるテクスチャ数が 25 未満 ({@link Device.Limits.max_combined_textures})
 *      → standard / high (`few_texture_units`)。{@link DESKTOP_STANDARD} の punctual を off にしたもの
 *   7. `device` を省略 (GPU の能力を確認していない) → unknown / low。{@link DESKTOP_STANDARD}
 *   8. それ以外 (`device` 確認済みで上記に当たらない) → standard / high。{@link DESKTOP_STANDARD}
 *
 * BC の圧縮テクスチャ ({@link Device.Feature.TEXTURE_COMPRESSION_BC}) の有無 (`no_s3tc`) は、`device` を渡したときは分岐 2〜6、8 で
 * 判定とは無関係に根拠へ追加する (tier は変えない)。
 *
 * `features.tiles3d` を `unsupported` にするのは確度 high の GL 上の制約
 * (`webgl2_missing`、`max_texture_size_below_4096`) のときだけ。他の weak 判定は、
 * 既製プロファイルが 3D Tiles を使える設定を持つため `limited` にする。
 *
 * `DESKTOP_ULTRA` と iPad の各段 ({@link IPAD_LOW} 等) は自動判定では返さない (機種特定が困難)。
 * ハイエンド向けはアプリ側で UI 切替する想定。
 *
 * Viewer 生成時に 1 回だけ呼ばれる想定で、毎フレーム呼ばない ({@link Viewer.device_capabilities})。
 *
 * @internal
 */
export function detectCapabilities( device?: Device | null ): Readonly<Capabilities>
{
    // TODO: 端末ごとに描画停止やクラッシュが起きたら、その端末で計測して判定と既製プロファイルの値の精度を上げる
    const ua = ( typeof navigator !== "undefined" ) ? navigator.userAgent : "";
    const isIPhone = /iPhone|iPod/.test( ua );
    // iPadOS 13+ は UA で Mac と偽装するため maxTouchPoints で判定する
    const isIPad   = /iPad/.test( ua )
        || ( /Macintosh/.test( ua ) && ( typeof navigator !== "undefined" ) && navigator.maxTouchPoints > 1 );

    const limits = device ? readGpuLimits( device ) : undefined;
    // iOS の分岐も device を受け取っていれば確かめる。テクスチャ圧縮のフォーマット (S3TC か ETC2 か) は iOS で分かれる
    const no_s3tc = !!limits && !limits.s3tc;
    const withS3tc = ( evidence: Evidence[] ): Evidence[] => no_s3tc ? [ ...evidence, Evidence.NO_S3TC ] : evidence;

    if ( device === null ) {
        return finishCapabilities( {
            tier: Tier.WEAK, confidence: Confidence.HIGH, evidence: [ Evidence.WEBGL2_MISSING ],
            suggested_profile: MINIMAL,
            features: { tiles3d: { status: FeatureStatus.UNSUPPORTED, reasons: [ Evidence.WEBGL2_MISSING ] } },
        } );
    }

    if ( isIPhone ) {
        return finishCapabilities( {
            tier: Tier.WEAK, confidence: Confidence.HIGH, evidence: withS3tc( [ Evidence.IOS ] ),
            suggested_profile: IOS_MOBILE,
            features: { tiles3d: { status: FeatureStatus.LIMITED, reasons: [ Evidence.IOS ] } },
        } );
    }

    if ( isIPad ) {
        // Version/ が 17 以上なら A9X (iPad Pro 9.7、iPadOS 17 の対象外) ではないと確定できる。
        // それ以外 (16 以下・読めない) は古い iPad と M シリーズを見分けられない (確度 low)。
        const safari_version = getSafariVersion( ua );
        if ( safari_version !== null && safari_version >= 17 ) {
            return finishCapabilities( {
                tier: Tier.STANDARD, confidence: Confidence.LOW,
                evidence: withS3tc( [ Evidence.IPAD, Evidence.IOS_SAFARI_17_OR_NEWER ] ),
                suggested_profile: IOS_MOBILE,
                features: { tiles3d: { status: FeatureStatus.SUPPORTED, reasons: [] } },
            } );
        }
        return finishCapabilities( {
            tier: Tier.WEAK, confidence: Confidence.LOW,
            evidence: withS3tc( [ Evidence.IPAD, Evidence.IOS_SAFARI_16_OR_OLDER ] ),
            suggested_profile: IOS_MOBILE,
            features: { tiles3d: { status: FeatureStatus.LIMITED, reasons: [ Evidence.IOS_SAFARI_16_OR_OLDER ] } },
        } );
    }

    if ( limits ) {
        const max_combined_units = limits.max_combined_texture_image_units;
        const max_tex_size       = limits.max_texture_size;

        // iridescence (unit 16/17) と影 (unit 19) のユニット番号が指定できない GPU
        if ( max_combined_units < 18 ) {
            return finishCapabilities( {
                tier: Tier.WEAK, confidence: Confidence.HIGH,
                evidence: withS3tc( [ Evidence.FEW_TEXTURE_UNITS ] ),
                suggested_profile: IOS_MOBILE,
                features: { tiles3d: { status: FeatureStatus.LIMITED, reasons: [ Evidence.FEW_TEXTURE_UNITS ] } },
            } );
        }

        // 極端に貧弱な GPU
        if ( max_tex_size < 4096 ) {
            return finishCapabilities( {
                tier: Tier.WEAK, confidence: Confidence.HIGH,
                evidence: withS3tc( [ Evidence.MAX_TEXTURE_SIZE_BELOW_4096 ] ),
                suggested_profile: MINIMAL,
                features: { tiles3d: { status: FeatureStatus.UNSUPPORTED, reasons: [ Evidence.MAX_TEXTURE_SIZE_BELOW_4096 ] } },
            } );
        }

        // ライトグリッド (unit 20/21) とフックテクスチャ (unit 23/24) のユニット番号が指定できない GPU
        if ( max_combined_units < 25 ) {
            return finishCapabilities( {
                tier: Tier.STANDARD, confidence: Confidence.HIGH,
                evidence: withS3tc( [ Evidence.FEW_TEXTURE_UNITS ] ),
                suggested_profile: DESKTOP_STANDARD,
                features: { tiles3d: { status: FeatureStatus.SUPPORTED, reasons: [] } },
            } );
        }

        return finishCapabilities( {
            tier: Tier.STANDARD, confidence: Confidence.HIGH,
            evidence: withS3tc( [] ),
            suggested_profile: DESKTOP_STANDARD,
            features: { tiles3d: { status: FeatureStatus.SUPPORTED, reasons: [] } },
        } );
    }

    // device 省略時は GPU の能力を確認できないので unknown / low
    return finishCapabilities( {
        tier: Tier.UNKNOWN, confidence: Confidence.LOW, evidence: [],
        suggested_profile: DESKTOP_STANDARD,
        features: { tiles3d: { status: FeatureStatus.SUPPORTED, reasons: [] } },
    } );
}


/**
 * UserAgent と GPU のデバイスの上限・能力から適切なプロファイルを推定する。
 *
 * {@link detectCapabilities} を内部で呼び、その {@link Capabilities.suggested_profile}
 * (同一参照) を返す。判定順序と根拠は {@link detectCapabilities} を参照。
 *
 * @internal
 */
export function autoDetect( device?: Device | null ): Profile
{
    return detectCapabilities( device ).suggested_profile;
}


} // namespace DeviceProfile


/** {@link DeviceProfile.detectCapabilities} の戻り値を凍結する (呼び出し側の書き換えで判定結果が変わらないようにする) */
function finishCapabilities( caps: DeviceProfile.Capabilities ): Readonly<DeviceProfile.Capabilities>
{
    Object.freeze( caps.evidence );
    Object.freeze( caps.features.tiles3d.reasons );
    Object.freeze( caps.features.tiles3d );
    Object.freeze( caps.features );
    return Object.freeze( caps );
}


/** {@link DeviceProfile.detectCapabilities} が使う GPU の上限と能力 */
interface GpuLimits {
    max_combined_texture_image_units: number;
    max_texture_size: number;
    s3tc: boolean;
}


/** 判定に使う値をデバイスからまとめて読む */
function readGpuLimits( device: Device ): GpuLimits
{
    return {
        max_combined_texture_image_units: device.limits.max_combined_textures,
        max_texture_size:                 device.limits.max_texture_dimension_2d,
        s3tc: device.features.has( Device.Feature.TEXTURE_COMPRESSION_BC ),
    };
}


/** UA の `Version/NN` トークンから Safari の版数を読む (iPadOS は OS トークンでなくこちらが Safari の版数) */
function getSafariVersion( ua: string ): number | null
{
    const m = /Version\/(\d+)/.exec( ua );
    return m ? parseInt( m[1], 10 ) : null;
}


export default DeviceProfile;
