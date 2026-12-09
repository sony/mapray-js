#pragma once

#include <cstdint>
#include <cstddef>
#include <vector>


namespace etc2 {


/** @brief RGBA8 画像を ETC2 RGB8 のミップマップ列に圧縮する
 *
 *  入力は width x height の RGBA8 (行優先、上から下)。出力は level 0 から 1x1 までの
 *  ETC2 ブロック列を連結したもの。各 level のバイト数は
 *  ceil(w/4) * ceil(h/4) * 8 で、JS 側は寸法から同じ値を計算して切り出す。
 */
class Encoder {

  public:
    using size_t = std::size_t;


    Encoder( int width, int height );

    /** @brief 入力 RGBA8 の書き込み位置 (width * height * 4 バイト) */
    std::uint8_t* get_input() { return input_.data(); }

    /** @brief 入力に 255 未満のアルファがあるか (ETC2 RGB8 はアルファを持てない) */
    bool has_alpha() const;

    /** @brief 圧縮を実行し、出力した level 数を返す
     *
     *  @param with_mips     真なら 1x1 まで、偽なら level 0 だけ
     *  @param high_quality  真なら etcpak の T/H モード探索も行う (平坦な色の境界が改善する)
     */
    int encode( bool with_mips, bool high_quality );

    const std::uint8_t* get_output() const { return output_.data(); }
    size_t get_output_size() const { return output_.size(); }


  private:
    static size_t block_bytes( int width, int height );
    void encode_level( const std::uint8_t* rgba, int width, int height, bool high_quality );
    static void downsample( const std::uint8_t* src, int sw, int sh, std::uint8_t* dst, int dw, int dh );

    int width_;
    int height_;
    std::vector<std::uint8_t> input_;
    std::vector<std::uint8_t> output_;
};


} // namespace etc2
