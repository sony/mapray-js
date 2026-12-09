// 描画定数の単一定義 (Single Source of Truth): ライティング・トーンマップ・ポストプロセスのパラメータ値と、
// TS とシェーダ (または複数のシェーダ間) で共有する定数 (円周率、地球半径、LUT の解像度など)。
// 他の定数から導出できる値は、リテラルではなく式で記述する。
// SHADER_CONSTANTS / SHADER_INT_CONSTANTS のキーは MAPRAY_<NAME> マクロとして Shader.ts が全シェーダへ注入する。
// WebGPU のパイプラインは wgslShaderConstants() が生成する定数宣言を WGSL の末尾に追加する。
// GLSL には数値を書かずマクロを使う。tests/shader_constants_tests.js が重複と未登録の数値を落とす。


/** GLSL の mat3 と同じ列優先の 9 要素。 @internal */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

// 列優先 3×3 の逆行列 (余因子展開)。定数の導出にだけ使う。
function invertMat3( m: Mat3 ): Mat3
{
    const [ a, b, c, d, e, f, g, h, i ] = m;   // 列 0 = (a,b,c)、列 1 = (d,e,f)、列 2 = (g,h,i)
    const A = e * i - f * h, B = -( b * i - c * h ), C = b * f - c * e;
    const det = a * A + d * B + g * C;
    const D = -( d * i - f * g ), E = a * i - c * g, F = -( a * f - c * d );
    const G = d * h - e * g, H = -( a * h - b * g ), I = a * e - b * d;
    return [ A / det, B / det, C / det, D / det, E / det, F / det, G / det, H / det, I / det ];
}


// ---- 露出・自動露出 ---------------------------------------------------------

/** シーン露出の基準値 [無次元] (g_exposure=-2.0, exposure_scale=1.0 の露出)。ACES 後の昼シーンを 8bit 表示に収める値で、全プリセットの露出較正の起点。 @internal */
export const SCENE_BASE_EXPOSURE = 10.0;

/** シーン露出の下限 [無次元]。露出 0 以下でトーンマップが無限大・黒になるのを防ぐ数値保護。 @internal */
export const SCENE_EXPOSURE_MIN = 0.01;

/** 自動露出の目標 key [シーン輝度 × 露出]。現行プリセットの昼シーンで倍率 ≈ 1 になる値で、写真的な 0.18 は有効化しただけで暗くなるので採らない。 @internal */
export const AE_KEY = 0.5;

/** 自動露出の倍率の片側の幅 [EV]。夜間の過剰増感と急峻な明滅を防ぐ。 @internal */
export const AE_EV_RANGE = 2;

/** 自動露出の倍率の下限 [倍] = 2^−AE_EV_RANGE。 @internal */
export const AE_MIN_MULT = 2 ** -AE_EV_RANGE;

/** 自動露出の倍率の上限 [倍] = 2^AE_EV_RANGE。 @internal */
export const AE_MAX_MULT = 2 ** AE_EV_RANGE;

/** 自動露出の適応速度の既定 [1/s]。順応の見た目で決めた経験値で較正元は無い (時定数 0.67 秒)。 @internal */
export const AE_SPEED_DEFAULT = 1.5;

/** 自動露出の 1 フレームの dt 上限 [s]。タブ復帰などの長い間隔で適応が一気に飛ぶのを防ぐ。 @internal */
export const AE_DT_CAP_S = 0.5;

/** 自動露出の測光から除外する輝度の上限 [シーン輝度 × 露出]。宇宙の黒・恒星以下を除外し、薄暮の地表 (~0.01 以上) は残す。 @internal */
export const AE_LUM_THRESHOLD = 0.005;

/** 自動露出の中立事前分布の重み [測光面積の割合]。有効測光面積が画面の ~2% を下回ると中立露出が支配し始める。 @internal */
export const AE_PRIOR_WEIGHT = 0.02;

/** 自動露出のハイライト保護で「明るい画素」とみなす輝度の下限 [シーン輝度 × 露出]。ガンマの後の表示値は ACES で 0.80、PBR Neutral で 0.89 になり、これより上は白へ寄り始める。ハイライトの平均をこの値へ合わせる目標も兼ねる。 @internal */
export const AE_HIGHLIGHT_LEVEL = 1.0;

/** 自動露出のハイライト保護が全量で効く明るい画素の面積 [画面の割合]。これ未満は面積に比例して弱める (太陽の円盤や鏡面反射の点 ~0.01% には実質効かない)。 @internal */
export const AE_HIGHLIGHT_FULL_COVERAGE = 0.005;

/** 自動露出のハイライト保護が平均測光の露出から絞る量の上限 [EV]。近くの強い光源で街全体が真っ黒になるのを防ぐ (実機で 8m のスポットライトを見て決めた経験値)。 @internal */
export const AE_HIGHLIGHT_MAX_PULL_EV = 1.0;

/** Khronos PBR Neutral を ACES と並べたときの露出補正 [倍]。シーン値 0.18 の灰色が ACES と同じ表示輝度になる値で、数値で解いた。 @internal */
export const PBR_NEUTRAL_EXPOSURE_MATCH = 0.8088;


// ---- トーンマップの曲線 (tonemap_curve.glsl) --------------------------------------

/** 1-exp トーンマップの白色点 [RGB]。Hillaire の参照実装から採った値。 @internal */
export const TONEMAP_WHITE_POINT: readonly [number, number, number] = [ 1.08241, 0.96756, 0.95003 ];

/** ACES filmic fit の入力行列 (sRGB → RRT 入力、GLSL の列優先)。Stephen Hill の近似 (BakingLab、MIT License)。標準値。 @internal */
export const ACES_INPUT_MAT: Mat3 = [
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777,
];

/** ACES filmic fit の出力行列 (ODT 出力 → sRGB、GLSL の列優先)。標準値。 @internal */
export const ACES_OUTPUT_MAT: Mat3 = [
     1.60475, -0.10208, -0.00327,
    -0.53108,  1.10813, -0.07276,
    -0.07367, -0.00605,  1.07602,
];

/** ACES_INPUT_MAT の逆行列 (逆トーンマップ用)。 @internal */
export const ACES_INPUT_MAT_INV: Mat3 = invertMat3( ACES_INPUT_MAT );

/** ACES_OUTPUT_MAT の逆行列 (逆トーンマップ用)。 @internal */
export const ACES_OUTPUT_MAT_INV: Mat3 = invertMat3( ACES_OUTPUT_MAT );

/** ACES fit の有理式 y = (v(v+a) − b) / (v(cv+d) + e) の a。標準値。 @internal */
export const ACES_FIT_A = 0.0245786;

/** ACES fit の有理式の b。標準値。 @internal */
export const ACES_FIT_B = 0.000090537;

/** ACES fit の有理式の c。標準値。 @internal */
export const ACES_FIT_C = 0.983729;

/** ACES fit の有理式の d。標準値。 @internal */
export const ACES_FIT_D = 0.4329510;

/** ACES fit の有理式の e。標準値。 @internal */
export const ACES_FIT_E = 0.238081;

/** Khronos PBR Neutral の暗部オフセット [表示値 0〜1]。仕様の値。 @internal */
export const PBR_NEUTRAL_OFFSET = 0.04;

/** PBR Neutral の暗部の 2 次曲線に切り替わる境目 = 2 × オフセット (境目で x − c·x² が OFFSET に一致する)。 @internal */
export const PBR_NEUTRAL_TOE = 2.0 * PBR_NEUTRAL_OFFSET;

/** PBR Neutral の暗部の 2 次曲線の係数 c = 1 / (4 × オフセット)。 @internal */
export const PBR_NEUTRAL_TOE_CURVE = 1.0 / ( 4.0 * PBR_NEUTRAL_OFFSET );

/** PBR Neutral のハイライト圧縮の開始 = 0.8 − オフセット。仕様の値。 @internal */
export const PBR_NEUTRAL_START = 0.8 - PBR_NEUTRAL_OFFSET;

/** PBR Neutral の白への彩度寄せの強さ [無次元]。仕様の値。 @internal */
export const PBR_NEUTRAL_DESAT = 0.15;


// ---- 月光と暗順応 -----------------------------------------------------------

/** 昼の順応レベル [cd/m²]。晴天の屋外の典型値。 @internal */
export const DAY_ADAPTATION_LUMINANCE_CD = 1e4;

/** 暗順応の利得が頭打ちになる空の輝度 [cd/m²]。これ以下では利得を増やしても fp16 の下限で救えない。 @internal */
export const NIGHT_SKY_LUMINANCE_AT_FULL_GAIN_CD = 0.5;

/** 月光に掛ける夜の暗順応の利得 [倍] = 昼の順応レベル / 頭打ちの空の輝度。HDR フレームに夜の事前露出が無く、物理値では月夜の地表が fp16 下限 (6e-5) を割って黒になるため。 @internal */
export const MOON_NIGHT_ADAPTATION_GAIN = DAY_ADAPTATION_LUMINANCE_CD / NIGHT_SKY_LUMINANCE_AT_FULL_GAIN_CD;

/** 暗順応の利得が MOON_NIGHT_ADAPTATION_GAIN に達する太陽仰角 [deg]。晴天の空が NIGHT_SKY_LUMINANCE_AT_FULL_GAIN_CD を下回る −9° 付近 (Moon.ts の JSDoc に導出)。 @internal */
export const MOON_NIGHT_SUN_ELEVATION_DEGREE = -9.0;

/** 暗順応が無くなる太陽仰角 [deg]。日の出で目は太陽に順応している。 @internal */
export const MOON_DAY_SUN_ELEVATION_DEGREE = 0.0;

/** 昼夜境界の sigmoid の傾き [無次元]。太陽方向との内積に掛け、雲・月面の満ち欠け・地表の夜景画像の切り替えをなだらかにする。見た目で決めた値。 @internal */
export const TERMINATOR_SIGMOID_GAIN = 5.0;

/** 多重散乱 LUT の地面反射率 [無次元]。固定値で地表の色は見ない。 @internal */
export const GROUND_ALBEDO = 0.3;

/** 月光の色 [RGB 倍率]。暗順応視覚 (Purkinje 効果) で月光が青白く見えることを模す。知覚を模した経験値で出典なし。 @internal */
export const MOONLIGHT_TINT: readonly [number, number, number] = [ 0.66, 0.78, 1.0 ];

/** m → km (大気の LUT は km で引く)。 @internal */
export const METERS_TO_KILOMETERS = 0.001;

/** 太陽・月が地平線を跨ぐときの寄与の切り替え幅 [cos(天頂角) の片側幅]。smoothstep( −幅, +幅, cos ) で使う。見た目で決めた値。 @internal */
export const HORIZON_FADE_COS = 0.05;

/** 昼夜境界で空気遠近 LUT をフェードさせる中心 [cos(太陽天頂角)]。ブロックノイズを隠す。見た目で決めた値。 @internal */
export const TERMINATOR_FADE_CENTER_COS = 0.025;

/** 昼夜境界のフェードの片側幅 [cos(太陽天頂角)]。見た目で決めた値。 @internal */
export const TERMINATOR_FADE_HALF_WIDTH_COS = 0.075;

/** 昼夜境界のフェード開始 [cos(太陽天頂角)] = 中心 − 片側幅。 @internal */
export const TERMINATOR_FADE_BEGIN_COS = TERMINATOR_FADE_CENTER_COS - TERMINATOR_FADE_HALF_WIDTH_COS;

/** 昼夜境界のフェード終了 [cos(太陽天頂角)] = 中心 + 片側幅。 @internal */
export const TERMINATOR_FADE_END_COS = TERMINATOR_FADE_CENTER_COS + TERMINATOR_FADE_HALF_WIDTH_COS;


// ---- 大気なしの固定陰影 (地表・B3D・3D Tiles・モデル共通) -----------------------------
//
// 表示モードの配分であって物理の主張ではない。CSM の影は固定光の項にだけ掛かるので、影の底は
// OFF_AMBIENT_SHARE (正対面で 0.5) になる。大気ありの影の濃さは空の光と直射の比で決まり、定数を持たない。

/** 大気なしの固定陰影の直接光の配分 [無次元]。視点座標系 +Z の光で、カメラ正対の面がこの分だけ明るい。見た目で決めた値。 @internal */
export const OFF_LIGHT_SHARE = 0.5;

/** 大気なしの固定陰影の環境光の配分 [無次元] = 1 − 直接光の配分。正対面でテクスチャ色がそのまま出る。 @internal */
export const OFF_AMBIENT_SHARE = 1.0 - OFF_LIGHT_SHARE;


// ---- 局所光源 ---------------------------------------------------------------

/** point/spot の距離フェード開始距離の影響距離に対する比 [無次元]。影響距離の端でライトが突然消えて見えないよう、手前から落とす。 @internal */
export const PUNCTUAL_FADE_START_RATIO = 0.85;


// ---- glTF モデルの BRDF -----------------------------------------------------



/** 薄膜干渉で IOR を外側の値から薄膜の値へ補間し終える薄膜厚 [nm]。厚さ 0 で不連続にしないための Khronos iridescence.glsl と同じ値。 @internal */
export const IRIDESCENCE_THICKNESS_RAMP = 0.03;

/** sheen アルベドの解析近似の指数 (roughness 0 の端) [無次元]。Filament/three.js の近似に倣った。 @internal */
export const SHEEN_ALBEDO_EXPONENT_SMOOTH = 4.0;

/** sheen アルベドの解析近似の指数 (roughness 1 の端) [無次元]。Filament/three.js の近似に倣った。 @internal */
export const SHEEN_ALBEDO_EXPONENT_ROUGH = 0.5;

/** 環境 BRDF の解析近似の係数 c0 (Karis "Physically Based Shading on Mobile")。モデルと 3D Tiles が共有する。標準値。 @internal */
export const ENV_BRDF_APPROX_C0: readonly [number, number, number, number] = [ -1.0, -0.0275, -0.572, 0.022 ];

/** 環境 BRDF の解析近似の係数 c1。標準値。 @internal */
export const ENV_BRDF_APPROX_C1: readonly [number, number, number, number] = [ 1.0, 0.0425, 1.04, -0.04 ];

/** Karis 2014 の近似の NdotV の指数係数と、(A, B) へ写す係数。C0 / C1 と同じ出典。 @internal */
export const ENV_BRDF_APPROX_NDOTV_EXP = -9.28;
/** @internal */
export const ENV_BRDF_APPROX_AB_SCALE: readonly [number, number] = [ -1.04, 1.04 ];

/** Schlick の Fresnel の指数 (glTF 2.0 Appendix B)。 @internal */
export const SCHLICK_EXPONENT = 5.0;

/** 誘電体の既定の屈折率 (glTF 2.0 本体と KHR_materials_ior の既定値)。 @internal */
export const DIELECTRIC_IOR = 1.5;
/** 誘電体の垂直入射反射率 F0 = ((ior−1)/(ior+1))² = 0.04。 @internal */
export const DIELECTRIC_F0 = ( ( DIELECTRIC_IOR - 1 ) / ( DIELECTRIC_IOR + 1 ) ) ** 2;

/** Schlick の Fresnel の半球平均 F0 + (F90 − F0)/21 の 1/21 (Fdez-Agüera 2019 の多重散乱補正)。 @internal */
export const FRESNEL_HEMISPHERE_AVERAGE = 1 / 21;

/** KHR_materials_dispersion: 屈折率の半幅 = (ior − 1) × dispersion / 40 (dispersion = 20 / アッベ数、F 線〜C 線の差の半分)。 @internal */
export const DISPERSION_HALF_SPREAD = 1 / 40;

/** 薄膜干渉の XYZ 感度の振幅 (Belcour & Barla 2017、Khronos iridescence.glsl と同じ値)。位相は nm → m に直した後。 @internal */
export const IRIDESCENCE_SENSITIVITY_VAL: readonly [number, number, number] = [ 5.4856e-13, 4.4201e-13, 5.2481e-13 ];
/** 薄膜干渉の XYZ 感度の中心周波数。 @internal */
export const IRIDESCENCE_SENSITIVITY_POS: readonly [number, number, number] = [ 1.6810e+06, 1.7953e+06, 2.2084e+06 ];
/** 薄膜干渉の XYZ 感度の分散。 @internal */
export const IRIDESCENCE_SENSITIVITY_VAR: readonly [number, number, number] = [ 4.3278e+09, 9.3046e+09, 6.6121e+09 ];
/** X 感度の第 2 ローブ (振幅, 分散, 中心周波数)。 @internal */
export const IRIDESCENCE_SENSITIVITY_X2: readonly [number, number, number] = [ 9.7470e-14, 4.5282e+09, 2.2399e+06 ];
/** XYZ 感度の正規化 (積分値)。 @internal */
export const IRIDESCENCE_XYZ_NORM = 1.0685e-7;

/** XYZ (D65) → 線形 Rec.709 の行列 (列優先)。 @internal */
export const XYZ_TO_REC709: Mat3 = [
     3.2404542, -0.9692660,  0.0556434,
    -1.5371385,  1.8760108, -0.2040259,
    -0.4985314,  0.0415560,  1.0572252,
];

/** 円盤の光源で GGX の α を広げる量 α' = α + sin(視半径)/3 の 3 (Karis 2013 "Real Shading in UE4" 式 10)。 @internal */
export const SPHERE_LIGHT_ALPHA_DIVISOR = 3.0;

/** 異方性 GGX の α と NdotH の下限 (KHR_materials_anisotropy、Khronos brdf.glsl と同じ)。 @internal */
export const ANISOTROPY_ALPHA_MIN = 0.001;

/**
 * 粗さ → PMREM の段番号の区分線形写像の折れ点 (粗さ, 段番号)。three.js の CubeUV のシェーダ (roughnessToMip) の表。
 * 段番号 −2 が最も粗いぼかし段 (PMREM_EXTRA_LOD_SIGMA の末尾)、4 が 16 px の段 (PMREM_LOD_MIN)。
 * 0.4 / 0.305 / 0.21 は σ = 2^−段 の段に対する √σ / PMREM_MIP_LOG_SCALE に近い値、1.0 / 0.8 は手で決めた端点。
 * @internal
 */
export const PMREM_ROUGHNESS_MIP_KNOTS: readonly ( readonly [number, number] )[] = [ [ 1.0, -2 ], [ 0.8, -1 ], [ 0.4, 2 ], [ 0.305, 3 ], [ 0.21, 4 ] ];
/** 折れ点より滑らかな側の段番号 −2·log2( scale·r ) の scale (three.js の roughnessToMip の値)。 @internal */
export const PMREM_MIP_LOG_SCALE = 1.16;

/** PMREM の入力 (緯度経度の HDR 画像) の幅 [px]。立方体の一辺はその 1/4、最も細かい段の番号は log2 (一辺)。 @internal */
export const PMREM_IMAGE_WIDTH = 1024;

/**
 * perceptual roughness の下限 [無次元]。環境マップの最も細かい段 (段番号 log2(一辺)) が表す粗さで、
 * 段番号 −2·log2( PMREM_MIP_LOG_SCALE·r ) の逆 (≈ 0.0539)。これより滑らかな面は環境マップで表せない。 @internal
 */
export const ROUGHNESS_FLOOR = Math.pow( 2, -Math.log2( PMREM_IMAGE_WIDTH / 4 ) / 2 ) / PMREM_MIP_LOG_SCALE;

/** SkyView LUT を画素の footprint で平均するときのテクセル数の上限。 @internal */
export const SKYVIEW_FOOTPRINT_TEXEL_LIMIT = 8.0;
/** 同じ平均の 4 点のタップ位置 (footprint の 1/8 と 3/8)。 @internal */
export const SKYVIEW_FOOTPRINT_TAPS: readonly [number, number] = [ 0.125, 0.375 ];

/** 地平線を跨ぐ反射方向のフェード幅の下限 (cos)。 @internal */
export const HORIZON_REFLECTION_FADE_MIN = 0.10;
/** 同じフェード幅の、画面空間の勾配に掛ける倍率。 @internal */
export const HORIZON_REFLECTION_FADE_GRADIENT_SCALE = 2.0;

/** 水平の基準軸を切り替える天頂との |cos| の閾値 (極の近く)。 @internal */
export const POLE_REFERENCE_SWITCH_COS = 0.999;

/** Interleaved Gradient Noise (Jimenez 2014) の係数 (a, b, c): fract( c · fract( a·x + b·y ) )。 @internal */
export const IGN_COEFFS: readonly [number, number, number] = [ 0.06711056, 0.00583715, 52.9829189 ];

/** Radiance RGBE の指数のバイアス。 @internal */
export const RGBE_EXPONENT_BIAS = 128.0;

/** 空気遠近の深度レイヤ数: 地上プロファイル。 @internal */
export const AERIAL_PERSPECTIVE_LAYERS = 32;
/** 空気遠近の深度レイヤ数: 宇宙プロファイル (64 では区分線形の折れ目が同心縞に見えるので 96)。 @internal */
export const AERIAL_PERSPECTIVE_LAYERS_SPACE = 96;
/** 宇宙プロファイルで深度スライスを揺らす三角ディザの振れ幅 [レイヤ]。折れ目の縞を雑音に散らす量で、見た目で決めた値。 @internal */
export const AERIAL_PERSPECTIVE_SLICE_DITHER = 0.35;


// ---- 空: 円光と星のマスク ------------------------------------------------------

/** 円光を計算する光源からの角距離の上限 [cos]。cos 25° を丸めた値で、これ以遠は SkyView LUT の Mie ローブが担う。 @internal */
export const AUREOLE_COS_CUT = 0.906;

/** 円光の Mie 単一散乱アルベド [無次元]。Bruneton の値。 @internal */
export const AUREOLE_MIE_ALBEDO = 0.9;

/** 円光の演出ゲイン [km 相当]。実光路長ではなく、UE 準拠の控えめな円光に較正した値。aureole_intensity と同じ自由度。 @internal */
export const AUREOLE_PATH_KM = 35.0;

/** 円光の倍率の上限 [倍]。washout 防止ではなく、過大な intensity 指定に対する上限。既定の強さでは中心でも 1 割強しか削らない。 @internal */
export const AUREOLE_MAX_MULT = 3.0;

/** 大気上端の手前で円光を消すフェード幅 [km]。殻を跨いだ瞬間に円光が消えないようにする。見た目で決めた値。 @internal */
export const AUREOLE_TOP_FADE_KM = 3.0;

/** 星を空の明るさで隠すマスクの係数 [1/(露出後の輝度)]。薄明で星を残しつつ昼に確実に消す値。見た目で決めた値。 @internal */
export const STAR_MASK_GAIN = 4.0;

/** 輝度の RGB 重み (Rec. 709)。標準値で経験値ではない。 @internal */
export const LUMA_WEIGHTS: readonly [number, number, number] = [ 0.2126, 0.7152, 0.0722 ];


// ---- 雲・水 -----------------------------------------------------------------

/** SkyView LUT が無いときの水平線方向の空 [表示輝度 0〜1]。無いと遠い水面が白飽和する。debug-viewer の東京湾の汀線で水面の平均輝度を LUT あり (101.3) に近づけた。 @internal */
export const WATER_SKY_FALLBACK_LEVEL = 0.3;

/** 水面反射を画面の縁で消す幅 [uv]。画面枠の映り込みを避ける。見た目で決めた値。 @internal */
export const WATER_SSR_EDGE_FADE = 0.12;

/** 画素が覆う長さと半波長の比で波を消し始める点 [無次元]。解像できない波を急に消すと「ぱっと消える」ので手前から落とす。見た目で決めた値。 @internal */
export const WATER_WAVE_RESOLVE_FADE_BEGIN = 0.35;

/** 同じく波を消し切る点 [無次元]。 @internal */
export const WATER_WAVE_RESOLVE_FADE_END = 1.15;


// ---- アンチエイリアス (FXAA) ----------------------------------------------------

/** FXAA のエッジ判定の相対しきい値 [最大輝度に対する比]。FXAA 3.11 の品質プリセットの値。標準値。 @internal */
export const FXAA_EDGE_THRESHOLD = 0.166;

/** FXAA のエッジ判定の絶対しきい値 [輝度]。暗部で過剰に反応しない下限。FXAA 3.11 の値。標準値。 @internal */
export const FXAA_EDGE_THRESHOLD_MIN = 0.0833;

/** FXAA の subpixel 成分の効き [0〜1]。大きいほど 1 画素幅の輝点や細線がなめらかになる代わりに全体が甘くなる。FXAA 3.11 の既定。標準値。 @internal */
export const FXAA_SUBPIX = 0.75;


// ---- 影 (CSM) ・光芒・トーンマップの番号 ---------------------------------------------

/** CSM のカスケード数 [段]。LightShadow の配列とシェーダの uniform 配列の長さ。 @internal */
export const CSM_CASCADE_COUNT = 4;

/** 光芒の放射ブラーのサンプル数 [個]。画質とコストのトレードオフで選んだ値で、増幅率の算出にも使う。 @internal */
export const SUN_SHAFTS_SAMPLES = 32;

/** u_tonemap_mode の番号: 1-exp。シェーダでは ACES / PBR Neutral 以外の既定の分岐。 @internal */
export const TONEMAP_MODE_EXPONENTIAL = 0;

/** u_tonemap_mode の番号: ACES (既定)。 @internal */
export const TONEMAP_MODE_ACES = 1;

/** u_tonemap_mode の番号: Khronos PBR Neutral。 @internal */
export const TONEMAP_MODE_PBR_NEUTRAL = 2;


// ---- 環境マップ (PMREM) のアトラス配置 ------------------------------------------------

/** PMREM の最も粗い mip の段 [log2 texel]。これより粗い分は同じ解像度のぼかし段になる。three.js PMREMGenerator の値。 @internal */
export const PMREM_LOD_MIN = 4;

/** PMREM の最小タイルの辺 [texel] = 2^PMREM_LOD_MIN。 @internal */
export const PMREM_MIN_TILE_SIZE = 2 ** PMREM_LOD_MIN;

/** PMREM の最小解像度に足すぼかし段の標準偏差 [rad]。Trowbridge-Reitz 分布 × 幾何減衰に近づけた three.js の値。 @internal */
export const PMREM_EXTRA_LOD_SIGMA: readonly number[] = [ 0.125, 0.215, 0.35, 0.446, 0.526, 0.582 ];

/** PMREM アトラスの幅の下限 [texel] = 3 × 最小タイル × (ぼかし段の数 + 1)。粗い段を横に並べる分。 @internal */
export const PMREM_MIN_ATLAS_WIDTH = 3 * PMREM_MIN_TILE_SIZE * ( PMREM_EXTRA_LOD_SIGMA.length + 1 );


// ---- 数学・天文の定数 (経験値ではない) ---------------------------------------------

/** 地球の赤道半径 [m] (WGS84)。GeoMath.EARTH_RADIUS の実体。 @internal */
export const EARTH_RADIUS_M = 6378137;

/** WGS84 楕円体の扁平率。3D Tiles の地心座標 (ITRF) の変換が使う。 @internal */
export const EARTH_FLATTENING = 1 / 298.257223563;

/** WGS84 楕円体の極半径 [m] = 赤道半径 × (1 − 扁平率)。 @internal */
export const EARTH_POLAR_RADIUS_M = EARTH_RADIUS_M * ( 1 - EARTH_FLATTENING );

/** 天文単位 [m]。太陽の描画位置の距離。 @internal */
export const ASTRONOMICAL_UNIT_M = 1.4959787e11;

/** Hillaire 大気の LUT の惑星半径 [km] = 地球半径。論文の 6360 km ではなく GeoMath と揃える。 @internal */
export const ATMOSPHERE_BOTTOM_RADIUS_KM = EARTH_RADIUS_M / 1000;

/** Hillaire 大気の LUT の大気の厚さ [km]。論文の値。 @internal */
export const ATMOSPHERE_THICKNESS_KM = 100;

/** Hillaire 大気の LUT の大気上端の半径 [km] = 惑星半径 + 厚さ。 @internal */
export const ATMOSPHERE_TOP_RADIUS_KM = ATMOSPHERE_BOTTOM_RADIUS_KM + ATMOSPHERE_THICKNESS_KM;

/** 空のシェーダの正規化座標で惑星半径を表す値 [無次元]。カメラ位置を EARTH_RADIUS_M / この値 で割って渡す (Atmosphere.ts)。 @internal */
export const SKY_PLANET_RADIUS = 10.0;

/** 大気導入前の太陽の透過率 (sun.vert の legacy_sun_transmittance) が使う長さの縮尺 [1/m]。 @internal */
export const LEGACY_SUN_LENGTH_SCALE = 1e-6;

/** 大気導入前の太陽の透過率が使う Rayleigh 係数 [無次元]。O'Neil 方式の値。 @internal */
export const LEGACY_SUN_KR = 0.0025;

/** 大気導入前の太陽の透過率が使う Mie 係数 [無次元]。O'Neil 方式の値。 @internal */
export const LEGACY_SUN_KM = 0.001;

/** 大気導入前の太陽の透過率が使うスケールハイトの大気厚に対する比 [無次元]。O'Neil 方式の値。 @internal */
export const LEGACY_SUN_SCALE_DEPTH = 0.25;

/** 空のドーム (O'Neil 由来) の大気上端の半径の惑星半径に対する比 [無次元]。空の正規化座標と大気導入前の太陽が共有する。 @internal */
export const SKY_ATMOSPHERE_RADIUS_RATIO = 1.025;

/** 空の正規化座標での大気上端の半径 = SKY_PLANET_RADIUS × 比。 @internal */
export const SKY_ATMOSPHERE_TOP_RADIUS = SKY_PLANET_RADIUS * SKY_ATMOSPHERE_RADIUS_RATIO;

/** 大気導入前の Rayleigh 散乱の代表波長 [μm] (R, G, B)。O'Neil の値。 @internal */
export const LEGACY_WAVELENGTH_UM: readonly [number, number, number] = [ 0.650, 0.570, 0.475 ];

/** 1 / 代表波長^4 (Rayleigh の波長依存)。 @internal */
export const LEGACY_INV_WAVELENGTH4: readonly [number, number, number] = [
    LEGACY_WAVELENGTH_UM[0] ** -4, LEGACY_WAVELENGTH_UM[1] ** -4, LEGACY_WAVELENGTH_UM[2] ** -4,
];

/** 縮尺した太陽までの距離 = 天文単位 × 縮尺。 @internal */
export const LEGACY_SUN_DISTANCE = ASTRONOMICAL_UNIT_M * LEGACY_SUN_LENGTH_SCALE;

/** 縮尺した惑星半径 = 地球半径 × 縮尺。 @internal */
export const LEGACY_PLANET_RADIUS = EARTH_RADIUS_M * LEGACY_SUN_LENGTH_SCALE;

/** 縮尺した大気上端の半径 = 惑星半径 × 比。 @internal */
export const LEGACY_ATMOSPHERE_RADIUS = LEGACY_PLANET_RADIUS * SKY_ATMOSPHERE_RADIUS_RATIO;

/** fp16 (RGBA16F) の最大有限値。標準値 (IEEE 754 binary16)。 @internal */
export const FP16_MAX = 65504.0;

/** 太陽・月の円盤の輝度を HDR へ書くときの上限 [シーン輝度]。fp16 の最大のほぼ半分で、MSAA 解決やテクスチャ補間を fp16 のまま行う GPU の丸めで inf にならない余裕を残す。 @internal */
export const HDR_FP16_SAFE_MAX = 32768.0;

/** 円周率。 @internal */
export const PI = Math.PI;

/** 円周率の 2 倍。 @internal */
export const TWO_PI = 2.0 * Math.PI;

/** 1 パーセク [m] (IAU 2015)。星・星座線・天の川の頂点座標の単位。 @internal */
export const PARSEC_M = 3.0856775814913673e16;


// ---- 太陽・月の円光とポストプロセスの既定 --------------------------------------

/** 円光の強さの既定 [倍]。filmic-physical プリセット (既定の見た目) の値で、Sun / Moon / プリセット表が共有する。 @internal */
export const GLOW_INTENSITY_DEFAULT = 0.3;

/** bloom 閾値の既定 [シーン輝度]。基準露出で白になる輝度で、白より明るい画素だけがブルームする。 @internal */
export const BLOOM_THRESHOLD_DEFAULT = 0.1;

/** bloom 強度の既定 [無次元]。レンズが halo へ散乱させる割合 (実レンズで数 %) で、太陽ディスク (≈14706) でも画面が飽和しない上限。 @internal */
export const BLOOM_INTENSITY_DEFAULT = 0.02;

/** bloom 半径の既定 [倍]。ミップ連鎖のぼかし幅の基準で、1.0 が実装の素の幅。 @internal */
export const BLOOM_RADIUS_DEFAULT = 1.0;

/** bloom のソフトニーの既定 [0〜1]。閾値付近の立ち上がりを滑らかにする幅で、中庸の値。 @internal */
export const BLOOM_SOFT_KNEE_DEFAULT = 0.5;

/** 光芒の強度の既定 [無次元]。既定の bloom と並べて太陽周りが飽和しない見た目で決めた値。 @internal */
export const SUN_SHAFTS_INTENSITY_DEFAULT = 0.012;

/** 光芒の密度の既定 [倍]。放射ブラーの長さの基準で、1.0 が素の長さ。 @internal */
export const SUN_SHAFTS_DENSITY_DEFAULT = 1.0;

/** 光芒の減衰の既定 [0〜1]。既定の強度・減衰と組み合わせた見た目で決めた値で、sun_shafts.frag の典型 0.92〜0.99 より短く切る。 @internal */
export const SUN_SHAFTS_DECAY_DEFAULT = 0.71;

/** 光芒の重みの既定 [無次元]。既定の強度・減衰と組み合わせた見た目で決めた値。 @internal */
export const SUN_SHAFTS_WEIGHT_DEFAULT = 0.78;


// ---- LUT の寸法と積分の段数 ------------------------------------------------------

/** SkyView / 空気遠近 LUT の積分の段数の上限 [段]。シェーダのループ上限で、品質プリセット high の段数 (AtmosphereQuality) もこれを使う。 @internal */
export const LUT_MAX_STEP_COUNT = 32;

/** Transmittance LUT の寸法 [texel] (幅 = cos 天頂角、高さ = 高度)。Bruneton 2017 と同じ 256×64。 @internal */
export const TRANSMITTANCE_LUT_SIZE: readonly [number, number] = [ 256, 64 ];


// ---- シェーダへ渡す定数 -----------------------------------------------------

/**
 * シェーダが参照する定数。キーがそのまま `MAPRAY_<キー>` マクロになる。
 * 9 要素の配列は `mat3`、2〜4 要素の配列は `vec2`〜`vec4`、数値は `float` としてシェーダのプリアンブルに展開される。
 *
 * @internal
 */
export const SHADER_CONSTANTS = {
    METERS_TO_KILOMETERS,
    OFF_LIGHT_SHARE,
    OFF_AMBIENT_SHARE,
    HORIZON_FADE_COS,
    TERMINATOR_FADE_BEGIN_COS,
    TERMINATOR_FADE_END_COS,
    MOONLIGHT_TINT,
    ROUGHNESS_FLOOR,
    IRIDESCENCE_THICKNESS_RAMP,
    SHEEN_ALBEDO_EXPONENT_SMOOTH,
    SHEEN_ALBEDO_EXPONENT_ROUGH,
    WATER_SKY_FALLBACK_LEVEL,
    WATER_SSR_EDGE_FADE,
    AE_LUM_THRESHOLD,
    AE_PRIOR_WEIGHT,
    AE_HIGHLIGHT_LEVEL,
    AE_HIGHLIGHT_FULL_COVERAGE,
    AE_HIGHLIGHT_MAX_PULL_EV,
    PBR_NEUTRAL_EXPOSURE_MATCH,
    TRANSMITTANCE_LUT_SIZE,
    AUREOLE_COS_CUT,
    AUREOLE_MIE_ALBEDO,
    AUREOLE_PATH_KM,
    AUREOLE_MAX_MULT,
    AUREOLE_TOP_FADE_KM,
    STAR_MASK_GAIN,
    LUMA_WEIGHTS,
    TONEMAP_WHITE_POINT,
    ACES_INPUT_MAT,
    ACES_OUTPUT_MAT,
    ACES_INPUT_MAT_INV,
    ACES_OUTPUT_MAT_INV,
    ACES_FIT_A,
    ACES_FIT_B,
    ACES_FIT_C,
    ACES_FIT_D,
    ACES_FIT_E,
    PBR_NEUTRAL_OFFSET,
    PBR_NEUTRAL_TOE,
    PBR_NEUTRAL_TOE_CURVE,
    PBR_NEUTRAL_START,
    PBR_NEUTRAL_DESAT,
    TERMINATOR_SIGMOID_GAIN,
    GROUND_ALBEDO,
    ENV_BRDF_APPROX_C0,
    ENV_BRDF_APPROX_C1,
    ENV_BRDF_APPROX_NDOTV_EXP,
    ENV_BRDF_APPROX_AB_SCALE,
    SCHLICK_EXPONENT,
    DIELECTRIC_F0,
    FRESNEL_HEMISPHERE_AVERAGE,
    DISPERSION_HALF_SPREAD,
    IRIDESCENCE_SENSITIVITY_VAL,
    IRIDESCENCE_SENSITIVITY_POS,
    IRIDESCENCE_SENSITIVITY_VAR,
    IRIDESCENCE_SENSITIVITY_X2,
    IRIDESCENCE_XYZ_NORM,
    XYZ_TO_REC709,
    ANISOTROPY_ALPHA_MIN,
    SPHERE_LIGHT_ALPHA_DIVISOR,
    PMREM_MIP_LOG_SCALE,
    SKYVIEW_FOOTPRINT_TEXEL_LIMIT,
    SKYVIEW_FOOTPRINT_TAPS,
    HORIZON_REFLECTION_FADE_MIN,
    HORIZON_REFLECTION_FADE_GRADIENT_SCALE,
    POLE_REFERENCE_SWITCH_COS,
    IGN_COEFFS,
    RGBE_EXPONENT_BIAS,
    AERIAL_PERSPECTIVE_SLICE_DITHER,
    WATER_WAVE_RESOLVE_FADE_BEGIN,
    WATER_WAVE_RESOLVE_FADE_END,
    FXAA_EDGE_THRESHOLD,
    FXAA_EDGE_THRESHOLD_MIN,
    FXAA_SUBPIX,
    PI,
    TWO_PI,
    PARSEC_M,
    PMREM_LOD_MIN,
    PMREM_MIN_TILE_SIZE,
    SKY_PLANET_RADIUS,
    FP16_MAX,
    HDR_FP16_SAFE_MAX,
    LEGACY_SUN_DISTANCE,
    LEGACY_PLANET_RADIUS,
    LEGACY_ATMOSPHERE_RADIUS,
    LEGACY_INV_WAVELENGTH4,
} as const;

/**
 * シェーダが整数として参照する定数 (ループ上限など)。`#define MAPRAY_<キー> <整数>`。
 *
 * @internal
 */
export const SHADER_INT_CONSTANTS = {
    AERIAL_PERSPECTIVE_LAYERS,
    LUT_MAX_STEP_COUNT,
    CSM_CASCADE_COUNT,
    SUN_SHAFTS_SAMPLES,
    TONEMAP_MODE_ACES,
    TONEMAP_MODE_PBR_NEUTRAL,
} as const;



// GLSL の float リテラルには小数点が必要 (20000 → 20000.0)。式から算出した値の浮動小数点丸め誤差 (0.025 − 0.075 =
// −0.049999…) は有効数字 12 桁で丸めて出力する。
const glslFloat = ( v: number ): string => {
    const s = String( Number( v.toPrecision( 12 ) ) );
    return /[.eE]/.test( s ) ? s : `${s}.0`;
};

const glslLiteral = ( v: number | readonly number[] ): string => {
    if ( typeof v === "number" ) return glslFloat( v );
    const type = v.length === 9 ? "mat3" : `vec${v.length}`;
    return `${type}( ${v.map( glslFloat ).join( ", " )} )`;
};

let preamble_cache: string | undefined;

/**
 * 全シェーダの `#version` 直後に注入する `#define MAPRAY_<NAME> <値>` の列。
 *
 * @internal
 */
export function shaderConstantsPreamble(): string
{
    if ( preamble_cache === undefined ) {
        preamble_cache = [
            ...Object.entries( SHADER_CONSTANTS ).map( ( [ name, value ] ) => `#define MAPRAY_${name} ${glslLiteral( value )}` ),
            ...Object.entries( SHADER_INT_CONSTANTS ).map( ( [ name, value ] ) => `#define MAPRAY_${name} ${Math.trunc( value )}` ),
        ].join( "\n" ) + "\n";
    }
    return preamble_cache;
}

const wgslLiteral = ( v: number | readonly number[] ): string => {
    if ( typeof v === "number" ) return glslFloat( v );
    const type = v.length === 9 ? "mat3x3<f32>" : `vec${v.length}<f32>`;
    return `${type}( ${v.map( glslFloat ).join( ", " )} )`;
};

let wgsl_constants_cache: string | undefined;

/**
 * WGSL モジュールに追加する `MAPRAY_<NAME>` の定数宣言を生成する。
 *
 * 元のソースの行番号を保つため、宣言はモジュールの末尾に追加する。
 * 浮動小数点値の精度は {@link shaderConstantsPreamble} と揃える。整数は i32 と u32 のどちらとも
 * 比較できるように、型を明示せず抽象整数として宣言する。
 *
 * @internal
 */
export function wgslShaderConstants(): string
{
    if ( wgsl_constants_cache === undefined ) {
        wgsl_constants_cache = [
            ...Object.entries( SHADER_CONSTANTS ).map( ( [ name, value ] ) =>
                typeof value === "number" ? `const MAPRAY_${name} : f32 = ${wgslLiteral( value )};`
                                          : `const MAPRAY_${name} = ${wgslLiteral( value )};` ),
            ...Object.entries( SHADER_INT_CONSTANTS ).map( ( [ name, value ] ) => `const MAPRAY_${name} = ${Math.trunc( value )};` ),
        ].join( "\n" ) + "\n";
    }
    return "\n" + wgsl_constants_cache;
}

/**
 * シェーダのソースに shaderConstantsPreamble() の前文を差し込む。
 *
 * `#version` の行があればその直後へ、無ければ先頭へ入れる。`#version` の前の空白とコメント、`#` と `version` の間と
 * `#version` の行のコメント (次の行へ続くものを含む)、`\` による行の継続は読み飛ばす。改行は LF・CRLF・単独の CR のどれでもよい。
 * 前文の後ろに `#line` を置き、コンパイルエラーの行番号を元のソースと同じにする。
 *
 * @internal
 */
export function insertShaderConstantsPreamble( original: string ): string
{
    const end = glslHeaderEnd( original );
    if ( end === undefined ) return shaderConstantsPreamble() + "#line 1\n" + original;

    return original.slice( 0, end.offset ) + "\n"
         + shaderConstantsPreamble() + `#line ${end.line + 1}\n`
         + original.slice( end.offset + 1 );
}


/**
 * `#version` または先頭の `#extension` 群の末尾にある改行の位置を返す。
 * `branch_bodies` を渡すと、ヘッダーの条件分岐内で最初に現れた GLSL 文の位置も集める。
 *
 * @internal
 */
export function glslHeaderEnd( original: string, extensions = false,
                               branch_bodies?: number[] ): { offset: number; line: number } | undefined
{
    // GLSL ES は単独の CR も改行とする。1 文字を 1 文字に置き換えるので、位置は original と同じ
    const source = original.replace( /\r(?!\n)/g, "\n" );
    let pos  = 0;
    let line = 1;

    // in_directive のときは改行で止まる。コメントの中の改行と、行の継続の改行は読み飛ばす
    const skip = ( in_directive: boolean ): void => {
        while ( pos < source.length ) {
            const c = source[pos];
            if ( c === "\n" ) {
                if ( in_directive ) return;
                ++line;
                ++pos;
            }
            else if ( c === " " || c === "\t" || c === "\r" || c === "\v" || c === "\f" ) {
                ++pos;
            }
            else if ( in_directive && /^\\\r?\n/.test( source.slice( pos, pos + 3 ) ) ) {
                pos = source.indexOf( "\n", pos ) + 1;
                ++line;
            }
            else if ( source.startsWith( "//", pos ) ) {
                const end = source.indexOf( "\n", pos );
                pos = end < 0 ? source.length : end;
            }
            else if ( source.startsWith( "/*", pos ) ) {
                const end  = source.indexOf( "*/", pos + 2 );
                const stop = end < 0 ? source.length : end + 2;
                for ( let i = pos; i < stop; ++i ) {
                    if ( source[i] === "\n" ) ++line;
                }
                pos = stop;
            }
            else {
                return;
            }
        }
    };

    const directives = extensions
        ? /^(version|extension|define|undef|line|pragma|error|ifdef|ifndef|if|elif|else|endif)\b/
        : /^(version)\b/;
    let end: { offset: number; line: number } | undefined;
    let conditional_depth = 0;
    let has_conditional_extension = false;
    const branch_has_body: boolean[] | undefined = branch_bodies !== undefined ? [] : undefined;
    for (;;) {
        skip( false );
        if ( source[pos] !== "#" ) {
            if ( pos === source.length || conditional_depth === 0 || branch_bodies === undefined ) return end;
            const branch = conditional_depth - 1;
            if ( !branch_has_body![branch] ) {
                branch_bodies.push( pos );
                branch_has_body![branch] = true;
            }
            while ( pos < source.length && source[pos] !== "\n" ) {
                ++pos;
                skip( true );
            }
            continue;
        }
        ++pos;
        skip( true );
        const directive = directives.exec( source.slice( pos, pos + 10 ) )?.[1];
        if ( directive === undefined ) return end;

        while ( pos < source.length && source[pos] !== "\n" ) {
            ++pos;
            skip( true );
        }
        if ( directive === "if" || directive === "ifdef" || directive === "ifndef" ) {
            ++conditional_depth;
            if ( branch_has_body !== undefined ) branch_has_body[conditional_depth - 1] = false;
        }
        else if ( ( directive === "elif" || directive === "else" ) && conditional_depth > 0 ) {
            if ( branch_has_body !== undefined ) branch_has_body[conditional_depth - 1] = false;
        }
        else if ( directive === "endif" && conditional_depth > 0 ) {
            // 分岐内に本文があれば、本文を通らなかった経路にも `#endif` のあとで挿入する。
            if ( --conditional_depth === 0 && ( has_conditional_extension || ( branch_bodies?.length ?? 0 ) > 0 ) ) {
                end = { offset: pos, line };
                has_conditional_extension = false;
            }
        }
        else if ( directive === "version" || directive === "extension" ) {
            if ( conditional_depth === 0 ) end = { offset: pos, line };
            else has_conditional_extension = true;
        }
        if ( !extensions ) return end;
    }
}
