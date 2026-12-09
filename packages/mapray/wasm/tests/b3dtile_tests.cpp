#include "../b3dtile/Tile.hpp"
#include "../b3dtile/Tile/Analyzer.hpp"
#include "../b3dtile/Rect.hpp"
#include "../b3dtile/HashMap.hpp"
#include "../b3dtile/HashSet.hpp"
#include <boost/test/unit_test.hpp>
#include <filesystem>
#include <fstream>
#include <algorithm>
#include <vector>
#include <memory>
#include <cstdint>
#include <cstring>
#include <functional>

namespace utf = boost::unit_test;
namespace  fs = std::filesystem;
using b3dtile::Tile;
using b3dtile::Rect;


struct Env {

    Env()
    {
        Tile::setup_javascript_functions( &binary_copy,
                                          &clip_result,
                                          &ray_result );
    }


    static void
    binary_copy( void* dst_begin )
    {
        const auto src = static_cast<const Tile::byte_t*>( src_begin );
        const auto dst = static_cast<Tile::byte_t*>( dst_begin );

        std::copy( src, src + src_size, dst );
    }


    static void
    clip_result( wasm_i32_t num_vertices,
                 wasm_i32_t num_triangles,
                 const void*         data )
    {
        ++clip_calls;
        clip_vertices  = num_vertices;
        clip_triangles = num_triangles;

        // 出力のバッファは clip() の中でしか生きていないので、ここで写す
        clip_bytes.clear();
        if ( data && clip_output_size ) {
            const auto begin = static_cast<const std::uint8_t*>( data );
            clip_bytes.assign( begin, begin + clip_output_size( num_vertices, num_triangles ) );
        }
    }


    static void
    ray_result( wasm_f64_t distance,
                wasm_f64_t     /*id_0*/,
                wasm_f64_t     /*id_1*/ )
    {
        ++ray_calls;
        ray_distance = distance;
    }


    /** 結果の記録をクリア */
    static void
    reset_results()
    {
        clip_calls     = 0;
        clip_vertices  = -1;
        clip_triangles = -1;
        ray_calls      = 0;
        ray_distance   = -1;
        clip_bytes.clear();
        clip_output_size = nullptr;
    }


    static inline const void* src_begin;
    static inline std::size_t src_size;

    // 最後の結果 (境界検査の失敗が空結果になることを確認するため)
    static inline int    clip_calls;
    static inline int    clip_vertices;
    static inline int    clip_triangles;
    static inline int    ray_calls;
    static inline double ray_distance;

    // 設定すると clip の出力の先頭からこのバイト数を clip_bytes に写す
    static inline std::function<std::size_t( int, int )> clip_output_size;
    static inline std::vector<std::uint8_t>               clip_bytes;

};


std::unique_ptr<Tile>
create_tile( const fs::path& path )
{
    if ( !fs::exists( path ) ) {
        throw std::runtime_error( "file cannot be found: " + path.string() );
    }

    std::ifstream ifs{ path, std::ios_base::binary };

    std::vector<char> buffer( fs::file_size( path ) );
    ifs.read( buffer.data(), buffer.size() );

    Env::src_begin = buffer.data();
    Env::src_size  = buffer.size();

    return std::make_unique<Tile>( Env::src_size );
}


BOOST_FIXTURE_TEST_SUITE( b3dtile_suite, Env )


BOOST_AUTO_TEST_CASE( tile_constructor )
{
    BOOST_CHECK_NO_THROW( create_tile( "tile.bin" ) );
}


BOOST_AUTO_TEST_CASE( tile_clip_full )
{
    const auto tile = create_tile( "tile.bin" );

    BOOST_CHECK_NO_THROW( tile->clip( 0, 0, 0, 1, false, false ) );
}


BOOST_AUTO_TEST_CASE( tile_clip_part )
{
    const auto tile = create_tile( "tile.bin" );

    const size_t num_divs = 4;
    const float      size = 1.0f / num_divs;

    for ( float z = 0; z < 1; z += size ) {
        for ( float y = 0; y < 1; y += size ) {
            for ( float x = 0; x < 1; x += size ) {
                BOOST_CHECK_NO_THROW( tile->clip( x, y, z, size, false, false ) );
            }
        }
    }
}


BOOST_AUTO_TEST_CASE( tile_descendant_depth )
{
    const auto tile = create_tile( "tile.bin" );

    const size_t num_divs = 64;
    const double     size = 1.0 / num_divs;

    int min_depth = 1000;
    int max_depth = 0;

    for ( double z = 0; z < 1; z += size ) {
        for ( double y = 0; y < 1; y += size ) {
            for ( double x = 0; x < 1; x += size ) {
                const auto depth = tile->get_descendant_depth( x, y, z, 100 );
                min_depth = std::min( min_depth, depth );
                max_depth = std::max( max_depth, depth );
            }
        }
    }

    BOOST_CHECK( min_depth >= 0 );
    BOOST_CHECK( max_depth <= 100 );
}



BOOST_AUTO_TEST_CASE( tile_find_ray_distance )
{
    const auto tile = create_tile( "tile.bin" );

    const auto rect = Rect<float, Tile::DIM>::create_cube( { 0, 0, 0 }, 1 );

    tile->find_ray_distance( { 0, 0, 0 }, { 1, 1, 1 }, 100, rect );
}


// 信頼できない ca_stride / num_fid_entries を拒否する
namespace {

void write_u16_le( std::vector<std::uint8_t>& buf, std::size_t off, std::uint16_t v )
{
    buf[off]     = static_cast<std::uint8_t>( v & 0xff );
    buf[off + 1] = static_cast<std::uint8_t>( ( v >> 8 ) & 0xff );
}


void write_u32_le( std::vector<std::uint8_t>& buf, std::size_t off, std::uint32_t v )
{
    buf[off]     = static_cast<std::uint8_t>( v & 0xff );
    buf[off + 1] = static_cast<std::uint8_t>( ( v >> 8 ) & 0xff );
    buf[off + 2] = static_cast<std::uint8_t>( ( v >> 16 ) & 0xff );
    buf[off + 3] = static_cast<std::uint8_t>( ( v >> 24 ) & 0xff );
}


/** CONTENTS 以降だけ持つ最小タイル (DESCENDANTS tree_size=1) */
std::vector<std::uint8_t>
make_minimal_tile( std::uint32_t contents,
                   std::uint32_t num_vertices,
                   std::uint32_t num_triangles,
                   const std::vector<std::uint8_t>& tail )
{
    // tree_size=1 → CONTENTS は offset 4
    std::vector<std::uint8_t> buf( 4 + 12 + tail.size(), 0 );
    write_u16_le( buf, 0, 1 );
    write_u32_le( buf, 4, contents );
    write_u32_le( buf, 8, num_vertices );
    write_u32_le( buf, 12, num_triangles );
    if ( !tail.empty() ) {
        std::memcpy( buf.data() + 16, tail.data(), tail.size() );
    }
    return buf;
}

} // namespace


BOOST_AUTO_TEST_CASE( analyzer_rejects_overflow_ca_stride )
{
    // FLAG_CA_ARRAY。positions(頂点2=12B) の後に巨大 ca_stride を置き範囲外にする
    constexpr std::uint32_t FLAG_CA_ARRAY = ( 1u << 2 );
    std::vector<std::uint8_t> tail( 12 + 4, 0 );
    write_u32_le( tail, 12, 0xFFFFFFFFu ); // ca_stride
    auto buf = make_minimal_tile( FLAG_CA_ARRAY, 2, 0, tail );

    Tile::Analyzer analyzer( buf.data(), buf.size(), true, false );
    BOOST_CHECK( !analyzer.parse_ok );
    BOOST_CHECK( analyzer.ca_array == nullptr );
    BOOST_CHECK_EQUAL( analyzer.ca_stride, 0u );
}


BOOST_AUTO_TEST_CASE( analyzer_rejects_oversized_fid_palette )
{
    constexpr std::uint32_t FID_DATA = ( 1u << 7 );
    // num_vertices=0, num_triangles=0 なら POS/TRI は 0 バイト。直後に FID
    std::vector<std::uint8_t> tail( 4, 0 );
    write_u32_le( tail, 0, 0x10000000u ); // num_fid_entries → palette が実長を超える
    auto buf = make_minimal_tile( FID_DATA, 0, 0, tail );

    Tile::Analyzer analyzer( buf.data(), buf.size(), false, true );
    BOOST_CHECK( !analyzer.parse_ok );
    BOOST_CHECK_EQUAL( analyzer.num_fid_entries, 0u );
    BOOST_CHECK( analyzer.fid_palette == nullptr );
}


// 三角形ツリー (TRI_TREE) の境界検査。細工されたツリーは trap ではなく空結果になる
namespace {

constexpr std::uint32_t FLAG_TRI_TREE = ( 1u << 8 );

// clip / find_ray_distance が交差なしを返すときの距離
constexpr double RAY_LIMIT = 100;


std::size_t align4( std::size_t n ) { return ( n + 3 ) / 4 * 4; }


/** TRI_TREE を持つ合成タイル */
std::vector<std::uint8_t>
make_tri_tree_tile( std::uint32_t num_vertices,
                    std::uint32_t num_triangles,
                    const std::vector<std::uint16_t>& tblock_table,
                    const std::vector<std::uint8_t>&  tree )
{
    const std::size_t pos_bytes = align4( num_vertices * 3 * 2 );
    const std::size_t tri_bytes = align4( num_triangles * 3 * 2 );
    const std::size_t tbl_bytes = align4( tblock_table.size() * 2 );

    std::vector<std::uint8_t> buf( 4 + 12 + pos_bytes + tri_bytes + 4 + tbl_bytes + tree.size(), 0 );

    write_u16_le( buf, 0, 1 );  // DESCENDANTS tree_size = 1 word

    std::size_t off = 4;
    write_u32_le( buf, off, FLAG_TRI_TREE );  off += 4;
    write_u32_le( buf, off, num_vertices );   off += 4;
    write_u32_le( buf, off, num_triangles );  off += 4;

    // POSITIONS: clip 対象になる位置に置く
    for ( std::uint32_t v = 0; v < num_vertices; ++v ) {
        for ( std::size_t i = 0; i < 3; ++i ) {
            write_u16_le( buf, off + ( v * 3 + i ) * 2, static_cast<std::uint16_t>( 1000 * ( v + 1 ) ) );
        }
    }
    off += pos_bytes;

    // TRIANGLES: すべて頂点 0, 1, 2 の三角形
    for ( std::uint32_t t = 0; t < num_triangles; ++t ) {
        for ( std::uint16_t i = 0; i < 3; ++i ) {
            write_u16_le( buf, off + ( t * 3 + i ) * 2, i );
        }
    }
    off += tri_bytes;

    write_u32_le( buf, off, static_cast<std::uint32_t>( tblock_table.size() ) );  off += 4;
    for ( std::size_t i = 0; i < tblock_table.size(); ++i ) {
        write_u16_le( buf, off + i * 2, tblock_table[i] );
    }
    off += tbl_bytes;

    if ( !tree.empty() ) {
        std::memcpy( buf.data() + off, tree.data(), tree.size() );
    }
    return buf;
}


/** 子 0 が葉ノードである枝ノード 1 個のツリー */
std::vector<std::uint8_t>
make_leaf_tree( std::uint16_t tree_size,
                std::uint32_t num_blocks,
                const std::vector<std::uint16_t>& bindices )
{
    std::vector<std::uint8_t> tree( 4 + 4 + align4( bindices.size() * 2 ), 0 );

    write_u16_le( tree, 0, tree_size );
    write_u16_le( tree, 2, 0b10 );  // CHILDREN: 子 0 = LEAF
    write_u32_le( tree, 4, num_blocks );

    for ( std::size_t i = 0; i < bindices.size(); ++i ) {
        write_u16_le( tree, 8 + i * 2, bindices[i] );
    }
    return tree;
}


/** 深さ depth の枝ノード連鎖の末端に有効な葉ノードを置いたツリー */
std::vector<std::uint8_t>
make_deep_tree( std::uint16_t depth )
{
    std::vector<std::uint8_t> tree( 4 * depth + 8, 0 );

    for ( std::uint16_t d = 0; d < depth; ++d ) {
        // TREE_SIZE は末端の葉 (2 word) を含む
        write_u16_le( tree, 4 * d, static_cast<std::uint16_t>( depth - d + 2 ) );
        // 最深段の子 0 だけ LEAF、それ以外は BRANCH
        write_u16_le( tree, 4 * d + 2, ( d + 1 < depth ) ? 0b01 : 0b10 );
    }

    write_u32_le( tree, 4 * depth, 1 );      // NUM_BLOCKS
    write_u16_le( tree, 4 * depth + 4, 0 );  // BLOCK_INDICES[0]

    return tree;
}


/** 有効な TRI_TREE を持つタイル (異常系の対照) */
std::vector<std::uint8_t>
make_valid_tri_tree_tile()
{
    return make_tri_tree_tile( 3, 3, { 0, 1 }, make_leaf_tree( 3, 1, { 0 } ) );
}

} // namespace


std::unique_ptr<Tile>
create_tile( const std::vector<std::uint8_t>& data )
{
    Env::src_begin = data.data();
    Env::src_size  = data.size();

    Env::reset_results();

    return std::make_unique<Tile>( Env::src_size );
}


/** タイル全体を含まない領域で切り取る (ツリーを走査する経路) */
void
clip_part( const std::vector<std::uint8_t>& data )
{
    create_tile( data )->clip( 0, 0, 0, 0.5f, false, false );
}


/** ツリーの子 0 を通るレイで交差を求める */
void
find_ray( const std::vector<std::uint8_t>& data )
{
    const auto rect = Rect<float, Tile::DIM>::create_cube( { 0, 0, 0 }, 1 );

    create_tile( data )->find_ray_distance( { 0.1, 0.1, 0 }, { 0, 0, 1 }, RAY_LIMIT, rect );
}


BOOST_AUTO_TEST_CASE( clip_collects_valid_tri_tree )
{
    clip_part( make_valid_tri_tree_tile() );

    BOOST_CHECK_EQUAL( Env::clip_calls, 1 );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 3 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 1 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_descending_tblock_table )
{
    // b_tid > e_tid にすると tid != e_tid が成立し続けて triangles を読み過ぎる
    clip_part( make_tri_tree_tile( 3, 3, { 2, 0 }, make_leaf_tree( 3, 1, { 0 } ) ) );

    BOOST_CHECK_EQUAL( Env::clip_calls, 1 );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_oversized_leaf_num_blocks )
{
    // 葉ノードの NUM_BLOCKS が実際の BLOCK_INDICES 長を超える
    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, make_leaf_tree( 3, 0x10000000u, { 0 } ) ) );

    BOOST_CHECK_EQUAL( Env::clip_calls, 1 );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_out_of_range_block_index )
{
    // BLOCK_INDICES の値が num_tblocks 以上 → tblock_table の範囲外参照
    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, make_leaf_tree( 3, 1, { 0x7000 } ) ) );

    BOOST_CHECK_EQUAL( Env::clip_calls, 1 );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_branch_without_body )
{
    // 子 0 が BRANCH を名乗るが実体がない → データ末尾を越えて読む
    std::vector<std::uint8_t> tree( 4, 0 );
    write_u16_le( tree, 0, 1 );     // TREE_SIZE
    write_u16_le( tree, 2, 0b01 );  // CHILDREN: 子 0 = BRANCH

    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, tree ) );

    BOOST_CHECK_EQUAL( Env::clip_calls, 1 );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_tree_size_beyond_region )
{
    // TREE_SIZE が三角形ツリー領域より大きい。葉ノードの検査だけでは、その葉が
    // 「部分木の中」に見えてしまうので、枝ノードの段で領域を確認する必要がある
    std::vector<std::uint8_t> tree( 12, 0 );
    write_u16_le( tree, 0, 100 );   // TREE_SIZE (400 バイト = 領域の外)
    write_u16_le( tree, 2, 0b10 );  // CHILDREN: 子 0 = LEAF
    write_u32_le( tree, 4, 4 );     // NUM_BLOCKS (インデックス 8 バイト分)
    write_u16_le( tree, 8, 0 );     // BLOCK_INDICES[0]
    write_u16_le( tree, 10, 0 );    // BLOCK_INDICES[1] (ここまでが実データ)

    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, tree ) );

    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_tree_size_mismatch )
{
    // 子ノードの合計が TREE_SIZE と一致しない。読み飛ばし幅が TREE_SIZE 前提な
    // ので、一致しないツリーは以降の兄弟ノードの位置がずれる
    std::vector<std::uint8_t> tree( 16, 0 );
    write_u16_le( tree, 0, 4 );     // TREE_SIZE (16 バイト。実際の子は 8 バイト)
    write_u16_le( tree, 2, 0b10 );  // CHILDREN: 子 0 = LEAF
    write_u32_le( tree, 4, 1 );     // NUM_BLOCKS
    write_u16_le( tree, 8, 0 );     // BLOCK_INDICES[0]

    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, tree ) );

    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_collects_deep_tri_tree_within_limit )
{
    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, make_deep_tree( 20 ) ) );

    BOOST_CHECK_EQUAL( Env::clip_vertices, 3 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 1 );
}


BOOST_AUTO_TEST_CASE( clip_rejects_too_deep_tri_tree )
{
    // 深すぎる枝の連鎖は再帰でスタックを使い切る (wasm の TOTAL_STACK は 32KB)
    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, make_deep_tree( 30 ) ) );

    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );
    BOOST_CHECK_EQUAL( Env::clip_triangles, 0 );
}


BOOST_AUTO_TEST_CASE( clip_continues_after_invalid_tri_tree )
{
    clip_part( make_tri_tree_tile( 3, 3, { 0, 1 }, make_leaf_tree( 3, 1, { 0x7000 } ) ) );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 0 );

    // 不正なタイルのあとも正常なタイルは処理できる
    clip_part( make_valid_tri_tree_tile() );
    BOOST_CHECK_EQUAL( Env::clip_vertices, 3 );
}


BOOST_AUTO_TEST_CASE( find_ray_rejects_oversized_leaf_num_blocks )
{
    find_ray( make_tri_tree_tile( 3, 3, { 0, 1 }, make_leaf_tree( 3, 0x10000000u, { 0 } ) ) );

    BOOST_CHECK_EQUAL( Env::ray_calls, 1 );
    BOOST_CHECK_EQUAL( Env::ray_distance, RAY_LIMIT );
}


BOOST_AUTO_TEST_CASE( find_ray_rejects_out_of_range_block_index )
{
    find_ray( make_tri_tree_tile( 3, 3, { 0, 1 }, make_leaf_tree( 3, 1, { 0x7000 } ) ) );

    BOOST_CHECK_EQUAL( Env::ray_calls, 1 );
    BOOST_CHECK_EQUAL( Env::ray_distance, RAY_LIMIT );
}


BOOST_AUTO_TEST_CASE( find_ray_rejects_branch_without_body )
{
    std::vector<std::uint8_t> tree( 4, 0 );
    write_u16_le( tree, 0, 1 );
    write_u16_le( tree, 2, 0b01 );

    find_ray( make_tri_tree_tile( 3, 3, { 0, 1 }, tree ) );

    BOOST_CHECK_EQUAL( Env::ray_calls, 1 );
    BOOST_CHECK_EQUAL( Env::ray_distance, RAY_LIMIT );
}


BOOST_AUTO_TEST_CASE( find_ray_rejects_too_deep_tri_tree )
{
    find_ray( make_tri_tree_tile( 3, 3, { 0, 1 }, make_deep_tree( 30 ) ) );

    BOOST_CHECK_EQUAL( Env::ray_calls, 1 );
    BOOST_CHECK_EQUAL( Env::ray_distance, RAY_LIMIT );
}


// 部分クリップの出力の並びを見る。ツリー無しのタイルは全三角形が対象になる
namespace {

constexpr std::uint32_t FLAG_CA_ARRAY = ( 1u << 2 );
constexpr std::uint32_t FID_DATA      = ( 1u << 7 );


/** 頂点 6 個・三角形 4 個のタイル。clip( 0, 0, 0, 0.5 ) に対し、0・1 は内側、2 は境界をまたぎ、3 は外側 */
struct ClipLayoutTile {
    static constexpr std::uint32_t num_vertices  = 6;
    static constexpr std::uint32_t num_triangles = 4;

    std::uint32_t contents  = 0;
    std::uint32_t ca_stride = 0;                      // FLAG_CA_ARRAY のとき
    std::vector<std::uint16_t> fid_indices;           // FID_DATA のとき (palette は fid_indices.size() 個)

    std::vector<std::uint8_t>
    build() const
    {
        // 0〜2 は内側、3 は x だけ外側、4・5 は全部外側 (u16 格子の 32767 が clip の境界)
        const std::uint16_t pos[num_vertices][3] = {
            { 1000, 1000, 1000 }, { 5000, 1000, 1000 }, { 1000, 5000, 1000 },
            { 40000, 1000, 1000 }, { 40000, 5000, 1000 }, { 50000, 1000, 1000 },
        };
        const std::uint16_t tri[num_triangles][3] = { { 0, 1, 2 }, { 2, 1, 0 }, { 0, 3, 2 }, { 3, 5, 4 } };

        const std::size_t ca_bytes  = align4( std::size_t{ ca_stride } * num_vertices );
        const std::size_t num_fid   = fid_indices.size();
        std::vector<std::uint8_t> buf( 16 + align4( num_vertices * 6 ) + align4( num_triangles * 6 )
                                       + ( contents & FLAG_CA_ARRAY ? 4 + ca_bytes : 0 )
                                       + ( contents & FID_DATA ? 4 + 8 * num_fid + align4( 2 * num_triangles ) : 0 ), 0 );
        write_u16_le( buf, 0, 1 );
        write_u32_le( buf, 4, contents );
        write_u32_le( buf, 8, num_vertices );
        write_u32_le( buf, 12, num_triangles );
        std::size_t off = 16;
        for ( std::size_t v = 0; v < num_vertices; ++v ) {
            for ( std::size_t i = 0; i < 3; ++i ) write_u16_le( buf, off + ( v * 3 + i ) * 2, pos[v][i] );
        }
        off += align4( num_vertices * 6 );
        for ( std::size_t t = 0; t < num_triangles; ++t ) {
            for ( std::size_t i = 0; i < 3; ++i ) write_u16_le( buf, off + ( t * 3 + i ) * 2, tri[t][i] );
        }
        off += align4( num_triangles * 6 );
        if ( contents & FLAG_CA_ARRAY ) {
            write_u32_le( buf, off, ca_stride );
            off += 4;
            for ( std::size_t i = 0; i < std::size_t{ ca_stride } * num_vertices; ++i ) buf[off + i] = static_cast<std::uint8_t>( i );
            off += ca_bytes;
        }
        if ( contents & FID_DATA ) {
            write_u32_le( buf, off, static_cast<std::uint32_t>( num_fid ) );
            off += 4;
            for ( std::size_t e = 0; e < num_fid; ++e ) {
                write_u32_le( buf, off + 8 * e, static_cast<std::uint32_t>( 100 + e ) );
                write_u32_le( buf, off + 8 * e + 4, 0 );
            }
            off += 8 * num_fid;
            for ( std::size_t t = 0; t < num_triangles; ++t ) write_u16_le( buf, off + 2 * t, fid_indices[t] );
        }
        return buf;
    }
};


/** 部分クリップの出力の POSITIONS と TRIANGLES のバイト数 (u16 索引) */
std::size_t
geometry_bytes( int nv, int nt )
{
    return align4( std::size_t( nv ) * 6 ) + align4( std::size_t( nt ) * 6 );
}


std::uint16_t
read_u16_le( const std::vector<std::uint8_t>& buf, std::size_t off )
{
    return static_cast<std::uint16_t>( buf[off] | ( buf[off + 1] << 8 ) );
}


std::uint32_t
read_u32_le( const std::vector<std::uint8_t>& buf, std::size_t off )
{
    return static_cast<std::uint32_t>( read_u16_le( buf, off ) ) | ( static_cast<std::uint32_t>( read_u16_le( buf, off + 2 ) ) << 16 );
}

} // namespace


BOOST_AUTO_TEST_CASE( clip_maps_feature_ids_of_inside_and_clipped_triangles_to_their_source )
{
    ClipLayoutTile src;
    src.contents    = FID_DATA;
    src.fid_indices = { 3, 2, 1, 0 };
    const auto data = src.build();

    auto tile = create_tile( data );
    Env::clip_output_size = []( int nv, int nt ) {
        return geometry_bytes( nv, nt ) + 4 + 8 * 4 + align4( 2 * std::size_t( nt ) );
    };
    tile->clip( 0, 0, 0, 0.5f, false, true );

    // 内側の 2 個はそのまま、境界をまたぐ 1 個は切られて 1 個以上になり、外側は出ない
    BOOST_REQUIRE_EQUAL( Env::clip_calls, 1 );
    BOOST_REQUIRE_GE( Env::clip_triangles, 3 );
    const std::size_t fid_offset = geometry_bytes( Env::clip_vertices, Env::clip_triangles );
    BOOST_CHECK_EQUAL( read_u32_le( Env::clip_bytes, fid_offset ), 4u );

    const std::size_t indices_offset = fid_offset + 4 + 8 * 4;
    BOOST_CHECK_EQUAL( read_u16_le( Env::clip_bytes, indices_offset + 0 ), 3 );
    BOOST_CHECK_EQUAL( read_u16_le( Env::clip_bytes, indices_offset + 2 ), 2 );
    for ( int t = 2; t < Env::clip_triangles; ++t ) {
        BOOST_CHECK_EQUAL( read_u16_le( Env::clip_bytes, indices_offset + 2 * t ), 1 );
    }
}


// feature ID の対応表は feature ID を出すときだけ作る。作らなくても幾何は同じであること
BOOST_AUTO_TEST_CASE( clip_without_feature_ids_returns_the_same_geometry )
{
    ClipLayoutTile src;
    src.contents    = FID_DATA;
    src.fid_indices = { 3, 2, 1, 0 };
    const auto data = src.build();

    std::vector<std::vector<std::uint8_t>> geometry;
    std::vector<std::pair<int, int>> counts;
    for ( const bool load_fid : { true, false } ) {
        auto tile = create_tile( data );
        Env::clip_output_size = geometry_bytes;
        tile->clip( 0, 0, 0, 0.5f, false, load_fid );
        BOOST_REQUIRE_EQUAL( Env::clip_calls, 1 );
        geometry.push_back( Env::clip_bytes );
        counts.emplace_back( Env::clip_vertices, Env::clip_triangles );
    }

    BOOST_CHECK( counts[0] == counts[1] );
    BOOST_CHECK( geometry[0] == geometry[1] );
}


// JS は出力の CA_STRIDE をメタデータの stride の合計と比べる。部分クリップの出力にもタイルの値が要る
BOOST_AUTO_TEST_CASE( clip_writes_the_tile_ca_stride_into_a_partial_result )
{
    ClipLayoutTile src;
    src.contents  = FLAG_CA_ARRAY;
    src.ca_stride = 3;
    const auto data = src.build();

    for ( const bool load_ca : { true, false } ) {
        auto tile = create_tile( data );
        Env::clip_output_size = []( int nv, int nt ) { return geometry_bytes( nv, nt ) + 4; };
        tile->clip( 0, 0, 0, 0.5f, load_ca, false );

        BOOST_REQUIRE_EQUAL( Env::clip_calls, 1 );
        BOOST_CHECK_EQUAL( read_u32_le( Env::clip_bytes, geometry_bytes( Env::clip_vertices, Env::clip_triangles ) ), 3u );
    }
}


BOOST_AUTO_TEST_CASE( hash_map )
{
    using b3dtile::HashMap;

    HashMap<int> hash_map;

    for ( size_t i = 0; i < 1000; ++i ) {
        hash_map.insert( i, static_cast<int>( i + 1 ) );
    }
}


BOOST_AUTO_TEST_CASE( hash_set )
{
    using b3dtile::HashSet;

    HashSet hash_set;

    for ( size_t i = 1000; i < 2000; ++i ) {
        hash_set.insert( i );
    }
}


BOOST_AUTO_TEST_SUITE_END()
