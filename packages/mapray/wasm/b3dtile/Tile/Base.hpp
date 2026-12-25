#pragma once

#include "../Tile.hpp"
#include "../Rect.hpp"
#include <algorithm>
#include <array>
#include <limits>
#include <cstdint>   // for int8_t, uint8_t, uint16_t, uint32_t
#include <cstddef>   // for size_t


namespace b3dtile {

/** @brief 共通に使う実装用クラス
 *
 *  private 継承して簡単にアクセスできる。
 */
class Tile::Base {

  public:

    using   size_t = std::size_t;
    using   int8_t = std::int8_t;
    using uint16_t = std::uint16_t;
    using uint32_t = std::uint32_t;


    /** @brief 1 つの三角形の頂点数
     */
    static constexpr size_t NUM_TRI_CORNERS = 3;


    /** @brief テクスチャ座標の要素数
     */
    static constexpr size_t NUM_TEXCOORD_COMPOS = 2;


    /** @brief DESCENDANTS フィールドの先頭データからの位置
     */
    static constexpr size_t OFFSET_DESCENDANTS = 0;


    /** @brief ノードサイズの単位
     *
     *  TREE_SIZE の 1 単位のバイト数
     */
    static constexpr size_t WORD_SIZE = 4;


    // VINDEX, TINDEX, BINDEX のサイズを判定する値
    static constexpr size_t INDEX_SIZE_BORDER = 65536;  // 2^16


    /** @brief 三角形ツリーのノード種類
     *
     *  枝ノードの CHILDREN が持つ 2 ビットの値。
     */
    enum class TriNodeType {
        NONE   = 0,
        BRANCH = 1,
        LEAF   = 2,
    };


    /** @brief 三角形ツリーの深度上限
     *
     *  タイルの位置は 16 ビット格子 (p_elem_t) なので、正常なタイルの枝がこの深
     *  さを超えることはない。細工されたツリーの再帰でスタック (STACK_SIZE は
     *  32KB) を食い潰さないための上限。
     */
    static constexpr size_t MAX_TRI_TREE_DEPTH = 24;


    /** @brief 実数型
     */
    using real_t = float;


    /** @brief 直方体の型
     */
    using rect_t = Rect<real_t, DIM>;


    /** @brief タイルの位置要素の型
     */
    using p_elem_t = std::uint16_t;


    /** @brief タイルの法線要素の型
     */
    using n_elem_t = std::int8_t;


    /** @brief タイルのテクスチャ座標要素の型
     */
    using tc_elem_t = std::uint16_t;


    /** @brief タイルのCustomAttribute要素の型
     */
    using ca_elem_t = std::uint8_t;


    /** @brief タイル全体の直方体 (ALCS)
     */
    static constexpr rect_t TILE_RECT = rect_t::create_cube( { 0, 0, 0 }, 1 );


    /** @brief ALCS から正規化 uint16 座標への変換係数
     */
    template<typename Type = real_t>
    static constexpr auto ALCS_TO_U16 = static_cast<Type>( std::numeric_limits<p_elem_t>::max() );


    /** @brief 三角形 (頂点インデックス)
     */
    class Triangle {

      public:
        /** @brief 初期化
         *
         *  @param triangles  三角形配列 (頂点インデックス配列)
         *  @param tid        三角形インデックス
         */
        template<typename VIndex>
        Triangle( const VIndex* triangles,
                  size_t              tid )
        {
            auto src = triangles + NUM_TRI_CORNERS * tid;

            std::copy( src, src + NUM_TRI_CORNERS, corners_.begin() );
        }


        /** @brief 角 cid の頂点インデックスを取得
         */
        size_t
        get_vertex_index( size_t cid ) const
        {
            return corners_[cid];
        }


        /** @brief 頂点インデックスの配列を参照
         */
        const auto&
        ref_corners() const
        {
            return corners_;
        }


      private:
        // 三角形の角 (頂点インデックス配列)
        std::array<size_t, NUM_TRI_CORNERS> corners_;

    };


    /** @brief 要素数からそのインデックス型のサイズを取得
     */
    static constexpr size_t
    get_index_size( size_t count )
    {
        return (count > INDEX_SIZE_BORDER) ? sizeof( uint32_t ) : sizeof( uint16_t );
    }


    /** @brief オブジェクトのポインタを取得
     *
     *  data から offset の位置の Type 型オブジェクトのポインタを取得する。
     */
    template<typename Type>
    static const Type*
    get_pointer( const byte_t* data,
                 size_t      offset = 0 )
    {
        return reinterpret_cast<const Type*>( data + offset );
    }


    /** @brief 値を読み込む
     *
     *  cursor の位置の Type 型の値を取得する。
     *  cursor に Type のサイズを加える。
     */
    template<typename Type>
    static Type
    read_value( const byte_t*& cursor )
    {
        const auto value = *reinterpret_cast<const Type*>( cursor );

        cursor += sizeof( Type );

        return value;
    }


    /** @brief 値の参照を取得
     *
     *  data から offset の位置の Type 型の値の参照を取得する。
     */
    template<typename Type>
    static const Type&
    ref_value( const byte_t* data,
               size_t      offset = 0 )
    {
        return *reinterpret_cast<const Type*>( data + offset );
    }


    /** @brief pos を N バイトアライメント
     */
    template<size_t N, typename Type>
    static Type
    get_aligned( const Type& pos )
    {
        return static_cast<Type>( (pos + N - 1) / N * N );
    }


    /** @brief size_t 乗算の桁あふれ検査
     *
     *  @return 桁あふれ無しなら true で out = a * b
     */
    static bool
    checked_mul_size( size_t a, size_t b, size_t& out )
    {
        if ( a != 0 && b > std::numeric_limits<size_t>::max() / a ) {
            return false;
        }
        out = a * b;
        return true;
    }


    /** @brief [offset, offset+nbytes) が data_size 内か
     */
    static bool
    region_in_bounds( size_t offset, size_t nbytes, size_t data_size )
    {
        return nbytes <= data_size && offset <= data_size - nbytes;
    }


    /** @brief [begin, begin+nbytes) が [begin, end) 内か
     */
    static bool
    region_in_bounds( const byte_t* begin, const byte_t* end, size_t nbytes )
    {
        return begin <= end && nbytes <= static_cast<size_t>( end - begin );
    }


    /** @brief 三角形ツリーの枝ノードの先頭部
     *
     *  @see read_tri_branch()
     */
    struct TriBranch {
        unsigned      children;     // 子ノード種類のビット列 (2 ビット × 8)
        const byte_t* contents;     // 最初の子ノードの位置
        const byte_t* subtree_end;  // 枝ノード全体の終端
    };


    /** @brief 三角形ツリーの葉ノードの先頭部
     *
     *  @see read_tri_leaf()
     */
    struct TriLeaf {
        size_t        num_blocks;  // BLOCK_INDICES の要素数
        const byte_t* bindices;    // BLOCK_INDICES の位置
        const byte_t* leaf_end;    // 葉ノード全体の終端
    };


    /** @brief 枝ノードの先頭部を読む
     *
     *  ノードの先頭部と TREE_SIZE が示す部分木の全体が [node_data, node_end) に
     *  収まることを確認する。タイルの値だけを頼りにカーソルを進めないための入口。
     *
     *  @param[out] out  読み込んだ先頭部 (成功時のみ有効)
     *
     *  @return 検査に成功したとき true
     */
    static bool
    read_tri_branch( const byte_t* node_data,
                     const byte_t*  node_end,
                     TriBranch&          out )
    {
        // TREE_SIZE + CHILDREN
        if ( !region_in_bounds( node_data, node_end, 2 * sizeof( uint16_t ) ) ) {
            return false;
        }

        const byte_t* cursor = node_data;

        size_t         tree_size = read_value<uint16_t>( cursor );
        const unsigned children  = read_value<uint16_t>( cursor );

        if ( tree_size == 0 ) {
            // TREE_SIZE_EX
            if ( !region_in_bounds( cursor, node_end, sizeof( uint32_t ) ) ) {
                return false;
            }
            tree_size = read_value<uint32_t>( cursor );
        }

        size_t subtree_bytes = 0;
        if ( !checked_mul_size( WORD_SIZE, tree_size, subtree_bytes ) ) {
            return false;
        }

        // 部分木は少なくとも自身の先頭部を含み、node_end を超えない
        if ( subtree_bytes < static_cast<size_t>( cursor - node_data ) ||
             !region_in_bounds( node_data, node_end, subtree_bytes ) ) {
            return false;
        }

        out.children    = children;
        out.contents    = cursor;
        out.subtree_end = node_data + subtree_bytes;

        return true;
    }


    /** @brief 葉ノードの先頭部を読む
     *
     *  NUM_BLOCKS と、それが示す BLOCK_INDICES の全体が [node_data, node_end) に
     *  収まることを確認する。
     *
     *  @param bindex_size  三角形ブロックインデックスのバイト数
     *  @param[out] out     読み込んだ先頭部 (成功時のみ有効)
     *
     *  @return 検査に成功したとき true
     */
    static bool
    read_tri_leaf( const byte_t* node_data,
                   const byte_t*  node_end,
                   size_t      bindex_size,
                   TriLeaf&            out )
    {
        // NUM_BLOCKS
        if ( !region_in_bounds( node_data, node_end, sizeof( uint32_t ) ) ) {
            return false;
        }

        const byte_t* cursor = node_data;

        const size_t num_blocks = read_value<uint32_t>( cursor );

        // BLOCK_INDICES
        size_t index_bytes = 0;
        if ( !checked_mul_size( bindex_size, num_blocks, index_bytes ) ) {
            return false;
        }

        const size_t aligned_bytes = get_aligned<4>( index_bytes );

        if ( aligned_bytes < index_bytes ||
             !region_in_bounds( cursor, node_end, aligned_bytes ) ) {
            return false;
        }

        out.num_blocks = num_blocks;
        out.bindices   = cursor;
        out.leaf_end   = cursor + aligned_bytes;

        return true;
    }


    /** @brief 子ノードの種類を取得
     *
     *  @param children  枝ノードの CHILDREN
     *  @param cindex    子ノードのインデックス
     */
    static TriNodeType
    get_tri_child_type( unsigned children,
                        size_t    cindex )
    {
        return static_cast<TriNodeType>( (children >> (2 * cindex)) & 0b11u );
    }


    /** @brief 子ノードの領域を取得
     */
    template<typename T>
    static constexpr Rect<T, DIM>
    get_child_rect( const Rect<T, DIM>&          parent,
                    const std::array<int, DIM>& whiches )
    {
        Rect<T, DIM> rect;

        for ( size_t i = 0; i < DIM; ++i ) {
            const T hsize = (parent.upper[i] - parent.lower[i]) / 2;

            rect.lower[i] = parent.lower[i] + static_cast<T>( whiches[i] ) * hsize;
            rect.upper[i] = rect.lower[i] + hsize;
        }

        return rect;
    }


    /** @brief 子ノードの領域を取得
     */
    template<typename T>
    static constexpr Rect<T, DIM>
    get_child_rect( const Rect<T, DIM>& parent,
                    size_t              cindex )
    {
        Rect<T, DIM> rect;

        for ( size_t i = 0; i < DIM; ++i ) {
            const T    hsize = (parent.upper[i] - parent.lower[i]) / 2;
            const auto coord = static_cast<T>( (cindex >> i) & 1u );

            rect.lower[i] = parent.lower[i] + coord * hsize;
            rect.upper[i] = rect.lower[i] + hsize;
        }

        return rect;
    }

};

} // namespace b3dtile
