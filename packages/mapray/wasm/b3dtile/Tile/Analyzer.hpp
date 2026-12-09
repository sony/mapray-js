#pragma once

#include "Base.hpp"
#include <array>
#include <cassert>


namespace b3dtile {

/** @brief バイナリを解析
 *
 *  構築子を実行した後に、タイル情報のメンバー変数にアクセスできる。
 *  信頼できないタイルに対し、各配列の offset+size が実データ長を超えないことを検査する。
 */
class Tile::Analyzer : Base {

    // バイナリフォーマットの情報
    static constexpr uint32_t FLAG_N_ARRAY  = (1u << 0);
    static constexpr uint32_t FLAG_TC_ARRAY = (1u << 1);
    static constexpr uint32_t FLAG_CA_ARRAY = (1u << 2);
    static constexpr uint32_t FID_DATA      = (1u << 7);
    static constexpr uint32_t FLAG_TRI_TREE = (1u << 8);


  public:
    // 要素数
    size_t    num_vertices;
    size_t   num_triangles;
    size_t num_fid_entries;
    size_t     num_tblocks;

    // インデックス型のバイト数
    size_t vindex_size;
    size_t tindex_size;
    size_t findex_size;
    size_t bindex_size;

    // 要素配列
    const p_elem_t* positions;
    const void*     triangles;  // vindex_t[]
    const n_elem_t*   n_array;  // optional
    const tc_elem_t* tc_array;  // optional
    const ca_elem_t* ca_array;  // optional

    size_t ca_stride;

    // feature ID (optional)
    const uint32_t* fid_palette;  // (num_fid_entries > 0) ⇔ fid_palette ⇔ fid_indices
    const void*     fid_indices;  // findex_t[]

    // 三角形ツリー (optional)
    const void* tblock_table;  // tindex_t[]
    const byte_t*  root_node;

    /** root_node から読み込めるバイト数 (ツリー走査の境界検査に必須) */
    size_t root_node_size;

    // 読み込みオプション
    const bool load_custom_attribute;
    const bool load_feature_id_attribute;

    /** 境界検査に失敗したとき false。このとき CA/FID は無効化済み */
    bool parse_ok;


  public:
    /** @brief 初期化
     *
     *  @param data       タイルのバイナリーデータ
     *  @param data_size  data のバイト長 (OOB 防止に必須)
     */
    Analyzer( const byte_t* data,
              size_t  data_size,
              bool load_custom_attribute = false,
              bool load_feature_id_attribute = false ) :
        num_vertices{ 0 },
        num_triangles{ 0 },
        num_fid_entries{ 0 },
        num_tblocks{ 0 },
        vindex_size{ 0 },
        tindex_size{ 0 },
        findex_size{ 0 },
        bindex_size{ 0 },
        positions{ nullptr },
        triangles{ nullptr },
        n_array{ nullptr },
        tc_array{ nullptr },
        ca_array{ nullptr },
        ca_stride{ 0 },
        fid_palette{ nullptr },
        fid_indices{ nullptr },
        tblock_table{ nullptr },
        root_node{ nullptr },
        root_node_size{ 0 },
        load_custom_attribute{ load_custom_attribute },
        load_feature_id_attribute{ load_feature_id_attribute },
        parse_ok{ true }
    {
        if ( data == nullptr || data_size < sizeof( uint16_t ) ) {
            fail_parse();
            return;
        }

        // tree_size は OFFSET_DESCENDANTS からのワード数 (先頭の TREE_SIZE 自身を含む)
        const auto tree_size = static_cast<size_t>( ref_value<uint16_t>( data, OFFSET_DESCENDANTS ) );
        size_t tree_bytes = 0;
        if ( !checked_mul_size( WORD_SIZE, tree_size, tree_bytes ) ||
             !region_in_bounds( OFFSET_DESCENDANTS, tree_bytes, data_size ) ) {
            fail_parse();
            return;
        }

        size_t offset = OFFSET_DESCENDANTS + tree_bytes;

        // CONTENTS + num_vertices + num_triangles
        if ( !region_in_bounds( offset, 3 * sizeof( uint32_t ), data_size ) ) {
            fail_parse();
            return;
        }

        const auto contents = ref_value<uint32_t>( data, offset );
        offset += sizeof( uint32_t );
        num_vertices  = ref_value<uint32_t>( data, offset );
        offset += sizeof( uint32_t );
        num_triangles = ref_value<uint32_t>( data, offset );
        offset += sizeof( uint32_t );

        vindex_size = get_index_size( num_vertices );
        tindex_size = get_index_size( num_triangles );

        // 位置配列 (POSITIONS)
        size_t nbytes = 0;
        if ( !checked_aligned_bytes( DIM * sizeof( p_elem_t ), num_vertices, nbytes ) ||
             !consume( data, data_size, offset, nbytes, positions ) ) {
            fail_parse();
            return;
        }

        // 三角形配列 (TRIANGLES)
        if ( !checked_aligned_bytes( NUM_TRI_CORNERS * vindex_size, num_triangles, nbytes ) ||
             !consume( data, data_size, offset, nbytes, triangles ) ) {
            fail_parse();
            return;
        }

        // 法線配列 (N_ARRAY)
        if ( contents & FLAG_N_ARRAY ) {
            if ( !checked_aligned_bytes( DIM * sizeof( n_elem_t ), num_vertices, nbytes ) ||
                 !consume( data, data_size, offset, nbytes, n_array ) ) {
                fail_parse();
                return;
            }
        }

        // テクスチャ座標配列 (TC_ARRAY)
        if ( contents & FLAG_TC_ARRAY ) {
            if ( !checked_aligned_bytes( NUM_TEXCOORD_COMPOS * sizeof( tc_elem_t ), num_vertices, nbytes ) ||
                 !consume( data, data_size, offset, nbytes, tc_array ) ) {
                fail_parse();
                return;
            }
        }

        // CustomAttribute配列 (ca_stride の乗算オーバーフローと OOB を拒否)
        if ( contents & FLAG_CA_ARRAY ) {
            if ( !region_in_bounds( offset, sizeof( uint32_t ), data_size ) ) {
                fail_parse();
                return;
            }
            ca_stride = ref_value<uint32_t>( data, offset );
            offset += sizeof( uint32_t );

            if ( !checked_aligned_bytes( ca_stride, num_vertices, nbytes ) ||
                 !consume( data, data_size, offset, nbytes, ca_array ) ) {
                // CA だけ無効化して続行すると後続オフセットが不明なので全体失敗
                fail_parse();
                return;
            }
        }

        // feature ID データ (num_fid_entries による OOB read を拒否)
        if ( contents & FID_DATA ) {
            if ( !region_in_bounds( offset, sizeof( uint32_t ), data_size ) ) {
                fail_parse();
                return;
            }
            num_fid_entries = ref_value<uint32_t>( data, offset );
            offset += sizeof( uint32_t );

            findex_size = get_index_size( num_fid_entries );

            size_t palette_bytes = 0;
            if ( !checked_mul_size( num_fid_entries, 2 * sizeof( uint32_t ), palette_bytes ) ||
                 !consume( data, data_size, offset, palette_bytes, fid_palette ) ) {
                fail_parse();
                return;
            }

            if ( !checked_aligned_bytes( findex_size, num_triangles, nbytes ) ||
                 !consume( data, data_size, offset, nbytes, fid_indices ) ) {
                fail_parse();
                return;
            }
        }

        // 三角形ツリー
        if ( contents & FLAG_TRI_TREE ) {
            if ( !region_in_bounds( offset, sizeof( uint32_t ), data_size ) ) {
                fail_parse();
                return;
            }
            num_tblocks = ref_value<uint32_t>( data, offset );
            offset += sizeof( uint32_t );

            bindex_size = get_index_size( num_tblocks );

            if ( !checked_aligned_bytes( tindex_size, num_tblocks, nbytes ) ||
                 !consume( data, data_size, offset, nbytes, tblock_table ) ) {
                fail_parse();
                return;
            }

            // root_node は残り全体。空でもポインタだけ置く
            if ( offset > data_size ) {
                fail_parse();
                return;
            }
            root_node      = get_pointer<byte_t>( data, offset );
            root_node_size = data_size - offset;
        }
    }


    /** @brief 位置を取得
     */
    template<typename EType>
    std::array<EType, DIM>
    get_position( size_t vid ) const
    {
        const auto coords = positions + DIM * vid;

        std::array<EType, DIM> result;

        for ( size_t i = 0; i < DIM; ++i ) {
            result[i] = static_cast<EType>( coords[i] );
        }

        return result;
    }


    /** @brief 三角形の頂点インデックス配列を取得
     */
    template<typename ViType>
    std::array<size_t, NUM_TRI_CORNERS>
    get_triangle( size_t tid ) const
    {
        assert( vindex_size == sizeof( ViType ) );

        std::array<size_t, NUM_TRI_CORNERS> result;

        const void* const addr = static_cast<const byte_t*>( triangles ) + NUM_TRI_CORNERS * sizeof( ViType ) * tid;

        for ( size_t i = 0; i < NUM_TRI_CORNERS; ++i ) {
            result[i] = static_cast<const ViType*>( addr )[i];
        }

        return result;
    }


    Analyzer( const Analyzer& ) = delete;
    void operator=( const Analyzer& ) = delete;


  private:
    void
    fail_parse()
    {
        parse_ok = false;
        num_vertices = 0;
        num_triangles = 0;
        num_fid_entries = 0;
        num_tblocks = 0;
        ca_stride = 0;
        positions = nullptr;
        triangles = nullptr;
        n_array = nullptr;
        tc_array = nullptr;
        ca_array = nullptr;
        fid_palette = nullptr;
        fid_indices = nullptr;
        tblock_table = nullptr;
        root_node = nullptr;
        root_node_size = 0;
    }


    /** elem_bytes * count を 4 バイト整列した長さを out に返す */
    static bool
    checked_aligned_bytes( size_t elem_bytes, size_t count, size_t& out )
    {
        size_t raw = 0;
        if ( !checked_mul_size( elem_bytes, count, raw ) ) {
            return false;
        }
        out = get_aligned<4>( raw );
        // 整列で増えた分の桁あふれ
        return out >= raw;
    }


    template<typename T>
    static bool
    consume( const byte_t* data, size_t data_size, size_t& offset, size_t nbytes, const T*& out_ptr )
    {
        if ( !region_in_bounds( offset, nbytes, data_size ) ) {
            out_ptr = nullptr;
            return false;
        }
        out_ptr = get_pointer<T>( data, offset );
        offset += nbytes;
        return true;
    }


    static bool
    consume( const byte_t* data, size_t data_size, size_t& offset, size_t nbytes, const void*& out_ptr )
    {
        const byte_t* tmp = nullptr;
        if ( !consume( data, data_size, offset, nbytes, tmp ) ) {
            out_ptr = nullptr;
            return false;
        }
        out_ptr = tmp;
        return true;
    }

};

} // namespace b3dtile
