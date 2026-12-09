// 直書きのまま残す数値の登録簿。shader_constants_tests.js だけが使う。
// SDK の src に置くと dist/es と 3D Tiles の Worker に入り、読み込むたびに評価されるので、テストの側に置く。

/**
 * 経験値の分類。empirical = 見た目で決めた値、physical = 物理値、standard = 業界標準値、debug = デバッグ表示専用、guard = 数値保護。
 * @typedef {"empirical" | "physical" | "standard" | "debug" | "guard"} LightingConstantKind
 */

/**
 * ソース内に直書きされた定数の登録項目。pattern は file の中でちょうど 1 回一致しなければならない。
 * @typedef {object} RegisteredLiteral
 * @property {string} name
 * @property {string} file  `src/` からの相対パス (`shader/...` を含む)。
 * @property {RegExp} pattern
 * @property {string} unit
 * @property {string} why
 * @property {string} calibration
 * @property {LightingConstantKind} kind
 */

/** @returns {RegisteredLiteral} */
const lit = ( kind, name, file, pattern, unit, why, calibration ) => ( { name, file, pattern, unit, why, calibration, kind } );

const E = ( ...a ) => lit( "empirical", ...a );
const D = ( ...a ) => lit( "debug", ...a );

const PRESETS = [
    "clear-blue-sky", "vivid-deep-blue", "cityscape-bright", "physical-reference",
    "filmic-physical", "hazy", "oneil-classic",
];

// プリセット表の 1 項目 (キー: 値) を、プリセット名で一意に特定する登録にする。
const presetEntries = ( key, unit, why, calibration, values ) => PRESETS.map( preset => E(
    `preset ${preset} ${key}`, "AtmosphereProfile.ts",
    new RegExp( `(?<="${preset}": \\{[^}]*?)\\b${key}: ${values[preset].replace( /[.*+?^${}()|[\]\\]/g, "\\$&" )}\\b` ),
    unit, why, calibration
) );

const FUJI = "富士遠望カメラ・太陽仰角 60° の昼画像 (AtmosphereProfile.ts のコメント、browser-test の atmosphere visual fixture)";


/**
 * ShaderConstants.ts の定数に移せない直書きの数値の登録簿: プリセット表 (プリセットごとに違うのが目的)、
 * デバッグ表示の配色、物理値・標準値、シェーダ以外の uniform 束縛値。
 * @type {readonly RegisteredLiteral[]}
 */
export const REGISTERED_LITERALS = [
    lit( "physical", "EON single-scatter normalisation", "shader/model.frag", /\( 0\.5 - 2\.0 \* MODEL_RECIPROCAL_PI \/ 3\.0 \) \* rough/,
        "無次元", "エネルギー保存 Oren-Nayar (Portsmouth 2025) の A = 1 / (1 + (1/2 − 2/(3π))·r)。", "論文値。経験値ではない" ),
    lit( "physical", "EON average albedo", "shader/model.frag", /\( 2\.0 \/ 3\.0 - 28\.0 \* MODEL_RECIPROCAL_PI \/ 15\.0 \) \* rough/,
        "無次元", "同論文の平均アルベド 1 + (2/3 − 28/(15π))·r。", "論文値。経験値ではない" ),
    lit( "physical", "iridescence nm to m", "shader/model.frag", /OPD \* 1\.0e-9/,
        "nm → m", "光路差 (nm) を感度の式の単位 (m) へ。", "単位換算" ),
    lit( "physical", "Ashikhmin sheen visibility", "shader/model.frag", /1\.0 \/ max\( 4\.0 \* \( NdotL \+ NdotV - NdotL \* NdotV \)/,
        "無次元", "Ashikhmin & Premoze 2007 の visibility 1 / (4 (NdotL + NdotV − NdotL·NdotV))。", "論文値" ),
    lit( "guard", "iridescence f0 clamp", "shader/model.frag", /sqrt\( clamp\( f0, 0\.0, 0\.9999 \) \)/,
        "反射率の上限", "f0 = 1 で IOR が無限大になるのを防ぐ (Khronos と同じ)。", "数値保護" ),
    lit( "guard", "iridescence base f0 clamp", "shader/model.frag", /ir_fresnel_to_ior\( clamp\( base_F0, 0\.0, 0\.9999 \) \)/,
        "反射率の上限", "同上。", "数値保護" ),
    lit( "guard", "iridescence R123 clamp", "shader/model.frag", /clamp\( vec3\( R12 \) \* R23, vec3\( 1e-5 \), vec3\( 0\.9999 \) \)/,
        "反射率の範囲", "対数と平方根の引数を開区間に保つ (Khronos と同じ)。", "数値保護" ),
    lit( "physical", "quadratic formula", "shader/common/tonemap_curve.glsl", /sqrt\( b \* b - 4\.0 \* a \* c \)/,
        "無次元", "二次方程式の解の公式 (トーンマップの逆関数)。", "数学の恒等式" ),
    lit( "guard", "ldr inverse tonemap ceiling", "shader/common/ldr_output.glsl", /254\.0 \/ 255\.0/,
        "表示値の上限", "表示色を HDR へ戻すとき最上位階調を 1 の手前で止め、bloom に拾わせない。", "数値保護" ),
    D( "csm cascade debug red", "shader/common/csm_shadow.glsl", /layer == 0 \) return vec3\( 1\.0, 0\.3, 0\.3 \)/, "RGB", "カスケードのデバッグ配色。最終画像には出ない。", "なし" ),
    D( "csm cascade debug green", "shader/common/csm_shadow.glsl", /layer == 1 \) return vec3\( 0\.3, 1\.0, 0\.3 \)/, "RGB", "同上。", "なし" ),
    D( "csm cascade debug blue", "shader/common/csm_shadow.glsl", /layer == 2 \) return vec3\( 0\.3, 0\.3, 1\.0 \)/, "RGB", "同上。", "なし" ),
    D( "csm cascade debug yellow", "shader/common/csm_shadow.glsl", /return vec3\( 1\.0, 1\.0, 0\.3 \);/, "RGB", "同上。", "なし" ),
    D( "csm pcf 3x3 weights", "shader/common/csm_shadow.glsl", /w = vec2\( 3\.0 - 2\.0 \* s, 1\.0 \+ 2\.0 \* s \);/,
        "バイリニア比較の重み", "3×3 の箱フィルタをバイリニア比較 2 回で作る重み。", "Castaño, Shadow Mapping Summary Part 1 (2015) の導出。重みの和 4 の二乗で割る" ),
    D( "csm pcf 3x3 normalizer", "shader/common/csm_shadow.glsl", /return sum \/ 16\.0;/, "重みの和の二乗", "同上。", "(3+1)² = 16" ),
    D( "csm pcf 5x5 weights", "shader/common/csm_shadow.glsl", /w = vec3\( 4\.0 - 3\.0 \* s, 7\.0, 1\.0 \+ 3\.0 \* s \);/,
        "バイリニア比較の重み", "5×5 の箱フィルタをバイリニア比較 3 回で作る重み。", "同上。重みの和 12 の二乗で割る" ),
    D( "csm pcf 5x5 offsets", "shader/common/csm_shadow.glsl", /o = vec3\( \( 3\.0 - 2\.0 \* s \) \/ w\.x - 2\.0, \( 3\.0 \+ s \) \/ w\.y, s \/ w\.z \+ 2\.0 \);/,
        "テクセル", "同上のタップ位置。", "同上" ),
    D( "csm pcf 5x5 normalizer", "shader/common/csm_shadow.glsl", /return sum \/ 144\.0;/, "重みの和の二乗", "同上。", "(4+7+1)² = 144" ),
    D( "csm receiver-plane bias slope cap", "shader/common/csm_shadow.glsl", /float planeBiasMax = texelWorld \* kernelTexels \* 4\.0;/,
        "tanθ (光に対する受光面の傾き)", "受光面の勾配ぶんの深度バイアスの上限。輪郭や視線に平行な面では勾配が発散するので頭打ちにする。",
        "4 は見た目で決定。出典なし" ),
    E( "aerial perspective fallback distance", "AtmosphereLighting.ts", /FALLBACK_AERIAL_DISTANCE_M = 250000\.0/,
        "m", "空気遠近の LUT が無いときに使う距離。", "見た目で決定。出典なし" ),
    E( "sun irradiance floor", "AtmosphereLighting.ts", /Math\.max\( 0\.1, viewer\.sun\?\.illuminance \?\? 1\.0 \)/,
        "E_sun に対する比", "太陽の照度の下限。", "見た目で決定。出典なし" ),
    ...presetEntries( "ground_exposure", "EV", "プリセットごとの地表ライティング露出の指数 (|g|/2 が倍率)。",
        "全プリセット -2.0 (倍率 1)。SCENE_BASE_EXPOSURE の較正点", {
            "clear-blue-sky": "-2.0", "vivid-deep-blue": "-2.0", "cityscape-bright": "-2.0", "physical-reference": "-2.0",
            "filmic-physical": "-2.0", "hazy": "-2.0", "oneil-classic": "-2.0",
        } ),
    E( "point cloud compute switch hysteresis", "PointCloudComputeRaster.ts", /this\._uses_compute \? 0\.8 \* threshold : threshold/,
        "閾値に対する比", "compute ラスタから四角形の経路へ戻るときの閾値。塗りの量が閾値付近で揺れても経路を毎フレーム切り替えない。",
        "見た目と GPU 時間で決定。出典なし" ),
    E( "polygon light direction", "PolygonMaterial.ts", /u_light_dir: \[0, 0, 1\]/,
        "ビュー座標の方向", "ポリゴンの簡易ライトは視線方向。物理的意味は無い。", "見た目で決定。出典なし" ),

    D( "water debug view shore distance", "shader/water.frag", /mix\( vec3\( 1\.0, 0\.9, 0\.2 \), vec3\( 0\.1, 0\.3, 0\.8 \), d \)/,
        "RGB", "デバッグ表示 (岸までの距離) の配色。最終画像には出ない。", "なし" ),
    D( "water debug view depth", "shader/water.frag", /mix\( vec3\( 0\.3, 0\.9, 0\.3 \), vec3\( 0\.0, 0\.1, 0\.4 \), sqrt\( t\.a \) \)/,
        "RGB", "デバッグ表示 (水深) の配色。最終画像には出ない。", "なし" ),
    D( "water debug view tile hash", "shader/water.frag", /fract\( k \* 13\.0 \) \) \* 0\.6 \+ 0\.3/,
        "RGB", "デバッグ表示 (タイル) の配色。最終画像には出ない。", "なし" ),
    D( "water debug view tile border", "shader/water.frag", /mix\( c, vec3\( 1\.0 \), 0\.7 \)/,
        "倍率", "デバッグ表示のタイル境界の白混ぜ。最終画像には出ない。", "なし" ),

    lit( "guard", "ldr tonemap inverse clamp", "shader/common/ldr_output.glsl", /mapray_tonemap_curve_inverse\( display_rgb, 0\.9999 \)/,
        "表示値の上限", "逆トーンマップが白で無限大にならないよう 1 の手前で止める。", "数値保護で見た目には効かない" ),

    lit( "physical", "sRGB transfer function", "shader/model.frag", /c \* 12\.92;\n\s+vec3 high = 1\.055 \* pow\( c, vec3\( 1\.0 \/ 2\.4 \) \) - 0\.055;\n\s+return mix\( low, high, step\( vec3\( 0\.0031308 \), c \) \);/,
        "線形 → sRGB", "IEC 61966-2-1 の符号化関数。GPU の sRGB 復号の逆関数。", "規格値。経験値ではない" ),

    lit( "physical", "EON directional albedo polynomial", "shader/model.frag", /0\.0571085289 \+ m \* \( 0\.491881867 \+ m \* \( -0\.332181442 \+ m \* 0\.0714429953 \) \)/,
        "無次元", "Portsmouth et al. 2025 (JCGT 14-1) の粗い拡散反射 (EON) の方向アルベド近似。three.js / Babylon.js と同じ係数。", "論文値。経験値ではない" ),

    lit( "physical", "solar illuminance", "Sun.ts", /SOLAR_ILLUMINANCE_LUX = 128000\.0/,
        "lx", "太陽照度。シーン輝度 ↔ 物理輝度の換算基準。", "物理値。経験値ではない" ),
    lit( "physical", "full moon illuminance", "Moon.ts", /PHYSICAL_FULL_MOON_ILLUMINANCE = 2\.5e-6/,
        "E_sun に対する比", "物理満月 (約 0.25 lx / 128000 lx)。", "物理値。経験値ではない" ),

    ...presetEntries( "exposure_scale", "倍率", "プリセットごとのシーン露出倍率。",
        `${FUJI} に ACES 模擬校正で合わせた (filmic-physical)。美観プリセットは各 visual fixture に合わせた。oneil-classic は較正値 0.90 に較正時の太陽照度の倍率 25/16 を掛けた値`, {
            "clear-blue-sky": "1.26", "vivid-deep-blue": "0.59", "cityscape-bright": "1.26", "physical-reference": "1.0",
            "filmic-physical": "1.40", "hazy": "1.65", "oneil-classic": "1.40625",
        } ),
    ...presetEntries( "ground_lighting_exposure", "倍率", "プリセットごとの地表ライティング露出 (u_ground_exposure)。",
        `${FUJI} に ACES 模擬校正で合わせた (filmic-physical 0.45)`, {
            "clear-blue-sky": "0.50", "vivid-deep-blue": "0.45", "cityscape-bright": "0.59", "physical-reference": "0.4",
            "filmic-physical": "0.45", "hazy": "0.50", "oneil-classic": "0.59",
        } ),
    ...presetEntries( "ambient", "倍率", "プリセットごとの環境光 (空平均) の倍率。",
        "美観プリセットは各 visual fixture に合わせた。物理系は 1.0", {
            "clear-blue-sky": "0.60", "vivid-deep-blue": "0.56", "cityscape-bright": "0.80", "physical-reference": "1.0",
            "filmic-physical": "1.0", "hazy": "0.70", "oneil-classic": "3.63",
        } ),
    ...presetEntries( "aureole_intensity", "倍率", "プリセットごとの太陽の円光の強さ。",
        "美観プリセットは各 visual fixture に合わせた。filmic-physical は GLOW_INTENSITY_DEFAULT を参照", {
            "clear-blue-sky": "2.5", "vivid-deep-blue": "2.5", "cityscape-bright": "1.0", "physical-reference": "1.0",
            "filmic-physical": "GLOW_INTENSITY_DEFAULT", "hazy": "1.0", "oneil-classic": "1.0",
        } ),
    ...presetEntries( "moon_illuminance", "E_sun に対する比", "プリセットごとの月光の照度 (暗順応利得込み)。0 は夜面を持ち上げない。",
        "物理満月 × MOON_NIGHT_ADAPTATION_GAIN = 0.05", {
            "clear-blue-sky": "0.05", "vivid-deep-blue": "0.05", "cityscape-bright": "0.05", "physical-reference": "0.05",
            "filmic-physical": "0.05", "hazy": "0.05", "oneil-classic": "0.0",
        } ),

    E( "atmosphere default legacy ground exposure", "Atmosphere.ts", /g_exposure: -2\.0,/,
        "EV", "地表の露出の既定値。", "AtmosphereProfile.ts の各プリセットの ground_exposure と同じ値" ),
    E( "atmosphere default exposure scale", "Atmosphere.ts", /exposure_scale: 1\.40,/,
        "倍率", "素の Atmosphere のシーン露出倍率。", "AtmosphereProfile.ts の filmic-physical と同じ値" ),
    E( "atmosphere default ground lighting exposure", "Atmosphere.ts", /ground_lighting_exposure: 0\.45,/,
        "倍率", "素の Atmosphere の地表ライティング露出。", "AtmosphereProfile.ts の filmic-physical と同じ値" ),
    lit( "guard", "dynamic LUT signature mixing", "AtmosphereLUT.ts", /signature\[5\]\s+= this\._lut_sun_illuminance\s+\* 41\.0;\n\s+signature\[6\]\s+= this\._lut_moon_illuminance\s+\* 43\.0;/,
        "無次元", "動的 LUT の署名で、照度の項が他の項と打ち消し合わないように掛ける素数。照明の値ではない。", "なし" ),
    E( "dynamic LUT initial thresholds", "AtmosphereLUT.ts", /_dynamic_cam_move_threshold_m\s+= 50\.0;\n\s+private _dynamic_cam_angle_threshold_cos = Math\.cos\( 0\.20 \* GeoMath\.DEGREE \);\n\s+private _dynamic_sun_angle_threshold_cos = Math\.cos\( 0\.15 \* GeoMath\.DEGREE \);/,
        "m・度", "大気が未設定のフレームで使う、動的 LUT を描き直すカメラと太陽の動きのしきい値。", "AtmosphereQuality.ts の low と同じ値" ),
    E( "moon sky view daylight skip elevations", "AtmosphereLUT.ts", /= 6\.0 \* GeoMath\.DEGREE;\n\s+static readonly MOON_SKYVIEW_DAYLIGHT_RESUME_SUN_ELEVATION_RAD = 4\.0 \* GeoMath\.DEGREE;/,
        "度", "月の散乱光の空を日中に省く太陽の仰角 (省き始めと戻す角度のヒステリシス)。", "出典なし" ),
    E( "moon sky view daylight illuminance ratio", "AtmosphereLUT.ts", /MOON_SKYVIEW_DAYLIGHT_ILLUMINANCE_RATIO = 0\.1;/,
        "E_sun に対する比", "日中に月の散乱光の空を省いてよい月の照度の上限。", "出典なし" ),
    E( "aerial distance fade", "AtmosphereLUT.ts", /AERIAL_DISTANCE_FADE_KM = 15\.0;/,
        "km", "空気遠近の最大距離をユーザー値へ戻す高度の幅。根拠は定数の JSDoc。", "定数の JSDoc の比較による" ),
    lit( "guard", "illuminance quantum ratio", "AtmosphereLUT.ts", /ILLUMINANCE_QUANTUM_RATIO = 1\.01;/,
        "比", "LUT の計算に使う照度の量子化の 1 段。1% の段差は見分けられない。", "数値保護" ),
    E( "shadow cascade fade start", "LightShadow.ts", /DEFAULT_CASCADE_FADE_START: number = 0\.85;/,
        "cascade far に対する比", "カスケードの境界のクロスフェードを始める位置 (MEDIUM)。", "出典なし" ),
    E( "shadow max distance", "LightShadow.ts", /DEFAULT_MAX_SHADOW_DISTANCE: number = 3000\.0;/,
        "m", "カスケード分割の far の上限。街の範囲に解像度を寄せる。", "出典なし" ),
    E( "shadow low cascade fade start", "LightShadow.ts", /this\._applyQuality\( 1, 0\.95, /,
        "cascade far に対する比", "LOW のクロスフェードの開始位置。", "出典なし" ),
    E( "shadow high cascade fade start", "LightShadow.ts", /this\._applyQuality\( 5, 0\.75, /,
        "cascade far に対する比", "HIGH のクロスフェードの開始位置。", "出典なし" ),
    lit( "guard", "shadow ortho far margin", "LightShadow.ts", /eyeDist \+ radius \* 1\.01, this\._lightProj/,
        "倍率", "光の正射影の far を包む球より少し遠くに置き、球の端のキャスタを far で切らない。", "数値保護" ),
    E( "star default intensity", "StarVisualizer.ts", /_intensity: number = -2\.0;/,
        "無次元", "星の輝度係数の既定値。", "出典なし" ),
    E( "star point scale", "StarVisualizer.ts", /\( 48\.0 - this\._intensity \* 40\.0 \)/,
        "無次元", "輝度係数から星の点の大きさの分母を作る係数。", "出典なし" ),
    E( "water turbidity curves", "WaterPainter.ts", /const cdom440 = mix\( 0\.0, 0\.05, 1\.30 \);\n\s+const particle = mix\( 0\.0, 0\.15, 2\.50 \);/,
        "m⁻¹", "濁りで動かす CDOM の 440 nm の吸収と粒子の散乱 (純水・既定・濁りの 3 点)。", "出典なし" ),
    E( "water foam albedo", "WaterPainter.ts", /foam_albedo: 0\.47,/,
        "反射率", "泡の反射率。", "出典なし" ),
    lit( "guard", "post process tonemap exposure floor", "PostProcessPipeline.ts", /this\._tonemap_exposure = Math\.max\( 0\.01, exposure \)/,
        "倍率", "露出の下限。0 や負の値で画面が黒くなるのを防ぐ。", "数値保護" ),
    lit( "guard", "post process scene exposure floor", "PostProcessPipeline.ts", /this\._scene_exposure = Math\.max\( 0\.01, exposure \)/,
        "倍率", "同上。", "数値保護" ),
    lit( "guard", "post process auto exposure speed floor", "PostProcessPipeline.ts", /this\._ae_speed = Math\.max\( 0\.01, speed \)/,
        "1/s", "自動露出の追従の速さの下限。0 で露出が止まるのを防ぐ。", "数値保護" ),
    lit( "guard", "render effects exposure floor", "RenderEffects.ts", /this\._tonemap_exposure = Math\.max\( 0\.01, value \)/,
        "倍率", "露出の下限。PostProcessPipeline と同じ。", "数値保護" ),
    lit( "guard", "render effects auto exposure speed floor", "RenderEffects.ts", /this\._auto_exposure_speed = Math\.max\( 0\.01, value \)/,
        "1/s", "自動露出の追従の速さの下限。PostProcessPipeline と同じ。", "数値保護" ),
    E( "shadow map resolution", "Viewer.ts", /_light_shadow_resolution: number = 2048;/,
        "テクセル", "シャドウマップの 1 辺の既定の解像度。", "出典なし" ),
    E( "shadow caster max height", "Viewer.ts", /SHADOW_CASTER_MAX_HEIGHT = 300;/,
        "m", "影を落とすタイルを集める視体積を光の方へ広げる、建物の高さの見込み。", "出典なし" ),
    lit( "standard", "lod fade bayer normalizer", "MaterialHook.ts", /float\( mapray_lod_fade_bayer\[p\.y \* 4 \+ p\.x\] \) \+ 0\.5 \) \/ 16\.0;/,
        "無次元", "4×4 の Bayer 行列の値 (0〜15) を画素の中心で 0〜1 のしきい値にする。", "Bayer 行列の定義" ),
    lit( "standard", "lod fade bayer normalizer (WGSL)", "MaterialHook.ts", /f32\( mapray_lod_fade_bayer\[p\.y \* 4 \+ p\.x\] \) \+ 0\.5 \) \/ 16\.0;/,
        "無次元", "lod fade bayer normalizer の WGSL 版。", "Bayer 行列の定義" ),
    lit( "guard", "instance fade steps", "InstanceBuffer.ts", /const FADE_STEPS = 1024;/,
        "段", "インスタンスの属性に詰めるレベルの切り替えのフェードの刻み。2 の冪なので float32 で丸まらない。", "数値保護" ),
    E( "point cloud plane threshold", "PointCloud.ts", /_plane_threshold: number = 0\.8;/,
        "比", "点の分布を平面とみなす厚さの比の既定値。照明の値ではない。", "出典なし" ),
    D( "wireframe colors", "WireframeMaterial.ts", /shouldPreventSplit\(\) \? \[0\.5, 0\.2, 0\.1\] : \[0\.3, 0\.3, 0\.3\]/,
        "RGB", "地表のワイヤーフレームのデバッグ表示の配色。", "なし" ),
];
