/**
 * RGBA8 画像を BC1 (DXT1) に圧縮するモジュール
 *
 * 3D Tiles の読み込みワーカが、デコードしたテクスチャを GPU 圧縮形式で
 * メインスレッドへ渡すために使う。圧縮本体は stb_dxt (public domain)。
 */

#include "Encoder.hpp"
#include "wasm_types.hpp"
#include <emscripten/emscripten.h>  // for EMSCRIPTEN_KEEPALIVE
#include <cassert>

using bc1::Encoder;


// JS 側 (MeshLoader) の上限と同じ。超えると width*height*4 が 32bit で桁あふれする。
constexpr wasm_i32_t MAX_ENCODER_SIDE = 16384;


/** @brief Encoder インスタンスを生成
 *
 *  @param width   入力画像の水平方向の画素数
 *  @param height  入力画像の垂直方向の画素数
 *
 *  @pre width >= 1 && height >= 1
 *  @return 寸法が [1, MAX_ENCODER_SIDE] の範囲外なら nullptr
 */
extern "C" EMSCRIPTEN_KEEPALIVE
Encoder*
bc1_encoder_create( wasm_i32_t width,
                    wasm_i32_t height )
{
    assert( width >= 1 && height >= 1 );
    if ( width < 1 || height < 1 || width > MAX_ENCODER_SIDE || height > MAX_ENCODER_SIDE ) {
        return nullptr;
    }
    return new Encoder( width, height );
}


/** @brief Encoder インスタンスを破棄
 */
extern "C" EMSCRIPTEN_KEEPALIVE
void
bc1_encoder_destroy( const Encoder* enc )
{
    assert( enc );
    delete enc;
}


/** @brief 入力 RGBA8 画像の書き込み位置を取得 (width * height * 4 バイト)
 */
extern "C" EMSCRIPTEN_KEEPALIVE
std::uint8_t*
bc1_encoder_get_input( Encoder* enc )
{
    assert( enc );
    return enc->get_input();
}


/** @brief 入力に 255 未満のアルファがあるか
 */
extern "C" EMSCRIPTEN_KEEPALIVE
wasm_boolean_t
bc1_encoder_has_alpha( const Encoder* enc )
{
    assert( enc );
    return enc->has_alpha();
}


/** @brief 圧縮を実行し、出力した level 数を返す
 *
 *  @param with_mips     0 以外なら 1x1 までのミップマップ列を出力する
 *  @param high_quality  0 以外なら高品質モード
 */
extern "C" EMSCRIPTEN_KEEPALIVE
wasm_i32_t
bc1_encoder_encode( Encoder*   enc,
                    wasm_i32_t with_mips,
                    wasm_i32_t high_quality )
{
    assert( enc );
    return enc->encode( with_mips != 0, high_quality != 0 );
}


/** @brief 圧縮結果 (全 level 連結) の読み込み位置を取得
 */
extern "C" EMSCRIPTEN_KEEPALIVE
const std::uint8_t*
bc1_encoder_get_output( const Encoder* enc )
{
    assert( enc );
    return enc->get_output();
}


/** @brief 圧縮結果の総バイト数を取得
 */
extern "C" EMSCRIPTEN_KEEPALIVE
wasm_i32_t
bc1_encoder_get_output_size( const Encoder* enc )
{
    assert( enc );
    return static_cast<wasm_i32_t>( enc->get_output_size() );
}
