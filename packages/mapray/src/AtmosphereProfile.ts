import type Atmosphere from "./Atmosphere";
import { TonemapMode } from "./TonemapMode";
import { GLOW_INTENSITY_DEFAULT } from "./ShaderConstants";


// 見た目プリセット ({@link Atmosphere.Preset}) ごとの適用値。
//
// キーは Atmosphere.Preset の値 (文字列) をそのまま書く。Atmosphere を値として
// import すると Atmosphere.ts ↔ 本モジュールが実行時に循環するため、型のみを取り込む。
// Record の網羅性は型検査で保証される。
//
// 各エントリのフィールド名は Atmosphere.PresetValues のもの (setter/property と同じ語彙。
// Atmosphere.Parameters の内部名 g_kr/g_km/g_exposure ではない)。
// 描画品質 (quality) は見た目とは別の軸なのでプリセットには含めない。
//
// multi_scattering / exposure_scale / ambient / ground_lighting_exposure は、
// Ψ_ms に等方位相 1/(4π) を掛けた物理の上で決めた値。
// プリセットの性格で導出方法が異なる:
//   - 美観プリセット (clear-blue-sky / vivid-deep-blue / cityscape-bright / hazy /
//     oneil-classic): 見た目そのものが仕様。browser-test の atmosphere 系 visual
//     fixture と同じ条件で合わせた。
//   - 物理プリセット (physical-reference / filmic-physical):
//     ambient と multi_scattering は物理中立の 1.0。露出は filmic-physical のコメント参照。
// 物理量 (散乱係数・分布高度・大気厚) にはどちらも触れていない。
/** @internal */
const PRESET_TABLE: Record<Atmosphere.Preset, Atmosphere.PresetValues> = {
    "clear-blue-sky": {
        ground_rayleigh: 0.0025,
        ground_mie: 0.0003,
        ground_exposure: -2.0,
        multi_scattering: 1.0,
        exposure_scale: 1.26,
        mie_g: 0.70,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 60000.0,
        ambient: 0.60,
        aerial_perspective_blend: 0.35,
        aerial_perspective_distance: 150000.0,
        ground_lighting_exposure: 0.50,
        aureole_intensity: 2.5,
        moon_illuminance: 0.05,
        tonemap_mode: TonemapMode.ACES,
    },
    "vivid-deep-blue": {
        ground_rayleigh: 0.0045,
        ground_mie: 0.0002,
        ground_exposure: -2.0,
        multi_scattering: 1.0,
        exposure_scale: 0.59,
        mie_g: 0.70,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 60000.0,
        ambient: 0.56,
        aerial_perspective_blend: 0.3,
        aerial_perspective_distance: 150000.0,
        ground_lighting_exposure: 0.45,
        aureole_intensity: 2.5,
        moon_illuminance: 0.05,
        tonemap_mode: TonemapMode.ACES,
    },
    "cityscape-bright": {
        ground_rayleigh: 0.005,
        ground_mie: 0.0005,
        ground_exposure: -2.0,
        multi_scattering: 1.0,
        exposure_scale: 1.26,
        mie_g: 0.60,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 100000.0,
        ambient: 0.80,
        aerial_perspective_blend: 0.45,
        aerial_perspective_distance: 150000.0,
        ground_lighting_exposure: 0.59,
        aureole_intensity: 1.0,
        moon_illuminance: 0.05,
        tonemap_mode: TonemapMode.ACES,
    },
    "physical-reference": {
        ground_rayleigh: 0.0025,
        ground_mie: 0.001,
        ground_exposure: -2.0,
        multi_scattering: 1.0,
        exposure_scale: 1.0,
        mie_g: 0.80,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 100000.0,
        ambient: 1.0,
        aerial_perspective_blend: 0.6,
        aerial_perspective_distance: 278600.0,
        ground_lighting_exposure: 0.4,
        aureole_intensity: 1.0,
        moon_illuminance: 0.05,
        tonemap_mode: TonemapMode.ACES,
    },
    // ACES filmic 調の物理リファレンスプリセット。
    // 散乱媒質は乗数 1.0 の基準定数 (= Hillaire 2020 / Bruneton 2017 の参照値、
    // フィルミック系レンダラーで広く採用される既定値) をそのまま用いる:
    //   σs^Rayleigh (0.005802, 0.013558, 0.0331)/km、分布高度 8 km
    //   σs^Mie 0.003996 + 吸収 0.000444 = 消散 0.00444 /km、位相 g 0.8、分布 1.2 km
    //   atmosphere_height 60 km / MS 1.0 / aerial_blend 1.0 (空気遠近フル合成)
    // 露出 (exposure_scale / ground_lighting_exposure) は、ACES fit と対数平均自動露出を
    // 掛けた画像に昼シーンで合わせた値。ACES の色相回転 (ハイライトの暖色化) は
    // スカラーノブでは再現できず残差として残る。
    // 固定値なので薄明シーンでは自動露出との差が残る。動的に合わせたい場合は
    // PostProcessPipeline の自動露出を有効にする。
    "filmic-physical": {
        ground_rayleigh: 0.0025,
        ground_mie: 0.001,
        ground_exposure: -2.0,
        multi_scattering: 1.0,
        exposure_scale: 1.40,
        mie_g: 0.80,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 60000.0,
        ambient: 1.0,
        aerial_perspective_blend: 1.0,
        aerial_perspective_distance: 278600.0,
        ground_lighting_exposure: 0.45,
        aureole_intensity: GLOW_INTENSITY_DEFAULT,
        moon_illuminance: 0.05,
        tonemap_mode: TonemapMode.ACES,
    },
    "hazy": {
        ground_rayleigh: 0.005,
        ground_mie: 0.0010,
        ground_exposure: -2.0,
        multi_scattering: 1.0,
        exposure_scale: 1.65,
        mie_g: 0.55,
        rayleigh_distribution: 8000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 100000.0,
        ambient: 0.70,
        aerial_perspective_blend: 0.9,
        aerial_perspective_distance: 80000.0,
        ground_lighting_exposure: 0.50,
        aureole_intensity: 1.0,
        moon_illuminance: 0.05,
        tonemap_mode: TonemapMode.ACES,
    },
    // GPU Gems 2 系の宇宙視点の見た目に寄せた値。
    //   - atmosphere_height 160000 (= 160 km) = 惑星半径の 2.5%。リムの縦幅を決める
    //   - rayleigh_distribution 12000 (= 12 km) でリム glow の高度分布を決める
    //   - quality HIGH 併用が必須: low は AP と地表物理ライティングを無効化するため、宇宙から
    //     ターミネーター (昼夜境界) が消え全球が常昼になる (品質はプリセットに含まれないので
    //     利用者が setQuality で指定する)
    //   - ambient + MS は薄明 (太陽伏角 0〜20°) の地表明度を支える加算項。
    //     夜側では Ψ_ms≈0 のため漆黒が保たれる
    //   - moon_illuminance 0: 夜面を持ち上げない
    //   - exposure_scale は較正値 0.90 に、較正時の太陽照度の倍率 25/16 を掛けた値
    "oneil-classic": {
        ground_rayleigh: 0.00475,
        ground_mie: 0.0001,
        ground_exposure: -2.0,
        multi_scattering: 0.82,
        exposure_scale: 1.40625,
        mie_g: 0.0,
        rayleigh_distribution: 12000.0,
        mie_distribution: 1200.0,
        atmosphere_height: 160000.0,
        ambient: 3.63,
        aerial_perspective_blend: 0.13,
        aerial_perspective_distance: 278600.0,
        ground_lighting_exposure: 0.59,
        aureole_intensity: 1.0,
        moon_illuminance: 0.0,
        // 宇宙視点の発色を保つため指数圧縮に固定。ACES だとハイライトの色相が回る。
        tonemap_mode: TonemapMode.EXPONENTIAL,
    },
};


// 公開 static (Atmosphere.PRESETS) から到達できるため、表とその各エントリを凍結して
// 利用者が誤ってライブラリの定義値を書き換えられないようにする。
for ( const values of Object.values( PRESET_TABLE ) ) {
    Object.freeze( values );
}

/** @internal */
export const PRESETS: Readonly<Record<Atmosphere.Preset, Readonly<Atmosphere.PresetValues>>> =
    Object.freeze( PRESET_TABLE );
