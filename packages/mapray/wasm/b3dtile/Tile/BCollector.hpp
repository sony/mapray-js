#pragma once

#include "Base.hpp"
#include "Analyzer.hpp"
#include "../HashSet.hpp"
#include <vector>
#include <cassert>


namespace b3dtile {

/** @brief 三角形ブロックの収集
 *
 *  clip_rect と交差するノードの三角形ブロックを収集する。
 *
 *  run() を実行した後に、以下のメンバー変数にアクセスできる。ただし構築子に
 *  与えた adata の参照先は存続していなければならない。
 *
 *   - num_tblocks
 *   - tblock_table
 *   - collected_tblocks
 *
 *  num_tblocks と tblock_table は基本的に adata の同名メンバーと同じ意味で
 *  あるが、ツリーが存在しないデータでも 0 または 1 個のブロックが存在するか
 *  のように設定される。
 *
 *  collected_tblocks は収集した三角形ブロックのインデックス (重複しない) の
 *  リストである。
 *
 *  信頼できないタイルに対し、ツリーの走査が root_node の領域を出ないこと、
 *  収集するブロックインデックスが num_tblocks 未満であることを検査する。
 *  検査に失敗したときは traverse_ok が false になる。
 */
class Tile::BCollector : Base {

  public:
    /** @brief 初期化
     *
     *  adata は参照のみを保持すること注意すること。
     */
    BCollector( const Analyzer&   adata,
                const rect_t& clip_rect )
        : adata_{ adata },
          clip_rect_{ clip_rect },
          num_tblocks{ 0 },
          tblock_table{ nullptr },
          traverse_ok{ true }
    {
        assert( clip_rect.is_valid_size() );
    }


    /** @brief 三角形ブロックを収集
     */
    void
    run()
    {
        if ( adata_.num_triangles == 0 ) {
            // 三角形が存在しないとき 0 ブロックにする
            num_tblocks  = 0;
            tblock_table = nullptr;
        }
        else if ( adata_.root_node ) {
            /* ツリーが存在する */

            // トラバース
            traverse_ok = traverse_branch( adata_.root_node,
                                           adata_.root_node + adata_.root_node_size,
                                           TILE_RECT,
                                           0 ) != nullptr;

            if ( !traverse_ok ) {
                // 途中まで集めたブロックは信頼できない
                collected_tblocks.clear();
            }

            // 本来のブロックを使う
            num_tblocks  = adata_.num_tblocks;
            tblock_table = adata_.tblock_table;
        }
        else {
            /* ツリーが存在しない */

            // トラバースせずに、タイルのすべての三角形を持つ仮想的な
            // 1 ブロックを作る
            collected_tblocks.push_back( 0 );

            num_tblocks = collected_tblocks.size();

            if ( adata_.tindex_size == sizeof( uint16_t ) ) {
                tblock_table_dummy_.a16[0] = 0;
                tblock_table = tblock_table_dummy_.a16;
            }
            else {
                tblock_table_dummy_.a32[0] = 0;
                tblock_table = tblock_table_dummy_.a32;
            }
        }
    }


    BCollector( const BCollector& ) = delete;
    void operator=( const BCollector& ) = delete;


  private:
    /** @brief 枝ノードをトラバース
     *
     *  @param node_data  枝ノードの先頭
     *  @param node_end   読み込みを許す領域の終端
     *  @param node_rect  枝ノードの領域
     *  @param depth      root_node からの深さ
     *
     *  @return 次の読み込みポインタ。タイルが不正なときは nullptr
     */
    const byte_t*
    traverse_branch( const byte_t* node_data,
                     const byte_t*  node_end,
                     const rect_t& node_rect,
                     size_t            depth )
    {
        TriBranch branch;

        if ( depth > MAX_TRI_TREE_DEPTH ||
             !read_tri_branch( node_data, node_end, branch ) ) {
            return nullptr;
        }

        const byte_t* cursor = branch.contents;

        for ( int w = 0; w < 2; ++w ) {
            for ( int v = 0; v < 2; ++v ) {
                for ( int u = 0; u < 2; ++u ) {
                    const int child_index = u + 2*v + 4*w;
                    const auto  node_type = get_tri_child_type( branch.children, child_index );

                    if ( node_type == TriNodeType::BRANCH ) {
                        const auto child_rect = get_child_rect( node_rect, { u, v, w } );
                        if ( child_rect.is_cross( clip_rect_ ) ) {
                            cursor = traverse_branch( cursor, branch.subtree_end, child_rect, depth + 1 );
                        }
                        else {
                            cursor = skip_branch( cursor, branch.subtree_end );
                        }
                    }
                    else if ( node_type == TriNodeType::LEAF ) {
                        const auto child_rect = get_child_rect( node_rect, { u, v, w } );
                        if ( child_rect.is_cross( clip_rect_ ) ) {
                            cursor = traverse_leaf( cursor, branch.subtree_end );
                        }
                        else {
                            cursor = skip_leaf( cursor, branch.subtree_end );
                        }
                    }
                    else if ( node_type != TriNodeType::NONE ) {
                        // 未定義のノード種類
                        return nullptr;
                    }
                    // 子ノードがないときは何もしない

                    if ( cursor == nullptr ) {
                        return nullptr;
                    }
                }
            }
        }

        // 子ノードの合計が TREE_SIZE と一致しないツリーは不正
        return (cursor == branch.subtree_end) ? cursor : nullptr;
    }


    /** @brief 枝ノードを読み飛ばし
     *
     *  @return 次の読み込みポインタ。タイルが不正なときは nullptr
     */
    const byte_t*
    skip_branch( const byte_t* node_data,
                 const byte_t*  node_end ) const
    {
        TriBranch branch;

        return read_tri_branch( node_data, node_end, branch ) ? branch.subtree_end : nullptr;
    }


    /** @brief 葉ノードをトラバース
     *
     *  @return 次の読み込みポインタ。タイルが不正なときは nullptr
     */
    const byte_t*
    traverse_leaf( const byte_t* node_data,
                   const byte_t*  node_end )
    {
        TriLeaf leaf;

        if ( !read_tri_leaf( node_data, node_end, adata_.bindex_size, leaf ) ) {
            return nullptr;
        }

        // BLOCK_INDICES
        const bool ok = (adata_.bindex_size == sizeof( uint16_t )) ?
                        get_tblock_indices<uint16_t>( leaf ) :
                        get_tblock_indices<uint32_t>( leaf );

        return ok ? leaf.leaf_end : nullptr;
    }


    /** @brief TBLOCK のインデックス配列を collected_tblocks に取得
     *
     *  @tparam BiType  三角形ブロックインデックスの型
     *
     *  @param leaf  境界検査済みの葉ノードの先頭部
     *
     *  @return すべてのインデックスが実在するブロックを指すとき true
     */
    template<typename BiType>
    bool
    get_tblock_indices( const TriLeaf& leaf )
    {
        const auto begin = get_pointer<BiType>( leaf.bindices );
        const auto   end = begin + leaf.num_blocks;

        for ( auto it = begin; it != end; ++it ) {
            const size_t bindex = *it;

            if ( bindex >= adata_.num_tblocks ) {
                // tblock_table に存在しないブロック
                return false;
            }

            if ( bindex_set_.insert( bindex ) ) {
                collected_tblocks.push_back( bindex );
            }
        }

        return true;
    }


    /** @brief 葉ノードを読み飛ばし
     *
     *  @return 次の読み込みポインタ。タイルが不正なときは nullptr
     */
    const byte_t*
    skip_leaf( const byte_t* node_data,
               const byte_t*  node_end ) const
    {
        TriLeaf leaf;

        return read_tri_leaf( node_data, node_end, adata_.bindex_size, leaf ) ? leaf.leaf_end : nullptr;
    }


  private:
    const Analyzer&  adata_;
    const rect_t clip_rect_;

    // 三角形ブロックの重複を除去するための一時情報
    HashSet bindex_set_;

    // 仮想 1 ブロック用ダミー
    union {
        uint16_t a16[1];
        uint32_t a32[1];
    } tblock_table_dummy_;


  public: // 収集結果

    // Analyzer の同名メンバーの代わりに使う
    size_t       num_tblocks;
    const void* tblock_table;  // tindex_t[]

    // 収集した三角形ブロックのインデックス
    std::vector<size_t> collected_tblocks;

    /** ツリーの境界検査に失敗したとき false。このとき収集結果は空 */
    bool traverse_ok;

};

} // namespace b3dtile
