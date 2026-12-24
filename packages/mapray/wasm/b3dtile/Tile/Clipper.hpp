#pragma once

#include "BCollector.hpp"
#include "Analyzer.hpp"
#include "Base.hpp"
#include "../HashMap.hpp"
#include "../Vector.hpp"
#include <vector>
#include <array>
#include <algorithm>  // for min(), max(), max_element(), transform()
#include <utility>    // for move()
#include <cmath>      // for round()
#include <cassert>


namespace b3dtile {

/** @brief クリップ処理
 */
class Tile::Clipper : Base {

    /** @brief 頂点索引辞書
     */
    class IndexHashMap {

      public:
        explicit
        IndexHashMap( size_t /*max_vertices*/ ) {}

        /** @brief 頂点数を取得
         */
        size_t
        num_vertices() const
        {
            assert( old_to_new_.size() == new_to_old_.size() );
            return old_to_new_.size();
        }

        /** @brief 旧頂点索引を新頂点索引に変換
         */
        size_t
        new_index( size_t old_index )
        {
            const size_t new_index_candidate = num_vertices();

            const auto& result = old_to_new_.insert( old_index, new_index_candidate );

            const size_t new_index_actual = result.first;

            if ( result.second ) {
                // 新しい頂点が追加された
                assert( new_index_actual == new_index_candidate );
                assert( new_index_actual == new_to_old_.size() );
                new_to_old_.push_back( old_index );
            }

            return new_index_actual;
        }

        /** @brief 新頂点索引を旧頂点索引に変換
         */
        size_t
        old_index( size_t new_index ) const
        {
            assert( new_index < new_to_old_.size() );
            return new_to_old_[new_index];
        }

      private:
        HashMap<size_t>     old_to_new_;
        std::vector<size_t> new_to_old_;

    };


    /** @brief 凸多角形 (重心座標)
     */
    class Polygon {

      public:
        using position_t = std::array<real_t, DIM - 1>;
        using      vec_t = typename MatchedVector<position_t>::type;


      public:
        /** @brief 初期化
         */
        explicit
        Polygon( size_t tid )
            : vertices_{ { 0, 0 },
                         { 1, 0 },
                         { 0, 1 } },
              tid_{ tid }
        {}


        /** @brief 頂点座標の配列を参照
         */
        const std::vector<position_t>&
        vertices() const
        {
            return vertices_;
        }


        /** @brief 元の三角形インデックス
         */
        size_t tid() const { return tid_; }


        /** @brief 三角形に変換したときの三角形数
         */
        size_t
        num_triangles() const
        {
            return vertices_.size() - 2;
        }


        /** @brief 多角形を半空間で切り取る
         *
         *  dot( n, v ) + d >= 0 を満たす v が定義する空間内に多角形を切り取る。
         *
         *  @return  空になった、または失敗したとき false, それ以外のとき true
         */
        bool
        trim_by_plane( const vec_t& n,
                       real_t       d )
        {
            const size_t num_vertices = vertices_.size();
            assert( num_vertices >= 3 );

            auto dist_min = dot( n, vec_t{ vertices_[0] } ) + d;
            auto dist_max = dist_min;

            for ( size_t i = 1; i < num_vertices; ++i ) {
                const auto dist = dot( n, vec_t{ vertices_[i] } ) + d;
                dist_min = std::min( dist, dist_min );
                dist_max = std::max( dist, dist_max );
            }

            if ( dist_min >= 0 ) {
                // 多角形のすべてが半空間に含まれるので、切り取る必要はない
                return true;
            }
            else if ( dist_max <= 0 ) {
                // 多角形と半空間との重なりの面積が 0 なので空になった
                return false;
            }

            // 少なくとも 1 つの頂点が半空間の内側
            // 少なくとも 1 つの頂点が半空間の外側
            assert( (dist_min < 0) && (dist_max > 0) );

            // アルゴリズム
            //
            //  最初に次の手順で稜線 S, E を見つける。
            //
            //   1. 始点が半空間の外部で終点が半空間の非外部 (内部または境界)
            //      の稜線 S を見つける。
            //
            //   2. 始点が半空間の内部で終点が半空間の非内部 (外部または境界)
            //      の稜線 E を見つける。
            //
            //  ※ 理論上は、稜線 S, E はそれぞれ 1 つ存在するが、計算誤差で
            //     そうならない可能性がある。
            //
            //  次に空の頂点配列 V を生成し、次の手順で頂点を加える。
            //
            //   1. 稜線 S の終点が境界上でなければ、稜線 S と境界の交点を V
            //      に加える。
            //
            //   2. 稜線 S の次の稜線の始点から稜線 E の始点までの頂点を V に
            //      加える。
            //
            //   3. 稜線 E と境界の交点を V に加える。
            //

            // 始点が半空間の外部で終点が半空間の非外部の稜線 S を見つける
            size_t S_edge = num_vertices;  // 稜線 S のインデックス

            for ( size_t eid = 0; eid < num_vertices; ++eid ) {
                const size_t vi0 = edge_start_vertex_index( eid );
                const size_t vi1 = edge_end_vertex_index( eid );

                const vec_t v0 = vertices_[vi0];  // 始点
                const vec_t v1 = vertices_[vi1];  // 終点

                if ( (dot( n, v0 ) + d < 0) && (dot( n, v1 ) + d >= 0) ) {
                    // 稜線 S を見つけた
                    S_edge = eid;
                    break;
                }
            }

            if ( S_edge == num_vertices ) {
                // おそらく不変条件を満たさない多角形
                return false;
            }

            // 始点が半空間の内部で終点が半空間の非内部の稜線 E を見つける
            size_t E_edge = num_vertices;  // 稜線 E のインデックス

            for ( size_t eid = 0; eid < num_vertices; ++eid ) {
                const size_t vi0 = edge_start_vertex_index( eid );
                const size_t vi1 = edge_end_vertex_index( eid );

                const vec_t v0 = vertices_[vi0];  // 始点
                const vec_t v1 = vertices_[vi1];  // 終点

                if ( (dot( n, v0 ) + d > 0) && (dot( n, v1 ) + d <= 0) ) {
                    // 稜線 E を見つけた
                    E_edge = eid;
                    break;
                }
            }

            if ( E_edge == num_vertices ) {
                // おそらく不変条件を満たさない多角形
                return false;
            }

            // 新しい頂点配列
            std::vector<position_t> new_vertices;
            new_vertices.reserve( num_vertices + 1 );

            // S_edge の終点が境界上でなければ、S_edge と境界の交点を追加
            if ( dot( n, vec_t{ vertices_[edge_end_vertex_index( S_edge )] } ) + d != 0 ) {
                new_vertices.push_back( get_cross_point( n, d, S_edge ) );
            }

            // S_edge の次の稜線の始点から E_edge の始点までの頂点を追加
            for ( size_t vi = edge_start_vertex_index( next_edge_index( S_edge ) ) ;; vi = next_vertex_index( vi ) ) {
                new_vertices.push_back( vertices_[vi] );
                if ( vi == edge_start_vertex_index( E_edge ) ) break;
            }

            // E_edge と境界の交点を追加
            new_vertices.push_back( get_cross_point( n, d, E_edge ) );

            // 頂点を更新
            assert( (new_vertices.size() >= 3) && (new_vertices.size() <= num_vertices + 1) );
            vertices_.swap( new_vertices );

            return true;
        }


      private:
        /** @brief 境界と稜線の交点を計算
         *
         *  @pre 稜線の長さは 0 より大きく、境界と稜線は平行ではない
         */
        position_t
        get_cross_point( const vec_t& n,
                         real_t       d ,
                         size_t     eid ) const
        {
            const size_t vi0 = edge_start_vertex_index( eid );
            const size_t vi1 = edge_end_vertex_index( eid );

            // Q は始点、V は方向
            const vec_t Q_ = vertices_[vi0];
            const auto  V_ = vec_t{ vertices_[vi1] } - Q_;

            assert( norm( V_ ) > 0 );  // 事前条件

            // t = -(n . Q + d) / (n . V)
            const auto t_ = -(dot( n, Q_ ) + d) / dot( n, V_ );

            return Q_ + t_*V_;
        }


        size_t
        edge_start_vertex_index( size_t eid ) const
        {
            return eid;
        }


        size_t
        edge_end_vertex_index( size_t eid ) const
        {
            return (eid == vertices_.size() - 1) ? 0 : eid + 1;
        }


        size_t
        next_vertex_index( size_t vid ) const
        {
            return (vid == vertices_.size() - 1) ? 0 : vid + 1;
        }


        size_t
        next_edge_index( size_t eid ) const
        {
            return (eid == vertices_.size() - 1) ? 0 : eid + 1;
        }


      private:
        // 不変条件
        // - すべての頂点が同一平面上にある凸多角形 (内角 180 度未満)
        // - 頂点は 3 個以上で、順序は前面から見て反時計回り
        // - すべての稜線は 0 より長く、面積は 0 より大きい
        std::vector<position_t> vertices_;

        // 三角形インデックス
        size_t tid_;

    };


    /** @brief クリップ結果の生成
     */
    class Result {

        using triangle_t  = std::array<size_t, NUM_TRI_CORNERS>;
        using mu_coords_t = std::array<real_t, NUM_TRI_CORNERS>;


      public:
        explicit
        Result( const Clipper& clipper )
            : clipper_{ clipper },
              adata_{ clipper.adata_ }
        {
            // 新しい頂点数と三角形数
            num_vertices_  = clipper_.index_map_A_.num_vertices();
            num_triangles_ = clipper_.tri_indices_A_.size() / NUM_TRI_CORNERS;

            for ( const auto& polygon : clipper_.polygons_B_ ) {
                num_vertices_  += polygon.vertices().size();
                num_triangles_ += polygon.num_triangles();
            }

            // 新しい頂点インデックス型のバイト数
            vindex_size_ = get_index_size( num_vertices_ );

            size_t buffer_size = 0;

            // 位置配列 (POSITIONS)
            offset_positions_ = buffer_size;
            buffer_size += get_aligned<4>( DIM * sizeof( p_elem_t ) * num_vertices_ );

            // 三角形配列 (TRIANGLES)
            offset_triangles_ = buffer_size;
            buffer_size += get_aligned<4>( NUM_TRI_CORNERS * vindex_size_ * num_triangles_ );

            // 法線配列 (N_ARRAY)
            offset_n_array_ = buffer_size;
            if ( adata_.n_array ) {
                buffer_size += get_aligned<4>( DIM * sizeof( n_elem_t ) * num_vertices_ );
            }

            // テクスチャ座標配列 (TC_ARRAY)
            offset_tc_array_ = buffer_size;
            if ( adata_.tc_array ) {
                buffer_size += get_aligned<4>( NUM_TEXCOORD_COMPOS * sizeof( tc_elem_t ) * num_vertices_ );
            }

            // CustomAttribute配列 (CA_ARRAY)
            // Analyzer が境界検査済みでも、ここでも乗算桁あふれを拒否する
            offset_ca_array_ = buffer_size;
            if ( adata_.ca_array ) {
                size_t ca_bytes = 0;
                if ( checked_mul_size( adata_.ca_stride, num_vertices_, ca_bytes ) ) {
                    has_ca_array_ = true;
                    const auto stride_size = sizeof(uint32_t);
                    offset_ca_array_ += stride_size;
                    buffer_size += stride_size;
                    buffer_size += get_aligned<4>( ca_bytes );
                }
            }

            if ( adata_.load_feature_id_attribute ) {
                offset_num_fid_entries_ = buffer_size;
                buffer_size += sizeof(uint32_t);
                size_t palette_bytes = 0;
                size_t fid_idx_bytes = 0;
                if ( adata_.num_fid_entries > 0 &&
                     checked_mul_size( adata_.num_fid_entries, sizeof(uint32_t) * 2, palette_bytes ) &&
                     checked_mul_size( num_triangles_, adata_.findex_size, fid_idx_bytes ) ) {
                    has_fid_payload_ = true;
                    offset_fid_palette_ = buffer_size;
                    buffer_size += palette_bytes;
                    offset_fid_indices_ = buffer_size;
                    buffer_size += get_aligned<4>( fid_idx_bytes );
                }
            }

            // バッファを確保
            buffer_.resize( buffer_size );
        }


        /** @brief 処理を実行
         */
        void
        run()
        {
            // CA_STRIDE: JS はメタデータの stride の合計と比べて食い違うタイルの CA を捨てる。
            // タイル全体を返す経路 (Tile::clip) は元データのこの欄をそのまま渡すので、ここでも同じ値を書く
            if ( has_ca_array_ ) {
                *get_buffer_pointer<uint32_t>( offset_ca_array_ - sizeof( uint32_t ) ) = static_cast<uint32_t>( adata_.ca_stride );
            }

            // buffer に頂点属性を設定
            set_vertices_A();

            if ( adata_.vindex_size == sizeof( uint16_t ) ) {
                set_vertices_B<uint16_t>();
            }
            else {
                set_vertices_B<uint32_t>();
            }

            // buffer に頂点インデックスを設定
            if ( vindex_size_ == sizeof( uint16_t ) ) {
                set_indices_A<uint16_t>();
                set_indices_B<uint16_t>();
            }
            else {
                set_indices_A<uint32_t>();
                set_indices_B<uint32_t>();
            }

            // fid設定
            if ( adata_.load_feature_id_attribute ) {
                if ( adata_.findex_size == sizeof( uint16_t ) ) {
                    set_fid_indices<uint16_t>();
                }
                else {
                    set_fid_indices<uint32_t>();
                }
            }

            // 結果を返す
            clip_result_( static_cast<wasm_i32_t>( num_vertices_ ),
                          static_cast<wasm_i32_t>( num_triangles_ ),
                          buffer_.data() );
        }


      private:
        /** @brief A の頂点属性を buffer に設定
         */
        void
        set_vertices_A()
        {
            const auto& map = clipper_.index_map_A_;

            for ( size_t new_index = 0; new_index < map.num_vertices(); ++new_index ) {
                const size_t old_index = map.old_index( new_index );

                // POSITIONS
                copy_vertex_to_buffer<DIM>( adata_.positions,
                                            old_index,
                                            offset_positions_,
                                            new_index );

                // N_ARRAY
                if ( adata_.n_array ) {
                    copy_vertex_to_buffer<DIM>( adata_.n_array,
                                                old_index,
                                                offset_n_array_,
                                                new_index );
                }

                // TC_ARRAY
                if ( adata_.tc_array ) {
                    copy_vertex_to_buffer<NUM_TEXCOORD_COMPOS>( adata_.tc_array,
                                                                old_index,
                                                                offset_tc_array_,
                                                                new_index );
                }

                // CA_ARRAY
                if ( has_ca_array_ && adata_.load_custom_attribute ) {
                    copy_custom_attribute_to_buffer( adata_.ca_array,
                                                     old_index,
                                                     offset_ca_array_,
                                                     new_index );
                }
            }
        }


        /** @brief B の頂点属性を設定
         *
         *  @tparam ViType  旧データ (adata_) の頂点インデックス型
         */
        template<typename ViType>
        void
        set_vertices_B()
        {
            size_t dst_vindex = clipper_.index_map_A_.num_vertices();

            for ( const auto& polygon : clipper_.polygons_B_ ) {
                const auto triangle = adata_.get_triangle<ViType>( polygon.tid() );

                for ( const auto& coord : polygon.vertices() ) {
                    // 三角形 triangle の各頂属性を、重心座標 mu で補間

                    const mu_coords_t mu = { 1 - coord[0] - coord[1], coord[0], coord[1] };

                    // POSITIONS
                    interpolate_vertex_to_buffer<DIM>( triangle, mu,
                                                       adata_.positions,
                                                       offset_positions_,
                                                       dst_vindex );

                    // N_ARRAY
                    if ( adata_.n_array ) {
                        interpolate_vertex_to_buffer<DIM>( triangle, mu,
                                                           adata_.n_array,
                                                           offset_n_array_,
                                                           dst_vindex );
                    }

                    // TC_ARRAY
                    if ( adata_.tc_array ) {
                        interpolate_vertex_to_buffer<NUM_TEXCOORD_COMPOS>( triangle, mu,
                                                                           adata_.tc_array,
                                                                           offset_tc_array_,
                                                                           dst_vindex );
                    }

                    // CA_ARRAY
                    if ( has_ca_array_ && adata_.load_custom_attribute ) {
                        // 要素の型が分からず補間できないので、重みが最大の角の値を使う
                        const auto nearest = std::max_element( mu.begin(), mu.end() ) - mu.begin();
                        copy_custom_attribute_to_buffer( adata_.ca_array,
                                                         triangle[nearest],
                                                         offset_ca_array_,
                                                         dst_vindex );
                    }

                    ++dst_vindex;
                }
            }
        }


        /** @brief A の頂点インデックスを設定
         *
         *  @tparam ViType  新データの頂点インデックス型
         */
        template<typename ViType>
        void
        set_indices_A()
        {
            const auto& src = clipper_.tri_indices_A_;
            const auto  dst = get_buffer_pointer<ViType>( offset_triangles_ );

            std::transform( src.begin(), src.end(), dst,
                            []( size_t i ) { return static_cast<ViType>( i ); } );
        }


        /** @brief B の頂点インデックスを設定
         *
         *  @tparam ViType  新データの頂点インデックス型
         */
        template<typename ViType>
        void
        set_indices_B()
        {
            const size_t dst_start = clipper_.tri_indices_A_.size();
            auto dst = get_buffer_pointer<ViType>( offset_triangles_ ) + dst_start;

            size_t vindex = clipper_.index_map_A_.num_vertices();

            for ( const auto& polygon : clipper_.polygons_B_ ) {
                const size_t num_corners = polygon.vertices().size();

                for ( size_t ci = 2; ci < num_corners; ++ci ) {
                    *dst++ = static_cast<ViType>( vindex );
                    *dst++ = static_cast<ViType>( vindex + ci - 1 );
                    *dst++ = static_cast<ViType>( vindex + ci );
                }

                vindex += num_corners;
            }
        }


        /** @brief バッファの先頭から byte_offset の EType* ポインタを取得
         */
        template<typename EType>
        EType*
        get_buffer_pointer( size_t byte_offset )
        {
            void* const addr = buffer_.data() + byte_offset;
            return static_cast<EType*>( addr );
        }


        /** @brief 頂点属性を buffer_ にコピー
         */
        template<size_t NumElems, typename EType>
        void
        copy_vertex_to_buffer( const EType* src_array,
                               size_t       src_index,
                               size_t       dst_offset,
                               size_t       dst_index )
        {
            const auto src = src_array + NumElems * src_index;
            const auto dst = get_buffer_pointer<EType>( dst_offset ) + NumElems * dst_index;

            for ( size_t ei = 0; ei < NumElems; ++ei ) {
                dst[ei] = src[ei];
            }
        }

        void
        copy_custom_attribute_to_buffer( const ca_elem_t* src_array,
                                         size_t           src_index,
                                         size_t           dst_offset,
                                         size_t           dst_index )
        {
            const auto src = src_array + adata_.ca_stride * src_index;
            const auto dst = get_buffer_pointer<ca_elem_t>( dst_offset ) + adata_.ca_stride * dst_index;

            for ( size_t ei = 0; ei < adata_.ca_stride; ++ei ) {
                dst[ei] = src[ei];
            }
        }


        /** @brief 頂点属性を補間し buffer_ にコピー
         */
        template<size_t NumElems, typename EType>
        void
        interpolate_vertex_to_buffer( const triangle_t& triangle,
                                      const mu_coords_t&      mu,
                                      const EType* src_array,
                                      size_t       dst_offset,
                                      size_t       dst_index )
        {
            using std::round;

            const auto dst = get_buffer_pointer<EType>( dst_offset ) + NumElems * dst_index;

            for ( size_t ei = 0; ei < NumElems; ++ei ) {
                real_t value = 0;  // ei 要素の補間値

                for ( size_t ci = 0; ci < NUM_TRI_CORNERS; ++ci ) {
                    const auto& vi = triangle[ci];
                    value += mu[ci] * src_array[NumElems * vi + ei];
                }

                // 法線のときの長さの正規化は省略
                dst[ei] = static_cast<EType>( round( value ) );
            }
        }


        template<typename FiType>
        void
        set_fid_indices()
        {
            auto buffer = get_buffer_pointer<uint32_t>( offset_num_fid_entries_ );

            // NUM_FID_ENTRIES
            buffer[0] = has_fid_payload_ ? adata_.num_fid_entries : 0;

            if ( !has_fid_payload_ || adata_.num_fid_entries == 0 ) {
                return;
            }

            // FID_PALETTE
            const size_t palette_size = adata_.num_fid_entries * 2 * sizeof(uint32_t);
            memcpy( &buffer[1], &adata_.fid_palette[0], palette_size );

            auto src_fid_indices = static_cast<const FiType*>( adata_.fid_indices );
            auto dst_fid_indices = get_buffer_pointer<FiType>( offset_fid_indices_ );

            size_t num_triangle_a = clipper_.tri_indices_A_.size() / NUM_TRI_CORNERS;
            for ( size_t tid = 0; tid < num_triangle_a; ++tid ) {
                const size_t old_tid = clipper_.tid_map_A_.at( tid );
                dst_fid_indices[tid] = src_fid_indices[old_tid];
            }

            size_t tid_b = num_triangle_a;
            for ( const auto& polygon : clipper_.polygons_B_ ) {
                const auto old_tid = polygon.tid();
                for ( size_t i = 0; i < polygon.num_triangles(); ++i ) {
                    dst_fid_indices[tid_b] = src_fid_indices[old_tid];
                    ++tid_b;
                }
            }
        }


      private:
        const Clipper& clipper_;
        const Analyzer&  adata_;

        size_t num_vertices_;
        size_t num_triangles_;
        size_t vindex_size_;

        size_t offset_positions_;
        size_t offset_triangles_;
        size_t offset_n_array_;
        size_t offset_tc_array_;
        size_t offset_ca_array_;
        size_t offset_num_fid_entries_;
        size_t offset_fid_palette_;
        size_t offset_fid_indices_;
        bool has_ca_array_ = false;
        bool has_fid_payload_ = false;

        std::vector<byte_t> buffer_;

    };


  public:
    /** @brief 初期化
     *
     *  adata は参照のみを保持すること注意すること。
     */
    Clipper( const Analyzer&   adata,
             const rect_t& clip_rect );


    /** @brief クリップ処理を実行
     *
     *  タイルのポリゴンをクリッピングする。
     *
     *  結果は setup_javascript_functions() の clip_result パラメータに指定した
     *  関数を呼び出して通知する。
     */
    void run();


  private:
    /** @brief 基本情報を収集
     *
     *  以下のメンバー変数を設定する。
     *
     *  - index_map_A_
     *  - tri_indices_A_
     *  - polygons_B_
     *
     *  @tparam ViType  旧データの頂点インデックス型
     *  @tparam TiType  旧データの三角形インデックス型
     *
     *  @return tblock_table の値が三角形の範囲に収まるとき true
     */
    template<typename ViType,
             typename TiType>
    bool
    collect_polygons()
    {
        for ( const auto& bindex : bcollect_.collected_tblocks ) {
            if ( bindex >= bcollect_.num_tblocks ) {
                return false;
            }

            const size_t b_tid = get_tblock_table_item<TiType>( bindex );
            const size_t e_tid = (bindex == bcollect_.num_tblocks - 1) ?
                                 adata_.num_triangles :
                                 get_tblock_table_item<TiType>( bindex + 1 );

            // tblock_table は非減少で num_triangles 以下でなければならない。
            // 降順の値を許すと tid != e_tid が成立し続けて triangles を読み過ぎる
            if ( b_tid > e_tid || e_tid > adata_.num_triangles ) {
                return false;
            }

            for ( size_t tid = b_tid; tid != e_tid; ++tid ) {
                if ( !add_triangle<ViType>( tid ) ) {
                    return false;
                }
            }
        }

        return true;
    }


    /** @brief tblock_table[index] を取得
     *
     *  @tparam ViType  旧データの三角形インデックス型
     *
     *  @param index  ブロックインデックス
     */
    template<typename TiType>
    size_t
    get_tblock_table_item( size_t index ) const
    {
        assert( adata_.tindex_size == sizeof( TiType ) );

        return static_cast<const TiType*>( bcollect_.tblock_table )[index];
    }


    /** @brief 三角形を取得
     *
     *  @tparam ViType  旧データの頂点インデックス型
     *
     *  @param tid  三角形インデックス
     */
    template<typename ViType>
    Triangle
    get_triangle( size_t tid ) const
    {
        assert( adata_.vindex_size == sizeof( ViType ) );

        return Triangle{ static_cast<const ViType*>( adata_.triangles ), tid };
    }


    /** @brief 三角形を追加
     *
     *  @tparam ViType  旧データの頂点インデックス型
     *
     *  @param tid  三角形インデックス
     *
     *  @return 3 頂点すべての索引が adata_.num_vertices 未満のとき true
     */
    template<typename ViType>
    bool
    add_triangle( size_t tid )
    {
        const Triangle triangle = get_triangle<ViType>( tid );

        // is_inside/is_outside は old_index のまま adata_.positions を読むため、
        // 範囲外だと無関係なヒープを読んで出力頂点に混ぜてしまう (隣接ヒープの情報漏えい)。
        for ( const auto& old_index : triangle.ref_corners() ) {
            if ( old_index >= adata_.num_vertices ) {
                return false;
            }
        }

        if ( is_inside( triangle ) ) {
            // triangle は完全に clip_rect_ の内側
            // 読むのは feature ID を出すときだけ (set_fid_indices)。既定の設定で三角形ごとに確保しない
            if ( adata_.load_feature_id_attribute ) {
                tid_map_A_.push_back( tid );
            }

            for ( const auto& old_index : triangle.ref_corners() ) {
                tri_indices_A_.emplace_back( index_map_A_.new_index( old_index ) );
            }
        }
        else {
            if ( is_outside( triangle ) ) {
                // triangle は完全に clip_rect_ の外側
                // (何も追加しない)
            }
            else {
                // それ以外の三角形
                add_clipped_polygon( triangle, tid );
            }
        }

        return true;
    }


    /** @brief triangle が clip_rect_ の完全に内側か？
     */
    bool
    is_inside( const Triangle& triangle ) const
    {
        const auto corner_flags = get_corner_flags( triangle );

        auto flags = 0;  // 全ビット 0 で初期化

        for ( size_t ci = 0; ci < NUM_TRI_CORNERS; ++ci ) {
            flags |= corner_flags[ci];
        }

        // ビット論理和が 0 のとき、完全に内側
        return flags == 0;
    }


    /** @brief triangle が clip_rect_ の完全に外側か？
     */
    bool
    is_outside( const Triangle& triangle ) const
    {
        const auto corner_flags = get_corner_flags( triangle );

        auto flags = static_cast<unsigned>( -1 );  // 全ビット 1 で初期化

        for ( size_t ci = 0; ci < NUM_TRI_CORNERS; ++ci ) {
            flags &= corner_flags[ci];
        }

        // ビット論理積が 0 以外のとき、完全に外側
        return flags != 0;
    }


    /** @brief 三角形の内外判定フラグを取得
     *
     *  資料 LargeScale3DScene の「三角形の内外判定方法」を参照
     */
    std::array<unsigned, NUM_TRI_CORNERS>
    get_corner_flags( const Triangle& triangle ) const
    {
        std::array<unsigned, NUM_TRI_CORNERS> corner_flags;

        for ( size_t ci = 0; ci < NUM_TRI_CORNERS; ++ci ) {
            const auto  vi = triangle.get_vertex_index( ci );
            const auto pos = adata_.get_position<real_t>( vi );

            unsigned flag = 0;

            for ( int ai = 0; ai < DIM; ++ai ) {
                const unsigned lout = (pos[ai] <  clip_rect_.lower[ai]) ? 1 : 0;
                const unsigned uout = (pos[ai] >= clip_rect_.upper[ai]) ? 2 : 0;
                flag += (lout + uout) << (2 * ai);
            }

            corner_flags[ci] = flag;
        }

        return corner_flags;
    }


    /** @brief クリッピングされた多角形を追加
     *
     *  資料 LargeScale3DScene の「三角形のクリッピング」を参照
     */
    void
    add_clipped_polygon( const Triangle& triangle,
                         size_t               tid )
    {
        using vec3_t = Vector<real_t, DIM>;
        using vec2_t = Polygon::vec_t;

        // 三角形の各角の位置ベクトル
        std::array<vec3_t, NUM_TRI_CORNERS> tri_points;

        for ( size_t ci = 0; ci < NUM_TRI_CORNERS; ++ci ) {
            const auto  vi = triangle.get_vertex_index( ci );
            tri_points[ci] = adata_.get_position<real_t>( vi );
        }

        Polygon polygon{ tid };

        // 計算と変数名は資料を参照
        for ( int ai = 0; ai < DIM; ++ai ) {
            const auto& a = tri_points;

            { // クリップ ai 軸下限から正に向かう半空間により切り取る
                const auto n =  vec3_t::basis( ai );
                const auto d = -clip_rect_.lower[ai];

                const auto n_ = vec2_t{ dot( a[1] - a[0], n ),
                                        dot( a[2] - a[0], n ) };

                if ( n_ != vec2_t::zero() ) {
                    const auto d_ = dot( n, a[0] ) + d;
                    if ( !polygon.trim_by_plane( n_, d_ ) ) {
                        return;
                    }
                }
            }

            { // クリップ ai 軸上限から負に向かう半空間により切り取る
                const auto n = -vec3_t::basis( ai );
                const auto d =  clip_rect_.upper[ai];

                const auto n_ = vec2_t{ dot( a[1] - a[0], n ),
                                        dot( a[2] - a[0], n ) };

                if ( n_ != vec2_t::zero() ) {
                    const auto d_ = dot( n, a[0] ) + d;
                    if ( !polygon.trim_by_plane( n_, d_ ) ) {
                        return;
                    }
                }
            }
        }

        polygons_B_.emplace_back( std::move( polygon ) );
    }


  private:
    const Analyzer& adata_;
    BCollector   bcollect_;

    // 変換済みクリップ直方体
    rect_t clip_rect_;

    // クリッピングなし部分の情報
    IndexHashMap          index_map_A_;  // 旧頂点索引 <-> 新頂点索引
    std::vector<size_t> tri_indices_A_;  // 新頂点索引による三角形リスト
    std::vector<size_t> tid_map_A_; // 新tid -> 旧tid (新tid は tri_indices_A_ の三角形番号なので 0 から連続)

    // クリッピングあり部分の情報
    std::vector<Polygon> polygons_B_;  // 重心座標で表現した凸多角形

};

} // namespace b3dtile
