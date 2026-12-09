#pragma once

#include "Base.hpp"
#include <cassert>


namespace b3dtile {

/** @brief 三角形ツリーのノード
 *
 *  ノードは [data, end) の領域に収まっていなければならない。信頼できないタイル
 *  のためにこの領域を出る読み込みを拒否し、拒否したことを is_valid() で伝える。
 */
class Tile::TriNode : Base {

  public:
    /** @brief 初期化 (最上位ノード)
     *
     *  @param data  最上位ノードの先頭
     *  @param size  data から読み込めるバイト数
     */
    TriNode( const byte_t* data,
             size_t        size )
        : type_{ TriNodeType::BRANCH },
          data_{ data },
          end_{ data + size },
          valid_{ true } {}


    /** @brief ノードを読めたか
     *
     *  タイルが不正で境界検査に失敗したとき false。このとき種類とデータは
     *  意味を持たない。
     */
    bool
    is_valid() const { return valid_; }


    bool
    is_none() const { return type_ == TriNodeType::NONE; }


    bool
    is_branch_type() const { return type_ == TriNodeType::BRANCH; }


    bool
    is_leaf_type() const { return type_ == TriNodeType::LEAF; }


    /** @brief 子ノードを取得
     *
     *  @tparam BiType  三角形ブロックインデックスの型
     *
     *  @param cindex  子ノードのインデックス
     */
    template<typename BiType>
    TriNode
    get_child( size_t cindex ) const
    {
        assert( is_branch_type() );

        TriBranch branch;

        if ( !read_tri_branch( data_, end_, branch ) ) {
            return invalid_node();
        }

        const byte_t* cursor = branch.contents;

        // cindex より前の子を読み飛ばす
        for ( size_t i = 0; i < cindex; ++i ) {
            const auto cnode_type = get_tri_child_type( branch.children, i );

            if ( cnode_type == TriNodeType::BRANCH ) {
                TriBranch sibling;
                if ( !read_tri_branch( cursor, branch.subtree_end, sibling ) ) {
                    return invalid_node();
                }
                cursor = sibling.subtree_end;
            }
            else if ( cnode_type == TriNodeType::LEAF ) {
                TriLeaf sibling;
                if ( !read_tri_leaf( cursor, branch.subtree_end, sizeof( BiType ), sibling ) ) {
                    return invalid_node();
                }
                cursor = sibling.leaf_end;
            }
            else if ( cnode_type != TriNodeType::NONE ) {
                // 未定義のノード種類
                return invalid_node();
            }
        }

        return TriNode{ get_tri_child_type( branch.children, cindex ),
                        cursor,
                        branch.subtree_end };
    }


    /** @brief 三角形ブロックのインデックス配列を取得
     *
     *  @tparam BiType  三角形ブロックインデックスの型
     *
     *  @param[out] out  BLOCK_INDICES の位置と要素数 (成功時のみ有効)
     *
     *  @return 境界検査に成功したとき true
     */
    template<typename BiType>
    bool
    get_tblocks( TriLeaf& out ) const
    {
        assert( is_leaf_type() );

        return read_tri_leaf( data_, end_, sizeof( BiType ), out );
    }


  private:
    TriNode( TriNodeType   type,
             const byte_t* data,
             const byte_t*  end )
        : type_{ type },
          data_{ data },
          end_{ end },
          valid_{ true } {}


    static TriNode
    invalid_node()
    {
        TriNode node{ TriNodeType::NONE, nullptr, nullptr };
        node.valid_ = false;
        return node;
    }


  private:
    TriNodeType   type_;
    const byte_t* data_;
    const byte_t*  end_;  // data_ から読み込める領域の終端
    bool         valid_;

};

} // namespace b3dtile
