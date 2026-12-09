import GeoMath, { Vector3 } from "./GeoMath";
import Node from "./Node";
import MeshNode from "./MeshNode";
import InstancedMeshNode, { unionSphere } from "./InstancedMeshNode";
import type Mesh from "./Mesh";
import type Scene from "./Scene";
import type Light from "./Light";
import type { Renderable } from "./MeshNode";


/**
 * スクリーン空間誤差に基づいて複数の LOD レベルから 1 つを選択して描画するノード
 *
 * 各 LOD レベルは {@link addLevel} により幾何誤差 δ (このノードのローカル座標系におけるメートル単位) とともに登録された子ノードであり、
 * 任意のノード ({@link MeshNode}・{@link InstancedMeshNode}・空の {@link Node}・サブツリー) を指定できる。
 * δ はそのレベルと最高詳細レベルとの形状誤差の目安を表し、最高詳細レベルでは 0 とする。
 *
 * フレーム収集のたびに、全レベルの可視サブツリーに含まれる `MeshNode`・`InstancedMeshNode` のメッシュを包含するバウンディングスフィア (`bounds`、自身および子孫の `bounds_margin` を含む) に対し、
 * カメラ位置からバウンディングスフィア表面までの距離 D (中心までの距離 − 半径、m) とメインカメラの焦点距離 K (Pixels、描画バッファのピクセル単位) から、
 * レベル i のスクリーン空間誤差 `ρ_i = δ_i · s · K / max( D, near )` を算出する (`s` はこのノードのワールド行列の最大軸スケールであり、δ をワールド空間のメートル単位へ換算する)。
 * 許容誤差 `τ = 1 ×` {@link Scene.lod_factor} (Pixels、{@link Scene.lod_budget} 設定時はバジェット内に収まるよう引き上げられた許容誤差) に対し、
 * `ρ_i ≤ τ` を満たす最も粗い (δ が最大の) レベルを選択する。条件を満たすレベルが存在しない場合、カメラがバウンディングスフィアの内部にある場合、またはバウンディングスフィアが存在しない場合は
 * 最も細かい (δ が最小の) レベルを選択する。δ が等しいレベル間では先に登録されたレベルが優先される。レベルが未登録の場合は通常のコンテナノードとして子ノードのみを収集する。
 *
 * LOD 切り替え境界でのちらつき (ポッピング) を防ぐため、直前の収集で選択されていたレベル P は、許容誤差 τ を挟むヒステリシス幅 {@link hysteresis} (`h`) の範囲内で維持される:
 * - `ρ_P > τ · (1 + h / 2)` の場合は、上記の規則でレベルを再選択する (P と同じかより細かいレベルが選ばれる)。
 * - それ以外の場合は、`ρ_i ≤ τ / (1 + h / 2)` を満たす最も粗いレベルが P より粗いときに限りそのレベルへ遷移し、そうでなければ P を維持する。
 *
 * 直前の収集 (同一フレーム内での再収集を含む) でトラバースされていなかった場合や、直前に選択されていたレベルが削除された場合は、ヒステリシスを適用せず上記の規則で選択する。
 *
 * 選択されたレベルのサブツリーのみが描画対象として収集される。選択されなかったレベルは描画されず、そのサブツリー内のライトやシャドウキャスタも無効となる。
 * ただし、レベルが P から L へ切り替わったフレームから {@link Scene.lod_fade_frames} フレームの間 (LOD クロスフェード期間) は、遷移前のレベル P のサブツリー内の
 * {@link MeshNode} (非インスタンス描画) のうち、`fade` を参照するシェーダフック ({@link MaterialHook.lodFade} など) を持つものもメインカラーパスで描画される
 * (ピックパスおよびシャドウ深度パスでは描画されず、P 内のライトも使用されない。P 内のネストされた `LodNode` は直前に選択されたレベルを維持し、P 内の `InstancedMeshNode` は描画されない)。
 * フックに渡される `fade` は新レベル L のサブツリーで `t = (経過フレーム数 + 1) / lod_fade_frames`、旧レベル P のサブツリーで `−t` となる ({@link MaterialHook} の「LOD の入力」を参照)。
 * 直前の収集でトラバースされていなかった場合や、P がレベルから削除された場合はフェードを行わない。フェード期間中にさらにレベルが切り替わった場合は、その時点のレベルから新たにフェードを開始する。
 * {@link addChild} で直接追加された (LOD レベルではない) 子ノードは常に収集される。なお、登録済みのレベルノードをこのノードへ再度 {@link addChild} すると、
 * LOD レベルの登録が解除され、常時収集される通常の子ノードとなる。
 *
 * {@link Scene.lod_budget} が設定されている場合、各レベルの三角形数 (サブツリー内のメッシュの三角形数の合計。サブツリー内の `LodNode`・`InstancedMeshNode` は最大三角形数のレベルを上界として加算) が
 * メインカラーパスのトライアングルバジェット集計に含まれ、許容誤差の引き上げに伴って粗いレベルへ遷移する。
 * なお、`LodNode` のレベル配下にあるメッシュには {@link Scene.lod_factor} による小サイズカリング (投影半径による棄却) は適用されず、最粗レベルであっても描画される。
 */
class LodNode extends Node {

    /** @internal */
    static override readonly CLASS_NAME: string = "LodNode";


    private readonly _levels: LodNode.Level[];

    private _levels_view: readonly LodNode.Level[];

    private _hysteresis: number;
    // 選択に使うヒステリシス幅。_hysteresis が 0 以上の有限値でなければ 0
    private _hysteresis_used: number;

    // 直前の収集で選んだレベルのノードと levels の添字 (無ければ null と -1)
    private _selected: Node | null;
    private _current_level: number;

    private _lod_blend: number;

    // レベルの幾何誤差 (m、登録順)、幾何誤差の降順 (同じなら登録順) のレベルの番号、収集で数えたレベルの三角形数 (三角形の個数、登録順)
    private _level_errors: Float64Array;
    private _level_order: Int32Array;
    private readonly _level_triangles: number[];

    // 直前の収集で優先したレベル (-1 は無し)。三角形数の予算で選び直す収集でも同じレベルを優先する
    private _basis_level: number;

    // レベルの切り替えのフェード: 切り替える前のレベルのノード (無ければ null)、切り替えたフレーム番号、直前の収集のフェード t (フェードしないとき 0)、
    // 切り替える前のレベルの切り替えの進み具合
    private _fade_from: Node | null;
    private _fade_start: number;
    private _fade_value: number;
    private _fade_blend: number;


    /**
     * LOD レベルを持たず、{@link hysteresis} が 0.1 のノードを生成する。
     */
    constructor()
    {
        super();
        this._levels = [];
        this._levels_view = Object.freeze( [] );
        this._hysteresis = 0.1;
        this._hysteresis_used = 0.1;
        this._selected = null;
        this._current_level = -1;
        this._lod_blend = NaN;
        this._level_errors = new Float64Array( 0 );
        this._level_order = new Int32Array( 0 );
        this._level_triangles = [];
        this._basis_level = -1;
        this._fade_from = null;
        this._fade_start = NaN;
        this._fade_value = 0;
        this._fade_blend = NaN;
    }


    /**
     * 登録されている LOD レベルの配列 (登録順)
     *
     * 凍結 (freeze) された配列および要素を返す (レベルの追加・削除時に新しい配列へ更新される)。
     */
    get levels(): readonly LodNode.Level[] { return this._levels_view; }


    /**
     * 直前のフレーム収集で選択された LOD レベルのインデックス ({@link levels} の添字)
     *
     * レベルが未登録の場合や、直前の収集でこのノードがトラバースされなかった場合 (非表示のサブツリー内など) は `-1` を返す。
     * 選択されていたレベルを {@link removeLevel} / {@link removeChild} で削除した後、次回の収集が行われるまでも `-1` となる。
     */
    get current_level(): number { return this._isRecorded() ? this._current_level : -1; }


    /**
     * 直前のフレーム収集で選択されたレベルの LOD 遷移進行度 `clamp( 2ρ' / τ − 1, 0, 1 )`
     *
     * `ρ' = δ · s · K / max( D, near )` は選択されたレベルのスクリーン空間誤差であり (`s` はワールド行列の最大軸スケール)、カメラがバウンディングスフィアの内部にある場合は `D = near` とする
     * (バウンディングスフィア表面をまたいでも連続的に変化し、`screen_error` のように `+Infinity` にはならない)。τ は許容誤差 (`1 ×` {@link Scene.lod_factor}、{@link Scene.lod_budget} 適用時は引き上げ後の許容誤差、Pixels)。
     * `ρ'` が `τ / 2` 以下で `0`、`τ` 以上で `1`、最高詳細レベル (`δ = 0`) では `0` となる。
     * レベルが未登録の場合、バウンディングスフィアが存在しない場合、または直前の収集でこのノードがトラバースされなかった場合は `NaN` を返す。
     */
    get lod_blend(): number { return this._isRecorded() ? this._lod_blend : NaN; }


    /**
     * LOD レベル切り替えのヒステリシス幅 (許容誤差 τ に対する比率、0 以上、既定値: 0.1)
     *
     * {@link setHysteresis} に渡した値をそのまま返す (0 以上の有限値でないときは 0 として扱う)。
     *
     * @see {@link setHysteresis}
     */
    get hysteresis(): number { return this._hysteresis; }


    /**
     * LOD レベル切り替えのヒステリシス幅を設定する
     *
     * 直前に選択されたレベルより粗いレベルへは `ρ ≤ τ / (1 + ratio / 2)` になるまで遷移せず、より細かいレベルへは `ρ > τ · (1 + ratio / 2)` になるまで
     * 遷移しない (両側の遷移閾値が τ から比率 `1 + ratio / 2` だけ離れ、不感帯の幅は比率で約 `1 + ratio` となる)。`0` を指定すると許容誤差 τ をまたいだ時点で即座に切り替わる。
     *
     * 値はそのまま保持し、0 以上の有限値でない値は 0 として扱う。
     *
     * @param ratio  許容誤差 τ に対する比率 (0 以上の有限値)
     *
     * @throws TypeError  `ratio` が数値でない場合
     */
    setHysteresis( ratio: number ): void
    {
        if ( typeof ratio !== "number" ) {
            throw new TypeError( "LodNode.setHysteresis: ratio must be a number" );
        }
        this._hysteresis = ratio;
        this._hysteresis_used = ( Number.isFinite( ratio ) && ratio >= 0 ) ? ratio : 0;
    }


    /**
     * LOD レベルを追加する
     *
     * `node` をこのノードの子ノードとして追加し ({@link addChild} と同様)、幾何誤差 `geometric_error` を持つ LOD レベルとして登録する。
     * `node` がすでに親を持つ場合は元の親から切り離される (別の `LodNode` のレベルであった場合はその登録も解除される)。すでにこの `LodNode` の通常の子ノードである場合は LOD レベルへ昇格する。
     *
     * @param node             このレベルで描画するノード
     * @param geometric_error  幾何誤差 (このノードのローカル座標系における m、0 以上の有限値。最高詳細レベルは 0)。
     *                         このノードのワールド行列にスケールが含まれる場合、エンジンが最大軸スケールを乗じてワールド空間のメートル単位で評価する。
     *                         範囲外の値 (負・NaN・無限大) は {@link levels} にそのまま残り、レベルの選択では 0 として扱う
     *
     * @throws TypeError  `geometric_error` が数値でない場合
     * @throws Error      `node` がすでにこのノードの LOD レベルとして登録されている場合、または {@link addChild} の制約に違反する場合
     */
    addLevel( node: Node, geometric_error: number ): void
    {
        if ( typeof geometric_error !== "number" ) {
            throw new TypeError( "LodNode.addLevel: geometric_error must be a number" );
        }
        if ( this._levelIndex( node ) >= 0 ) {
            throw new Error( "LodNode.addLevel: node is already a level of this node" );
        }
        this.addChild( node );
        this._levels.push( Object.freeze( { node, geometric_error } ) );
        this._levelsChanged();
    }


    /**
     * LOD レベルを削除する
     *
     * `node` の LOD レベル登録を解除し、子ノードからも削除する ({@link removeChild} と同様)。
     *
     * `node` がこのノードの LOD レベルでないときは何もしない。
     *
     * @param node  削除するレベルのノード
     */
    removeLevel( node: Node ): void
    {
        if ( this._levelIndex( node ) < 0 ) {
            return;
        }
        this.removeChild( node );
    }


    /**
     * 子ノードを削除する
     *
     * `node` が LOD レベルとして登録されている場合は、LOD レベルの登録も併せて解除する。
     *
     * `node` がこのノードの子ノードでないときは何もしない。
     *
     * @param node  削除する子ノード
     */
    override removeChild( node: Node ): void
    {
        super.removeChild( node );
        const index = this._levelIndex( node );
        if ( index >= 0 ) {
            this._levels.splice( index, 1 );
            this._levelsChanged();
            if ( this._selected === node ) {
                this._selected = null;
            }
            if ( this._fade_from === node ) {
                this._fade_from = null;
                this._fade_value = 0;
            }
            this._current_level = this._selected !== null ? this._levelIndex( this._selected ) : -1;
        }
    }


    /** @internal */
    override _collectRenderables( out: Renderable[], lights: Light[] | null ): void
    {
        if ( !this.visible ) {
            return;
        }
        const scene = this._scene;
        const index = ( scene !== null ) ? this._selectLevel( scene ) : this._finestLevel();
        const selected = ( index >= 0 ) ? this._levels[index].node : null;

        for ( const child of this.children ) {
            if ( child === selected && scene !== null ) {
                const start = out.length;
                scene.beginLodLevel();
                child._collectRenderables( out, lights );
                scene.endLodLevel( start, out.length );
            }
            else if ( child === selected || this._levelIndex( child ) < 0 ) {
                child._collectRenderables( out, lights );
            }
        }
        const from = this._fade_from;
        if ( scene !== null && from !== null && this._fade_value > 0 ) {
            const start = out.length;
            scene.beginLodLevel();
            collectFadingOut( from, out, -this._fade_value );
            scene.endLodLevel( start, out.length );
        }
    }


    /**
     * 最後に辿られた収集で child (このノードの子) を含むレベルの番号 (child がレベルでなければ選んだレベル。無ければ -1)
     *
     * 切り替える前のレベルの部分木の中の LodNode は今の収集で辿られないので、最後に辿られたときの値を返す。
     * @internal
     */
    _levelOf( child: Node ): number
    {
        return ( this._fadeOf( child ) < 0 ) ? this._levelIndex( child ) : this._current_level;
    }


    /**
     * 最後に辿られた収集で child (このノードの子) を含むレベルの切り替えの進み具合 (child がレベルでなければ選んだレベルのもの。無ければ NaN)
     * @internal
     */
    _blendOf( child: Node ): number
    {
        return ( this._fadeOf( child ) < 0 ) ? this._fade_blend : this._lod_blend;
    }


    /**
     * 直前の収集で child (このノードの子) を含むレベルのフェード (選んだレベルは t、切り替える前のレベルは −t、それ以外とフェードしないときは 0)
     * @internal
     */
    _fadeOf( child: Node ): number
    {
        const t = this._fade_value;
        if ( t === 0 || !this._isRecorded() ) return 0;
        return ( child === this._selected ) ? t : ( child === this._fade_from ) ? -t : 0;
    }


    /**
     * 直前の収集で選んだレベルのノード (無ければ null)
     * @internal
     */
    _selectedNode(): Node | null
    {
        return this._selected;
    }


    /**
     * レベルを選び、選んだレベルと読み出し用の値を記録して、選んだレベルの添字を返す (レベルが無ければ -1)。
     * 予算を求める収集なら、許容値ごとの三角形数も表へ足す (ほかの LodNode の選んだレベルの中なら、そちらが数えるので足さない)
     */
    private _selectLevel( scene: Scene ): number
    {
        scene.countLodNode();
        const levels = this._levels;
        const errors = this._level_errors;
        // 直前の収集で描いたレベル (同じフレームの収集し直しなら、そのフレームで先に選んだレベル)
        const shown = this._isRecordedIn( scene.collect_serial - 1 ) ? this._selected : null;
        const basis = scene.lod_basis_serial;
        let previous: number;
        if ( basis >= 0 && this._isRecordedIn( basis ) ) {
            // 三角形数の予算で選び直す収集。予算を求めた収集で優先したレベルをまた優先する
            previous = this._basis_level;
        }
        else {
            const last = ( basis >= 0 ) ? basis - 1 : scene.collect_serial - 1;
            previous = ( this._isRecordedIn( last ) && this._selected !== null ) ? this._levelIndex( this._selected ) : -1;
            this._basis_level = previous;
        }
        this._beginRecord( scene );

        const bounds = TEMP_BOUNDS;
        bounds.radius = -1;
        const triangles = this._level_triangles;
        for ( let i = 0; i < levels.length; ++i ) {
            triangles[i] = addSubtreeBounds( levels[i].node, scene, bounds, true );
        }
        const has_bounds = bounds.radius >= 0;
        const c = bounds.center;
        const radius = bounds.radius + this._bounds_margin_used;

        let index: number;
        let rho = NaN;
        let blend = NaN;
        let unit = NaN;
        const tau = scene.lod_tolerance;
        if ( levels.length === 0 ) {
            index = -1;
        }
        else if ( !has_bounds ) {
            index = this._finestLevel();
        }
        else {
            // ρ_i = δ_i · s · K / max( D, near ) は δ に比例するので、δ = 1 の ρ にレベルごとの δ を掛ける
            const s = GeoMath.maxAxisScale( this._world_matrix );
            unit = scene.screenErrorOfSphere( c[0], c[1], c[2], radius, s );
            const k = 1 + this._hysteresis_used / 2;
            if ( unit === Infinity ) {
                // カメラがバウンディングスフィアの内部にある場合。レベル選択では δ = 0 のレベルも ρ = +Infinity とする
                index = this._finestLevel();
                rho = Infinity;
            }
            else {
                if ( previous < 0 || errors[previous] * unit > tau * k ) {
                    index = this._coarsestWithin( tau / unit );
                }
                else {
                    const coarser = this._coarsestWithin( tau / ( k * unit ), -1 );
                    index = ( coarser >= 0 && errors[coarser] > errors[previous] ) ? coarser : previous;
                }
                rho = errors[index] * unit;
            }
            const finite_rho = errors[index] * ( unit === Infinity ? scene.screenErrorAtNear( s ) : unit );
            blend = Math.min( Math.max( 2 * finite_rho / tau - 1, 0 ), 1 );
        }

        if ( has_bounds ) {
            this._recordBounds( c[0], c[1], c[2], radius, rho );
            this._record_view_mask = scene.viewMaskOfSphere( c[0], c[1], c[2], radius );
        }
        this._lod_blend = blend;

        const histogram = scene.lod_covering ? null : scene.lod_histogram;
        if ( histogram !== null && index >= 0 ) {
            if ( !has_bounds ) {
                histogram.addConstant( triangles[index] );
            }
            else if ( ( this._record_view_mask & 1 ) !== 0 ) {
                histogram.addLevels( unit, this._level_errors, this._level_order, triangles, previous, this._hysteresis_used );
            }
        }

        const selected = ( index >= 0 ) ? levels[index].node : null;
        if ( selected !== this._selected &&
             ( ( selected !== null && selected._light_count > 0 ) || ( this._selected !== null && this._selected._light_count > 0 ) ) ) {
            // レベルの部分木のライトが収集に入る・外れる
            scene._bumpLightVersion();
        }
        this._selected = selected;
        this._current_level = index;
        this._stepFade( scene, shown, selected );
        const from = this._fade_from;
        if ( from !== null && has_bounds ) {
            const s = GeoMath.maxAxisScale( this._world_matrix );
            const error = this._level_errors[this._levelIndex( from )];
            const finite_rho = error * ( unit === Infinity ? scene.screenErrorAtNear( s ) : unit );
            this._fade_blend = Math.min( Math.max( 2 * finite_rho / tau - 1, 0 ), 1 );
        }
        else {
            this._fade_blend = NaN;
        }
        return index;
    }


    /**
     * 直前の収集で描いたレベル shown から selected を選んだときのフェードを進め、今の収集のフェード t を _fade_value に書く (クラスの「レベルの切り替えのフェード」)
     *
     * 同じフレームで選び直してレベルが変わったときは、前のフレームで描いていたレベルからの切り替えのままにする (そのレベルへ戻ったときはフェードをやめる)。
     */
    private _stepFade( scene: Scene, shown: Node | null, selected: Node | null ): void
    {
        const frame = scene.node_frame;
        const frames = scene.lod_fade_length;
        if ( frames === 0 || shown === null || selected === null ) {
            this._fade_from = null;
        }
        else if ( shown !== selected ) {
            if ( this._fade_start !== frame || this._fade_from === null ) {
                this._fade_from = shown;
                this._fade_start = frame;
            }
            else if ( this._fade_from === selected ) {
                this._fade_from = null;
            }
        }
        else if ( this._fade_from !== null && !( frame - this._fade_start < frames ) ) {
            this._fade_from = null;
        }
        this._fade_value = ( this._fade_from !== null ) ? ( frame - this._fade_start + 1 ) / frames : 0;
    }


    /**
     * 幾何誤差が limit 以下のレベルのうち最も粗いもの (同じ幾何誤差なら先に登録したレベル)。無ければ fallback (省略時は最も細かいレベル)
     *
     * limit は δ の上限 (m) で、ρ ≤ 許容値 を δ ≤ 許容値 / (δ = 1 の ρ) に直したもの。
     */
    private _coarsestWithin( limit: number, fallback?: number ): number
    {
        const errors = this._level_errors;
        let best = -1;
        for ( let i = 0; i < errors.length; ++i ) {
            const error = errors[i];
            if ( error <= limit && ( best < 0 || error > errors[best] ) ) {
                best = i;
            }
        }
        return best >= 0 ? best : ( fallback ?? this._finestLevel() );
    }


    /** 最も細かいレベル (同じ幾何誤差なら先に登録したレベル)。レベルが無ければ -1 */
    private _finestLevel(): number
    {
        const errors = this._level_errors;
        let best = -1;
        for ( let i = 0; i < errors.length; ++i ) {
            if ( best < 0 || errors[i] < errors[best] ) {
                best = i;
            }
        }
        return best;
    }


    private _levelsChanged(): void
    {
        const levels = this._levels;
        this._levels_view = Object.freeze( levels.slice() );
        // 範囲外の幾何誤差は選択の比較を壊すので、レベルの選択では 0 として扱う (levels には渡された値を残す)
        const errors = this._level_errors = Float64Array.from( levels, level => usedGeometricError( level.geometric_error ) );
        const order = Array.from( levels, ( _, i ) => i );
        // 幾何誤差の降順、同じ幾何誤差なら登録順 (sort は安定)
        order.sort( ( a, b ) => errors[b] - errors[a] );
        this._level_order = Int32Array.from( order );
        this._level_triangles.length = levels.length;
    }


    /**
     * child がこのノードのレベルか
     * @internal
     */
    _isLevel( child: Node ): boolean
    {
        return this._levelIndex( child ) >= 0;
    }


    private _levelIndex( node: Node ): number
    {
        const levels = this._levels;
        for ( let i = 0; i < levels.length; ++i ) {
            if ( levels[i].node === node ) return i;
        }
        return -1;
    }

}


namespace LodNode {


/**
 * {@link LodNode} の 1 つの LOD レベル定義
 */
export interface Level {

    /** このレベルで描画するノード (`LodNode` の子ノード) */
    readonly node: Node;

    /** 幾何誤差 (`LodNode` のローカル座標系における m、最高詳細レベルは 0) */
    readonly geometric_error: number;

}


} // namespace LodNode


/**
 * 可視の部分木のメッシュのワールド座標のバウンディングスフィア (半径はノードの余白込み) を acc に統合する。count が true なら部分木の三角形数
 * (三角形の個数。レベル内の LodNode・InstancedMeshNode は最も三角形数の多いレベルの分) を返し、そうでなければ 0 を返す
 *
 * 頂点を変位させるフックやモーフ・スキンの有無によらずメッシュのバウンディングスフィアで見積もる。
 * InstancedMeshNode は最も三角形数の多いレベルのパーツの三角形数に count を掛け、LodNode は最も三角形数の多いレベルと非レベル子ノードの三角形数を集計する
 * (どのレベルを選んでも超えない)。
 */
function addSubtreeBounds( node: Node, scene: Scene, acc: Mesh.BoundingSphere, count: boolean ): number
{
    if ( !node.visible ) return 0;
    let triangles = 0;
    if ( node instanceof InstancedMeshNode ) {
        if ( node._worldEstimateSphere( scene, TEMP_SPHERE ) ) {
            unionSphere( acc, TEMP_SPHERE.center, TEMP_SPHERE.radius );
        }
        if ( count ) {
            triangles += node._maxLevelTriangles() * node.count;
        }
    }
    else if ( node instanceof MeshNode && node.drawable_mesh !== null ) {
        const mesh = node.drawable_mesh;
        const sphere = mesh.bounding_sphere;
        if ( sphere !== undefined ) {
            const w = node.world_matrix;
            const c = sphere.center;
            const center = TEMP_CENTER;
            center[0] = w[0] * c[0] + w[4] * c[1] + w[ 8] * c[2] + w[12];
            center[1] = w[1] * c[0] + w[5] * c[1] + w[ 9] * c[2] + w[13];
            center[2] = w[2] * c[0] + w[6] * c[1] + w[10] * c[2] + w[14];
            unionSphere( acc, center, sphere.radius * GeoMath.maxAxisScale( w ) + node._bounds_margin_used );
        }
        if ( count ) {
            triangles += mesh.triangle_count;
        }
    }
    const lod = ( node instanceof LodNode ) ? node : null;
    let level_max = 0;
    for ( const child of node.children ) {
        const subtree = addSubtreeBounds( child, scene, acc, count );
        if ( lod !== null && lod._isLevel( child ) ) {
            level_max = Math.max( level_max, subtree );
        }
        else {
            triangles += subtree;
        }
    }
    return triangles + level_max;
}


/**
 * LodNode の切り替える前のレベルの部分木から、フックが fade を読む MeshNode (インスタンス描画でないもの) だけをフェード fade (負) で out に出す
 *
 * 部分木の中の LodNode は直前に選んだレベルとレベルでない子を辿り、レベルを選び直さない。InstancedMeshNode は描かない (子は辿る)。ライトは集めない。
 */
function collectFadingOut( node: Node, out: Renderable[], fade: number ): void
{
    if ( !node.visible ) return;
    if ( node instanceof MeshNode ) {
        node._collectFadingOut( out, fade );
    }
    const lod = ( node instanceof LodNode ) ? node : null;
    const selected = ( lod !== null ) ? lod._selectedNode() : null;
    for ( const child of node.children ) {
        if ( lod !== null && child !== selected && lod._isLevel( child ) ) continue;
        collectFadingOut( child, out, fade );
    }
}


/** レベルの選択に使う幾何誤差 (0 以上の有限値でなければ 0) */
function usedGeometricError( value: number ): number
{
    return ( Number.isFinite( value ) && value >= 0 ) ? value : 0;
}


const TEMP_BOUNDS: Mesh.BoundingSphere = { center: GeoMath.createVector3(), radius: -1 };
const TEMP_SPHERE: Mesh.BoundingSphere = { center: GeoMath.createVector3(), radius: -1 };
const TEMP_CENTER: Vector3 = GeoMath.createVector3();


export default LodNode;
