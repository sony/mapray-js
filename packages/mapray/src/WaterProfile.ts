import type WaterPolygonEntityVisualizer from "./WaterPolygonEntityVisualizer";


// 水域プリセット ({@link WaterPolygonEntityVisualizer.Preset}) ごとの適用値。
//
// 波は物理量 (風速・吹送距離・流れ) だけで決まる。吹送距離は、水域ごとの目標の
// 波長 (内海 6.07 m、湖 1.2 m、川 0.6 m、外洋 30 m) を JONSWAP の成長則で再現する値。
// 効果の倍率 (*_scale) は、白波・透け・集光・泡の寿命を水域ごとの目標の見た目に
// 合わせる値。白波の倍率は、目標の白波の量をその風速で導いた量で割ったもの。
//
// キーは WaterPolygonEntityVisualizer.Preset の値 (文字列) をそのまま書く。
// WaterPolygonEntityVisualizer を値として import すると実行時に循環するため、
// 型のみを取り込む。Record の網羅性は型検査で保証される。
//
// 場所が決めるもの (海底の求め方、風と流れの向き) はプリセットに含めない。
//
// 水底の色は線形の反射率 (水面シェーダーがそのまま照度を掛ける)。inner_sea は
// 8bit の刻み (54/255) で書いてあるが sRGB ではない。
/** @internal */
const PRESET_TABLE: Record<WaterPolygonEntityVisualizer.Preset, WaterPolygonEntityVisualizer.PresetValues> = {
    // 内海。弱い風で、白波は風速に任せる。水底は東京湾・大阪湾に合わせた暗い泥砂。
    // 濁りは東京湾内湾の透明度 3 m (千葉県水産総合研究センター) から。
    inner_sea: {
        wind_speed: 3.5,
        wind_fetch: 9886,
        wave_steepness: 0.42,
        current_speed: 0,
        water_turbidity: 0.15,
        seabed_sand_color: [ 54 / 255, 48 / 255, 36 / 255 ],
        seabed_rock_color: [ 48 / 255, 42 / 255, 31 / 255 ],
        whitecap_scale: 1.0,
        shore_break_scale: 0.3,
        refraction_scale: 0.38,
        caustics_scale: 1.0,
        foam_life_scale: 6.0 / 3.1,
    },

    // 湖。風が育つ距離が短い。濁りは河口湖の透明度 4.2 m から。
    lake: {
        wind_speed: 6,
        wind_fetch: 487,
        wave_steepness: 0.2,
        current_speed: 0,
        water_turbidity: 0.11,
        seabed_sand_color: [ 0.62, 0.55, 0.42 ],
        seabed_rock_color: [ 0.28, 0.27, 0.25 ],
        whitecap_scale: 3.35,
        shore_break_scale: 0.3,
        refraction_scale: 0.45,
        caustics_scale: 1.0,
        foam_life_scale: 2.0 / 3.1,
    },

    // 川。流れ 2 m/s が支配する。風 10 m/s が流れと同じ向きなら、水に対する風は 8 m/s。
    // 濁りは荒川下流 (新荒川大橋) の透視度 48 cm (東京都北区の水質調査) から。
    river: {
        wind_speed: 10,
        wind_fetch: 127,
        wave_steepness: 0.3,
        current_speed: 2.0,
        water_turbidity: 0.9,
        seabed_sand_color: [ 0.62, 0.55, 0.42 ],
        seabed_rock_color: [ 0.28, 0.27, 0.25 ],
        whitecap_scale: 0.5,
        shore_break_scale: 0.3,
        refraction_scale: 0.4,
        caustics_scale: 1.0,
        foam_life_scale: 1.5 / 3.1,
    },

    // 外洋。うねりが大きく、白波が立つ。濁りは黒潮の透明度 35 m から。
    open_sea: {
        wind_speed: 12,
        wind_fetch: 31267,
        wave_steepness: 0.5,
        current_speed: 0,
        water_turbidity: 0.005,
        seabed_sand_color: [ 0.62, 0.55, 0.42 ],
        seabed_rock_color: [ 0.28, 0.27, 0.25 ],
        whitecap_scale: 3.78,
        shore_break_scale: 0.3,
        refraction_scale: 0.9,
        caustics_scale: 1.0,
        foam_life_scale: 8.0 / 3.1,
    },
};


// 公開 static (WaterPolygonEntityVisualizer.PRESETS) から到達できるため、表とその各
// エントリを凍結して利用者が誤ってライブラリの定義値を書き換えられないようにする。
for ( const values of Object.values( PRESET_TABLE ) ) {
    for ( const value of Object.values( values ) ) {
        if ( Array.isArray( value ) ) Object.freeze( value );
    }
    Object.freeze( values );
}

/** @internal */
export const PRESETS: Readonly<Record<WaterPolygonEntityVisualizer.Preset,
                                      Readonly<WaterPolygonEntityVisualizer.PresetValues>>> =
    Object.freeze( PRESET_TABLE );
