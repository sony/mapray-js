// Mapray 共通 GLSL: LDR 直描画 (HDR ポストプロセス無効時) の出力エンコード
//
// HDR パイプライン有効時はシーン全体が linear HDR FBO に描かれ、
// tonemap_composite.frag が唯一の最終 tonemap (ACES / 1-exp + 出力ガンマ) を適用する。
// LDR 直描画 (環境シェーダー OFF / 大気なし / minimal プリセット / hdr_mode OFF) では
// tonemap パスが無いため、各シェーダーが出力直前に本ファイルの関数で
// 同等のエンコードを行う。曲線は tonemap_composite.frag と同じ common/tonemap_curve.glsl
// (このファイルの前に連結される。shader/LdrOutputGlsl.ts)。
//
// 規則 (LDR 直描画のエンコードはマテリアル間で統一する):
// - 光学計算を行うマテリアル (空・太陽・月・雲・水面) は出力の最後に mapray_ldr_tonemap を
//   1 回適用して終える。露出はその中で 1 回のみ適用される。
// - 表示色で定義されたマテリアル (非照明テクスチャ・注釈エンティティ) はそのままの値を出力する。
// - 地表・B3D・点群は LDR 直描画では大気ライティングを適用せず (u_atmosphere_active が false)、
//   そのままのテクスチャ色 (B3D は固定シェーディングを適用した色) を出力する。
// これらを混在させると同一輝度がマテリアルごとに異なる明るさで描画される。
//
// - mapray_ldr_tonemap(hdr)    : 露出 + tonemap (ACES / PBR Neutral / 1-exp) + 出力ガンマ。
//      リニア HDR (空・太陽など輝度が 1 を超える) 経路用。
//      u_ldr_exposure (= tonemap_composite の u_exposure と同値) と u_tonemap_mode /
//      u_tonemap_gamma を使用するマテリアル側でバインドすること
//      (AtmosphereLighting.ldrOutputValues。未バインドだと露出 0 = 真っ黒になる)。
// - mapray_ldr_tonemap_inverse(display) : 上記の厳密な逆写像。
//      LDR 直描画のキャンバス (表示色) をコピーしたバッファをリニアへ戻す用途 (水面の反射・屈折)。
//
// GLSL ES 1.0 / 3.0 両対応 (テクスチャ・in/out 非使用)。

// LDR 直描画フラグ。RenderStage.ldr_output (トーンマップ前に描くパスは false) をバインドする。
uniform bool  u_ldr_output;

// LDR 時の tonemap 露光 (= PostProcessPipeline.effective_exposure)。
uniform float u_ldr_exposure;

// linear HDR → 露出 + tonemap + 出力ガンマ (tonemap_composite.frag と同一式)。
vec3 mapray_ldr_tonemap( vec3 hdr_rgb )
{
    return mapray_tonemap_curve( max( hdr_rgb, vec3( 0.0 ) ) * u_ldr_exposure );
}

// mapray_ldr_tonemap の厳密な逆写像 (表示色 → linear シーン単位)。
// HDR パスのコピーは線形なのでこの関数は要らない。
vec3 mapray_ldr_tonemap_inverse( vec3 display_rgb )
{
    return mapray_tonemap_curve_inverse( display_rgb, 0.9999 ) / max( u_ldr_exposure, 1e-4 );
}


// 大気の無い HDR フレームか。表示色をトーンマップ前へ入れる経路の写し方を分ける。
uniform bool u_display_exact_inverse;

// 表示色 (sRGB) をトーンマップ前のシーン値へ写す。
//
// 大気がある HDR フレームは露出の逆数だけを掛ける (linear × display_to_scene)。曲線は
// 残るが、プリセットの露出はこの見え方で合わせてある。
// 大気が無いと合わせる先の見え方が無く、残った曲線の分だけ地図が LDR 直描画より暗く
// なる。そこでトーンマップを厳密に戻して LDR 直描画と同じ色にする。上限は 254/255 で
// 止め、白い地物が bloom で光らないようにする。
vec3 mapray_display_to_scene( vec3 display_srgb, vec3 linear, float display_to_scene )
{
    if ( u_display_exact_inverse ) {
        return mapray_tonemap_curve_inverse( clamp( display_srgb, 0.0, 1.0 ), 254.0 / 255.0 )
             / max( u_ldr_exposure, 1e-4 );
    }
    return linear * display_to_scene;
}

// 照明の結果へ足す項 (表示色で決めた自己発光) 用の mapray_display_to_scene。表示色 0 を 0 へ写す。
//
// ACES の曲線は 0 を 0 へ写さない (有理式の定数項 MAPRAY_ACES_FIT_B のため) ので、厳密な逆写像は
// 表示色 0 からも正の値を返す。足す項にそれが残ると、自己発光の無い材質まで明るくなり、暗い色ほど
// 浮く。足す項だけは黒の分を引いて、黒を足しても色が変わらないようにする。
vec3 mapray_display_to_scene_additive( vec3 display_srgb, vec3 linear, float display_to_scene )
{
    vec3 scene = mapray_display_to_scene( display_srgb, linear, display_to_scene );
    if ( u_display_exact_inverse ) {
        scene -= mapray_display_to_scene( vec3( 0.0 ), vec3( 0.0 ), display_to_scene );
    }
    return scene;
}
