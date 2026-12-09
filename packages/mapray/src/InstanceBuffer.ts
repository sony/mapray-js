import GLEnv from "./GLEnv";
import Mesh from "./Mesh";
import CullViews from "./CullViews";
import GeoMath from "./GeoMath";
import type { Matrix, Vector3, Vector4 } from "./GeoMath";
import LodHistogram from "./LodHistogram";
import Device from "./gpu/Device";
import GpuBuffer from "./gpu/GpuBuffer";
import type RenderPipeline from "./gpu/RenderPipeline";


/**
 * インスタンス属性バッファ (`InstancedMeshNode` のインスタンス描画および LOD・カリング管理クラス)
 *
 * CPU 側のマスタ配列を正とし、書き込み API は配列を更新してダブルバッファされた両マスタ VBO の未転送範囲
 * (インスタンス番号の `[min, max)`) を広げる。フレーム内で初めてマスタ VBO から描画する際に、次に使用する
 * VBO の未転送範囲のみを 1 回の `bufferSubData` で転送して VBO をスワップする ({@link beginFrame} がフレームあたり 1 回呼ばれていれば、描画中の VBO へ上書きされることはない)。
 * パッキング済み VBO から描画するフレームではマスタ VBO への転送は行わない。
 *
 * 1 インスタンスあたりのレコードレイアウトはインターリーブされた `64 + 16 × (属性スロット数)` バイト (`INSTANCE_ATTRIB_NAMES` の表を参照)。
 * カスタム属性スロットの配置は {@link InstanceBuffer.createLayout} によって決定される。名前付き属性の値は属性ごとの配列 (1 インスタンスあたり `size` 要素) を正とし、
 * レコード内の属性スロットへは、パッキング時・マスタ VBO への転送時・{@link data} の参照時に展開される。
 *
 * {@link pack} は各インスタンスについてスクリーン空間誤差に基づき LOD レベル ({@link setLevels}) を選択し、非表示 ({@link setVisible})・
 * パーツを持たないレベル・いずれのビュー (メインカメラおよびシャドウカスケード、{@link CullViews}) にも入らないインスタンスを除外したうえで、
 * 先頭 `count` 個のうち描画対象となるインスタンスのレコードをレベル (バケット) 単位で連続領域にパッキングし、パッキング用のダブルバッファ VBO へ転送する。
 * レベル `i` のレコードはこの VBO 内の連続領域に、メインカメラに入るもの ({@link bucketCount} 個)、シャドウカスケードのみに入るものの順で配置される
 * (合計 {@link bucketShadowCount} 個)。{@link vertexBinding} に `bucket` を指定すると、該当範囲の先頭の頂点バッファと位置を返す。
 * パッキングされたレコードには、インスタンスごとの LOD 情報 (スクリーン空間誤差・LOD ブレンド係数・レベル番号・クロスフェード係数) が書き込まれる。
 * {@link InstanceBuffer.LodInput.fade_frames} が正の場合、LOD レベルが切り替わったインスタンスは指定フレーム数の間、
 * 遷移前のレベルのレコードもメインパス専用のレコードとして該当レベル領域の先頭手前に配置される ({@link bucketFadeCount})。
 * レベル数が 1 で全インスタンスをメインカメラで描画し、かつシェーダフックが LOD 情報を参照しない ({@link InstanceBuffer.LodInput.fresh_lod} が `false`) 場合は
 * パッキングを行わず、マスタ VBO から直接描画する (マスタ配列は変更しない)。
 *
 * @internal
 */
class InstanceBuffer {

    /** カスタム属性スロットを除いた 1 インスタンスあたりの基本バイト数 */
    static readonly BASE_BYTES = 64;

    /** カスタム属性スロット数の上限 (1 スロットあたり vec4 頂点属性 1 ロケーションを使用) */
    static readonly MAX_ATTRIBUTE_SLOTS = 2;

    /** LOD レベル数の上限 (レベル番号を Int8 で返却するため) */
    static readonly MAX_LEVELS = 127;

    private readonly _layout: InstanceBuffer.Layout;

    // 1 インスタンスのバイト数と 4 バイト単位の要素数
    private readonly _byte_stride: number;

    private readonly _float_stride: number;

    private _capacity: number;

    private _count: number;

    private _f32: Float32Array;

    private _u8: Uint8Array;

    // color の 4 バイトは NaN の並びになり得て、Float32Array を通すとエンジンが NaN の bit を書き換えることがある。写すときはこれを使う
    private _u32: Uint32Array;

    // インスタンスごとの表示 (0 は描かない)
    private _visible: Uint8Array;

    // インスタンスごとの配置 (PLACEMENT_SIZE 要素ずつ。初めて配置を書くまで空) と、変換の書き方 (PLACED_* )。
    // [_unexpanded_min, _unexpanded_max) はマスタの行をまだ配置から書いていないインスタンスがありうる範囲 (min >= max は空)
    private _placements: Float32Array;

    private _placed: Uint8Array;

    private _unexpanded_min: number;

    private _unexpanded_max: number;

    // 名前付き属性の値 (layout の宣言順、1 インスタンス size 要素ずつ。unorm8 は量子化した 8 bit) と、写すときに読む同じ領域の 4 バイト単位の見方
    // (float の NaN の bit を保つ)。[_stale_min, _stale_max) はマスタの区画が値より古いことがある範囲 (min >= max は空)
    private readonly _attribute_entries: readonly InstanceBuffer.LayoutEntry[];

    private _attribute_values: ( Float32Array | Uint8Array )[];

    private _attribute_words: ( Uint32Array | Uint8Array )[];

    private _stale_min: number;

    private _stale_max: number;

    private _glenv: GLEnv | null;

    private readonly _vbos: (GpuBuffer | null)[];

    // VBO 毎の未転送範囲 (min >= max は空)
    private readonly _pending_min: number[];

    private readonly _pending_max: number[];

    private _current: number;

    // このフレームでマスタ VBO の未転送範囲を流して交代したか ({@link beginFrame} で偽に戻す)
    private _master_ready: boolean;

    // レコードの頂点属性 (INSTANCE_ATTRIB_NAMES の順。スロットの無い属性は含まない)
    private readonly _vertex_attributes: readonly InstanceBuffer.VertexAttribute[];

    // resolveOption の結果
    private readonly _resolved = new WeakMap<RenderPipeline.Option, RenderPipeline.Option>();

    // vertexBinding が返す領域 (呼び出しごとに書き換える)
    private readonly _vertex_binding: { buffer: GpuBuffer | null, byte_offset: number };

    // --- レベル ---

    // レベルの幾何誤差 (m) とパーツを持つか (登録順)、幾何誤差の降順 (同値なら登録順) のレベル番号、最も細かいレベル (無ければ -1)
    private _level_errors: Float64Array;

    private _level_drawn: Uint8Array;

    private _level_order: Int32Array;

    private _finest_level: number;

    // レベルごとの、視錐台判定でバウンディングスフィアのワールド空間半径に加算するマージン (m)。レベル数より後ろは最大値。全レベルの最小値と最大値
    private readonly _level_margins: Float64Array;

    private _level_margin_min: number;

    private _level_margin_max: number;

    // レベル順にパッキングしたレコード (_packed_records 個分。フェード中は capacity を超えうる) と、バケット VBO のレコード数
    private _packed_u32: Uint32Array | null;

    private _packed_u8: Uint8Array | null;

    private _packed_f32: Float32Array | null;

    private _packed_records: number;

    private _bucket_vbo_records: number;

    // インスタンスごとの直前の選択: 選択レベル (255 は未選択。ヒステリシス用)、読み出し用レベル (-1 は非描画)、スクリーン空間誤差 (Pixels)、可視ビューマスク
    private _selected: Uint8Array;

    private _read_levels: Int8Array;

    private _errors: Float32Array;

    // 選択レベルの LOD ブレンド係数 (パッキング済みレコードの LOD 属性に書き込む)
    private _blends: Float32Array;

    // LOD 切り替えのクロスフェード: 遷移前のレベル (255 は無し) と遷移開始フレーム番号。
    // _fade_out は直前のパッキングで遷移前のレベルのレコードを配置したレベル (255 は未配置) で、_fade_blends はそのレコードの LOD ブレンド係数
    private _fade_from: Uint8Array;

    private _fade_start: Float64Array;

    private _fade_out: Uint8Array;

    private _fade_blends: Float32Array;

    // 直前の選択でいずれのビューにも入らなかったか (不可視だったインスタンスのレベルは描画されていなかったため、そこからのクロスフェードは行わない)
    private _unseen: Uint8Array;

    // 直前のパッキングにクロスフェード中のインスタンスが含まれていたか (含まれていればフレーム進行ごとに再パッキングする) と、そのパッキング時のフレーム番号
    private _fading: boolean;

    private _pack_frame: number;

    private _view_masks: Uint8Array;

    // 直前の選択でヒステリシス基準としたレベル (255 は無し)。三角形予算により再選択する際も同一レベルを基準とする
    private _basis: Uint8Array;

    // _basis が先頭 _selected_count 個で _selected と一致しているか
    private _basis_is_selected: boolean;

    // 直前の選択における δ = 1 あたりのスクリーン空間誤差 (Pixels。バウンディングスフィアが無ければ NaN) と、メインカメラに入るか (1 にするのは三角形数のヒストグラムを集計したときのみ)
    private _units: Float64Array;

    private _main: Uint8Array;

    // インスタンスごとの、バウンディングスフィア中心 (_cached_center) をインスタンス行列で変換した座標 (3 要素ずつ、ノードローカル座標系) と最大拡大率の上界 (maxStretch)。
    // [_cache_min, _cache_max) は変換更新後にまだ再計算していない範囲 (min >= max は空)
    private _centers: Float64Array;

    private _stretches: Float64Array;

    private _cache_min: number;

    private _cache_max: number;

    private readonly _cached_center: Float64Array;

    // 平面判定をセル単位で枝刈りするための、_centers の XY 一様グリッド (_cell_total 個)。_cell_of は各インスタンスの所属セル番号、
    // _cell_bounds はセルごとの中心の最小 xyz・最大 xyz および最大拡大率の最小・最大。_cell_version はグリッド構築時の変換世代 (-1 は要再構築)。
    // _cell_extent は次回構築時に使用する中心の XY 範囲 (最小 x, y・最大 x, y)
    private _cell_of: Uint16Array;

    private _cell_bounds: Float64Array;

    private _cell_total: number;

    private _cell_version: number;

    private readonly _cell_extent: Float64Array;

    // セルごとの、いずれかの平面の完全に外側と確定したビューのマスクと、インスタンス個別に判定が必要な平面のビットマスク (CullViews の平面番号の bit)
    private _cell_out: Uint8Array;

    private _cell_planes: Int32Array;

    // グリッドセルによる枝刈りを行う最小インスタンス数
    private _cell_min_count: number;

    // 直前の選択でスクリーン空間誤差を遅延評価としたインスタンス (_errors が LAZY_ERROR) があるか。その誤差は読み出し時に _pack_key・_pack_scale とキャッシュ済み中心座標から算出する
    private _lazy_errors: boolean;

    private _pack_scale: number;

    // 直前の選択レベル (255 は無し) ごとの、パーツを持たない最粗レベルに確実に入るバウンディングスフィア表面までのワールド距離の下限 ÷ s (m)
    private readonly _drop_reach: Float64Array;

    // 三角形数のヒストグラムへの寄与 (初回算出まで null) と、それが直前の選択に対するものか。再パッキングしない収集ではこれを加算する
    private _contribution: LodHistogram | null;
    private _contribution_valid: boolean;

    private readonly _level_steps: LodHistogram.LevelSteps;

    // 直前の選択時の count (読み出し時はこれ以降を非描画として返す) と、インスタンスグループ全体をカリングして読み出しを空にしたか
    private _selected_count: number;

    private _discarded: boolean;

    // レベルごとのメインカメラ可視数、シャドウ込みの総数、バケット先頭オフセット、書き込みカーソル (メインカメラ用とシャドウ専用)、ビューマスクの論理和、
    // バケット先頭の手前に配置するクロスフェード元レコード数と書き込みカーソル
    private readonly _bucket_counts: Int32Array;

    private readonly _bucket_shadow_counts: Int32Array;

    private readonly _bucket_offsets: Int32Array;

    private readonly _bucket_cursors: Int32Array;

    private readonly _bucket_shadow_cursors: Int32Array;

    private readonly _bucket_view_masks: Uint8Array;

    private readonly _bucket_fade_counts: Int32Array;

    private readonly _bucket_fade_cursors: Int32Array;

    private readonly _bucket_vbos: (GpuBuffer | null)[];

    private _bucket_current: number;

    // データ・count・可視フラグ・レベル構成が変化し、カメラが同一でも再パッキングが必要か
    private _bucket_dirty: boolean;

    // 前回のパッキング時の入力キャッシュ (カメラ位置・world の 3×3・グループのビューマスク・バウンディングスフィア・マージン・平面カリング有無・焦点距離・near 距離・許容値・ヒステリシス・
    // フックが LOD 属性を参照するか・三角形数のヒストグラムを集計したか・クロスフェードのフレーム数)
    private readonly _pack_key: Float64Array;

    // 前回のパッキングで平面カリングに使用したビュー (ノードローカル座標系)。平面カリングを行わなかった場合は空
    private readonly _pack_views: CullViews;

    // レベル数が 1 で全インスタンスをメインカメラで描画する場合は、パッキングを行わずマスタ VBO から直接描画する (変更範囲のみの差分転送を維持する)
    private _pack_uses_master: boolean;

    // 描画内容の世代 (シャドウキャスタの dirty 判定用。インスタンスごとの行列をハッシュに畳み込む代わりに参照する)
    private _version: number;

    // 変換行列とインスタンス数の世代 (グループ全体のバウンディングスフィア再計算判定用。色・カスタム属性・パッキングでは増加しない)
    private _transform_version: number;


    /**
     * `layout` のレコードの頂点属性 (属性名・フォーマット・レコード内のバイト位置)
     *
     * 名前とバイト位置は `INSTANCE_ATTRIB_NAMES` の表、スロットのフォーマットは `layout.slot_types` から決まる。
     *
     * @param layout  名前付き属性の置き場所
     */
    static vertexAttributes( layout: InstanceBuffer.Layout ): readonly InstanceBuffer.VertexAttribute[]
    {
        const attributes: InstanceBuffer.VertexAttribute[] = [];
        const count = INSTANCE_FIXED_FORMATS.length + layout.slot_types.length;
        for ( let i = 0; i < count; ++i ) {
            const format = i < INSTANCE_FIXED_FORMATS.length ? INSTANCE_FIXED_FORMATS[i]
                         : layout.slot_types[i - INSTANCE_FIXED_FORMATS.length] === "unorm8" ? "unorm8x4" : "float32x4";
            attributes.push( Object.freeze( { name: INSTANCE_ATTRIB_NAMES[i], format, byte_offset: INSTANCE_ATTRIB_OFFSETS[i] } ) );
        }
        return Object.freeze( attributes );
    }


    /**
     * @param capacity  インスタンス数の上限 (1 以上の整数)
     * @param layout    名前付き属性の置き場所 (省略時は属性無し)
     */
    constructor( capacity: number, layout: InstanceBuffer.Layout = EMPTY_LAYOUT )
    {
        checkCapacity( capacity );

        this._layout = layout;
        this._byte_stride = InstanceBuffer.BASE_BYTES + 16 * layout.slot_types.length;
        this._vertex_attributes = InstanceBuffer.vertexAttributes( layout );
        this._float_stride = this._byte_stride / 4;
        this._capacity = 0;
        this._count = 0;
        this._f32 = new Float32Array( 0 );
        this._u8 = new Uint8Array( 0 );
        this._u32 = new Uint32Array( 0 );
        this._visible = new Uint8Array( 0 );
        this._placements = new Float32Array( 0 );
        this._placed = new Uint8Array( 0 );
        this._unexpanded_min = 0;
        this._unexpanded_max = 0;
        this._attribute_entries = Array.from( layout.attributes.values() );
        this._attribute_values = [];
        this._attribute_words = [];
        this._stale_min = 0;
        this._stale_max = 0;
        this._glenv = null;
        this._vbos = [null, null];
        this._pending_min = [0, 0];
        this._pending_max = [0, 0];
        this._current = 0;
        this._master_ready = false;
        this._vertex_binding = { buffer: null, byte_offset: 0 };

        this._level_errors = new Float64Array( 0 );
        this._level_drawn = new Uint8Array( 0 );
        this._level_order = new Int32Array( 0 );
        this._finest_level = -1;
        this._level_margins = new Float64Array( 256 );
        this._level_margin_min = 0;
        this._level_margin_max = 0;
        this._packed_u32 = null;
        this._packed_u8 = null;
        this._packed_f32 = null;
        this._packed_records = 0;
        this._bucket_vbo_records = 0;
        this._selected = new Uint8Array( 0 );
        this._read_levels = new Int8Array( 0 );
        this._errors = new Float32Array( 0 );
        this._blends = new Float32Array( 0 );
        this._fade_from = new Uint8Array( 0 );
        this._fade_start = new Float64Array( 0 );
        this._fade_out = new Uint8Array( 0 );
        this._fade_blends = new Float32Array( 0 );
        this._unseen = new Uint8Array( 0 );
        this._fading = false;
        this._pack_frame = NaN;
        this._view_masks = new Uint8Array( 0 );
        this._basis = new Uint8Array( 0 );
        this._basis_is_selected = false;
        this._units = new Float64Array( 0 );
        this._main = new Uint8Array( 0 );
        this._centers = new Float64Array( 0 );
        this._stretches = new Float64Array( 0 );
        this._cache_min = 0;
        this._cache_max = 0;
        this._cached_center = new Float64Array( 3 ).fill( NaN );
        this._cell_of = new Uint16Array( 0 );
        this._cell_bounds = new Float64Array( 0 );
        this._cell_total = 0;
        this._cell_version = -1;
        this._cell_extent = new Float64Array( [ Infinity, Infinity, -Infinity, -Infinity ] );
        this._cell_out = new Uint8Array( 0 );
        this._cell_planes = new Int32Array( 0 );
        this._cell_min_count = CELL_MIN_COUNT;
        this._lazy_errors = false;
        this._pack_scale = NaN;
        this._drop_reach = new Float64Array( 256 );
        this._contribution = null;
        this._contribution_valid = false;
        this._level_steps = new LodHistogram.LevelSteps();
        this._selected_count = 0;
        this._discarded = false;
        this._bucket_counts = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_shadow_counts = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_offsets = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_cursors = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_shadow_cursors = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_view_masks = new Uint8Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_fade_counts = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_fade_cursors = new Int32Array( InstanceBuffer.MAX_LEVELS );
        this._bucket_vbos = [null, null];
        this._bucket_current = 0;
        this._bucket_dirty = true;
        this._pack_key = new Float64Array( PACK_KEY_LENGTH ).fill( NaN );
        this._pack_views = CullViews.create();
        this._pack_uses_master = false;
        this._version = 0;
        this._transform_version = 0;

        this._resize( capacity );
    }


    /**
     * インスタンス数の上限
     */
    get capacity(): number { return this._capacity; }


    /**
     * 名前付き属性の置き場所
     */
    get layout(): InstanceBuffer.Layout { return this._layout; }


    /**
     * 1 インスタンスのバイト数 (16 の倍数)
     */
    get byte_stride(): number { return this._byte_stride; }


    /**
     * 1 インスタンスの 4 バイト単位の要素数 ({@link data} の 1 インスタンスの要素数)
     */
    get float_stride(): number { return this._float_stride; }


    /**
     * 1 インスタンスのレコードの頂点属性 (属性名・フォーマット・レコード内のバイト位置)
     *
     * パイプラインの頂点バッファのディスクリプタに使う。ストライドは {@link byte_stride}。
     */
    get vertex_attributes(): readonly InstanceBuffer.VertexAttribute[] { return this._vertex_attributes; }


    /**
     * 描画するインスタンス数
     */
    get count(): number { return this._count; }


    /**
     * 描画内容の世代 (単調増加)
     *
     * データ・count・表示・上限・レベルの構成の書き込みと、レベルの詰め直し・空にする操作 ({@link discardAll}) で 1 増える。
     * 同じ値なら {@link vertexBinding} が指すインスタンスの集合は前回と同じである。
     */
    get version(): number { return this._version; }


    /**
     * 変換行列と描画数の世代 (単調増加)
     *
     * {@link setTransform}・{@link setTransforms}・{@link setPlacement}・{@link setPlacements}・{@link setCount}・{@link setCapacity} で 1 増える。
     */
    get transform_version(): number { return this._transform_version; }


    /**
     * 描画するインスタンス数を設定
     *
     * @param n  インスタンス数 (0 以上 capacity 以下の整数)
     */
    setCount( n: number ): void
    {
        if ( !Number.isInteger( n ) || n < 0 || n > this._capacity ) {
            throw new RangeError( "count must be an integer in [0, capacity]" );
        }
        this._count = n;
        this._bucket_dirty = true;
        ++this._version;
        ++this._transform_version;
    }


    /**
     * インスタンス数の上限を変える
     *
     * 両方の数に収まるインスタンスのデータ・表示・直前の選択を保ち、増えた分は既定値 (単位行列・白・属性の既定値・表示) で埋める。
     * count が新しい上限を超えていれば上限に切り詰める。GL リソースを持っていれば、VBO を新しい大きさで作り直す。
     *
     * @param capacity  新しい上限 (1 以上の整数)
     */
    setCapacity( capacity: number ): void
    {
        checkCapacity( capacity );
        if ( capacity === this._capacity ) return;
        this._resize( capacity );
        this._count = Math.min( this._count, capacity );
        this._selected_count = Math.min( this._selected_count, capacity );
        const glenv = this._glenv;
        if ( glenv !== null ) {
            this.dispose();
            this._createBuffers( glenv );
        }
        this._bucket_dirty = true;
        ++this._version;
        ++this._transform_version;
    }


    /**
     * インスタンスの表示を設定
     *
     * @param index    インスタンス番号
     * @param visible  描くとき true
     */
    setVisible( index: number, visible: boolean ): void
    {
        this._checkIndex( index );
        const value = visible ? 1 : 0;
        if ( this._visible[index] === value ) return;
        this._visible[index] = value;
        this._bucket_dirty = true;
        ++this._version;
    }


    /**
     * インスタンスの表示を一括設定
     *
     * @param offset  先頭のインスタンス番号
     * @param flags   1 インスタンス 1 要素 (0 は描かない、それ以外は描く) の連続データ
     */
    setVisibleFlags( offset: number, flags: ArrayLike<number> ): void
    {
        const count = this._checkRange( offset, flags.length, 1 );
        const visible = this._visible;
        let changed = false;
        for ( let i = 0; i < count; ++i ) {
            const value = flags[i] !== 0 ? 1 : 0;
            if ( visible[offset + i] !== value ) {
                visible[offset + i] = value;
                changed = true;
            }
        }
        if ( changed ) {
            this._bucket_dirty = true;
            ++this._version;
        }
    }


    /**
     * インスタンスを描くか ({@link setVisible})
     */
    isVisible( index: number ): boolean
    {
        return this._visible[index] !== 0;
    }


    /**
     * CPU 側のデータ (読み取り専用に使う)
     *
     * インスタンス i の行 r は `data[i * float_stride + r * 4 + 0..3]`。
     * 添字 12 は color の 4 バイトなので float として読まない。
     * 添字 13〜15 は詰め直したコピーにだけ書く LOD の値 (マスタでは 0)、16 以降が名前付き属性の区画。
     * 配置 ({@link setPlacement}) と名前付き属性の遅延展開を行ってから、内部バッファを返す。
     */
    get data(): Float32Array
    {
        this._expandPlacements( 0, this._capacity );
        this._expandAttributes( 0, this._capacity );
        return this._f32;
    }


    /**
     * インスタンスの変換行列を設定
     *
     * @param index   インスタンス番号
     * @param matrix  4×4 行列 (列優先)。最下行は無視する
     */
    setTransform( index: number, matrix: Matrix ): void
    {
        this._checkIndex( index );
        this._storeTransform( index, matrix, 0 );
        this._markDirty( index, index + 1 );
        this._markShapeCacheDirty( index, index + 1 );
        ++this._transform_version;
    }


    /**
     * インスタンスの変換行列を一括設定
     *
     * @param offset      先頭のインスタンス番号
     * @param transforms  1 インスタンス 16 要素 (列優先) の連続データ
     */
    setTransforms( offset: number, transforms: ArrayLike<number> ): void
    {
        const count = this._checkRange( offset, transforms.length, 16 );
        for ( let i = 0; i < count; ++i ) {
            this._storeTransform( offset + i, transforms, i * 16 );
        }
        this._markDirty( offset, offset + count );
        this._markShapeCacheDirty( offset, offset + count );
        ++this._transform_version;
    }


    /**
     * 配置 ({@link setPlacement}) で書いたことがあるか
     */
    get has_placements(): boolean { return this._placements.length > 0; }


    /**
     * インスタンスの配置を設定
     *
     * 変換は位置 + 回転 × 一様スケールで、行列に直すのは描くとき・マスタ VBO へ流すとき・{@link data} を読むときだけ ({@link setTransform} と後に書いたほうが効く)。
     *
     * @param index      インスタンス番号
     * @param placement  {@link PLACEMENT_SIZE} 要素 (位置 x, y, z (m)、回転の単位四元数 x, y, z, w、一様スケール)
     */
    setPlacement( index: number, placement: ArrayLike<number> ): void
    {
        this._checkIndex( index );
        const dst = this._ensurePlacements();
        const base = index * PLACEMENT_SIZE;
        for ( let k = 0; k < PLACEMENT_SIZE; ++k ) dst[base + k] = placement[k];
        this._placed[index] = PLACED_UNEXPANDED;
        this._markPlaced( index, index + 1 );
    }


    /**
     * インスタンスの配置を一括設定
     *
     * @param offset      先頭のインスタンス番号
     * @param placements  1 インスタンス {@link PLACEMENT_SIZE} 要素 ({@link setPlacement} と同じ並び) の連続データ
     */
    setPlacements( offset: number, placements: ArrayLike<number> ): void
    {
        const count = this._checkRange( offset, placements.length, PLACEMENT_SIZE );
        this._ensurePlacements().set( placements, offset * PLACEMENT_SIZE );
        this._placed.fill( PLACED_UNEXPANDED, offset, offset + count );
        this._markPlaced( offset, offset + count );
    }


    /**
     * 先頭 count 個のインスタンスで球 (center, radius) を移した球を、すべて包む球を求める
     *
     * 中心は移した球を包む軸平行の箱の中点、半径はそこから最も遠い球の端までの距離。
     * 半径はインスタンスの行列が伸ばす最大の倍率 (の上限) で拡大する。
     *
     * loose が true なら、配置 ({@link setPlacement}) で書いたインスタンスは配置の位置だけを見て、位置を包む軸平行の箱の中点を中心、
     * 箱の対角線の半分 + max |s| (q · q + |1 − q · q|) × |center| + max |s| × radius を半径とする (s は一様スケール、q は回転の四元数で、
     * q が単位なら第 2 項は max |s| × |center|)。インスタンスごとに平方根を取らずに 1 度たどるだけで済むが、loose が偽のときより緩いことがある。
     * 行列で書いたインスタンスは loose によらず上の方法で包み、両方があれば 2 つの球を包む球にする。
     *
     * @param center       インスタンスの座標系 (インスタンスの行列を掛ける前) での球の中心 (m)
     * @param radius       球の半径 (m)
     * @param out          結果を書く球
     * @param reselecting  直後に {@link pack} か {@link discardAll} が直前の選択を置き換えるとき true
     *                     (偽なら、直前の選択の読み出しが変わらないよう、読み出しで求める画面誤差を先に求めておく)
     * @param loose        配置で書いたインスタンスを位置の箱で包むか
     * @return             書いたとき true (インスタンスが 0 個のとき false)
     */
    computeBoundingSphere( center: Vector3, radius: number, out: Mesh.BoundingSphere, reselecting: boolean = false, loose: boolean = false ): boolean
    {
        const count = this._count;
        if ( count === 0 ) return false;
        if ( !loose || this._placements.length === 0 ) {
            this._containShapes( center, radius, out, !reselecting, false );
            return true;
        }

        const placed = this._placed;
        const p = this._placements;
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        let max_scale = 0;
        let max_offset = 0;
        let matrices = false;
        for ( let i = 0, o = 0; i < count; ++i, o += PLACEMENT_SIZE ) {
            if ( placed[i] === PLACED_MATRIX ) {
                matrices = true;
                continue;
            }
            // Math.min・Math.max は比較と代入の分岐より速い (65000 個で 0.27 ms → 0.19 ms、Node 26 の V8 で計測)
            const x = p[o], y = p[o + 1], z = p[o + 2];
            x0 = Math.min( x0, x );
            y0 = Math.min( y0, y );
            z0 = Math.min( z0, z );
            x1 = Math.max( x1, x );
            y1 = Math.max( y1, y );
            z1 = Math.max( z1, z );
            const s = Math.abs( p[o + 7] );
            // 単位でない四元数 q の回転の式は (1 − q·q) I + q·q × (回転) なので、center を最大 q·q + |1 − q·q| 倍に伸ばす
            const qx = p[o + 3], qy = p[o + 4], qz = p[o + 5], qw = p[o + 6];
            const n = qx * qx + qy * qy + qz * qz + qw * qw;
            max_scale = Math.max( max_scale, s );
            max_offset = Math.max( max_offset, s * ( n + Math.abs( 1 - n ) ) );
        }
        if ( !( x0 <= x1 ) ) {
            this._containShapes( center, radius, out, !reselecting, false );
            return true;
        }
        const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
        const cx = ( x0 + x1 ) / 2, cy = ( y0 + y1 ) / 2, cz = ( z0 + z1 ) / 2;
        const extent = Math.sqrt( dx * dx + dy * dy + dz * dz ) / 2 +
                       max_offset * Math.sqrt( center[0] * center[0] + center[1] * center[1] + center[2] * center[2] ) + max_scale * radius;
        if ( !matrices ) {
            out.center[0] = cx;
            out.center[1] = cy;
            out.center[2] = cz;
            out.radius = extent;
            return true;
        }

        this._containShapes( center, radius, out, !reselecting, true );
        const a = out.center;
        const ex = cx - a[0], ey = cy - a[1], ez = cz - a[2];
        const d = Math.sqrt( ex * ex + ey * ey + ez * ez );
        if ( d + extent <= out.radius ) return true;
        if ( d + out.radius <= extent ) {
            a[0] = cx;
            a[1] = cy;
            a[2] = cz;
            out.radius = extent;
            return true;
        }
        const r = ( d + out.radius + extent ) / 2;
        const t = ( r - out.radius ) / d;
        a[0] += ex * t;
        a[1] += ey * t;
        a[2] += ez * t;
        out.radius = r;
        return true;
    }


    /**
     * インスタンスの色を設定 (線形 0–1 を RGBA8 に量子化)
     *
     * @param index  インスタンス番号
     * @param color  RGBA (線形 0–1)
     */
    setColor( index: number, color: Vector4 ): void
    {
        this._checkIndex( index );
        this._storeColor( index, color, 0 );
        this._markDirty( index, index + 1 );
    }


    /**
     * インスタンスの色を一括設定
     *
     * @param offset  先頭のインスタンス番号
     * @param colors  1 インスタンス 4 要素 (RGBA、線形 0–1) の連続データ
     */
    setColors( offset: number, colors: ArrayLike<number> ): void
    {
        const count = this._checkRange( offset, colors.length, 4 );
        for ( let i = 0; i < count; ++i ) {
            this._storeColor( offset + i, colors, i * 4 );
        }
        this._markDirty( offset, offset + count );
    }


    /**
     * インスタンスの名前付き属性を設定
     *
     * unorm8 の属性は 0–1 にクランプして 8 bit に量子化する。検証 (名前・成分数) は呼び出し側が行う。
     *
     * @param entry  属性の置き場所 ({@link layout} の要素)
     * @param index  インスタンス番号
     * @param value  entry.size 個の値
     */
    setAttribute( entry: InstanceBuffer.LayoutEntry, index: number, value: ArrayLike<number> ): void
    {
        this._checkIndex( index );
        this._storeAttribute( entry, index, value, 0 );
        this._markAttributes( index, index + 1 );
    }


    /**
     * インスタンスの名前付き属性を一括設定
     *
     * @param entry   属性の置き場所 ({@link layout} の要素)
     * @param offset  先頭のインスタンス番号
     * @param values  1 インスタンス entry.size 要素の連続データ
     */
    setAttributes( entry: InstanceBuffer.LayoutEntry, offset: number, values: ArrayLike<number> ): void
    {
        const size = entry.size;
        const count = this._checkRange( offset, values.length, size );
        const dst = this._attribute_values[entry.index];
        if ( entry.unorm8 ) {
            for ( let k = 0, o = offset * size, n = count * size; k < n; ++k ) dst[o + k] = quantize( values[k] );
        }
        else {
            dst.set( values, offset * size );
        }
        this._markAttributes( offset, offset + count );
    }


    /**
     * インスタンスの名前付き属性を dst の先頭 entry.size 要素に読み出す (unorm8 は 0–1 の値)
     *
     * @return dst
     */
    getAttribute<T extends Float32Array | Float64Array>( entry: InstanceBuffer.LayoutEntry, index: number, dst: T ): T
    {
        this._checkIndex( index );
        const values = this._attribute_values[entry.index];
        const base = index * entry.size;
        for ( let k = 0; k < entry.size; ++k ) dst[k] = entry.unorm8 ? values[base + k] / 255 : values[base + k];
        return dst;
    }


    /**
     * レベルの数
     */
    get num_levels(): number { return this._level_errors.length; }


    /**
     * レベルを設定する
     *
     * 検証は呼び出し側 (InstancedMeshNode.addLevel) が行う。直前の選択 (ヒステリシスと読み出し結果) は破棄する。
     *
     * @param errors   レベルの幾何誤差 (m、登録順、{@link MAX_LEVELS} 個まで)
     * @param drawn    レベルがパーツを持つか (登録順、0 のレベルに選択されたインスタンスは描画しない)
     * @param margins  レベルのマージン (m、登録順、0 以上。{@link pack} の視錐台カリングにのみ使用する。省略時はすべて 0)
     */
    setLevels( errors: ArrayLike<number>, drawn: ArrayLike<number>, margins?: ArrayLike<number> ): void
    {
        const n = errors.length;
        this._level_errors = Float64Array.from( errors );
        this._level_drawn = Uint8Array.from( drawn );
        let min = Infinity, max = 0;
        for ( let i = 0; i < n; ++i ) {
            const m = margins?.[i] ?? 0;
            this._level_margins[i] = m;
            if ( m < min ) min = m;
            if ( m > max ) max = m;
        }
        this._level_margins.fill( max, n );
        this._level_margin_min = ( n > 0 ) ? min : 0;
        this._level_margin_max = max;
        const order = Array.from( { length: n }, ( _, i ) => i );
        // 幾何誤差の降順、同じ幾何誤差なら登録順 (sort は安定)
        order.sort( ( a, b ) => errors[b] - errors[a] );
        this._level_order = Int32Array.from( order );
        this._finest_level = n > 0 ? order[n - 1] : -1;
        for ( let k = n - 1; k > 0 && errors[order[k - 1]] === errors[order[n - 1]]; --k ) {
            this._finest_level = order[k - 1];
        }
        this._clearSelection();
        this._bucket_dirty = true;
        ++this._version;
    }


    /**
     * レベル index にパッキングされた、メインカメラに入るインスタンス数 (直前の {@link pack} または {@link discardAll} の結果)
     */
    bucketCount( index: number ): number
    {
        return this._bucket_counts[index];
    }


    /**
     * レベル index にパッキングされた、シャドウパスで描画するインスタンス数 (メインカメラに入るものを含む。直前の {@link pack} または {@link discardAll} の結果)
     */
    bucketShadowCount( index: number ): number
    {
        return this._bucket_shadow_counts[index];
    }


    /**
     * レベル index にパッキングされたインスタンスのビューマスク (bit 0 = メインカメラ、bit 1 + i = カスケード i) の論理和
     * (直前の {@link pack} または {@link discardAll} の結果。クロスフェード元のレコード ({@link bucketFadeCount}) があれば bit 0 も立つ)
     */
    bucketViewMask( index: number ): number
    {
        return this._bucket_view_masks[index];
    }


    /**
     * レベル index の範囲の先頭手前にパッキングされた、レベル index から遷移中でクロスフェード途中のインスタンスレコード数
     * (直前の {@link pack} または {@link discardAll} の結果)
     *
     * メインカラーパス専用のレコードであり、{@link vertexBinding} の `lead` に渡すと {@link bucketCount} 個の手前に加算して描画する。ピックおよびシャドウパスでは描画しない。
     */
    bucketFadeCount( index: number ): number
    {
        return this._bucket_fade_counts[index];
    }


    /**
     * 直前の選択でインスタンス index に選択されたレベル ({@link readLevels} の 1 要素)
     *
     * -1: 非表示・いずれのビューにも入らない・未選択。パーツを持たないレベルを選択した場合はそのレベル番号となり、描画は行わない
     * (いずれのビューにも入らないインスタンスは、直前に選択していたレベルがパーツを持たないレベルであればその番号)。
     */
    levelOf( index: number ): number
    {
        return ( index < this._selected_count ) ? this._read_levels[index] : -1;
    }


    /**
     * 直前の選択でインスタンス index が可視となるビューのマスク ({@link readViewMasks} の 1 要素)
     */
    viewMaskOf( index: number ): number
    {
        return ( index < this._selected_count ) ? this._view_masks[index] : 0;
    }


    /**
     * 直前の選択で各インスタンスに選択されたレベルを、インスタンス番号 offset から dst の要素数分だけ dst に書き込む
     *
     * -1: 非表示・いずれのビューにも入らない・未選択。パーツを持たないレベルを選択した場合はそのレベル番号となり、描画は行わない
     * (いずれのビューにも入らないインスタンスは、直前に選択していたレベルがパーツを持たないレベルであればその番号)。
     *
     * @return dst
     */
    readLevels( offset: number, dst: Int8Array ): Int8Array
    {
        const n = this._checkRange( offset, dst.length, 1 );
        const end = Math.min( offset + n, this._selected_count );
        for ( let i = 0; i < n; ++i ) {
            dst[i] = ( offset + i < end ) ? this._read_levels[offset + i] : -1;
        }
        return dst;
    }


    /**
     * 直前の選択で算出した各インスタンスのスクリーン空間誤差 (Pixels、バウンディングスフィアの半径を幾何誤差とする。未算出なら NaN) を dst に書き込む
     *
     * {@link pack} においてパーツを持たない最粗レベルに確実に入るとして誤差計算を省略したインスタンス、およびいずれのビューにも入らないとしてレベルを再選択しなかった
     * インスタンスについては、ここで {@link pack} と同一の式・入力から遅延算出する (値は {@link pack} で算出した場合と一致する)。
     *
     * @return dst
     */
    readScreenErrors( offset: number, dst: Float32Array ): Float32Array
    {
        const n = this._checkRange( offset, dst.length, 1 );
        const end = Math.min( offset + n, this._selected_count );
        const errors = this._errors;
        for ( let i = 0; i < n; ++i ) {
            const j = offset + i;
            dst[i] = ( j >= end ) ? NaN : ( errors[j] === LAZY_ERROR ) ? this._lazyScreenError( j ) : errors[j];
        }
        return dst;
    }


    /**
     * 直前の選択で求めた各インスタンスの入りうるビューのマスク (描かないものは 0) を dst に書く
     *
     * @return dst
     */
    readViewMasks( offset: number, dst: Uint8Array ): Uint8Array
    {
        const n = this._checkRange( offset, dst.length, 1 );
        const end = Math.min( offset + n, this._selected_count );
        for ( let i = 0; i < n; ++i ) {
            dst[i] = ( offset + i < end ) ? this._view_masks[offset + i] : 0;
        }
        return dst;
    }


    /**
     * フレームの開始を記録する。WebGL 環境が変わっていれば GL リソースを作り直す
     *
     * Scene の Renderable 収集時にフレームに 1 回呼ぶ (RenderableMerger はレコードを書き直すパスごとに呼ぶ)。マスタ VBO への転送と交代は
     * beginFrame では行わず、その後で初めてマスタ VBO を {@link vertexBinding} が使うときに行う。
     *
     * @param glenv  WebGL 環境
     */
    beginFrame( glenv: GLEnv ): void
    {
        if ( this._glenv !== glenv ) {
            this.dispose();
            this._createBuffers( glenv );
        }
        this._master_ready = false;
    }


    /**
     * インスタンスごとにレベルを選択し、レベル別にレコードをパッキングする
     *
     * 先頭 count 個のインスタンスについて、インスタンス変換を適用したバウンディングスフィア `shape` (ノードローカル座標系) から、world のスケール係数 `s_w = maxAxisScale( world )` と
     * インスタンスの最大拡大率の上界 `s_i` についてワールド半径 `r = 半径 × s_i × s_w + margin` を、カメラ `(cx, cy, cz)` から中心までの変位を `world` の 3×3 で
     * ワールド空間へ変換した距離から `r` を減じて球表面までのワールド距離 `D` を求める。レベル `i` のスクリーン空間誤差 `ρ_i = δ_i · s_i · s_w · lod.focal_length / max( D, lod.near )`
     * でレベルを選択する (`δ` はインスタンス座標系の m。選択規則は `LodNode` と同一。`D ≤ 0` または `shape` が null なら最も細かいレベル)。
     * 直前の選択レベルは `lod.keep_previous` のときのみヒステリシスで優先する (`lod.reselect` なら、直前の選択で基準としたレベルを優先する)。
     * 前回の選択時の `count` 以降のインスタンスの直前の選択結果は破棄する。
     * `lod.histogram` が指定されている場合は、メインカメラに入るインスタンス (パーツを持たないレベルを選択したものを含む) ごとに、許容値を上げたときのレベルの三角形数
     * (`lod.costs`、三角形数) の変化を加算する。
     *
     * 非表示のインスタンス、パーツを持たないレベルを選択したインスタンス、いずれのビューにも入らないインスタンスはパッキングしない。
     * `cull` が true で `shape` があれば、バウンディングスフィア (半径 `r` に全レベルのマージン ({@link setLevels} の `margins`) の最大値を加算した球) が
     * ビューのいずれかの平面の完全に外側にあるとき、そのビューに入らないと判定する。入ると判定したインスタンスを描画するビューは、選択したレベルのマージンを加算した球で決定する。
     * レベルのマージンは `D`・スクリーン空間誤差・レベル選択には含めない。
     * `group_mask` のビットが立っていないビューには入らないものとする (`group_mask` は `views` のビュー数でマスクする)。
     * いずれのビューにも入らないと判定したインスタンスはレベルを再選択せず、直前に選択していたレベルを維持する
     * (`lod.keep_previous` が false なら未選択とする。後続のヒステリシスではそのレベルを基準とし、読み出しはそのレベルがパーツを持たないレベルであればその番号、それ以外は -1)。
     * そのスクリーン空間誤差は {@link readScreenErrors} で遅延算出する。
     * レベルごとにメインカメラに入るもの、シャドウカスケード専用に入るものの順にレコードをパッキングして次の VBO へ転送する。パッキング対象が無ければ配列も VBO も確保しない。
     * パッキングしたレコードの LOD 属性には、スクリーン空間誤差 ({@link readScreenErrors} の値。NaN は 0、+Infinity は float の最大値)、
     * 選択したレベル `l` の `clamp( 2ρ' / τ − 1, 0, 1 )` (`ρ' = δ_l · s · K / max( D, near )`。バウンディングスフィアが無ければ 0)、レベル番号、フェード値を書き込む。
     *
     * クロスフェード: `lod.fade_frames = F` が 0 より大きく `lod.keep_previous` のとき、直前の選択からレベルが `P` から `L` へ変化したインスタンスは、
     * 遷移開始フレーム `f_0` (`lod.frame`) から `F` フレームの間 (`lod.frame − f_0 < F`)、`L` のレコードのフェード値を `t = (lod.frame − f_0 + 1) / F`、
     * `P` のレコード (`P` にパーツがあり、`P` のマージンを加算した球がメインカメラに入るときのみ) のフェード値を `−t` とし、`P` のレコードはレベル `P` の領域先頭の手前にパッキングする
     * ({@link bucketFadeCount})。それ以外のレコードのフェード値は 0。`P` のレコードの LOD ブレンド係数は `P` の `ρ'` で算出する。
     * `P` がパーツを持ち、直前の選択で `P` をメインカメラに描画していなかった (シャドウカスケードのみに描画した) インスタンスは、`P` から遷移したものとみなさない。
     * 同一フレーム内で再選択してレベルが変化した場合は、前フレームで描画していたレベルからの遷移を継続する (そのレベルへ戻った場合はクロスフェードを打ち切る)。
     * クロスフェード途中でレベルが変化すると、その時点のレベルから改めて遷移を開始する (前のフェードは破棄する)。非表示・未選択・グループ全体カリング・
     * いずれのビューにも入らないインスタンスはクロスフェードを打ち切り、次回の選択では直前のレベルから遷移したものとみなさない。クロスフェード中のインスタンスがあれば、
     * 入力が前回と同一でも `lod.frame` が進めば再パッキングを行う。三角形数のヒストグラムは選択したレベル `L` のみを集計する。
     *
     * データ・count・可視フラグ・レベル構成およびすべての引数が前回と同一で `keep_previous` であれば再選択を行わない (`lod.histogram` があれば前回のキャッシュを加算する)。
     * `beginFrame` を呼び出していない (GL 環境が未初期化の) 場合は何もせず false を返す。
     *
     * @param cx          カメラ位置 x (ノードローカル座標系、m)
     * @param cy          カメラ位置 y (ノードローカル座標系、m)
     * @param cz          カメラ位置 z (ノードローカル座標系、m)
     * @param world       ノードローカル座標系からワールド (GOCS) への変換行列 (3×3 とスケール係数のみを使用)
     * @param views       カリングビュー (ノードローカルの点 `p` で `n·p + w` がワールド空間の符号付き距離)
     * @param group_mask  インスタンスグループが入りうるビューのマスク
     * @param shape       1 インスタンスのバウンディングスフィア (インスタンス変換を適用する前の座標系)。無ければ null
     * @param cull        バウンディングスフィアによる平面カリングを行うか
     * @param margin      バウンディングスフィアのワールド半径に加算するマージン (m)
     * @param lod         レベル選択の入力パラメータ
     * @return            再選択を行ったとき true (レベル数が 1 で全インスタンスをメインカメラで描画し、`lod.fresh_lod` が false のときは配列を確保せずマスタ VBO を使用する状態になり、その場合も true)。
     *                    再選択を行わなかったとき false
     */
    pack( cx: number, cy: number, cz: number, world: Matrix, views: CullViews, group_mask: number,
          shape: Mesh.BoundingSphere | null, cull: boolean, margin: number, lod: InstanceBuffer.LodInput ): boolean
    {
        const glenv = this._glenv;
        if ( glenv === null ) {
            return false;
        }
        group_mask &= ( 1 << views.count ) - 1;
        const tested = cull && shape !== null && group_mask !== 0 && !CullViews.isUnbounded( views );
        const fade_frames_changed = storeKey( this._pack_key, PACK_KEY_FADE_FRAMES, lod.fade_frames );
        let changed = this._storePackKey( cx, cy, cz, world, views, group_mask, shape, margin, tested, lod );
        changed = fade_frames_changed || changed || this._bucket_dirty || !lod.keep_previous;
        // フェードの値はフレームで進む
        if ( this._fading && lod.frame !== this._pack_frame ) changed = true;
        if ( !changed ) {
            this._reusePack( lod );
            return false;
        }
        this._bucket_dirty = false;
        this._discarded = false;
        this._basis_is_selected = false;
        ++this._version;
        this._pack_frame = lod.frame;

        const n = this._level_errors.length;
        const drawn = this._level_drawn;
        const visible = this._visible;
        const selected = this._selected;
        const read_levels = this._read_levels;
        const screen_errors = this._errors;
        const blends = this._blends;
        const masks = this._view_masks;
        const counts = this._bucket_counts;
        const shadow_counts = this._bucket_shadow_counts;
        const bucket_masks = this._bucket_view_masks;
        const count = this._count;
        const keep = lod.keep_previous;
        const reselect = lod.reselect;
        const measure = lod.histogram !== null;
        const basis = this._basis;
        const units = this._units;
        const main = this._main;
        const K = lod.focal_length;
        const near = lod.near;
        const tau = lod.tolerance;
        const h = lod.hysteresis;
        const scale = GeoMath.maxAxisScale( world );
        const w0 = world[0], w1 = world[1], w2 = world[2], w4 = world[4], w5 = world[5], w6 = world[6], w8 = world[8], w9 = world[9], w10 = world[10];
        this._lazy_errors = false;
        this._pack_scale = scale;
        if ( shape !== null ) this._refreshShapeCache( shape.center, false );
        const cells = tested && CullViews.PLANE_BITS_FIT && count >= this._cell_min_count;
        if ( cells ) this._prepareCells( views, group_mask, ( shape as Mesh.BoundingSphere ).radius, scale, margin );
        const cell_of = this._cell_of;
        const cell_out = this._cell_out;
        const cell_planes = this._cell_planes;
        const drop = ( shape !== null ) ? this._prepareDropReach( K, tau, h ) : -1;
        const reach = this._drop_reach;
        let lazy = false;
        const centers = this._centers;
        const stretches = this._stretches;
        const level_margins = this._level_margins;
        const frame = lod.frame;
        const frames = lod.fade_frames;
        const fade_from = this._fade_from;
        const fade_out = this._fade_out;
        const fade_counts = this._bucket_fade_counts;
        const unseen = this._unseen;
        let fading = false;
        counts.fill( 0, 0, n );
        shadow_counts.fill( 0, 0, n );
        bucket_masks.fill( 0, 0, n );
        fade_counts.fill( 0, 0, n );
        if ( fade_frames_changed && frames === 0 ) fade_from.fill( 255 );
        // count を減らした後で増やしたとき、間のインスタンスが減らす前のレベルを優先しないようにする
        for ( let i = count; i < this._selected_count; ++i ) {
            selected[i] = 255;
            read_levels[i] = -1;
            screen_errors[i] = NaN;
            masks[i] = 0;
            fade_from[i] = 255;
        }
        this._selected_count = count;

        for ( let i = 0; i < count; ++i ) {
            const previous = !keep ? 255 : reselect ? basis[i] : selected[i];
            // 影のカスケードにだけ描いたレベルは画面に出ていないので、そこから切り替えたものとしない。
            // 部品の無いレベルはどこにも描かないので、そこからの切り替えは新しいレベルをフェードで現す
            const prior = selected[i];
            const shown = ( keep && unseen[i] === 0 && ( ( masks[i] & 1 ) !== 0 || drawn[prior] === 0 ) ) ? prior : 255;
            basis[i] = previous;
            main[i] = 0;
            fade_out[i] = 255;
            unseen[i] = 0;
            if ( visible[i] === 0 || n === 0 ) {
                selected[i] = 255;
                read_levels[i] = -1;
                screen_errors[i] = NaN;
                masks[i] = 0;
                fade_from[i] = 255;
                continue;
            }
            let x = 0, y = 0, z = 0, radius = 0, cull_radius = 0;
            // 区画が外にあるビューを除いた群のマスクと、調べる平面、主カメラに入るか (平面で判定するときだけ求める)
            let gm = group_mask, bits = CullViews.ALL_PLANES, in_main = 0;
            // 幾何誤差 1 m あたりの切り替えの進み具合の ρ' (形の球が無ければ 0)
            let per_level = 0;
            let l: number;
            if ( shape === null ) {
                screen_errors[i] = NaN;
                blends[i] = 0;
                units[i] = NaN;
                l = this._finest_level;
            }
            else {
                x = centers[3 * i];
                y = centers[3 * i + 1];
                z = centers[3 * i + 2];
                const s = stretches[i] * scale;
                radius = shape.radius * s + margin;
                // どのレベルを選んでも入らないときだけ選び直さずに済ませるので、余白は直前のレベルによらず最大
                cull_radius = radius + this._level_margin_max;
                if ( cells ) {
                    const c = cell_of[i];
                    gm = group_mask & ~cell_out[c];
                    bits = cell_planes[c];
                }
                if ( tested ) {
                    const hit = ( gm === 0 ) ? 0 : this._viewHit( views, gm, x, y, z, cull_radius, bits );
                    in_main = hit & 1;
                    if ( hit === 0 ) {
                        // どのビューにも入らないものはレベルを選び直さない (画面誤差は読み出しで求める)
                        const kept = keep ? selected[i] : 255;
                        selected[i] = kept;
                        read_levels[i] = ( kept < n && drawn[kept] === 0 ) ? kept : -1;
                        screen_errors[i] = LAZY_ERROR;
                        masks[i] = 0;
                        fade_from[i] = 255;
                        unseen[i] = 1;
                        lazy = true;
                        continue;
                    }
                }
                const dx = x - cx, dy = y - cy, dz = z - cz;
                const ex = w0 * dx + w4 * dy + w8 * dz;
                const ey = w1 * dx + w5 * dy + w9 * dz;
                const ez = w2 * dx + w6 * dy + w10 * dz;
                const e2 = ex * ex + ey * ey + ez * ez;
                // 部品の無い最も粗いレベルに確実に入るものは平方根と除算を省いて捨てる (画面誤差は読み出しで求める)
                if ( drop >= 0 ) {
                    const limit = radius + Math.max( reach[previous] * s, near );
                    if ( e2 > limit * limit * DROP_SAFETY ) {
                        selected[i] = drop;
                        read_levels[i] = drop;
                        screen_errors[i] = LAZY_ERROR;
                        masks[i] = 0;
                        lazy = true;
                        if ( measure ) {
                            // 許容値を下げれば部品のあるレベルになりうるので、三角形数の表には下の経路と同じ値で数える
                            const d = Math.sqrt( e2 ) - radius;
                            const per_meter = ( d <= 0 ) ? Infinity : K / Math.max( d, near );
                            units[i] = per_meter * s;
                            main[i] = tested ? in_main : ( gm & 1 );
                        }
                        if ( frames > 0 && ( shown !== drop || fade_from[i] !== 255 ) &&
                             this._stepFade( i, shown, drop, frame, frames, views, gm, tested, x, y, z, radius, bits,
                                             s * K / Math.max( Math.sqrt( e2 ) - radius, near ), tau ) ) {
                            fading = true;
                        }
                        continue;
                    }
                }
                const d = Math.sqrt( e2 ) - radius;
                // 世界の長さ 1 m あたりの画面誤差 (カメラが球の中なら +Infinity)。レベル i の ρ_i はこれに δ_i · s を掛けたもの
                const per_meter = ( d <= 0 ) ? Infinity : K / Math.max( d, near );
                screen_errors[i] = ( per_meter === Infinity ) ? Infinity : radius * per_meter;
                units[i] = per_meter * s;
                l = this._selectLevel( units[i], previous, tau, h );
                // 球の中では D を近面距離とする (LodNode.lod_blend と同じ。球の面をまたいでも連続)
                per_level = s * K / Math.max( d, near );
                const rho = this._level_errors[l] * per_level;
                blends[i] = Math.min( Math.max( 2 * rho / tau - 1, 0 ), 1 );
            }
            selected[i] = l;
            read_levels[i] = l;
            let mask = 0;
            if ( drawn[l] !== 0 ) {
                const drawn_radius = radius + level_margins[l];
                if ( tested && drawn_radius !== cull_radius ) {
                    in_main = ( ( gm & 1 ) !== 0 && CullViews.sphereInView( views, 0, x, y, z, drawn_radius, bits ) ) ? 1 : 0;
                }
                mask = !tested ? group_mask : this._instanceViewMask( views, gm, bucket_masks[l], x, y, z, drawn_radius, bits, in_main );
                if ( mask === 0 ) read_levels[i] = -1;
            }
            if ( measure ) {
                // 部品の無いレベルを選んでいても、許容値を下げれば部品のあるレベルになりうる
                main[i] = ( drawn[l] !== 0 ) ? ( mask & 1 ) : tested ? in_main : ( gm & 1 );
            }
            masks[i] = mask;
            if ( mask !== 0 ) {
                if ( ( mask & 1 ) !== 0 ) ++counts[l];
                ++shadow_counts[l];
                bucket_masks[l] |= mask;
            }
            if ( frames > 0 && ( shown !== l || fade_from[i] !== 255 ) &&
                 this._stepFade( i, shown, l, frame, frames, views, gm, tested, x, y, z, radius, bits, per_level, tau ) ) {
                fading = true;
            }
        }

        this._lazy_errors = lazy;
        this._fading = fading;
        this._contribution_valid = false;
        if ( measure ) {
            ( lod.histogram as LodHistogram ).addHistogram( this._contributionTo( lod ) );
        }

        const total = this._layoutBuckets( n );

        // マスタのレコードの LOD の値は書かないので、フックが読むときは詰め直したレコードから描く
        this._pack_uses_master = !lod.fresh_lod && n === 1 && counts[0] === count;
        if ( this._pack_uses_master || total === 0 ) {
            return true;
        }
        this._ensureBucketStorage( total );
        this._writePackedRecords( count, frame, frames );
        this._uploadPackedRecords( glenv.device, total );
        return true;
    }


    /**
     * {@link pack} の入力のうちクロスフェードのフレーム数以外を {@link _pack_key} およびビューのキャッシュに記録し、いずれかが前回と異なれば true を返す
     */
    private _storePackKey( cx: number, cy: number, cz: number, world: Matrix, views: CullViews, group_mask: number,
                           shape: Mesh.BoundingSphere | null, margin: number, tested: boolean, lod: InstanceBuffer.LodInput ): boolean
    {
        const key = this._pack_key;
        let changed = false;
        changed = storeKey( key, 0, cx ) || changed;
        changed = storeKey( key, 1, cy ) || changed;
        changed = storeKey( key, 2, cz ) || changed;
        for ( let k = 0; k < 9; ++k ) {
            changed = storeKey( key, 3 + k, world[LINEAR_INDICES[k]] ) || changed;
        }
        changed = storeKey( key, 12, group_mask ) || changed;
        changed = storeKey( key, 13, shape !== null ? shape.center[0] : NaN ) || changed;
        changed = storeKey( key, 14, shape !== null ? shape.center[1] : NaN ) || changed;
        changed = storeKey( key, 15, shape !== null ? shape.center[2] : NaN ) || changed;
        changed = storeKey( key, 16, shape !== null ? shape.radius : NaN ) || changed;
        changed = storeKey( key, 17, margin ) || changed;
        changed = storeKey( key, 18, tested ? 1 : 0 ) || changed;
        changed = storeKey( key, 19, lod.focal_length ) || changed;
        changed = storeKey( key, 20, lod.near ) || changed;
        changed = storeKey( key, 21, lod.tolerance ) || changed;
        changed = storeKey( key, 22, lod.hysteresis ) || changed;
        changed = storeKey( key, 23, lod.fresh_lod ? 1 : 0 ) || changed;
        changed = storeKey( key, 24, lod.histogram !== null ? 1 : 0 ) || changed;
        return this._storeViews( views, tested ) || changed;
    }


    /**
     * 入力が前回と同一で {@link pack} が再選択を行わない場合の更新処理
     */
    private _reusePack( lod: InstanceBuffer.LodInput ): void
    {
        // 再パッキングしても選択レベルは変わらないが、ヒステリシス基準レベルは直前の選択結果になる。後続の予算による再選択および三角形数のヒストグラムがこれを参照する
        if ( !lod.reselect && !this._basis_is_selected ) {
            const basis = this._basis;
            const selected = this._selected;
            for ( let i = 0; i < this._selected_count; ++i ) {
                if ( basis[i] !== selected[i] ) {
                    basis[i] = selected[i];
                    this._contribution_valid = false;
                }
            }
            this._basis_is_selected = true;
        }
        if ( lod.histogram !== null ) {
            lod.histogram.addHistogram( this._contributionTo( lod ) );
        }
    }


    /**
     * レベルごとの配置オフセット (クロスフェード元レコード、メインカメラ用、シャドウカスケード専用の順) を決定し、パッキングするレコードの総数を返す
     */
    private _layoutBuckets( n: number ): number
    {
        const counts = this._bucket_counts;
        const shadow_counts = this._bucket_shadow_counts;
        const fade_counts = this._bucket_fade_counts;
        const offsets = this._bucket_offsets;
        const cursors = this._bucket_cursors;
        const shadow_cursors = this._bucket_shadow_cursors;
        const fade_cursors = this._bucket_fade_cursors;
        let total = 0;
        for ( let l = 0; l < n; ++l ) {
            fade_cursors[l] = total;
            total += fade_counts[l];
            offsets[l] = total;
            cursors[l] = total;
            shadow_cursors[l] = total + counts[l];
            total += shadow_counts[l];
        }
        return total;
    }


    /**
     * {@link pack} が選択したレベルおよびビューに従い、先頭 count 個のインスタンスのレコードを {@link _layoutBuckets} の位置へパッキングし、LOD 属性を書き込む
     */
    private _writePackedRecords( count: number, frame: number, frames: number ): void
    {
        const packed_f32 = this._packed_f32 as Float32Array;
        const stride = this._float_stride;
        const masks = this._view_masks;
        const fade_out = this._fade_out;
        const fade_from = this._fade_from;
        const fade_start = this._fade_start;
        const fade_blends = this._fade_blends;
        const screen_errors = this._errors;
        const blends = this._blends;
        const selected = this._selected;
        const cursors = this._bucket_cursors;
        const shadow_cursors = this._bucket_shadow_cursors;
        const fade_cursors = this._bucket_fade_cursors;

        for ( let i = 0; i < count; ++i ) {
            const mask = masks[i];
            const out = fade_out[i];
            if ( mask === 0 && out === 255 ) continue;
            const rho = ( screen_errors[i] === LAZY_ERROR ) ? this._lazyScreenError( i ) : screen_errors[i];
            const error = ( rho !== rho ) ? 0 : Math.min( rho, FLOAT_MAX );
            const t = ( frames > 0 && fade_from[i] !== 255 ) ? ( frame - fade_start[i] + 1 ) / frames : 0;
            if ( mask !== 0 ) {
                const l = selected[i];
                const dst = ( ( mask & 1 ) !== 0 ? cursors[l]++ : shadow_cursors[l]++ ) * stride;
                this._copyRecord( i, dst );
                packed_f32[dst + LOD_FLOAT_OFFSET    ] = error;
                packed_f32[dst + LOD_FLOAT_OFFSET + 1] = blends[i];
                packed_f32[dst + LOD_FLOAT_OFFSET + 2] = encodeLevelFade( l, t );
            }
            if ( out !== 255 ) {
                const dst = fade_cursors[out]++ * stride;
                this._copyRecord( i, dst );
                packed_f32[dst + LOD_FLOAT_OFFSET    ] = error;
                packed_f32[dst + LOD_FLOAT_OFFSET + 1] = fade_blends[i];
                packed_f32[dst + LOD_FLOAT_OFFSET + 2] = encodeLevelFade( out, -t );
            }
        }
    }


    /**
     * パッキングした total 個のレコードを、非アクティブ側のバケット VBO へ転送してスワップする
     */
    private _uploadPackedRecords( device: Device, total: number ): void
    {
        if ( this._bucket_vbos[0] === null || this._bucket_vbo_records !== this._packed_records ) {
            for ( let i = 0; i < 2; ++i ) {
                this._bucket_vbos[i]?.destroy();
                this._bucket_vbos[i] = device.createBuffer( this._packed_records * this._byte_stride, GpuBuffer.Usage.VERTEX, true );
            }
            this._bucket_vbo_records = this._packed_records;
        }
        const next = this._bucket_current ^ 1;
        if ( total > 0 ) {
            ( this._bucket_vbos[next] as GpuBuffer ).write( ( this._packed_u8 as Uint8Array ).subarray( 0, total * this._byte_stride ) );
        }
        this._bucket_current = next;
    }


    /**
     * パッキング結果をクリアする
     *
     * インスタンスグループがいずれのビューにも入らない場合に、インスタンス個別の判定を行う {@link pack} の代わりに呼び出す。
     * 直前の選択結果も破棄する (読み出しは非描画レベル -1・誤差 NaN・マスク 0 となり、次回の {@link pack} ではヒステリシスを適用しない)。
     * 次回の {@link pack} は、入力が前回の {@link pack} と同一であっても再パッキングを行う。
     *
     * @return  空にして version を進めたとき true。すでに空であれば version を進めず false (次回の {@link pack} が再パッキングを行う点は同じ)
     */
    discardAll(): boolean
    {
        this._bucket_dirty = true;
        // シャドウのカウントはメインカメラのカウントを含む
        const shadow_counts = this._bucket_shadow_counts;
        const fade_counts = this._bucket_fade_counts;
        let empty = !this._pack_uses_master;
        for ( let l = 0; l < shadow_counts.length; ++l ) {
            if ( shadow_counts[l] !== 0 || fade_counts[l] !== 0 ) empty = false;
        }
        if ( !this._discarded ) {
            this._discarded = true;
            this._clearSelection();
        }
        // 視錐台外にある間も毎フレーム version を進めると、version を参照するシャドウの再ベイク判定が毎フレーム発火してしまう
        if ( empty ) return false;
        this._pack_uses_master = false;
        ++this._version;
        return true;
    }


    /**
     * ディスクリプタのインスタンスのスロット (`instanced`) にこのバッファのストライドを入れる
     *
     * 同じバリアント (RID など) がストライドの違うバッファで描かれるので、ディスクリプタではなくバッファが埋める。結果はディスクリプタごとに覚える。
     *
     * @param option - `Mesh.resolveOption` を通したディスクリプタ
     *
     * @internal
     */
    resolveOption( option: RenderPipeline.Option ): RenderPipeline.Option
    {
        const cached = this._resolved.get( option );
        if ( cached !== undefined ) return cached;
        const byte_stride = this._byte_stride;
        const resolved = { ...option, vertex_buffers: option.vertex_buffers.map(
            buffer => buffer.instanced ? { ...buffer, byte_stride } : buffer ) };
        this._resolved.set( option, resolved );
        return resolved;
    }


    /**
     * `bucket`・`lead`・`first` で描くレコードの頂点バッファと、その先頭のバイト位置
     *
     * エンコーダはこれを `setVertexBuffer( slot, buffer, byte_offset )` へ渡す。属性のレコード内の位置は {@link vertex_attributes}。
     * {@link beginFrame} 後にマスタ VBO を初めて使うときは未転送範囲を転送して VBO を交代する。
     * 返す領域は次の呼び出しで書き換わる。
     *
     * @param bucket  描画するレベルの番号 (省略時はマスタ VBO)
     * @param lead    レベル領域の先頭手前から描くクロスフェード元レコード数 (省略時は 0)
     * @param first   マスタ VBO から描く場合の先頭インスタンス番号 (省略時は 0)
     * @return        GPU リソースが無いとき null
     */
    vertexBinding( bucket?: number, lead: number = 0, first: number = 0 ): InstanceBuffer.VertexBinding | null
    {
        const glenv = this._glenv;
        if ( glenv === null ) {
            return null;
        }
        let vbo: GpuBuffer | null;
        let base: number;
        if ( bucket === undefined || this._pack_uses_master ) {
            vbo = this._readyMaster();
            base = first * this._byte_stride;
        }
        else {
            vbo = this._bucket_vbos[this._bucket_current];
            base = ( this._bucket_offsets[bucket] - lead ) * this._byte_stride;
        }
        if ( vbo === null ) {
            return null;
        }
        const binding = this._vertex_binding;
        binding.buffer = vbo;
        binding.byte_offset = base;
        return binding as InstanceBuffer.VertexBinding;
    }


    /**
     * GL リソースを破棄 (CPU 側のデータは保持する)
     */
    dispose(): void
    {
        const glenv = this._glenv;
        if ( glenv === null ) {
            return;
        }
        for ( let i = 0; i < 2; ++i ) {
            this._vbos[i]?.destroy();
            this._vbos[i] = null;
            this._bucket_vbos[i]?.destroy();
            this._bucket_vbos[i] = null;
        }
        this._bucket_vbo_records = 0;
        this._glenv = null;
        this._bucket_dirty = true;
    }


    /** このフレームで初めてマスタ VBO を使うとき、次の VBO へ未転送範囲を流して交代する。今フレーム描く VBO を返す */
    private _readyMaster(): GpuBuffer | null
    {
        if ( !this._master_ready ) {
            this._master_ready = true;
            const next = this._current ^ 1;
            const min = this._pending_min[next];
            const max = this._pending_max[next];
            if ( min < max ) {
                this._expandPlacements( min, max );
                this._expandAttributes( min, max );
                const stride = this._byte_stride;
                ( this._vbos[next] as GpuBuffer ).write( this._u8.subarray( min * stride, max * stride ), min * stride );
                this._pending_min[next] = this._capacity;
                this._pending_max[next] = 0;
            }
            this._current = next;
        }
        return this._vbos[this._current];
    }


    /** 両 VBO を CPU 側の全データで生成する (pending は空になる) */
    private _createBuffers( glenv: GLEnv ): void
    {
        this._expandPlacements( 0, this._capacity );
        this._expandAttributes( 0, this._capacity );
        for ( let i = 0; i < 2; ++i ) {
            const vbo = glenv.device.createBuffer( this._u8.byteLength, GpuBuffer.Usage.VERTEX, true );
            vbo.write( this._u8 );
            this._vbos[i] = vbo;
            this._pending_min[i] = this._capacity;
            this._pending_max[i] = 0;
        }
        this._glenv = glenv;
        // setCapacity がフレームの途中で作り直したとき、この後の書き込みを次の draw で転送させる
        this._master_ready = false;
    }


    /**
     * 中心 (x, y, z) (ノードローカル)、ワールド半径 radius の球が入りうるビューのマスク (group_mask の bit が無いビューは調べない)
     *
     * 呼び出し側が使うのは bit 0、0 かどうか、レベルのマスクの和 union だけなので、union にすでにあるカスケードは、
     * ほかのどのビューにも入らないときにだけ調べる。返すマスクには、union にすでにある bit が欠けることがある。
     * 平面は planes に bit (CullViews の平面番号) がある物だけを調べる (bit の無い平面の内側にあることを呼び出し側が確かめてあること)。
     * メインカメラ (bit 0) は調べず、呼び出し側が調べた結果 main (1 か 0) を使う。
     */
    private _instanceViewMask( views: CullViews, group_mask: number, union: number, x: number, y: number, z: number, radius: number, planes: number, main: number ): number
    {
        let mask = main;
        const cascades = group_mask & ~1;
        for ( let v = 1; v < views.count; ++v ) {
            const bit = 1 << v;
            if ( ( cascades & bit ) !== 0 && ( union & bit ) === 0 && CullViews.sphereInView( views, v, x, y, z, radius, planes ) ) {
                mask |= bit;
            }
        }
        if ( mask === 0 ) {
            for ( let v = 1; v < views.count; ++v ) {
                const bit = 1 << v;
                if ( ( cascades & union & bit ) !== 0 && CullViews.sphereInView( views, v, x, y, z, radius, planes ) ) {
                    return bit;
                }
            }
        }
        return mask;
    }


    /**
     * 中心 (x, y, z) (ノードローカル)、ワールド半径 radius の球がメインカメラに入れば 1、メインカメラに入らずカスケードのどれかに入れば 2、どれにも入らなければ 0
     * (group_mask の bit が無いビューは調べない。平面は {@link _instanceViewMask} と同じく planes に bit がある物だけを調べる)
     */
    private _viewHit( views: CullViews, group_mask: number, x: number, y: number, z: number, radius: number, planes: number ): number
    {
        if ( ( group_mask & 1 ) !== 0 && CullViews.sphereInView( views, 0, x, y, z, radius, planes ) ) return 1;
        for ( let v = 1; v < views.count; ++v ) {
            if ( ( group_mask & ( 1 << v ) ) !== 0 && CullViews.sphereInView( views, v, x, y, z, radius, planes ) ) return 2;
        }
        return 0;
    }


    /** 平面の判定に使うビューを記録し、前回の記録から変わったとき true を返す (tested が false なら平面を記録しない) */
    private _storeViews( views: CullViews, tested: boolean ): boolean
    {
        const kept = this._pack_views;
        let changed = false;
        const count = tested ? views.count : 0;
        if ( kept.count !== count ) {
            kept.count = count;
            changed = true;
        }
        for ( let v = 0; v < count; ++v ) {
            if ( kept.counts[v] !== views.counts[v] ) {
                kept.counts[v] = views.counts[v];
                changed = true;
            }
            for ( let i = views.offsets[v] * 4, end = i + views.counts[v] * 4; i < end; ++i ) {
                if ( kept.planes[i] !== views.planes[i] ) {
                    kept.planes[i] = views.planes[i];
                    changed = true;
                }
            }
        }
        return changed;
    }


    /**
     * グリッドセルを最新にし (変換またはバウンディングスフィアの中心が変わったときのみ再構築する)、セルごとに、外側にあるビュー (_cell_out) とインスタンス個別に判定する平面 (_cell_planes) を決定する
     *
     * 平面ごとに、セルの中心 AABB で `n·p + w` が最大の頂点がセルの最大ワールド半径でも外側 (`n·p + w < −r`) ならセルの全インスタンスがその外側にあり、
     * 最小の頂点が最小ワールド半径で外側でなければ全インスタンスが外側にない。頂点と半径はインスタンス個別の判定 ({@link CullViews.sphereInView}) と同じ順序の積和演算であり、
     * 浮動小数点丸めは各引数について単調であるため、セルの判定はインスタンス個別の判定と矛盾しない。中心が有限でないものを含むセルは AABB が NaN となり
     * ({@link _buildCells})、半径が NaN になるセルとともに、全平面をインスタンス個別に判定する。
     *
     * @param views         ビュー (ノードローカル座標系)
     * @param group_mask    インスタンスグループのマスク (ビットの無いビューは判定しない)
     * @param shape_radius  バウンディングスフィアの半径
     * @param scale         world のスケール係数
     * @param margin        ワールド半径に加算するマージン (m)。これにレベルのマージンの最小値・最大値を加算した範囲を半径の範囲とする
     */
    private _prepareCells( views: CullViews, group_mask: number, shape_radius: number, scale: number, margin: number ): void
    {
        if ( this._cell_version !== this._transform_version ) {
            this._buildCells();
            this._cell_version = this._transform_version;
        }
        const total = this._cell_total;
        const bounds = this._cell_bounds;
        const outs = this._cell_out;
        const needs = this._cell_planes;
        const planes = views.planes;
        for ( let c = 0; c < total; ++c ) {
            const b = 8 * c;
            const x0 = bounds[b], y0 = bounds[b + 1], z0 = bounds[b + 2], x1 = bounds[b + 3], y1 = bounds[b + 4], z1 = bounds[b + 5];
            // 空の区画 (有限でない中心を入れた区画は NaN でこうならない)
            if ( x0 === Infinity && x1 === -Infinity ) continue;
            const r0 = shape_radius * ( bounds[b + 6] * scale ) + margin + this._level_margin_min;
            const r1 = shape_radius * ( bounds[b + 7] * scale ) + margin + this._level_margin_max;
            if ( r0 !== r0 || r1 !== r1 ) {
                outs[c] = 0;
                needs[c] = CullViews.ALL_PLANES;
                continue;
            }
            const outside = -( r0 > r1 ? r0 : r1 );
            const inside = -( r0 < r1 ? r0 : r1 );
            let out = 0, need = 0;
            for ( let v = 0; v < views.count; ++v ) {
                if ( ( group_mask & ( 1 << v ) ) === 0 ) continue;
                const first = views.offsets[v];
                for ( let k = 0, o = first * 4; k < views.counts[v]; ++k, o += 4 ) {
                    const a = planes[o], e = planes[o + 1], f = planes[o + 2], w = planes[o + 3];
                    if ( a * ( a >= 0 ? x1 : x0 ) + e * ( e >= 0 ? y1 : y0 ) + f * ( f >= 0 ? z1 : z0 ) + w < outside ) {
                        out |= 1 << v;
                        break;
                    }
                    if ( !( a * ( a >= 0 ? x0 : x1 ) + e * ( e >= 0 ? y0 : y1 ) + f * ( f >= 0 ? z0 : z1 ) + w >= inside ) ) {
                        need |= 1 << ( first + k );
                    }
                }
            }
            outs[c] = out;
            needs[c] = need;
        }
    }


    /**
     * 先頭 count 個のインスタンスを中心の XY の一様な区画に分け、区画ごとの中心の箱と伸縮の上限の範囲を求める
     *
     * 分け方は前回の中心の範囲 (_cell_extent) を平均 CELL_INSTANCES 個ずつになるように切ったもので、範囲の外の中心は端の区画に入れる。
     * 入れた結果の範囲が分け方から 1 区画より外へ出たか半分より狭まったときは、その範囲で 1 回だけ分け直す。区画の箱と範囲は入れたインスタンスから
     * 求めるので、分け方は判定の結果を変えない。中心が有限でないか伸縮の上限が NaN のものを入れた区画は箱か範囲が NaN になり (Math.min・Math.max は NaN を返す)、
     * その区画のインスタンスは平面を全部調べる。
     */
    private _buildCells(): void
    {
        const count = this._count;
        const centers = this._centers;
        const stretches = this._stretches;
        const extent = this._cell_extent;
        const target = Math.max( 1, Math.min( MAX_CELLS, Math.floor( count / CELL_INSTANCES ) ) );
        if ( this._cell_of.length < count ) {
            this._cell_of = new Uint16Array( this._capacity );
        }
        const cell_of = this._cell_of;
        for ( let pass = 0; ; ++pass ) {
            const x0 = extent[0], y0 = extent[1];
            const wx = extent[2] - x0, wy = extent[3] - y0;
            let nx = 1, ny = 1;
            if ( wx > 0 && wy > 0 && wx < Infinity && wy < Infinity ) {
                nx = Math.max( 1, Math.min( target, Math.round( Math.sqrt( target * wx / wy ) ) ) );
                ny = Math.max( 1, Math.floor( target / nx ) );
            }
            else if ( wx > 0 ) {
                nx = target;
            }
            else if ( wy > 0 ) {
                ny = target;
            }
            const sx = ( wx > 0 ) ? nx / wx : 0;
            const sy = ( wy > 0 ) ? ny / wy : 0;
            const total = nx * ny;
            if ( this._cell_out.length < total ) {
                this._cell_bounds = new Float64Array( 8 * total );
                this._cell_out = new Uint8Array( total );
                this._cell_planes = new Int32Array( total );
            }
            const bounds = this._cell_bounds;
            for ( let b = 0, end = 8 * total; b < end; b += 8 ) {
                bounds[b] = bounds[b + 1] = bounds[b + 2] = bounds[b + 6] = Infinity;
                bounds[b + 3] = bounds[b + 4] = bounds[b + 5] = bounds[b + 7] = -Infinity;
            }
            this._cell_total = total;

            // 入れた有限の中心の範囲 (次の分け方)
            let lx = Infinity, ly = Infinity, hx = -Infinity, hy = -Infinity;
            for ( let i = 0, j = 0; i < count; ++i, j += 3 ) {
                const x = centers[j], y = centers[j + 1], z = centers[j + 2], s = stretches[i];
                // | 0 は NaN を 0 にし、分け方の外は端の列と行に寄せる
                const c = Math.max( 0, Math.min( ny - 1, ( ( y - y0 ) * sy ) | 0 ) ) * nx + Math.max( 0, Math.min( nx - 1, ( ( x - x0 ) * sx ) | 0 ) );
                cell_of[i] = c;
                const b = 8 * c;
                // 有限でない中心は箱を NaN にする (±Infinity の頂点は 0 の係数との積が有限の頂点と食い違う)
                const q = ( x - x ) + ( y - y ) + ( z - z );
                const fx = x + q, fy = y + q, fz = z + q;
                bounds[b    ] = Math.min( bounds[b    ], fx );
                bounds[b + 1] = Math.min( bounds[b + 1], fy );
                bounds[b + 2] = Math.min( bounds[b + 2], fz );
                bounds[b + 3] = Math.max( bounds[b + 3], fx );
                bounds[b + 4] = Math.max( bounds[b + 4], fy );
                bounds[b + 5] = Math.max( bounds[b + 5], fz );
                bounds[b + 6] = Math.min( bounds[b + 6], s );
                bounds[b + 7] = Math.max( bounds[b + 7], s );
                if ( fx < lx ) lx = fx;
                if ( fx > hx ) hx = fx;
                if ( fy < ly ) ly = fy;
                if ( fy > hy ) hy = fy;
            }
            extent[0] = lx;
            extent[1] = ly;
            extent[2] = hx;
            extent[3] = hy;
            const cx = ( wx > 0 ) ? wx / nx : 0;
            const cy = ( wy > 0 ) ? wy / ny : 0;
            const fits = lx >= x0 - cx && hx <= x0 + wx + cx && ly >= y0 - cy && hy <= y0 + wy + cy &&
                         !( hx - lx < 0.5 * wx ) && !( hy - ly < 0.5 * wy );
            if ( fits || pass > 0 ) break;
        }
    }


    /**
     * 先頭 count 個 (1 個以上) のインスタンス (matrices_only なら行列で設定したもののみ、1 個以上あること) で変換したバウンディングスフィアを包含する球を out に書き込む
     * ({@link computeBoundingSphere} の loose が false のときの算出法。settle は {@link _refreshShapeCache} へ渡す)
     */
    private _containShapes( center: Vector3, radius: number, out: Mesh.BoundingSphere, settle: boolean, matrices_only: boolean ): void
    {
        const count = this._count;
        this._refreshShapeCache( center, settle );
        const centers = this._centers;
        const stretches = this._stretches;
        const placed = this._placed;
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for ( let i = 0, j = 0; i < count; ++i, j += 3 ) {
            if ( matrices_only && placed[i] !== PLACED_MATRIX ) continue;
            const x = centers[j], y = centers[j + 1], z = centers[j + 2];
            const r = radius * stretches[i];
            if ( x - r < x0 ) x0 = x - r;
            if ( y - r < y0 ) y0 = y - r;
            if ( z - r < z0 ) z0 = z - r;
            if ( x + r > x1 ) x1 = x + r;
            if ( y + r > y1 ) y1 = y + r;
            if ( z + r > z1 ) z1 = z + r;
        }
        const cx = ( x0 + x1 ) / 2, cy = ( y0 + y1 ) / 2, cz = ( z0 + z1 ) / 2;

        let extent = 0;
        for ( let i = 0, j = 0; i < count; ++i, j += 3 ) {
            if ( matrices_only && placed[i] !== PLACED_MATRIX ) continue;
            const x = centers[j] - cx, y = centers[j + 1] - cy, z = centers[j + 2] - cz;
            const d = Math.sqrt( x * x + y * y + z * z ) + radius * stretches[i];
            if ( d > extent ) extent = d;
        }

        out.center[0] = cx;
        out.center[1] = cy;
        out.center[2] = cz;
        out.radius = extent;
    }


    /** インスタンス [begin, end) のバウンディングスフィアの中心と最大拡大率の上界を、次回参照時に再計算する */
    private _markShapeCacheDirty( begin: number, end: number ): void
    {
        if ( begin < this._cache_min ) this._cache_min = begin;
        if ( end > this._cache_max ) this._cache_max = end;
    }


    /**
     * 先頭 count 個のインスタンスの、バウンディングスフィアの中心 center をインスタンス行列で変換した座標と最大拡大率の上界を最新にする
     *
     * 変換を更新したインスタンスのみを再計算する。center が前回と異なれば全インスタンスを再計算する。count 以降の未計算範囲は残す。
     * settle が true で直前の選択のインスタンスを再計算する場合は、先に読み出し用のスクリーン空間誤差を確定させておく。
     */
    private _refreshShapeCache( center: Vector3, settle: boolean ): void
    {
        const cached = this._cached_center;
        if ( cached[0] !== center[0] || cached[1] !== center[1] || cached[2] !== center[2] ) {
            cached[0] = center[0];
            cached[1] = center[1];
            cached[2] = center[2];
            this._cache_min = 0;
            this._cache_max = this._capacity;
            this._cell_version = -1;
        }
        const begin = this._cache_min;
        const end = Math.min( this._cache_max, this._count );
        if ( begin >= end ) return;
        if ( settle && begin < this._selected_count ) this._settleScreenErrors();

        const f = this._f32;
        const stride = this._float_stride;
        const centers = this._centers;
        const stretches = this._stretches;
        const c0 = center[0], c1 = center[1], c2 = center[2];
        const placed = this._placed;
        const p = this._placements;
        for ( let i = begin, b = begin * stride; i < end; ++i, b += stride ) {
            if ( placed[i] !== PLACED_MATRIX ) {
                const o = i * PLACEMENT_SIZE;
                const x = p[o + 3], y = p[o + 4], z = p[o + 5], w = p[o + 6], s = p[o + 7];
                const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
                centers[3 * i    ] = p[o    ] + s * ( ( 1 - 2 * ( yy + zz ) ) * c0 + 2 * ( xy - wz ) * c1 + 2 * ( xz + wy ) * c2 );
                centers[3 * i + 1] = p[o + 1] + s * ( 2 * ( xy + wz ) * c0 + ( 1 - 2 * ( xx + zz ) ) * c1 + 2 * ( yz - wx ) * c2 );
                centers[3 * i + 2] = p[o + 2] + s * ( 2 * ( xz - wy ) * c0 + 2 * ( yz + wx ) * c1 + ( 1 - 2 * ( xx + yy ) ) * c2 );
                stretches[i] = Math.abs( s );
                continue;
            }
            centers[3 * i    ] = f[b    ] * c0 + f[b + 1] * c1 + f[b +  2] * c2 + f[b +  3];
            centers[3 * i + 1] = f[b + 4] * c0 + f[b + 5] * c1 + f[b +  6] * c2 + f[b +  7];
            centers[3 * i + 2] = f[b + 8] * c0 + f[b + 9] * c1 + f[b + 10] * c2 + f[b + 11];
            stretches[i] = maxStretch( f[b], f[b + 1], f[b + 2], f[b + 4], f[b + 5], f[b + 6], f[b + 8], f[b + 9], f[b + 10] );
        }
        if ( end < this._cache_max ) {
            this._cache_min = end;
        }
        else {
            this._cache_min = this._capacity;
            this._cache_max = 0;
        }
    }


    /**
     * δ = 1 の画面誤差 unit (Pixels) の球について、直前に選んだレベル previous (レベルの数以上は無し) を優先してレベルを選ぶ (LodNode と同じ規則)
     *
     * unit が +Infinity (カメラが球の中) か NaN なら最も細かいレベル。それ以外は ρ_i = δ_i · unit が許容値 tau 以下の最も粗いレベル (無ければ最も細かいレベル) で、
     * previous があり ρ_previous ≤ tau · (1 + h / 2) なら、ρ_i ≤ tau / (1 + h / 2) の最も粗いレベルが previous より粗いときだけそのレベルへ移る。
     */
    private _selectLevel( unit: number, previous: number, tau: number, h: number ): number
    {
        if ( !( unit < Infinity ) ) return this._finest_level;
        const errors = this._level_errors;
        const k = 1 + h / 2;
        if ( previous >= errors.length || errors[previous] * unit > tau * k ) {
            return this._coarsestWithin( tau / unit, this._finest_level );
        }
        const coarser = this._coarsestWithin( tau / ( k * unit ), -1 );
        return ( coarser >= 0 && errors[coarser] > errors[previous] ) ? coarser : previous;
    }


    private _ensurePlacements(): Float32Array
    {
        if ( this._placements.length === 0 ) {
            this._placements = new Float32Array( this._capacity * PLACEMENT_SIZE );
        }
        return this._placements;
    }


    /** 配置を書いたインスタンス [begin, end) の印を付ける */
    private _markPlaced( begin: number, end: number ): void
    {
        this._markDirty( begin, end );
        this._markShapeCacheDirty( begin, end );
        if ( begin < this._unexpanded_min ) this._unexpanded_min = begin;
        if ( end > this._unexpanded_max ) this._unexpanded_max = end;
        ++this._transform_version;
    }


    /** インスタンス [begin, end) のうち、配置で書いてマスタの行をまだ書いていないものの行を書く */
    private _expandPlacements( begin: number, end: number ): void
    {
        const lo = Math.max( begin, this._unexpanded_min );
        const hi = Math.min( end, this._unexpanded_max );
        if ( lo >= hi ) return;
        const placed = this._placed;
        const stride = this._float_stride;
        for ( let i = lo; i < hi; ++i ) {
            if ( placed[i] === PLACED_UNEXPANDED ) {
                this._writePlacementRows( i, this._f32, i * stride );
                placed[i] = PLACED_EXPANDED;
            }
        }
        if ( lo === this._unexpanded_min && hi === this._unexpanded_max ) {
            this._unexpanded_min = this._capacity;
            this._unexpanded_max = 0;
        }
    }


    /** 名前付き属性を書いたインスタンス [begin, end) の印を付ける */
    private _markAttributes( begin: number, end: number ): void
    {
        this._markDirty( begin, end );
        if ( begin < this._stale_min ) this._stale_min = begin;
        if ( end > this._stale_max ) this._stale_max = end;
    }


    /** インスタンス [begin, end) のうち、マスタの区画が名前付き属性の値より古いことがあるものの区画を値から書く */
    private _expandAttributes( begin: number, end: number ): void
    {
        const lo = Math.max( begin, this._stale_min );
        const hi = Math.min( end, this._stale_max );
        if ( lo >= hi ) return;
        const entries = this._attribute_entries;
        const u8 = this._u8;
        const u32 = this._u32;
        const stride = this._float_stride;
        for ( let a = 0; a < entries.length; ++a ) {
            const entry = entries[a];
            const size = entry.size;
            const from = this._attribute_words[entry.index];
            if ( entry.unorm8 ) {
                const bytes = this._byte_stride;
                for ( let i = lo, o = lo * bytes + InstanceBuffer.BASE_BYTES + 16 * entry.slot + entry.component; i < hi; ++i, o += bytes ) {
                    for ( let c = 0; c < size; ++c ) u8[o + c] = from[i * size + c];
                }
            }
            else {
                for ( let i = lo, o = lo * stride + InstanceBuffer.BASE_BYTES / 4 + 4 * entry.slot + entry.component; i < hi; ++i, o += stride ) {
                    for ( let c = 0; c < size; ++c ) u32[o + c] = from[i * size + c];
                }
            }
        }
        if ( lo === this._stale_min ) this._stale_min = hi;
        else if ( hi === this._stale_max ) this._stale_max = lo;
        if ( this._stale_min >= this._stale_max ) {
            this._stale_min = this._capacity;
            this._stale_max = 0;
        }
    }


    /** インスタンス i の配置を、行優先 3×4 の行 (回転 × スケールと位置) として dst[o..o + 11] に書く */
    private _writePlacementRows( i: number, dst: Float32Array, o: number ): void
    {
        const p = this._placements;
        const b = i * PLACEMENT_SIZE;
        const x = p[b + 3], y = p[b + 4], z = p[b + 5], w = p[b + 6], s = p[b + 7];
        const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
        dst[o    ] = s * ( 1 - 2 * ( yy + zz ) ); dst[o + 1] = s * 2 * ( xy - wz );       dst[o +  2] = s * 2 * ( xz + wy );       dst[o +  3] = p[b    ];
        dst[o + 4] = s * 2 * ( xy + wz );       dst[o + 5] = s * ( 1 - 2 * ( xx + zz ) ); dst[o +  6] = s * 2 * ( yz - wx );       dst[o +  7] = p[b + 1];
        dst[o + 8] = s * 2 * ( xz - wy );       dst[o + 9] = s * 2 * ( yz + wx );       dst[o + 10] = s * ( 1 - 2 * ( xx + yy ) ); dst[o + 11] = p[b + 2];
    }


    /**
     * パーツを持たない最粗レベル (幾何誤差 δ が最大で、同値なら先に登録したもの) があれば、直前の選択レベル (255 は無し) ごとに、
     * そのレベルを確実に選択する球表面までのワールド距離の下限を `s` (インスタンスとノードのスケール係数) で割った値 (m) を `_drop_reach` に書き込み、そのレベルを返す。無ければ -1
     *
     * {@link _selectLevel} の規則では、`δ · s · K / D` が、直前の選択レベルがそのレベルなら `τ · (1 + h / 2)`、直前の選択レベルが無ければ `τ`、
     * それ以外なら `τ / (1 + h / 2)` 以下のときにそのレベルを選択する (直前の選択レベルは δ が同値なら先に登録した方なので、そのレベルより細かい)。
     */
    private _prepareDropReach( K: number, tau: number, h: number ): number
    {
        const order = this._level_order;
        if ( order.length === 0 || this._level_drawn[order[0]] !== 0 ) return -1;
        const drop = order[0];
        const n = this._level_errors.length;
        const delta = this._level_errors[drop];
        const k = 1 + h / 2;
        const reach = this._drop_reach;
        for ( let l = 0; l < n; ++l ) {
            reach[l] = ( l === drop ) ? delta * K / ( tau * k ) : delta * K * k / tau;
        }
        reach.fill( delta * K / tau, n );
        return drop;
    }


    /** 直前の選択のインスタンス i の画面誤差 (Pixels。pack の式を、pack の入力と保持した中心・伸縮の上限で求める) */
    private _lazyScreenError( i: number ): number
    {
        const key = this._pack_key;
        const centers = this._centers;
        const s = this._stretches[i] * this._pack_scale;
        const radius = key[16] * s + key[17];
        const dx = centers[3 * i] - key[0], dy = centers[3 * i + 1] - key[1], dz = centers[3 * i + 2] - key[2];
        const ex = key[3] * dx + key[6] * dy + key[ 9] * dz;
        const ey = key[4] * dx + key[7] * dy + key[10] * dz;
        const ez = key[5] * dx + key[8] * dy + key[11] * dz;
        const d = Math.sqrt( ex * ex + ey * ey + ez * ez ) - radius;
        const per_meter = ( d <= 0 ) ? Infinity : key[19] / Math.max( d, key[20] );
        return ( per_meter === Infinity ) ? Infinity : radius * per_meter;
    }


    /** 読み出しで求める画面誤差を _errors に書き、保持した中心を書き換えられるようにする */
    private _settleScreenErrors(): void
    {
        if ( !this._lazy_errors ) return;
        const errors = this._errors;
        for ( let i = 0, count = this._selected_count; i < count; ++i ) {
            if ( errors[i] === LAZY_ERROR ) errors[i] = this._lazyScreenError( i );
        }
        this._lazy_errors = false;
    }


    /**
     * 直前の選択でメインカメラに入るインスタンスのレベルの三角形数の変化を、`lod.histogram` と同じ基準許容値のヒストグラムとして返す
     *
     * 前回算出したヒストグラムが直前の選択かつ同じ基準許容値のものであれば、再計算せずそれを返す。
     */
    private _contributionTo( lod: InstanceBuffer.LodInput ): LodHistogram
    {
        const tau = ( lod.histogram as LodHistogram ).tolerance;
        let histogram = this._contribution;
        if ( histogram !== null && this._contribution_valid && histogram.tolerance === tau ) return histogram;
        histogram ??= this._contribution = new LodHistogram();
        histogram.begin( tau );
        const steps = this._level_steps;
        steps.build( tau, this._level_errors, this._level_order, lod.costs, lod.hysteresis );
        const basis = this._basis;
        const units = this._units;
        const main = this._main;
        for ( let i = 0, count = this._selected_count; i < count; ++i ) {
            if ( main[i] !== 0 ) {
                histogram.addLevelSteps( steps, units[i], basis[i] );
            }
        }
        this._contribution_valid = true;
        return histogram;
    }


    /**
     * 幾何誤差が limit 以下のレベルのうち最も粗いもの (同じ幾何誤差なら先に登録したレベル)。無ければ fallback
     *
     * limit は δ の上限 (m) で、ρ ≤ 許容値 を δ ≤ 許容値 / (δ = 1 の ρ) に直したもの。
     */
    private _coarsestWithin( limit: number, fallback: number ): number
    {
        const order = this._level_order;
        const errors = this._level_errors;
        for ( let k = 0; k < order.length; ++k ) {
            if ( errors[order[k]] <= limit ) return order[k];
        }
        return fallback;
    }


    /** 直前の選択を捨てる (選んだレベル・読み出し・レベルごとの数・フェード) */
    private _clearSelection(): void
    {
        this._lazy_errors = false;
        this._selected.fill( 255 );
        this._basis.fill( 255 );
        this._contribution_valid = false;
        this._read_levels.fill( -1 );
        this._errors.fill( NaN );
        this._view_masks.fill( 0 );
        this._bucket_counts.fill( 0 );
        this._bucket_shadow_counts.fill( 0 );
        this._bucket_view_masks.fill( 0 );
        this._bucket_fade_counts.fill( 0 );
        this._fade_from.fill( 255 );
        this._unseen.fill( 0 );
        this._fading = false;
    }


    /** CPU 側の配列を capacity 個分に作り直し、両方に収まるインスタンスを写す (詰め直しの配列は次の詰め直しで作る) */
    private _resize( capacity: number ): void
    {
        this._settleScreenErrors();
        const keep = Math.min( this._capacity, capacity );
        const data = new ArrayBuffer( capacity * this._byte_stride );
        const u8 = new Uint8Array( data );
        u8.set( this._u8.subarray( 0, keep * this._byte_stride ) );
        this._f32 = new Float32Array( data );
        this._u8 = u8;
        this._u32 = new Uint32Array( data );
        for ( const entry of this._attribute_entries ) {
            const size = entry.size;
            const values = entry.unorm8 ? new Uint8Array( capacity * size ) : new Float32Array( capacity * size );
            const words = ( values instanceof Uint8Array ) ? values : new Uint32Array( values.buffer );
            if ( keep > 0 ) words.set( this._attribute_words[entry.index].subarray( 0, keep * size ) );
            this._attribute_values[entry.index] = values;
            this._attribute_words[entry.index] = words;
            for ( let i = keep; i < capacity; ++i ) this._storeAttribute( entry, i, entry.default, 0 );
        }
        for ( let i = keep; i < capacity; ++i ) {
            this._setIdentity( i );
            this._setColorBytes( i, 255, 255, 255, 255 );
        }
        // 写したマスタの区画は古い値のことがあり、増やした分は既定値を書いていない
        this._stale_min = 0;
        this._stale_max = capacity;
        this._visible = resized( this._visible, new Uint8Array( capacity ), keep, 1 );
        if ( this._placements.length > 0 ) {
            const placements = new Float32Array( capacity * PLACEMENT_SIZE );
            placements.set( this._placements.subarray( 0, keep * PLACEMENT_SIZE ) );
            this._placements = placements;
        }
        this._placed = resized( this._placed, new Uint8Array( capacity ), keep, PLACED_MATRIX );
        this._unexpanded_min = Math.min( this._unexpanded_min, keep );
        this._unexpanded_max = Math.min( this._unexpanded_max, keep );
        this._selected = resized( this._selected, new Uint8Array( capacity ), keep, 255 );
        this._read_levels = resized( this._read_levels, new Int8Array( capacity ), keep, -1 );
        this._errors = resized( this._errors, new Float32Array( capacity ), keep, NaN );
        this._blends = resized( this._blends, new Float32Array( capacity ), keep, 0 );
        this._fade_from = resized( this._fade_from, new Uint8Array( capacity ), keep, 255 );
        this._fade_start = resized( this._fade_start, new Float64Array( capacity ), keep, 0 );
        this._fade_out = resized( this._fade_out, new Uint8Array( capacity ), keep, 255 );
        this._fade_blends = resized( this._fade_blends, new Float32Array( capacity ), keep, 0 );
        this._unseen = resized( this._unseen, new Uint8Array( capacity ), keep, 0 );
        this._view_masks = resized( this._view_masks, new Uint8Array( capacity ), keep, 0 );
        this._basis = resized( this._basis, new Uint8Array( capacity ), keep, 255 );
        this._units = resized( this._units, new Float64Array( capacity ), keep, NaN );
        this._main = resized( this._main, new Uint8Array( capacity ), keep, 0 );
        this._centers = new Float64Array( 3 * capacity );
        this._stretches = new Float64Array( capacity );
        this._cache_min = 0;
        this._cache_max = capacity;
        this._contribution_valid = false;
        this._packed_u32 = null;
        this._packed_u8 = null;
        this._packed_f32 = null;
        this._packed_records = 0;
        this._capacity = capacity;
        for ( let i = 0; i < 2; ++i ) {
            this._pending_min[i] = capacity;
            this._pending_max[i] = 0;
        }
    }


    /**
     * 詰め直し用の CPU 側配列を records 個以上のレコード分確保する (最初に詰め直すときと、上限を変えた後と、フェードで capacity を超えるときだけ)
     *
     * 最初は records と capacity の大きい方の個数分で、超えるときは 1.5 倍ずつ (records 以上) 2 × capacity (全インスタンスがフェードの途中) まで増やす。
     */
    private _ensureBucketStorage( records: number ): void
    {
        if ( this._packed_u32 !== null && records <= this._packed_records ) {
            return;
        }
        const size = ( this._packed_u32 === null ) ? Math.max( records, this._capacity )
                   : Math.min( 2 * this._capacity, Math.max( records, Math.ceil( 1.5 * this._packed_records ) ) );
        const data = new ArrayBuffer( size * this._byte_stride );
        this._packed_u32 = new Uint32Array( data );
        this._packed_u8 = new Uint8Array( data );
        this._packed_f32 = new Float32Array( data );
        this._packed_records = size;
    }


    /** インスタンス i のレコード (行・色・名前付き属性の区画) を詰め直しの配列の 4 バイト単位の位置 dst へ写す (LOD の値は書かない) */
    private _copyRecord( i: number, dst: number ): void
    {
        const packed = this._packed_u32 as Uint32Array;
        const packed_u8 = this._packed_u8 as Uint8Array;
        const src_u32 = this._u32;
        const stride = this._float_stride;
        const src = i * stride;
        let k = 0;
        if ( this._placed[i] === PLACED_UNEXPANDED ) {
            this._writePlacementRows( i, this._packed_f32 as Float32Array, dst );
            k = 12;
        }
        for ( ; k < stride; ++k ) {
            packed[dst + k] = src_u32[src + k];
        }
        const entries = this._attribute_entries;
        const words = this._attribute_words;
        for ( let a = 0; a < entries.length; ++a ) {
            const entry = entries[a];
            const size = entry.size;
            const from = words[entry.index];
            if ( entry.unorm8 ) {
                const o = dst * 4 + InstanceBuffer.BASE_BYTES + 16 * entry.slot + entry.component;
                for ( let c = 0; c < size; ++c ) packed_u8[o + c] = from[i * size + c];
            }
            else {
                const o = dst + InstanceBuffer.BASE_BYTES / 4 + 4 * entry.slot + entry.component;
                for ( let c = 0; c < size; ++c ) packed[o + c] = from[i * size + c];
            }
        }
    }


    /**
     * インスタンス i のレベルが shown (直前の選択。255 は無し) から l になったときのフェードを進め ({@link pack} の「フェード」)、
     * 切り替える前のレベルのレコードを詰めるなら _fade_out・_fade_blends とレベルの数・マスクに書く。フェードの途中なら true
     *
     * 球 (x, y, z, radius) と views・gm・tested・bits は {@link pack} がそのレベルの判定に使うもの。per_level は幾何誤差 1 m あたりの ρ'。
     */
    private _stepFade( i: number, shown: number, l: number, frame: number, frames: number, views: CullViews, gm: number, tested: boolean,
                       x: number, y: number, z: number, radius: number, bits: number, per_level: number, tau: number ): boolean
    {
        const from = this._fade_from;
        const start = this._fade_start;
        if ( shown === 255 ) {
            from[i] = 255;
        }
        else if ( shown !== l ) {
            if ( start[i] !== frame || from[i] === 255 ) {
                from[i] = shown;
                start[i] = frame;
            }
            else if ( from[i] === l ) {
                from[i] = 255;
            }
        }
        else if ( from[i] !== 255 && !( frame - start[i] < frames ) ) {
            from[i] = 255;
        }
        const p = from[i];
        if ( p === 255 ) return false;
        if ( p < this._level_drawn.length && this._level_drawn[p] !== 0 ) {
            const r = radius + this._level_margins[p];
            const in_main = tested ? ( ( gm & 1 ) !== 0 && CullViews.sphereInView( views, 0, x, y, z, r, bits ) ) : ( gm & 1 ) !== 0;
            if ( in_main ) {
                const rho = this._level_errors[p] * per_level;
                this._fade_out[i] = p;
                this._fade_blends[i] = Math.min( Math.max( 2 * rho / tau - 1, 0 ), 1 );
                ++this._bucket_fade_counts[p];
                this._bucket_view_masks[p] |= 1;
            }
        }
        return true;
    }


    private _checkIndex( index: number ): void
    {
        if ( !Number.isInteger( index ) || index < 0 || index >= this._capacity ) {
            throw new RangeError( "instance index out of range: " + index );
        }
    }


    /** 一括設定の範囲検査。インスタンス数を返す */
    private _checkRange( offset: number, length: number, components: number ): number
    {
        if ( !Number.isInteger( offset ) || offset < 0 ) {
            throw new RangeError( "instance offset out of range: " + offset );
        }
        if ( length % components !== 0 ) {
            throw new Error( "data length must be a multiple of " + components );
        }
        const count = length / components;
        if ( offset + count > this._capacity ) {
            throw new RangeError( "instance range exceeds capacity: " + ( offset + count ) + " > " + this._capacity );
        }
        return count;
    }


    private _markDirty( begin: number, end: number ): void
    {
        for ( let i = 0; i < 2; ++i ) {
            if ( begin < this._pending_min[i] ) this._pending_min[i] = begin;
            if ( end > this._pending_max[i] ) this._pending_max[i] = end;
        }
        this._bucket_dirty = true;
        ++this._version;
    }


    private _setIdentity( index: number ): void
    {
        const f = this._f32;
        const base = index * this._float_stride;
        f[base + 0] = 1; f[base + 1] = 0; f[base + 2]  = 0; f[base + 3]  = 0;
        f[base + 4] = 0; f[base + 5] = 1; f[base + 6]  = 0; f[base + 7]  = 0;
        f[base + 8] = 0; f[base + 9] = 0; f[base + 10] = 1; f[base + 11] = 0;
    }


    /** 列優先 4×4 の上 3 行を row-major に並べ替えて格納する */
    private _storeTransform( index: number, m: ArrayLike<number>, o: number ): void
    {
        this._placed[index] = PLACED_MATRIX;
        const f = this._f32;
        const base = index * this._float_stride;
        f[base + 0] = m[o + 0]; f[base + 1] = m[o + 4]; f[base + 2]  = m[o + 8];  f[base + 3]  = m[o + 12];
        f[base + 4] = m[o + 1]; f[base + 5] = m[o + 5]; f[base + 6]  = m[o + 9];  f[base + 7]  = m[o + 13];
        f[base + 8] = m[o + 2]; f[base + 9] = m[o + 6]; f[base + 10] = m[o + 10]; f[base + 11] = m[o + 14];
    }


    private _storeColor( index: number, c: ArrayLike<number>, o: number ): void
    {
        this._setColorBytes( index, quantize( c[o] ), quantize( c[o + 1] ), quantize( c[o + 2] ), quantize( c[o + 3] ) );
    }


    private _setColorBytes( index: number, r: number, g: number, b: number, a: number ): void
    {
        const u8 = this._u8;
        const base = index * this._byte_stride + 48;
        u8[base] = r; u8[base + 1] = g; u8[base + 2] = b; u8[base + 3] = a;
    }


    private _storeAttribute( entry: InstanceBuffer.LayoutEntry, index: number, v: ArrayLike<number>, o: number ): void
    {
        const dst = this._attribute_values[entry.index];
        const base = index * entry.size;
        for ( let k = 0; k < entry.size; ++k ) dst[base + k] = entry.unorm8 ? quantize( v[o + k] ) : v[o + k];
    }

}


namespace InstanceBuffer {


/**
 * {@link InstanceBuffer.pack} における LOD 選択パラメータ
 * @internal
 */
export interface LodInput {

    /** メインカメラの焦点距離 K (Pixels、描画バッファのピクセル単位) */
    focal_length: number;

    /** メインカメラの near クリップ距離 (m) */
    near: number;

    /** スクリーン空間誤差の許容値 (Pixels。`Scene.lod_tolerance`、または三角形予算に応じて引き上げた τ') */
    tolerance: number;

    /** LOD レベル遷移のヒステリシス幅 (τ に対する比率) */
    hysteresis: number;

    /** 前回の選択レベルをヒステリシスで維持するかどうか (直前の収集で未選択の場合は `false`) */
    keep_previous: boolean;

    /** シェーダフックが LOD 情報を参照するかどうか (`true` の場合は単一レベルで全インスタンスが可視であってもマスタ VBO を使用せずパッキングを行う) */
    fresh_lod: boolean;

    /** 前回の選択時に基準としたレベルを引き続き基準とするかどうか (三角形予算超過により許容値を引き上げて再選択する際に `keep_previous` とともに `true` にする) */
    reselect: boolean;

    /** 許容値ごとの三角形数ヒストグラム (集計しない場合は `null`) */
    histogram: LodHistogram | null;

    /** 各レベルの 1 インスタンスあたりの三角形数 (レベル番号順、パーツの合計) */
    costs: ArrayLike<number>;

    /** 現在のフレーム番号 (Viewer のフレーム番号。クロスフェードの経過フレーム数の算出に使用) */
    frame: number;

    /** LOD 切り替え時のクロスフェードのフレーム数 (0 の場合はフェードなし。{@link InstanceBuffer.pack} を参照) */
    fade_frames: number;

}


/**
 * インスタンスのレコードの頂点属性 1 つ分 ({@link InstanceBuffer.vertex_attributes})
 * @internal
 */
export interface VertexAttribute {

    /** シェーダの `in` 変数名 */
    readonly name: string;

    /** `GPUVertexFormat` 文字列 */
    readonly format: string;

    /** レコード先頭からのバイト位置 */
    readonly byte_offset: number;

}


/**
 * レコードを描く頂点バッファと、描く先頭レコードのバイト位置 ({@link InstanceBuffer.vertexBinding})
 * @internal
 */
export interface VertexBinding {

    readonly buffer: GpuBuffer;

    /** バッファ先頭からのバイト位置 (`byte_stride` の倍数) */
    readonly byte_offset: number;

}


/**
 * カスタムインスタンス属性の宣言 ({@link InstanceBuffer.createLayout} の入力、検証済み)
 * @internal
 */
export interface AttributeDeclaration {

    readonly name: string;

    /** 成分数 (1〜4) */
    readonly size: number;

    /** 8 bit 符号なし正規化整数 (`unorm8`, 0–1) として格納するかどうか */
    readonly unorm8: boolean;

    /** 既定値 (`size` 要素) */
    readonly default: ArrayLike<number>;

}


/**
 * カスタムインスタンス属性のメモリレイアウト
 * @internal
 */
export interface Layout {

    /** 各属性スロット (レコードの 64 B 以降、16 B 単位) のデータ型。`"float"` は `float × 4`、`"unorm8"` は先頭 4 B の RGBA8 正規化整数 */
    readonly slot_types: readonly ( "float" | "unorm8" )[];

    /** 属性名から配置情報へのマップ (宣言順) */
    readonly attributes: ReadonlyMap<string, LayoutEntry>;

}


/**
 * カスタムインスタンス属性 1 つ分の配置情報
 * @internal
 */
export interface LayoutEntry {

    /** 宣言順のインデックス */
    readonly index: number;

    /** 属性スロット番号 */
    readonly slot: number;

    /** スロット内の先頭成分インデックス (0〜3) */
    readonly component: number;

    readonly size: number;

    readonly unorm8: boolean;

    readonly default: Float32Array;

}


/**
 * カスタムインスタンス属性を宣言順にスロットへパッキングしたレイアウトを生成する
 *
 * 各属性について、同じデータ型のスロットのうち空き成分数が足りる最初のスロットに割り当て、該当するスロットがなければ新規スロットを追加する (既配置の属性は移動しない)。
 *
 * @throws Error  必要なスロット数が {@link InstanceBuffer.MAX_ATTRIBUTE_SLOTS} を超える場合
 * @internal
 */
export function createLayout( declarations: readonly AttributeDeclaration[] ): Layout
{
    const slot_types: ( "float" | "unorm8" )[] = [];
    const used: number[] = [];
    const attributes = new Map<string, LayoutEntry>();
    for ( const d of declarations ) {
        const type = d.unorm8 ? "unorm8" : "float";
        let slot = slot_types.findIndex( ( t, k ) => t === type && used[k] + d.size <= 4 );
        if ( slot < 0 ) {
            if ( slot_types.length >= InstanceBuffer.MAX_ATTRIBUTE_SLOTS ) {
                throw new Error( "instance attributes need more than " + InstanceBuffer.MAX_ATTRIBUTE_SLOTS + " slots of 4 components (float and unorm8 attributes take separate slots)" );
            }
            slot = slot_types.length;
            slot_types.push( type );
            used.push( 0 );
        }
        attributes.set( d.name, Object.freeze( {
            index: attributes.size, slot, component: used[slot], size: d.size, unorm8: d.unorm8, default: Float32Array.from( d.default ),
        } ) );
        used[slot] += d.size;
    }
    return Object.freeze( { slot_types: Object.freeze( slot_types ), attributes } );
}


} // namespace InstanceBuffer


function checkCapacity( capacity: number ): void
{
    if ( !Number.isInteger( capacity ) || capacity < 1 ) {
        throw new RangeError( "capacity must be a positive integer" );
    }
}


/** src の先頭 keep 要素を dst に写し、残りを fill で埋めて dst を返す */
function resized<T extends Uint8Array | Int8Array | Float32Array | Float64Array>( src: T, dst: T, keep: number, fill: number ): T
{
    dst.set( src.subarray( 0, keep ) as T );
    dst.fill( fill, keep );
    return dst;
}


/** key[index] を value にし、変わったとき true (NaN 同士は同じとみなす) */
function storeKey( key: Float64Array, index: number, value: number ): boolean
{
    const prev = key[index];
    key[index] = value;
    const now = key[index];
    return prev !== now && !( prev !== prev && now !== now );
}


const PACK_KEY_LENGTH = 26;


// 区画の平均のインスタンス数、区画の数の上限 (区画の番号を Uint16 に置く)、区画で判定する最小のインスタンス数の既定値
const CELL_INSTANCES = 64;
const MAX_CELLS = 4096;
const CELL_MIN_COUNT = 256;


/**
 * 1 インスタンスの配置情報 ({@link InstanceBuffer.setPlacement}) の要素数
 * @internal
 */
export const PLACEMENT_SIZE = 8;


// インスタンス変換の設定種別: 行列指定、配置指定 (マスタ配列へ未展開)、配置指定 (マスタ配列へ展開済み)
const PLACED_MATRIX = 0;
const PLACED_UNEXPANDED = 1;
const PLACED_EXPANDED = 2;


// 2 乗距離の比較と、平方根・除算を経る LOD 選択との浮動小数点丸め誤差を吸収する係数 (境界付近のインスタンスは平方根を計算する経路で判定する)
const DROP_SAFETY = 1 + 1e-9;


// _errors においてスクリーン空間誤差を読み出し時に遅延計算することを示すセンチネル値 (マージンが負でもスクリーン空間誤差は -Infinity にはならない)
const LAZY_ERROR = -Infinity;


const EMPTY_LAYOUT: InstanceBuffer.Layout = Object.freeze( { slot_types: Object.freeze( [] ), attributes: new Map() } );


// パッキング済みレコードにおける LOD 情報 (screen_error, lod_blend, level + fade) の float オフセット (INSTANCE_ATTRIB_OFFSETS[4] / 4)
const LOD_FLOAT_OFFSET = 13;


/**
 * 単精度浮動小数点 (float32) の最大有限値 (シェーダフックの LOD 入力において、カメラがバウンディングスフィア内部にあるときのスクリーン空間誤差 `+Infinity` の代わりに渡す値)
 * @internal
 */
export const FLOAT_MAX = 3.4028234663852886e38;


// 列優先 4×4 行列の左上 3×3 要素のインデックス
// pack の入力キャッシュ (_pack_key) で、クロスフェードのフレーム数を格納する位置。その他の入力は _storePackKey が 0〜24 に格納する
const PACK_KEY_FADE_FRAMES = 25;

const LINEAR_INDICES = [0, 1, 2, 4, 5, 6, 8, 9, 10] as const;


/**
 * LOD レベル `level` (`0`〜`MAX_LEVELS - 1`) とクロスフェード係数 `fade` (`-1`〜`1`) を `a_instance_lod.z` の 1 つの float にエンコードした値 `4 · level + 2 + fade`
 *
 * シェーダ側では `level = floor( v / 4 )`、`fade = v - (4 · level + 2)` でデコードする (`model.vert`)。`fade` を 1/1024 刻みに量子化してから加算するため
 * float32 で丸め誤差なく表現でき、同じ `|fade|` を持つ遷移前後のレコードはシェーダでも符号のみが異なる値として復元される。
 * 非ゼロの `fade` は 0 へ丸めず最小刻み (`±1/1024`) とする。
 * @internal
 */
export function encodeLevelFade( level: number, fade: number ): number
{
    if ( fade === 0 ) return 4 * level + 2;
    const steps = Math.max( Math.round( Math.abs( fade ) * FADE_STEPS ), 1 );
    return 4 * level + 2 + Math.sign( fade ) * steps / FADE_STEPS;
}


// encodeLevelFade における fade の量子化ステップ数 (2 のべき乗とすることで 4 · level + 2 + fade が float32 で丸め誤差を生じない)
const FADE_STEPS = 1024;


/** リニア値 (0–1) を 8 bit 整数 (0–255) に量子化する (範囲外はクランプ) */
function quantize( value: number ): number
{
    return Math.round( Math.min( Math.max( value, 0 ), 1 ) * 255 );
}


/**
 * シェーダ側の属性名 (model.vert の HAS_INSTANCING と対応。レイアウト順)
 *
 * | byte | 属性 | 内容 |
 * |---|---|---|
 * | 0, 16, 32 | `a_instance_row0..2` | 3×4 アフィン変換行列の各行 (`float × 4`) |
 * | 48 | `a_instance_color` | インスタンスカラー (RGBA8 正規化整数) |
 * | 52 | `a_instance_lod` | `screen_error` (Pixels)・`lod_blend`・`level + fade` ({@link encodeLevelFade}) (`float × 3`)。`pack` がパッキング済みレコードにのみ書き込む |
 * | 64 + 16k | `a_instance_slot<k>` | カスタム属性スロット k (`float × 4`、または RGBA8 正規化整数 + 12 B パディング) |
 */
const INSTANCE_ATTRIB_NAMES = [
    "a_instance_row0",
    "a_instance_row1",
    "a_instance_row2",
    "a_instance_color",
    "a_instance_lod",
    "a_instance_slot0",
    "a_instance_slot1",
] as const;


/** 各属性のレコード内バイトオフセット (INSTANCE_ATTRIB_NAMES と同じ順) */
const INSTANCE_ATTRIB_OFFSETS = [0, 16, 32, 48, 52, 64, 80] as const;


/** スロットより前の属性の `GPUVertexFormat` (INSTANCE_ATTRIB_NAMES と同じ順)。スロットは Layout.slot_types で決まる */
const INSTANCE_FIXED_FORMATS = [ "float32x4", "float32x4", "float32x4", "unorm8x4", "float32x3" ] as const;


export default InstanceBuffer;


/**
 * 3×3 行列 (行優先 `a00..a22`) による単位ベクトルの最大拡大率の上界。{@link GeoMath.maxAxisScaleOf} と同じ値を返す
 * @internal
 */
export function maxStretch( a00: number, a01: number, a02: number,
                            a10: number, a11: number, a12: number,
                            a20: number, a21: number, a22: number ): number
{
    return GeoMath.maxAxisScaleOf( a00, a01, a02, a10, a11, a12, a20, a21, a22 );
}
