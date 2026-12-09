import GeoMath, { Matrix } from "./GeoMath";
import CullViews from "./CullViews";
import type Mesh from "./Mesh";
import type { Renderable } from "./MeshNode";


/**
 * シーングラフの単体 Renderable (InstancedMeshNode のものを除く) をバウンディングスフィアの中心 (GOCS) の一様グリッドのセルにまとめ、視体積平面との交差判定をセル単位で先に行う
 *
 * セルは、含まれる Renderable の中心の AABB と半径の範囲から、全要素がその外側にあるビュー ({@link item_out}) と、全要素が内側にあると確定しない平面
 * ({@link item_planes}) を求める。Renderable ごとの判定では、そのビューを外側とし、未確定の平面だけを検査する ({@link CullViews.sphereMaskPlanes})。
 *
 * world 行列・バウンディングスフィア・余白がこのフレームで変化しなかった Renderable (静的) と変化した Renderable (動的) を別のセル群に入れる。
 * 静的なセル群は、静的になった Renderable をそのセルの AABB へ追加して維持する (抜けたものは AABB が緩くなるだけで、判定は保守的に正しい)。再構築するのは、追加された要素と抜けた要素の合計が
 * 構築時の半分を超えたときと、グリッド分割 (範囲とセル数) の範囲から 1 セル分を超えて外側に追加するときだけ。動的なセル群は {@link prepare} のたびに再構築する。
 * どちらも {@link MIN_COUNT} 個未満ならセル群を作らない。Scene は平面を持つビューが 2 つ以上のときだけグリッドを使う (ビューが 1 つだと外側の要素は最初の平面で
 * 判定が終わり、グリッド構築のオーバーヘッドを回収できない。20000 個の MeshNode で、ビュー 1 つでは +0.2〜+0.8 ms、シャドウカスケード 4 つでは −0.3〜−1.7 ms)。
 *
 * 半径がセル幅より大きいもの (セルに収まらない大きなオブジェクト) はセルに入れず、全平面を検査する (item_out は 0)。入れるとセルの半径範囲が広がり、
 * セル内の全要素について外側とも内側とも確定できなくなる。
 *
 * 収集に現れなくなった Renderable のスロット番号は {@link RELEASE_FRAMES} フレーム連続で現れなかったときに解放する。非表示にしてすぐ戻したものや、LodNode の切り替えで
 * 一時的に抜けたものは、スロット番号と静的状態を維持する。
 *
 * セルは GOCS へ変換した平面と GOCS の中心で判定するため、視点空間の中心で判定する Renderable 個別の判定と浮動小数点の丸めが異なる。
 * セルの判定は丸め誤差の上限 (マージン、{@link ROUNDING}) だけ保守的に判定して、Renderable 個別の判定と食い違わないようにする。
 *
 * @internal
 */
class CullGrid {

    /** 静的なセル群を構築した回数 */
    static_builds: number;

    /** 動的なセル群を構築した回数 */
    dynamic_builds: number;

    // スロット番号 (slot) ごとの Renderable (空きは null) と、変化判定に使う入力 (world 行列のバージョン・バウンディングスフィア・その半径と中心 xyz・余白)
    private _owners: ( Renderable | null )[];

    private _spheres: ( Mesh.BoundingSphere | null )[];

    private _versions: Float64Array;

    private _inputs: Float64Array;

    // 番号ごとの、GOCS の中心 xyz・半径 (m)・丸め誤差の上限の元になる値の大きさ (|world の各項 × 中心| の和)、入力が最後に変わったフレーム、
    // 最後に見た prepare の番号とフレーム、静的か動的か、区画
    private _bounds: Float64Array;

    private _changed: Float64Array;

    private _seen: Float64Array;

    private _seen_frame: Float64Array;

    private _sets: Uint8Array;

    private _cells: Uint16Array;

    private _slot_count: number;

    // 持ち主のいる番号の数と、見なかった番号を最後に探したフレーム
    private _owned: number;

    private _swept_frame: number;

    private _free: Int32Array;

    private _free_count: number;

    private _serial: number;

    // renderables の添字ごとの番号 (区画に入れないものは -1) と、区画が外と決めたビューのマスク・調べる平面
    private _item_slots: Int32Array;

    private _item_out: Uint8Array;

    private _item_planes: Int32Array;

    private readonly _static: CellSet;

    private readonly _dynamic: CellSet;

    // 静的な数、静的な区画を作ったときの数とそれから静的になった数・抜けた数
    private _static_count: number;

    private _static_built: number;

    private _static_changes: number;

    // 区画に入れる番号の作業域 (動的なもの、今回静的になったもの、静的な区画を作るとき)
    private _dynamic_list: Int32Array;

    private _joined_list: Int32Array;

    private _static_list: Int32Array;

    private readonly _gocs_views: CullViews;

    // 丸め誤差の上限のうち、フレームで決まる分 (testCells)
    private _frame_magnitude: number;

    // 直前の prepare のフレーム・ビュー・GOCS → 視点空間・renderables の数と結果 (同じなら判定をやり直さない)
    private _prepared_frame: number;

    private readonly _prepared_views: CullViews;

    private readonly _prepared_gocs_to_view: Float64Array;

    private _prepared_count: number;

    private _prepared_result: boolean;


    constructor()
    {
        this.static_builds = 0;
        this.dynamic_builds = 0;
        this._owners = [];
        this._spheres = [];
        this._versions = new Float64Array( 0 );
        this._inputs = new Float64Array( 0 );
        this._bounds = new Float64Array( 0 );
        this._changed = new Float64Array( 0 );
        this._seen = new Float64Array( 0 );
        this._seen_frame = new Float64Array( 0 );
        this._sets = new Uint8Array( 0 );
        this._cells = new Uint16Array( 0 );
        this._slot_count = 0;
        this._owned = 0;
        this._swept_frame = -Infinity;
        this._free = new Int32Array( 0 );
        this._free_count = 0;
        this._serial = 0;
        this._item_slots = new Int32Array( 0 );
        this._item_out = new Uint8Array( 0 );
        this._item_planes = new Int32Array( 0 );
        this._static = new CellSet();
        this._dynamic = new CellSet();
        this._static_count = 0;
        this._static_built = 0;
        this._static_changes = 0;
        this._dynamic_list = new Int32Array( 0 );
        this._joined_list = new Int32Array( 0 );
        this._static_list = new Int32Array( 0 );
        this._gocs_views = CullViews.create();
        this._frame_magnitude = 0;
        this._prepared_frame = NaN;
        this._prepared_views = CullViews.create();
        this._prepared_gocs_to_view = new Float64Array( 16 );
        this._prepared_count = -1;
        this._prepared_result = false;
    }


    /**
     * renderables の添字ごとの、区画がその外にあると決めたビューのマスク
     *
     * {@link prepare} が true を返したときの、区画に入れた添字 (instance_buffer が無く bounding_sphere がある Renderable) だけが有効。
     * ほかの添字には前の値が残っている (Scene は読まない)。
     */
    get item_out(): Uint8Array { return this._item_out; }


    /** renderables の添字ごとの、調べる平面 (CullViews の平面番号の bit の組。有効な添字は {@link item_out} と同じ) */
    get item_planes(): Int32Array { return this._item_planes; }


    /** 持ち主のいる番号の数 */
    get owned_count(): number { return this._owned; }


    /** スロットが保持している Renderable とバウンディングスフィアの参照数 (解放したスロットは保持しない) */
    get retained_count(): number
    {
        let count = 0;
        for ( let s = 0; s < this._slot_count; ++s ) {
            if ( this._owners[s] !== null ) ++count;
            if ( this._spheres[s] !== null ) ++count;
        }
        return count;
    }


    /** renderable の番号 (持っていなければ -1) */
    slotOf( renderable: Renderable ): number
    {
        const s = renderable.cull_slot ?? -1;
        return ( s >= 0 && s < this._slot_count && this._owners[s] === renderable ) ? s : -1;
    }


    /**
     * 直前の {@link prepare} の renderables[index] について、GOCS へ移したビューの平面 plane (平面番号) の、区画の判定と同じ式で求めた中心の値と、
     * その 1 個だけの区画の丸め誤差の上限 (余白) を out に書く (区画に入れていなければ NaN)
     */
    planeValue( index: number, plane: number, out: Float64Array ): Float64Array
    {
        const s = this._item_slots[index];
        if ( s < 0 ) {
            out[0] = out[1] = NaN;
            return out;
        }
        const j = BOUNDS_STRIDE * s;
        const x = this._bounds[j], y = this._bounds[j + 1], z = this._bounds[j + 2], r = this._bounds[j + 3];
        const p = this._gocs_views.planes;
        const o = 4 * plane;
        out[0] = p[o] * x + p[o + 1] * y + p[o + 2] * z + p[o + 3];
        out[1] = slackOf( this._bounds[j + 4], Math.abs( x ) + Math.abs( y ) + Math.abs( z ), this._frame_magnitude, r, r );
        return out;
    }


    /**
     * renderables を区画に入れ、区画をビューで判定して {@link item_out} と {@link item_planes} を書く
     *
     * 区画に入れるのは instance_buffer と bounding_sphere の無い Renderable を除いたもの。静的・動的のどちらも {@link MIN_COUNT} 未満なら false を返す。
     * 区画に入れたものの添字の {@link item_out}・{@link item_planes} は、区画を作らなかった集合のものと区画に入れない大きな物なら 0 と全平面。
     * 直前の prepare と同じフレームで、ビュー・GOCS → 視点空間・renderables の並びと入力が同じなら、判定をやり直さずに前の結果を返す。
     *
     * @param renderables   今の収集の Renderable
     * @param views         ビュー (視点空間)
     * @param gocs_to_view  GOCS から視点空間への剛体変換
     * @param frame         フレーム番号 (同じフレームで変わった Renderable はそのフレームの間は動的とする)
     * @return 区画で判定したか (false なら item_out・item_planes は使わない)
     */
    prepare( renderables: readonly Renderable[], views: CullViews, gocs_to_view: Matrix, frame: number ): boolean
    {
        if ( !CullViews.PLANE_BITS_FIT ) return false;
        const n = renderables.length;
        if ( frame === this._prepared_frame && n === this._prepared_count && this._samePrepare( renderables, views, gocs_to_view ) ) {
            return this._prepared_result;
        }
        const result = this._prepare( renderables, views, gocs_to_view, frame );
        this._prepared_frame = frame;
        this._prepared_count = n;
        this._prepared_result = result;
        copyViews( views, this._prepared_views );
        this._prepared_gocs_to_view.set( gocs_to_view );
        return result;
    }


    /**
     * 区画で判定しないフレームに、{@link RELEASE_FRAMES} フレーム見なかった番号を空ける
     *
     * @param frame  フレーム番号
     */
    release( frame: number ): void
    {
        this._prepared_frame = NaN;
        if ( this._owned > 0 ) this._sweep( frame );
    }


    private _prepare( renderables: readonly Renderable[], views: CullViews, gocs_to_view: Matrix, frame: number ): boolean
    {
        const n = renderables.length;
        const serial = ++this._serial;
        if ( this._item_slots.length < n ) {
            const size = Math.max( n, 2 * this._item_slots.length );
            this._item_slots = new Int32Array( size );
            this._item_out = new Uint8Array( size );
            this._item_planes = new Int32Array( size );
        }
        if ( this._dynamic_list.length < n ) {
            this._dynamic_list = new Int32Array( Math.max( n, 2 * this._dynamic_list.length ) );
            this._joined_list = new Int32Array( this._dynamic_list.length );
        }
        const item_slots = this._item_slots;
        const dynamic_list = this._dynamic_list;
        const joined_list = this._joined_list;
        let dynamic_count = 0;
        let joined_count = 0;
        let count = 0;
        let owners = this._owners;
        let spheres = this._spheres;
        let versions = this._versions;
        let inputs = this._inputs;
        let changed = this._changed;
        let seen = this._seen;
        let seen_frame = this._seen_frame;
        let sets = this._sets;

        for ( let i = 0; i < n; ++i ) {
            const r = renderables[i];
            const sphere = r.bounding_sphere;
            if ( r.instance_buffer !== undefined || sphere === undefined ) {
                item_slots[i] = -1;
                continue;
            }
            let s = r.cull_slot ?? -1;
            if ( s < 0 || s >= this._slot_count || owners[s] !== r ) {
                s = this._allocate( r );
                owners = this._owners;
                spheres = this._spheres;
                versions = this._versions;
                inputs = this._inputs;
                changed = this._changed;
                seen = this._seen;
                seen_frame = this._seen_frame;
                sets = this._sets;
            }
            item_slots[i] = s;
            // 同じ Renderable を 2 度収集したときは 1 度だけ入れる
            if ( seen[s] === serial ) continue;
            seen[s] = serial;
            seen_frame[s] = frame;
            ++count;

            // 割り当て直後のスロットのバウンディングスフィアは null なので、必ず入力を書き込む
            const c = sphere.center;
            const version = r.node.world_version;
            const q = INPUT_STRIDE * s;
            if ( versions[s] !== version || spheres[s] !== sphere || inputs[q] !== sphere.radius || inputs[q + 1] !== c[0] ||
                 inputs[q + 2] !== c[1] || inputs[q + 3] !== c[2] || inputs[q + 4] !== r.bounds_margin ) {
                versions[s] = version;
                spheres[s] = sphere;
                inputs[q    ] = sphere.radius;
                inputs[q + 1] = c[0];
                inputs[q + 2] = c[1];
                inputs[q + 3] = c[2];
                inputs[q + 4] = r.bounds_margin;
                this._storeBounds( s, r.world_matrix, sphere, r.bounds_margin );
                changed[s] = frame;
            }
            if ( changed[s] === frame ) {
                if ( sets[s] === STATIC ) {
                    --this._static_count;
                    ++this._static_changes;
                }
                sets[s] = DYNAMIC;
                dynamic_list[dynamic_count++] = s;
            }
            else if ( sets[s] !== STATIC ) {
                sets[s] = STATIC;
                ++this._static_count;
                ++this._static_changes;
                joined_list[joined_count++] = s;
            }
        }
        if ( count < this._owned ) this._sweep( frame );

        const st = this._static;
        const dy = this._dynamic;
        if ( this._static_count < MIN_COUNT ) {
            // 区画を作らない間は静的になったものを足さないので、次に作るときは作り直す
            st.active = false;
        }
        else if ( !st.active || 2 * this._static_changes > this._static_built || !this._joinStatic( joined_list, joined_count ) ) {
            this._buildStatic();
        }
        dy.active = dynamic_count >= MIN_COUNT;
        if ( dy.active ) {
            this._bin( dy, dynamic_list, dynamic_count );
            ++this.dynamic_builds;
        }
        if ( !st.active && !dy.active ) return false;

        const gocs_views = this._gocs_views;
        CullViews.transform( views, gocs_to_view, gocs_views );
        let w_view = 0, w_gocs = 0;
        for ( let v = 0; v < views.count; ++v ) {
            for ( let k = 0, o = views.offsets[v] * 4; k < views.counts[v]; ++k, o += 4 ) {
                w_view = Math.max( w_view, Math.abs( views.planes[o + 3] ) );
                w_gocs = Math.max( w_gocs, Math.abs( gocs_views.planes[o + 3] ) );
            }
        }
        const frame_magnitude = Math.abs( gocs_to_view[12] ) + Math.abs( gocs_to_view[13] ) + Math.abs( gocs_to_view[14] ) + w_view + w_gocs;
        this._frame_magnitude = frame_magnitude;
        if ( st.active ) testCells( st, gocs_views, frame_magnitude );
        if ( dy.active ) testCells( dy, gocs_views, frame_magnitude );

        const cells = this._cells;
        const item_out = this._item_out;
        const item_planes = this._item_planes;
        for ( let i = 0; i < n; ++i ) {
            const s = item_slots[i];
            if ( s < 0 ) continue;
            const set = ( sets[s] === STATIC ) ? st : dy;
            const c = cells[s];
            if ( set.active && c !== LONE ) {
                item_out[i] = set.out[c];
                item_planes[i] = set.planes[c];
            }
            else {
                item_out[i] = 0;
                item_planes[i] = CullViews.ALL_PLANES;
            }
        }
        return true;
    }


    /** 直前の prepare とビュー・GOCS → 視点空間・renderables の並びと入力が同じか (同じフレームの中で呼ぶ) */
    private _samePrepare( renderables: readonly Renderable[], views: CullViews, gocs_to_view: Matrix ): boolean
    {
        const kept = this._prepared_views;
        if ( kept.count !== views.count ) return false;
        for ( let v = 0; v < views.count; ++v ) {
            if ( kept.counts[v] !== views.counts[v] ) return false;
            for ( let i = views.offsets[v] * 4, end = i + views.counts[v] * 4; i < end; ++i ) {
                if ( kept.planes[i] !== views.planes[i] ) return false;
            }
        }
        const m = this._prepared_gocs_to_view;
        for ( let k = 0; k < 16; ++k ) {
            if ( m[k] !== gocs_to_view[k] ) return false;
        }
        const item_slots = this._item_slots;
        const owners = this._owners;
        const spheres = this._spheres;
        const versions = this._versions;
        const inputs = this._inputs;
        for ( let i = 0; i < renderables.length; ++i ) {
            const r = renderables[i];
            const sphere = r.bounding_sphere;
            const s = item_slots[i];
            if ( r.instance_buffer !== undefined || sphere === undefined ) {
                if ( s >= 0 ) return false;
                continue;
            }
            if ( s < 0 || owners[s] !== r ) return false;
            const c = sphere.center;
            const q = INPUT_STRIDE * s;
            if ( versions[s] !== r.node.world_version || spheres[s] !== sphere || inputs[q] !== sphere.radius || inputs[q + 1] !== c[0] ||
                 inputs[q + 2] !== c[1] || inputs[q + 3] !== c[2] || inputs[q + 4] !== r.bounds_margin ) return false;
        }
        return true;
    }


    /** 空きの番号を r に割り当てる (無ければ番号を増やす) */
    private _allocate( r: Renderable ): number
    {
        let s: number;
        if ( this._free_count > 0 ) {
            s = this._free[--this._free_count];
        }
        else {
            if ( this._slot_count === this._sets.length ) this._grow( Math.max( 256, 2 * this._slot_count ) );
            s = this._slot_count++;
            this._owners.push( null );
            this._spheres.push( null );
        }
        this._owners[s] = r;
        this._sets[s] = NONE;
        ++this._owned;
        r.cull_slot = s;
        return s;
    }


    private _grow( capacity: number ): void
    {
        const grow = <T extends Float64Array | Uint8Array | Uint16Array | Int32Array>( a: T, size: number ): T => {
            const b = new ( a.constructor as new ( n: number ) => T )( size );
            b.set( a );
            return b;
        };
        this._versions   = grow( this._versions, capacity );
        this._inputs     = grow( this._inputs, INPUT_STRIDE * capacity );
        this._bounds     = grow( this._bounds, BOUNDS_STRIDE * capacity );
        this._changed    = grow( this._changed, capacity );
        this._seen       = grow( this._seen, capacity );
        this._seen_frame = grow( this._seen_frame, capacity );
        this._sets       = grow( this._sets, capacity );
        this._cells      = grow( this._cells, capacity );
        this._free       = grow( this._free, capacity );
        this._static_list = new Int32Array( capacity );
    }


    /**
     * {@link RELEASE_FRAMES} フレーム見なかった番号を空ける
     *
     * 探すのは RELEASE_FRAMES フレームに 1 回までにし、1 個が抜けるたびに全部の番号を探さない (空くのは見なくなってから 2 × RELEASE_FRAMES フレーム以内)。
     */
    private _sweep( frame: number ): void
    {
        if ( frame >= this._swept_frame && frame - this._swept_frame < RELEASE_FRAMES ) return;
        this._swept_frame = frame;
        const owners = this._owners;
        const spheres = this._spheres;
        const seen_frame = this._seen_frame;
        const sets = this._sets;
        const last = frame - RELEASE_FRAMES;
        for ( let s = 0; s < this._slot_count; ++s ) {
            if ( owners[s] === null || seen_frame[s] > last ) continue;
            if ( sets[s] === STATIC ) {
                --this._static_count;
                ++this._static_changes;
            }
            owners[s] = null;
            spheres[s] = null;
            sets[s] = NONE;
            this._free[this._free_count++] = s;
            --this._owned;
        }
    }


    /**
     * 番号 s の GOCS の中心と半径、丸め誤差の上限の元になる値の大きさを書く
     *
     * 半径は Scene が視点空間の境界球に書く値と同じ式で、同じ入力から同じ値になる。
     */
    private _storeBounds( s: number, w: Matrix, sphere: Mesh.BoundingSphere, margin: number ): void
    {
        const c = sphere.center;
        const c0 = c[0], c1 = c[1], c2 = c[2];
        const b = this._bounds;
        const o = BOUNDS_STRIDE * s;
        b[o    ] = w[0] * c0 + w[4] * c1 + w[ 8] * c2 + w[12];
        b[o + 1] = w[1] * c0 + w[5] * c1 + w[ 9] * c2 + w[13];
        b[o + 2] = w[2] * c0 + w[6] * c1 + w[10] * c2 + w[14];
        b[o + 3] = sphere.radius * GeoMath.maxAxisScale( w ) + margin;
        let magnitude = 0;
        for ( let row = 0; row < 3; ++row ) {
            magnitude += Math.abs( w[row] * c0 ) + Math.abs( w[4 + row] * c1 ) + Math.abs( w[8 + row] * c2 ) + Math.abs( w[12 + row] );
        }
        b[o + 4] = magnitude;
    }


    private _buildStatic(): void
    {
        const list = this._static_list;
        const sets = this._sets;
        let count = 0;
        for ( let s = 0; s < this._slot_count; ++s ) {
            if ( sets[s] === STATIC ) list[count++] = s;
        }
        this._bin( this._static, list, count );
        this._static.active = true;
        this._static_built = count;
        this._static_changes = 0;
        ++this.static_builds;
    }


    /**
     * 静的になった list の先頭 count 個の番号を静的な区画に足す
     *
     * 格子の分割の範囲から 1 区画より外の中心があれば false を返す (端の区画が広がりすぎるので作り直させる。それまでに足した分は区画に残る)。
     */
    private _joinStatic( list: Int32Array, count: number ): boolean
    {
        const set = this._static;
        const bounds = this._bounds;
        const a = set.axis_a, b = set.axis_b;
        const x0 = set.x0, y0 = set.y0, wx = set.width_x, wy = set.width_y;
        for ( let k = 0; k < count; ++k ) {
            const s = list[k];
            const x = bounds[BOUNDS_STRIDE * s + a], y = bounds[BOUNDS_STRIDE * s + b];
            if ( !( x >= x0 - set.cell_x && x <= x0 + wx + set.cell_x && y >= y0 - set.cell_y && y <= y0 + wy + set.cell_y ) ) return false;
            this._place( set, s );
        }
        return true;
    }


    /**
     * 番号 s を set の今の格子の分割の区画に入れ、区画の箱と範囲を広げる
     *
     * 半径が区画の幅より大きいか NaN のもの (区画に入れない大きな物) は区画に入れず、区画の番号を {@link LONE} にする。
     * 中心が有限でないか値の大きさが NaN のものを入れた区画は箱か大きさが NaN になり、全平面を調べる。
     */
    private _place( set: CellSet, s: number ): void
    {
        const bounds = this._bounds;
        const j = BOUNDS_STRIDE * s;
        const x = bounds[j], y = bounds[j + 1], z = bounds[j + 2], r = bounds[j + 3], m = bounds[j + 4];
        if ( !( r <= set.lone_radius ) ) {
            this._cells[s] = LONE;
            return;
        }
        const nx = set.nx, ny = set.ny;
        // | 0 は NaN を 0 にし、格子の分割の範囲の外は端の列と行に寄せる
        const c = Math.max( 0, Math.min( ny - 1, ( ( bounds[j + set.axis_b] - set.y0 ) * set.scale_y ) | 0 ) ) * nx +
                  Math.max( 0, Math.min( nx - 1, ( ( bounds[j + set.axis_a] - set.x0 ) * set.scale_x ) | 0 ) );
        this._cells[s] = c;
        const box = set.bounds;
        const o = CELL_STRIDE * c;
        // 有限でない中心は箱を NaN にする (±Infinity の頂点は 0 の係数との積が NaN になり、外とも内側とも決められない)
        const nan = ( Number.isFinite( x ) && Number.isFinite( y ) && Number.isFinite( z ) ) ? 0 : NaN;
        const fx = x + nan, fy = y + nan, fz = z + nan;
        box[o    ] = Math.min( box[o    ], fx );
        box[o + 1] = Math.min( box[o + 1], fy );
        box[o + 2] = Math.min( box[o + 2], fz );
        box[o + 3] = Math.max( box[o + 3], fx );
        box[o + 4] = Math.max( box[o + 4], fy );
        box[o + 5] = Math.max( box[o + 5], fz );
        box[o + 6] = Math.min( box[o + 6], r );
        box[o + 7] = Math.max( box[o + 7], r );
        box[o + 8] = Math.max( box[o + 8], m );
    }


    /**
     * list の先頭 count 個の番号を、中心の広がりが大きい 2 軸の一様な区画に分け、区画ごとの中心の箱・半径の範囲・値の大きさの最大を求める
     *
     * 格子の分割は前回の中心の範囲 (set.extent) を平均 {@link CELL_ITEMS} 個ずつになるように切ったもので、範囲の外の中心は端の区画に入れる。
     * 入れた結果の範囲が格子の分割から 1 区画より外へ出たか、半分より狭まったか、広がりの大きい 2 軸が変わったときは、その範囲で 1 回だけ分け直す。
     * 区画の箱と範囲は入れたものから求めるので、格子の分割は判定の結果を変えない。入れ方は {@link _place}。
     */
    private _bin( set: CellSet, list: Int32Array, count: number ): void
    {
        const bounds = this._bounds;
        const extent = set.extent;
        const target = Math.max( 1, Math.min( MAX_CELLS, Math.floor( count / CELL_ITEMS ) ) );
        for ( let pass = 0; ; ++pass ) {
            const unsplit = unsplitAxis( extent[3] - extent[0], extent[4] - extent[1], extent[5] - extent[2] );
            const a = ( unsplit === 0 ) ? 1 : 0;
            const b = ( unsplit === 2 ) ? 1 : 2;
            const x0 = extent[a], y0 = extent[b];
            const wx = extent[3 + a] - x0, wy = extent[3 + b] - y0;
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
            const total = nx * ny;
            const cx = ( wx > 0 ) ? wx / nx : 0;
            const cy = ( wy > 0 ) ? wy / ny : 0;
            set.axis_a = a;
            set.axis_b = b;
            set.x0 = x0;
            set.y0 = y0;
            set.width_x = wx;
            set.width_y = wy;
            set.nx = nx;
            set.ny = ny;
            set.scale_x = ( wx > 0 ) ? nx / wx : 0;
            set.scale_y = ( wy > 0 ) ? ny / wy : 0;
            set.cell_x = cx;
            set.cell_y = cy;
            set.lone_radius = ( cx > 0 || cy > 0 ) ? Math.max( cx, cy ) : Infinity;
            if ( set.out.length < total ) {
                set.bounds = new Float64Array( CELL_STRIDE * total );
                set.out = new Uint8Array( total );
                set.planes = new Int32Array( total );
            }
            const box = set.bounds;
            for ( let o = 0, end = CELL_STRIDE * total; o < end; o += CELL_STRIDE ) {
                box[o] = box[o + 1] = box[o + 2] = box[o + 6] = Infinity;
                box[o + 3] = box[o + 4] = box[o + 5] = box[o + 7] = box[o + 8] = -Infinity;
            }
            set.total = total;

            // 入れた有限の中心の範囲 (次の格子の分割)
            let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
            for ( let k = 0; k < count; ++k ) {
                const s = list[k];
                const j = BOUNDS_STRIDE * s;
                const x = bounds[j], y = bounds[j + 1], z = bounds[j + 2];
                if ( x < lx ) lx = x;
                if ( x > hx ) hx = x;
                if ( y < ly ) ly = y;
                if ( y > hy ) hy = y;
                if ( z < lz ) lz = z;
                if ( z > hz ) hz = z;
                this._place( set, s );
            }
            extent[0] = lx;
            extent[1] = ly;
            extent[2] = lz;
            extent[3] = hx;
            extent[4] = hy;
            extent[5] = hz;
            const la = extent[a], ha = extent[3 + a], lb = extent[b], hb = extent[3 + b];
            const fits = la >= x0 - cx && ha <= x0 + wx + cx && lb >= y0 - cy && hb <= y0 + wy + cy &&
                         !( ha - la < 0.5 * wx ) && !( hb - lb < 0.5 * wy ) && unsplitAxis( hx - lx, hy - ly, hz - lz ) === unsplit;
            if ( fits || pass > 0 ) break;
        }
    }

}


/**
 * 区画の集合 (静的・動的)
 *
 * 区画 c の bounds は CELL_STRIDE 個ずつ、中心の最小 xyz・最大 xyz、半径の最小・最大、値の大きさの最大。extent は次の格子の分割に使う中心の範囲 (最小 xyz・最大 xyz)。
 */
class CellSet {

    total: number = 0;

    active: boolean = false;

    // 今の格子の分割: 分ける 2 軸 (GOCS の軸番号)、その最小と幅 (m)、区画の数、区画の番号への倍率、区画の幅 (m)、区画に入れない大きな物の半径の下限 (m)
    axis_a: number = 0;

    axis_b: number = 1;

    x0: number = 0;

    y0: number = 0;

    width_x: number = 0;

    width_y: number = 0;

    nx: number = 1;

    ny: number = 1;

    scale_x: number = 0;

    scale_y: number = 0;

    cell_x: number = 0;

    cell_y: number = 0;

    lone_radius: number = Infinity;

    readonly extent: Float64Array = new Float64Array( [ Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity ] );

    bounds: Float64Array = new Float64Array( 0 );

    out: Uint8Array = new Uint8Array( 0 );

    planes: Int32Array = new Int32Array( 0 );

}


/** 広がり (wx, wy, wz) が最も小さい軸 (区画に分けない軸) */
function unsplitAxis( wx: number, wy: number, wz: number ): number
{
    return ( wz <= wx && wz <= wy ) ? 2 : ( wy <= wx ) ? 1 : 0;
}


/** src の平面とビューの数を dst に写す */
function copyViews( src: CullViews, dst: CullViews ): void
{
    dst.count = src.count;
    dst.counts.set( src.counts );
    dst.planes.set( src.planes );
}


/**
 * 区画の判定の丸め誤差の上限 (余白、m)
 *
 * @param magnitude        区画の値の大きさの最大 (|world の各項 × 中心| の和)
 * @param reach            区画の箱の頂点の座標の絶対値の和の最大
 * @param frame_magnitude  フレームで決まる分 (GOCS → 視点空間の平行移動と、平面の w の絶対値)
 * @param r0               区画の半径の最小 (m)
 * @param r1               区画の半径の最大 (m)
 */
function slackOf( magnitude: number, reach: number, frame_magnitude: number, r0: number, r1: number ): number
{
    return ROUNDING * ( magnitude + reach + frame_magnitude + Math.abs( r0 ) + Math.abs( r1 ) );
}


/**
 * 区画ごとに、全員がその外にあるビュー (set.out) と、全員が内側にあるとは決まらない平面 (set.planes) を求める
 *
 * 平面ごとに、区画の中心の箱で n·p + w が最大の頂点が最大の半径でも余白より外なら区画の全員がその外にあり、最小の頂点が最小の半径で余白より内側なら全員が内側にある。
 *
 * @param set              区画の集合
 * @param gocs_views       GOCS へ移したビュー
 * @param frame_magnitude  丸め誤差の上限のうちフレームで決まる分 ({@link slackOf})
 */
function testCells( set: CellSet, gocs_views: CullViews, frame_magnitude: number ): void
{
    const total = set.total;
    const bounds = set.bounds;
    const outs = set.out;
    const needs = set.planes;
    const planes = gocs_views.planes;
    for ( let c = 0; c < total; ++c ) {
        const b = CELL_STRIDE * c;
        const x0 = bounds[b], y0 = bounds[b + 1], z0 = bounds[b + 2], x1 = bounds[b + 3], y1 = bounds[b + 4], z1 = bounds[b + 5];
        // 空の区画 (有限でない中心を入れた区画は NaN でこうならない)
        if ( x0 === Infinity && x1 === -Infinity ) continue;
        const r0 = bounds[b + 6], r1 = bounds[b + 7];
        const reach = Math.max( Math.abs( x0 ), Math.abs( x1 ) ) + Math.max( Math.abs( y0 ), Math.abs( y1 ) ) + Math.max( Math.abs( z0 ), Math.abs( z1 ) );
        const slack = slackOf( bounds[b + 8], reach, frame_magnitude, r0, r1 );
        // NaN (半径か大きさが NaN・Infinity) はどちらの比較も偽になり、外とも内側とも決めない
        const outside = -r1 - slack;
        const inside = -r0 + slack;
        let out = 0, need = 0;
        for ( let v = 0; v < gocs_views.count; ++v ) {
            const first = gocs_views.offsets[v];
            for ( let k = 0, o = first * 4; k < gocs_views.counts[v]; ++k, o += 4 ) {
                const nx = planes[o], ny = planes[o + 1], nz = planes[o + 2], w = planes[o + 3];
                if ( nx * ( nx >= 0 ? x1 : x0 ) + ny * ( ny >= 0 ? y1 : y0 ) + nz * ( nz >= 0 ? z1 : z0 ) + w < outside ) {
                    out |= 1 << v;
                    break;
                }
                if ( !( nx * ( nx >= 0 ? x0 : x1 ) + ny * ( ny >= 0 ? y0 : y1 ) + nz * ( nz >= 0 ? z0 : z1 ) + w >= inside ) ) {
                    need |= 1 << ( first + k );
                }
            }
        }
        outs[c] = out;
        needs[c] = need;
    }
}


// 区画で判定する最小の数、区画の平均の数、区画の数の上限 (区画の番号を Uint16 に置く)
const MIN_COUNT = 256;
const CELL_ITEMS = 64;
const MAX_CELLS = 4096;

// 区画に入れない大きな物の区画の番号
const LONE = 0xffff;

// 収集に現れなくなった Renderable の番号を空けるまでのフレーム数
const RELEASE_FRAMES = 3;

// 番号ごとの入力と境界の要素数、区画ごとの要素数
const INPUT_STRIDE = 5;
const BOUNDS_STRIDE = 5;
const CELL_STRIDE = 9;

// 番号の集合 (区画に入れていない・静的・動的)
const NONE = 0;
const STATIC = 1;
const DYNAMIC = 2;


/**
 * 区画の判定の丸め誤差の上限 (余白) の、値の大きさに対する比
 *
 * Renderable ごとの判定の符号付き距離は、GOCS → 視点空間と world の積 (4 項の和)、それで移した中心 (4 項の和)、平面との内積 (4 項の和) の順に丸め、
 * 区画の判定は world で移した GOCS の中心 (4 項の和)、GOCS へ移した平面 (4 項の和)、箱の頂点との内積 (4 項の和) の順に丸める。どちらも各段の誤差は
 * 単位丸め u = 2^-53 の高々 4 倍と、和を取る項の絶対値の和の積で抑えられ、その絶対値の和は、区画の値の大きさ (|world の各項 × 中心| の和) の最大・
 * 箱の頂点の座標の絶対値の和・GOCS → 視点空間の平行移動の絶対値の和・平面の w の絶対値・半径の絶対値の和 (と、法線と回転の成分が 1 以下であることから
 * その数倍) で抑えられる。両方の誤差を足しても u の 100 倍程度なので、2^-40 (u の 8192 倍) は丸めの差より十分大きく、区画の判定を緩めすぎることもない
 * (地心から 6400 km の区画で約 3e-5 m)。GOCS → 視点空間が剛体であること (Scene の半径の扱いと同じ) を前提にする。
 */
const ROUNDING = 2 ** -40;


export default CullGrid;
