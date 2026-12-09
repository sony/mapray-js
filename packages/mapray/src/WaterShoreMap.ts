import GeoMath, { Vector3 } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import { Enum, EnumType } from "./util/type";
import { cfa_assert } from "./util/assertion";
import Device from "./gpu/Device";
import GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";


/**
 * 汀線までの距離と向きを書き込んだ RGBA マップ。
 *
 * 沿岸の海が「海らしく」見える手掛かり (岸へ向かう屈折・浅水変形・打ち寄せ) は
 * すべて岸からの距離の関数なので、それを事前に計算してテクスチャに書き込んでおく。
 *
 * 汀線は水面ポリゴンの境界リングそのものを使う。地形メッシュの最近傍頂点を探す
 * 方式もあるが、mapray の地形は LOD で頂点構成が変わるため安定しない。境界リングは
 * エンティティが保持しているデータなので LOD に依存しない。
 *
 * エンコードは RG = 岸への向き、B = 距離、A = 水深。向きの一貫性は RG の長さに
 * 持つ。距離を 2 チャンネルに分けると精度は稼げるが、桁の境界で補間が壊れるので
 * NEAREST でしか引けず、セルの大きさがそのまま階段になって見える。セル (8 m 前後)
 * のほうが 8bit の量子化幅 (max_shore_dist/255 = 0.5 m) よりずっと粗いので、
 * 精度ではなく補間を取るほうが良い。
 *
 * マップはセル格子をタイルに分け、岸から `max_shore_dist` の帯に掛かるタイルだけを
 * 持つ。帯の外は距離が飽和して何も持たないので、ポリゴンの bbox を正方形で
 * 埋めると 9 割のテクセルが陸か飽和した沖になる。
 * タイルは周囲に帯ぶんの余白を付けた窓で作るので、単独で作っても帯の中の距離は
 * 厳密。GPU では `tiles_per_side`^2 の索引 (R16UI、タイル番号 + 1) と、
 * `(tile_cells + 2)`^2 のタイルを層に並べた TEXTURE_2D_ARRAY になる。周囲 1 セルの
 * 縁は隣接タイルの複製で、タイル境界でも線形補間が繋がる。
 *
 * @internal
 */
class WaterShoreMap {

    /** マップ全体のセル数 (一辺)。 */
    readonly size: number;

    /** タイル 1 枚のセル数 (一辺)。テクスチャの層は縁を足した (tile_cells + 2)^2。 */
    readonly tile_cells: number;

    /** 一辺あたりのタイル数 (= size / tile_cells)。 */
    readonly tiles_per_side: number;

    /** 持っているタイル数 (テクスチャ配列の層数)。 */
    readonly tile_count: number;

    /**
     * タイル索引 (tiles_per_side^2)。値はタイル番号 + 1、0 はタイルなし。
     * GPU へ転送したら解放する。
     */
    index: Uint16Array | null;

    /**
     * タイルの RGBA データ (tile_count * (tile_cells + 2)^2 * 4)。GPU へ転送したら解放する。
     *
     * 読むのは {@link WaterPainter.getShoreTextures} の転送 1 箇所だけ。原本は
     * エンティティが持つ境界リングで、これはそこから 8SSEDT で作った派生
     * キャッシュにすぎない。
     */
    tile_data: Uint8Array | null;

    /**
     * 転送を終えて CPU 側を手放したか。
     *
     * 2 つ目の GLEnv はこのデータを受け取れない。作り直しても、先に転送した側が
     * また解放する。呼び出し側はこれを見て作り直しを止める (止めないと毎フレーム
     * 作り続ける)。
     */
    data_released: boolean = false;

    /** マップ原点 (uv = (0,0) の位置) の GOCS 座標。 */
    readonly origin_gocs: Vector3;

    /** マップの u 軸 (単位ベクトル, GOCS)。 */
    readonly east_gocs: Vector3;

    /** マップの v 軸 (単位ベクトル, GOCS)。 */
    readonly north_gocs: Vector3;

    /** マップが覆う一辺の長さ [m]。 */
    readonly extent: number;

    /** 距離の正規化に使った最大距離 [m]。シェーダーで掛け戻す。 */
    readonly max_shore_dist: number;

    /** 水深の正規化に使った最大水深 [m]。シェーダーで掛け戻す。 */
    readonly depth_scale: number;

    /** 地図全体の粗い水深 (R8、depth_map_size^2)。タイルを持たない沖で引く */
    depth_map: Uint8Array | null;

    /** {@link depth_map} の一辺 [セル] */
    readonly depth_map_size: number;

    /**
     * 水深が不明なセルで位相に使う実効距離のスケール [m]。
     *
     * 仮想海底 h = s*d では実効距離が d/s になる。距離が飽和して水深を
     * 持たない領域でも位相を連続にするため、`距離 [0,1] x これ` を使う。
     */
    readonly deff_scale: number;


    private constructor( init: {
        size: number, tile_cells: number, tiles_per_side: number, tile_count: number,
        index: Uint16Array, tile_data: Uint8Array,
        origin_gocs: Vector3, east_gocs: Vector3, north_gocs: Vector3,
        extent: number, max_shore_dist: number, depth_scale: number,
        depth_map: Uint8Array, depth_map_size: number,
        deff_scale: number,
    } )
    {
        this.size           = init.size;
        this.tile_cells     = init.tile_cells;
        this.tiles_per_side = init.tiles_per_side;
        this.tile_count     = init.tile_count;
        this.index          = init.index;
        this.tile_data      = init.tile_data;
        this.origin_gocs    = init.origin_gocs;
        this.east_gocs      = init.east_gocs;
        this.north_gocs     = init.north_gocs;
        this.extent         = init.extent;
        this.max_shore_dist = init.max_shore_dist;
        this.depth_scale    = init.depth_scale;
        this.depth_map      = init.depth_map;
        this.depth_map_size = init.depth_map_size;
        this.deff_scale     = init.deff_scale;
    }


    /**
     * 境界リングから汀線マップを作る。
     *
     * rings   : 各リングの [lon, lat, alt, ...] 配列 (Float64Array 可)
     * options : 解像度、影響が及ぶ最大距離、隣接する水面
     * 返値    : 作ったマップ (リングが無い等で作れない場合は null)
     *
     * 数フレームに分けて作るなら {@link buildSteps} を使う。
     */
    static build( rings: readonly ArrayLike<number>[],
                  options?: WaterShoreMap.Option ): WaterShoreMap | null
    {
        const steps = WaterShoreMap.buildSteps( rings, options );
        let r = steps.next();
        while ( !r.done ) {
            r = steps.next();
        }
        return r.value;
    }


    /**
     * {@link build} を細切れに進める。
     *
     * 標高の格子を 8 行 (2048 点) 引くごとと、タイル 1 枚の中の各段階のあとで制御を返す。
     * 一気に作ると秒単位で止まるので、呼び出し側が 1 フレームの予算に収めて進める。
     * 窓が広くポリゴンの多いタイルは 1 枚でも予算を超えるので、タイルの中でも返す。
     */
    static *buildSteps( rings: readonly ArrayLike<number>[],
                        options?: WaterShoreMap.Option ): Generator<void, WaterShoreMap | null, void>
    {
        const plan = WaterShoreMap._planGrid( rings, options );
        if ( plan === null ) {
            return null;
        }
        const { lon0, lat0, mx, my, toLocal, all_water, max_shore_dist, shore_segs,
                own_index, own_chunks, band, extent, ox, oy, size, cell } = plan;
        const toLocalChunks = plan.toLocalChunks;
        const water_groups: Float64Array[][] = all_water.map( g => g.map( toLocal ) );

        // --- タイル分割 ---
        // 帯に掛かるタイルだけ作る。窓は周囲に帯ぶんの余白 (margin) を持つので、
        // 中央のタイルの距離は隣のタイルが無くても正しい。
        const margin = Math.ceil( band / cell ) + 1;

        // 標高は粗い格子で 1 回だけ引く。窓ごとに引くと問い合わせがタイル数倍になる。
        const terrain = options?.terrain;
        const terrain_grid = terrain
            ? yield* WaterShoreMap._sampleTerrainGridSteps( size, ox, oy, cell, lon0, lat0, mx, my, terrain )
            : null;
        const land_limit = terrain ? terrain.water_height + terrain.margin : 0.0;

        // 種になる区間。隣のポリゴンの岸も同じ水面の汀線なので、自分のぶんだけでは
        // 継ぎ目のところで距離が跳ねる。
        const all_chunks: Float64Array[] = shore_segs.per_group.map( toLocalChunks );
        if ( own_index < 0 ) {
            all_chunks.push( own_chunks );
        }

        // タイルは小さいほど帯の外を持たないが、層の数が MAX_TILE_LAYERS を超えない
        // 大きさまでしか細かくできない。
        const T = WaterShoreMap._chooseTileCells( size, cell, margin, ox, oy, all_chunks,
                                                  terrain_grid, land_limit );
        const n = size / T;
        // 作る窓の余白はタイル 1 枚ぶん取る。水深はタイルの端まで使うので、そこの
        // 最近傍の岸が窓に入っていないと距離が過大に出て、隣のタイルと食い違う。
        // タイルを選ぶ側 (margin) は帯に掛かるかだけを見るので、そのままでよい。
        const wmargin = Math.max( margin, T );
        const W = T + 2 * wmargin;
        const L = T + 2;                            // 縁 1 セルを足した層の一辺

        // 8SSEDT は窓の全域で解くが、その後の均しと水深は書き出す範囲しか使わない。
        // ぼかしのパス数ぶん外へ広げた矩形で足りる。窓は T 以上の余白を持つので、
        // この矩形が窓からはみ出すことはない。
        // 走査線の索引は地図の行を基準にするので、タイルをまたいで使い回せる。
        // 窓は上下に wmargin だけ地図をはみ出す。そこもポリゴンで判定しないと
        // 地図の端が岸に化けるので、索引もその範囲まで持つ。
        const scan_index = water_groups.map(
            r => WaterShoreMap._buildScanIndex( r, -wmargin, size + 2 * wmargin, oy, cell ) );

        const M = WaterShoreMap.BLUR_MARGIN;
        const work_rect: WaterShoreMap.Rect = {
            x0: wmargin - 1 - M, y0: wmargin - 1 - M,
            x1: wmargin - 1 + L + M, y1: wmargin - 1 + L + M,
        };

        const seabed    = options?.seabed ?? WaterShoreMap.Seabed.VIRTUAL;
        const bed_slope = Math.max( options?.bed_slope ?? 0.02, 1e-4 );
        const water_h   = terrain?.water_height ?? 0.0;
        const use_real = terrain_grid !== null && seabed !== WaterShoreMap.Seabed.VIRTUAL;
        const mixed    = seabed === WaterShoreMap.Seabed.MIXED;

        // 1 回目: タイルごとに場を作り、帯を含むものだけ残す。
        //
        // 窓の大きさは 1 枚のマップの中で一定なので、作業領域は 1 組だけ確保して
        // タイル間で使い回す。タイルごとに確保すると、1 枚数百 KB をタイルの数だけ
        // 確保しては捨てることになる。
        // 使い回すぶん、全セルを書かない配列は使う側で戻さないと前のタイルの値が残る。
        const kept: WaterShoreMap.TileField[] = [];
        const n_cell = W * W;
        // ぼかしのテンポラリ。矩形の外は書かないまま読まれるが、その汚れは
        // _blur の余白 (BLUR_MARGIN) の内側で止まるので戻さなくてよい。
        const work  = new Float32Array( n_cell );
        const scr = {
            off:   new Float64Array( n_cell * 2 ),
            acc:   new Uint8Array( n_cell ),
            inside: new Uint8Array( n_cell ),
            xs:    new Float64Array( 0 ),
            dirx:  new Float32Array( n_cell ),
            diry:  new Float32Array( n_cell ),
            dist:  new Float32Array( n_cell ),
            depth: new Float32Array( n_cell ),
            cohx:  new Float32Array( n_cell ),
            cohy:  new Float32Array( n_cell ),
        };
        for ( let tj = 0; tj < n; ++tj ) {
            for ( let ti = 0; ti < n; ++ti ) {
                yield;
                const gx0 = ti * T - wmargin;           // 窓の原点 (マップのセル座標)
                const gy0 = tj * T - wmargin;
                const wx = ox + gx0 * cell;
                const wy = oy + gy0 * cell;

                // 岸の区間も、水面高を超える地形も窓に無ければ、ここは岸から遠い水か
                // 陸で、マップに載せるものが無い。
                const has_chunk = WaterShoreMap._chunksTouch( all_chunks, wx, wy, W * cell, 2.0 * cell );
                const has_land  = terrain_grid !== null
                    && WaterShoreMap._gridExceeds( terrain_grid, size, gx0, gy0, W, land_limit );
                if ( !has_chunk && !has_land ) continue;

                // --- 水かどうか ---
                // ポリゴンごとの偶奇規則の和集合。まとめて偶奇にすると、重なった所が
                // 打ち消し合って穴になる。接するポリゴンの間に開く数 m の隙間を埋める
                // ため 1 セルだけ膨らませる。窓はマップの外にも出るが、そこも
                // ポリゴンで判定するので、マップの端が岸に化けない。
                const inside = WaterShoreMap._buildUnionMask(
                    water_groups, scan_index, gy0, oy, W, wx, wy, cell, scr );
                let any_water = false;
                for ( let k = 0; k < n_cell && !any_water; ++k ) any_water = inside[k] === 1;
                if ( !any_water ) continue;             // 全部陸
                yield;

                // --- 地形が水面を貫くところを陸にする ---
                // ポリゴンの境界だけを汀線にすると、湖やダムのように地形が水面を貫く
                // 場所で汀線が取れない (山肌のきわに波が立たない)。海では DEM が
                // 水深を持たないので効かない。
                const terrain_edge = terrain_grid !== null
                    && WaterShoreMap._cutByTerrainGrid( inside, W, gx0, gy0, terrain_grid, size, land_limit );

                // --- 最近傍境界へのオフセット ---
                const off = WaterShoreMap._buildOffsetField(
                    all_chunks, inside, terrain_edge, W, wx, wy, cell, scr.off );
                yield;

                // --- 連続な場に均す ---
                // 8SSEDT が返すのは「最も近い境界」なので、どの境界が最も近いかが
                // 切り替わる稜線 (中線) で向きが不連続に反転する。線形補間だけでは
                // 折れが残り、位相を距離で作っている打ち寄せる波の法線がそこで折れて、
                // 水面に等高線状の細い筋として見える。作る段階で均しておく。
                const dirx = scr.dirx, diry = scr.diry, dist = scr.dist;
                let has_band = false;
                for ( let j = work_rect.y0; j < work_rect.y1; ++j ) {
                    for ( let i = work_rect.x0; i < work_rect.x1; ++i ) {
                        const k = j * W + i;
                        const dx = off[k * 2], dy = off[k * 2 + 1];
                        const len = Math.sqrt( dx * dx + dy * dy );
                        // 長さが 0 のところにも書く。使い回す配列なので、書かないと
                        // 前のタイルの向きが残る。
                        if ( len > 1e-6 ) { dirx[k] = dx / len; diry[k] = dy / len; }
                        else              { dirx[k] = 0.0;      diry[k] = 0.0; }
                        // 陸は距離 0 (岸の影響が最大) として扱う。
                        dist[k] = inside[k] ? Math.min( len * cell / max_shore_dist, 1.0 ) : 0.0;
                    }
                }
                // 中央のタイル (縁を含む) に帯のセルが無ければ持たない。
                for ( let j = wmargin - 1; j < wmargin + L - 1 && !has_band; ++j ) {
                    for ( let i = wmargin - 1; i < wmargin + L - 1; ++i ) {
                        const k = j * W + i;
                        if ( inside[k] && dist[k] < 1.0 ) { has_band = true; break; }
                    }
                }
                if ( !has_band ) continue;
                yield;

                // --- 水深 ---
                // 打ち寄せ波の波長と砕波判定が同じ海底を見るよう、1 枚のチャンネルに
                // まとめる。実 DEM を使うか仮想にするかはセル単位で決まる。
                const depth = scr.depth;
                for ( let j = work_rect.y0; j < work_rect.y1; ++j ) {
                    for ( let i = work_rect.x0; i < work_rect.x1; ++i ) {
                        const k = j * W + i;
                        // 距離は帯の幅で正規化して飽和するが、水深は色と吸光が使うので
                        // タイルの端まで勾配を伸ばす。飽和させると帯の縁で段差になる。
                        const dx = off[k * 2], dy = off[k * 2 + 1];
                        let h = inside[k]
                                ? bed_slope * Math.sqrt( dx * dx + dy * dy ) * cell
                                : 0.0;
                        if ( use_real ) {
                            const e = WaterShoreMap._terrainAt( terrain_grid!, size, gx0 + i, gy0 + j );
                            const real = water_h - e;
                            if ( WaterShoreMap._hasBathymetry( e, mixed ) && real > 0.0 ) {
                                h = real;
                            }
                        }
                        depth[k] = h;
                    }
                }
                WaterShoreMap._blur( depth, work, W, 2, work_rect );
                yield;

                // --- 向きの一貫性 ---
                // 中線 (最近傍の岸が切り替わる稜線) では向きが反転するので、近傍で
                // 平均すると打ち消し合って長さが落ちる。これを一貫性として使う。
                // 一貫性は 1 パス (±1 セル) だけで測る。落ちる幅がセル単位で一定になり、
                // グリッドの粗さに依らない。2 パスにすると、格子が粗いほど打ち寄せ波の
                // 出る水域が減る。
                const cohx = scr.cohx, cohy = scr.cohy;
                for ( let j = work_rect.y0; j < work_rect.y1; ++j ) {
                    const row = j * W;
                    cohx.set( dirx.subarray( row + work_rect.x0, row + work_rect.x1 ), row + work_rect.x0 );
                    cohy.set( diry.subarray( row + work_rect.x0, row + work_rect.x1 ), row + work_rect.x0 );
                }
                WaterShoreMap._blur( cohx, work, W, 1, work_rect );
                WaterShoreMap._blur( cohy, work, W, 1, work_rect );

                WaterShoreMap._blur( dirx, work, W, 2, work_rect );
                WaterShoreMap._blur( diry, work, W, 2, work_rect );
                WaterShoreMap._blur( dist, work, W, 2, work_rect );

                // 向きと距離はこのタイルだけで決まるので、ここで層 1 枚ぶんに
                // 書き込んでしまう。水深は全タイルの最大値で正規化するため、層の
                // 大きさ (L²) の実数のまま持ち越す。窓 (W²) の場を 6 本ずつ全タイルぶん
                // 抱えると大きすぎる。
                const rgba = new Uint8Array( L * L * 4 );
                for ( let jj = 0; jj < L; ++jj ) {
                    for ( let ii = 0; ii < L; ++ii ) {
                        const k = ( wmargin - 1 + jj ) * W + ( wmargin - 1 + ii );
                        const t = jj * L + ii;
                        // 向きは 2 パスで均したものを正規化し、長さには 1 パスで測った
                        // 一貫性を入れる。長さが小さいところは向きの精度が落ちるが、そこは
                        // 一貫性のゲートで波を消す領域なので向きは使われない。
                        const nx = dirx[k], ny = diry[k];
                        const nl = Math.sqrt( nx * nx + ny * ny );
                        const coh = Math.min( Math.sqrt( cohx[k] * cohx[k] + cohy[k] * cohy[k] ), 1.0 );
                        const bx = nl > 1e-4 ? ( nx / nl ) * coh : 0.0;
                        const by = nl > 1e-4 ? ( ny / nl ) * coh : 0.0;
                        rgba[t * 4    ] = Math.round( ( bx * 0.5 + 0.5 ) * 255 );
                        rgba[t * 4 + 1] = Math.round( ( by * 0.5 + 0.5 ) * 255 );
                        rgba[t * 4 + 2] = Math.round( Math.min( dist[k], 1.0 ) * 255 );
                        rgba[t * 4 + 3] = WaterShoreMap._depthToByte( depth[k] );
                    }
                }
                kept.push( { ti, tj, rgba } );
            }
        }
        if ( kept.length === 0 ) {
            return null;
        }

        // --- 層をつなぐ ---
        const index = new Uint16Array( n * n );
        const layer_len = L * L * 4;
        const data  = new Uint8Array( kept.length * layer_len );
        kept.forEach( ( t, layer ) => {
            index[t.tj * n + t.ti] = layer + 1;
            data.set( t.rgba, layer * layer_len );
        } );
        yield;

        // --- 地図全体の粗い水深 ---
        const cd = Math.min( size, WaterShoreMap.DEPTH_MAP_SIZE );
        const depth_map = WaterShoreMap._bakeDepthMap(
            cd, water_groups, all_chunks, ox, oy, extent / cd, bed_slope,
            terrain_grid, size, size / cd, use_real,
            mixed, water_h, land_limit );

        // --- マップの基底を GOCS で持つ ---
        // シェーダーは v_gocs_position から直接 uv を作れるので、align 座標系との
        // 対応づけが要らない (経由すると原点のずれが入り込む)。
        const geo = new GeoPoint( lon0, lat0, 0.0 );
        const m   = geo.getMlocsToGocsMatrix( GeoMath.createMatrix() );
        const east_gocs  = GeoMath.createVector3( [ m[0], m[1], m[2]  ] );
        const north_gocs = GeoMath.createVector3( [ m[4], m[5], m[6]  ] );
        const center_gocs = GeoMath.createVector3( [ m[12], m[13], m[14] ] );

        // uv=(0,0) の位置 = 中心 + ox*east + oy*north
        const origin_gocs = GeoMath.createVector3( [
            center_gocs[0] + ox * east_gocs[0] + oy * north_gocs[0],
            center_gocs[1] + ox * east_gocs[1] + oy * north_gocs[1],
            center_gocs[2] + ox * east_gocs[2] + oy * north_gocs[2],
        ] );

        return new WaterShoreMap( {
            size, tile_cells: T, tiles_per_side: n, tile_count: kept.length,
            index, tile_data: data,
            origin_gocs, east_gocs, north_gocs, extent,
            max_shore_dist, depth_scale: WaterShoreMap.DEPTH_SCALE,
            depth_map, depth_map_size: cd,
            deff_scale: max_shore_dist / bed_slope } );
    }


    /**
     * 水域全体の境界から「陸に接する区間」を選び出す。
     *
     * 汀線として使えるのは陸との境目だけで、境界には他に 2 種類が混ざる。
     * 水面どうしの継ぎ目 (データが複数のポリゴンに分かれているだけ) と、
     * 沖合でデータがそこで終わっているだけの外縁。どちらも岸として扱うと、
     * ポリゴンの外周をぐるりと囲む波が立つ。
     *
     * 継ぎ目は両側が水かどうかで分かる。外縁と本物の汀線は水面のデータだけでは
     * 区別できないので、陸側の標高を見る。水面高より高いか、水側からはっきり
     * 立ち上がっていれば陸。立ち上がりも見るのは、海の DEM が海底を 0m に
     * クランプしていて水面高との比較だけでは低い海岸を落としてしまうため。
     *
     * 結果は水域全体で 1 つに決まるので、ポリゴンごとに作るときは 1 回作って
     * {@link Option.shore_segments} で渡す。ポリゴン数ぶん繰り返すと、
     * 標高の問い合わせが同じ回数だけ増える。
     *
     * all_water : 各ポリゴンの境界リング ([lon, lat, alt, ...] の並び)
     * terrains  : all_water と同じ並びの標高問い合わせ。省略した要素は
     *             「継ぎ目でなければ岸」とする
     * 返値      : all_water と同じ並びの区間列 ([lon0, lat0, lon1, lat1] の並び)
     */
    static classifyShore(
        all_water: readonly ( readonly ArrayLike<number>[] )[],
        terrains?: readonly ( WaterShoreMap.Terrain | undefined )[]
    ): WaterShoreMap.ShoreSegments
    {
        const empty = () => ( { per_group: all_water.map( () => new Float64Array( 0 ) ) } );

        // プローブの距離をメートルから度へ写すための係数。水域の中心 1 点で
        // 決めて構わない (使うのは数十 m のオフセットだけ)。
        let lon_sum = 0, lat_sum = 0, n_pt = 0;
        for ( const rings of all_water ) {
            for ( const pts of rings ) {
                for ( let i = 0; i + 2 < pts.length; i += 3 ) {
                    lon_sum += pts[i]; lat_sum += pts[i + 1]; ++n_pt;
                }
            }
        }
        if ( n_pt < 3 ) {
            return empty();
        }
        const DEG = Math.PI / 180.0;
        const R   = GeoMath.EARTH_RADIUS;
        const mx  = Math.cos( ( lat_sum / n_pt ) * DEG ) * R * DEG;
        const my  = R * DEG;

        // 内外判定は位相だけの話なので、経度緯度のまま引いてよい。
        const index = all_water.map( rings => WaterShoreMap._buildEdgeIndex( rings ) );
        const inWater = ( lon: number, lat: number ): boolean => {
            for ( const ix of index ) {
                if ( WaterShoreMap._insideEdgeIndex( ix, lon, lat ) ) {
                    return true;
                }
            }
            return false;
        };

        const per_group: Float64Array[] = [];
        for ( let g = 0; g < all_water.length; ++g ) {
            const terrain = terrains?.[g];
            const cand: number[] = [];      // lon0, lat0, lon1, lat1
            const probes: number[] = [];    // 陸側 近/遠 と水側 の lon, lat

            for ( const pts of all_water[g] ) {
                const n = Math.floor( pts.length / 3 );
                if ( n < 3 ) continue;
                for ( let a = 0; a < n; ++a ) {
                    const b = ( a + 1 ) % n;
                    const alon = pts[a * 3], alat = pts[a * 3 + 1];
                    const blon = pts[b * 3], blat = pts[b * 3 + 1];
                    const ex = ( blon - alon ) * mx, ey = ( blat - alat ) * my;
                    const len = Math.hypot( ex, ey );
                    if ( len < 1e-6 ) continue;

                    // 1 m あたりの度で表した線分の法線。
                    const ux = -( ey / len ) / mx, uy = ( ex / len ) / my;

                    // 長い線分は分ける。沖合の外縁が数 km の直線で来ることが
                    // あり、丸ごと 1 区間にすると岸に接する一部だけで全体が
                    // 岸に化ける。
                    const n_chunk = Math.max( 1, Math.ceil( len / WaterShoreMap.CLASS_STEP_M ) );
                    for ( let c = 0; c < n_chunk; ++c ) {
                        const t0 = c / n_chunk, t1 = ( c + 1 ) / n_chunk;
                        const c0lon = alon + ( blon - alon ) * t0;
                        const c0lat = alat + ( blat - alat ) * t0;
                        const c1lon = alon + ( blon - alon ) * t1;
                        const c1lat = alat + ( blat - alat ) * t1;
                        const mlon = 0.5 * ( c0lon + c1lon );
                        const mlat = 0.5 * ( c0lat + c1lat );

                        const dl = ux * WaterShoreMap.SEAM_PROBE_M;
                        const dt = uy * WaterShoreMap.SEAM_PROBE_M;
                        const w_p = inWater( mlon + dl, mlat + dt );
                        const w_m = inWater( mlon - dl, mlat - dt );
                        if ( w_p && w_m ) {
                            continue;               // 水面どうしの継ぎ目
                        }
                        cand.push( c0lon, c0lat, c1lon, c1lat );
                        if ( terrain ) {
                            // 水でない側が陸側。どちらも水でなければ (ポリゴンが
                            // プローブより細い) + 側を陸側とみなす。
                            const sg = w_p ? -1 : 1;
                            const near = WaterShoreMap.LAND_PROBE_M;
                            const far  = WaterShoreMap.LAND_PROBE_FAR_M;
                            probes.push(
                                mlon + sg * ux * near, mlat + sg * uy * near,
                                mlon + sg * ux * far,  mlat + sg * uy * far,
                                mlon - sg * ux * near, mlat - sg * uy * near );
                        }
                    }
                }
            }

            per_group.push( terrain ? WaterShoreMap._filterByLand( cand, probes, terrain )
                                    : Float64Array.from( cand ) );
        }

        return { per_group };
    }


    /**
     * 候補の区間から、陸に接するものだけを残す。
     *
     * 標高はまとめて 1 回で引く。1 点ずつ問い合わせると DEM のタイル検索が
     * 区間の数だけ走る。
     */
    private static _filterByLand( cand: number[], probes: number[],
                                  terrain: WaterShoreMap.Terrain ): Float64Array
    {
        const n = Math.floor( cand.length / 4 );
        if ( n === 0 ) {
            return new Float64Array( 0 );
        }
        const lons = new Float64Array( n * 3 );
        const lats = new Float64Array( n * 3 );
        for ( let i = 0; i < n * 3; ++i ) {
            lons[i] = probes[i * 2];
            lats[i] = probes[i * 2 + 1];
        }
        const elev = new Float64Array( n * 3 );
        // 近い標本は境界の両側に 15 m ずつ離れて 30 m 隔たる。その間で 1 m の立ち上がりを
        // 見分けるには、隔たりの半分より細かい標高点が要る。
        terrain.sample( lons, lats, elev, WaterShoreMap.LAND_PROBE_M * 0.5 );

        const limit = terrain.water_height + terrain.margin;
        const out: number[] = [];
        for ( let i = 0; i < n; ++i ) {
            const e_out = Math.max( elev[i * 3], elev[i * 3 + 1] );
            const e_in  = elev[i * 3 + 2];
            if ( e_out > limit || e_out > e_in + WaterShoreMap.LAND_RISE_M ) {
                out.push( cand[i * 4], cand[i * 4 + 1], cand[i * 4 + 2], cand[i * 4 + 3] );
            }
        }
        return Float64Array.from( out );
    }


    /**
     * 偶奇規則を引くための走査線索引。
     *
     * 境界の両側が水かどうかを線分の数だけ問い合わせるので、総当たりだと
     * O(線分数^2) になる。y でバケットに分けておけば 1 回あたり数本で済む。
     */
    private static _buildEdgeIndex( rings: readonly ArrayLike<number>[] ): WaterShoreMap.EdgeIndex
    {
        const ex: number[] = [];
        let x_min = Infinity, y_min = Infinity, x_max = -Infinity, y_max = -Infinity;
        for ( const pts of rings ) {
            const n = Math.floor( pts.length / 3 );
            if ( n < 3 ) continue;
            for ( let a = 0; a < n; ++a ) {
                const b = ( a + 1 ) % n;
                const x0 = pts[a * 3], y0 = pts[a * 3 + 1];
                const x1 = pts[b * 3], y1 = pts[b * 3 + 1];
                if ( y0 === y1 ) continue;      // 水平な辺は交差を作らない
                ex.push( x0, y0, x1, y1 );
                if ( Math.min( x0, x1 ) < x_min ) x_min = Math.min( x0, x1 );
                if ( Math.max( x0, x1 ) > x_max ) x_max = Math.max( x0, x1 );
                if ( Math.min( y0, y1 ) < y_min ) y_min = Math.min( y0, y1 );
                if ( Math.max( y0, y1 ) > y_max ) y_max = Math.max( y0, y1 );
            }
        }
        const n_edge = ex.length / 4;
        if ( n_edge === 0 ) {
            return { edges: new Float64Array( 0 ), rows: [],
                     x_min: 0, x_max: 0, y_min: 0, y_max: 0, inv_h: 0 };
        }

        // 1 行あたりの線分数と行数が釣り合うところ。
        const n_rows = Math.min( 4096, Math.max( 1, Math.round( Math.sqrt( n_edge ) ) ) );
        const h = ( y_max - y_min ) / n_rows;
        const inv_h = h > 0 ? 1.0 / h : 0.0;

        const buckets: number[][] = new Array( n_rows );
        for ( let r = 0; r < n_rows; ++r ) buckets[r] = [];
        for ( let e = 0; e < n_edge; ++e ) {
            const y0 = ex[e * 4 + 1], y1 = ex[e * 4 + 3];
            let r0 = Math.floor( ( Math.min( y0, y1 ) - y_min ) * inv_h );
            let r1 = Math.floor( ( Math.max( y0, y1 ) - y_min ) * inv_h );
            if ( r0 < 0 ) r0 = 0;
            if ( r1 > n_rows - 1 ) r1 = n_rows - 1;
            for ( let r = r0; r <= r1; ++r ) buckets[r].push( e );
        }

        return {
            edges: Float64Array.from( ex ),
            rows:  buckets.map( b => Int32Array.from( b ) ),
            x_min, x_max, y_min, y_max, inv_h,
        };
    }


    /** 点が水の内側か (偶奇規則)。 */
    private static _insideEdgeIndex( ix: WaterShoreMap.EdgeIndex,
                                     px: number, py: number ): boolean
    {
        if ( ix.rows.length === 0
          || px < ix.x_min || px > ix.x_max || py < ix.y_min || py > ix.y_max ) {
            return false;
        }
        let r = Math.floor( ( py - ix.y_min ) * ix.inv_h );
        if ( r < 0 ) r = 0;
        if ( r > ix.rows.length - 1 ) r = ix.rows.length - 1;

        const list = ix.rows[r];
        const e = ix.edges;
        let cross = 0;
        for ( let i = 0; i < list.length; ++i ) {
            const k = list[i] * 4;
            const y0 = e[k + 1], y1 = e[k + 3];
            if ( ( y0 > py ) === ( y1 > py ) ) continue;
            const x0 = e[k], x1 = e[k + 2];
            if ( x0 + ( py - y0 ) / ( y1 - y0 ) * ( x1 - x0 ) > px ) ++cross;
        }
        return ( cross & 1 ) === 1;
    }


    /** 境界の両側が水かを見る距離 [m]。接するポリゴンの間に開く隙間より広く取る。 */
    private static readonly SEAM_PROBE_M = 8.0;

    /** 区間の長さの上限 [m]。長い線分をこの単位で分ける。 */
    private static readonly CLASS_STEP_M = 64.0;

    /** 陸側の標高を見る距離 [m]。近いほうと遠いほうの高い側を採る。 */
    private static readonly LAND_PROBE_M = 15.0;
    private static readonly LAND_PROBE_FAR_M = 60.0;

    /** 水側からこれだけ立ち上がっていれば陸とみなす [m]。 */
    private static readonly LAND_RISE_M = 1.0;

    /**
     * 作る範囲を汀線から max_shore_dist の何倍まで広げるか。
     *
     * 帯のちょうど端で切ると、マップの外に出た瞬間に岸の効果が消えて継ぎ目が
     * 見える。距離が飽和する所より少し外まで持たせる。
     */
    private static readonly SHORE_BAND_MARGIN = 1.25;

    /**
     * 汀線帯の幅 [m]。距離を 8bit で持つので、ここに入る打ち寄せ波の本数が量子化の
     * 細かさを決める。既定の水面の基準波長 (6m 台) で 1 波 6 サンプルを確保
     * できる境目が 128m。
     */
    private static readonly MAX_SHORE_DIST = 128.0;

    /**
     * 水深を 8bit に詰めるときの上限 [m]。外洋の飽和水深 60m を超える固定値にする。
     *
     * データの最大値で正規化すると、刻みの細かさが水域ごと・タイルの大きさごとに
     * 変わってしまう。砕波は水深 1m 前後を見るので、そこの刻みが場所で変わるのは困る。
     */
    private static readonly DEPTH_SCALE = 64.0;

    /**
     * 地図全体の粗い水深の一辺 [セル]。タイルを持たない沖はここから引く。
     *
     * タイルは汀線帯に掛かるところにしか無いが、水深は色が飽和するまで
     * (勾配 0.02 なら岸から 900m) 必要なので、地図全体に持つ場を別に作る。
     */
    private static readonly DEPTH_MAP_SIZE = 128;

    /**
     * タイル 1 枚のセル数の下限 (一辺)。
     *
     * 帯は 12 セル + 余白なので、これより小さくしても帯の外のテクセルは減らず、
     * 窓の余白の作り直しだけが増える。
     */
    private static readonly MIN_TILE_CELLS = 64;

    /**
     * 矩形を指定して均すときに、書き出す範囲の外へ広げるセル数。
     *
     * 1 パスごとに矩形の縁 1 列が「矩形の外 (前のタイルの残り) を読んだ値」に
     * なるので、パス数ぶん広げておけば書き出す範囲は汚れない。
     */
    private static readonly BLUR_MARGIN = 2;


    /**
     * 海の DEM が海底を海面へ丸めている、と見なす標高の幅 [m]。
     *
     * 本来は DEM 側が「水深データ無し」を表せればよいが、プロバイダにその
     * 表現が無いので値で推定するしかない。
     */
    private static readonly SEA_FLOOR_EPS = 0.5;


    /**
     * このセルの標高を実水深として使えるか。
     *
     * 混合では、海底を海面へ丸めた DEM のセルを弾く。実 DEM は実測なので
     * そのまま使う。
     */
    private static _hasBathymetry( elevation: number, mixed: boolean ): boolean
    {
        // NaN の標高で判定が反転しないよう、否定の形のまま置く。
        return !( mixed && Math.abs( elevation ) < WaterShoreMap.SEA_FLOOR_EPS );
    }

    /**
     * 層の数の上限。ES 3.0 / WebGL2 が保証する MAX_ARRAY_TEXTURE_LAYERS の最小値。
     * 索引 (R16UI) の表せる範囲より先にこちらが効く。
     */
    private static readonly MAX_TILE_LAYERS = 256;



    releaseData(): void
    {
        this.index = null;
        this.tile_data = null;
        this.depth_map = null;
        this.data_released = true;
    }


    /**
     * G x G の粗い標高格子を、マップのセル座標 (i, j) で双線形に引く。
     * 窓の余白はマップの外にも出るので、格子の外は端の値で伸ばす。
     */
    private static _terrainAt( grid: WaterShoreMap.TerrainGrid, size: number,
                               i: number, j: number ): number
    {
        const G = grid.g;
        const scale = ( G - 1 ) / size;
        const gx = Math.min( Math.max( i * scale, 0 ), G - 1 );
        const gy = Math.min( Math.max( j * scale, 0 ), G - 1 );
        const i0 = Math.min( Math.floor( gx ), G - 2 );
        const j0 = Math.min( Math.floor( gy ), G - 2 );
        const tx = gx - i0, ty = gy - j0;
        const e = grid.elev;
        const a = e[j0 * G + i0],           b = e[j0 * G + i0 + 1];
        const c = e[( j0 + 1 ) * G + i0],   d = e[( j0 + 1 ) * G + i0 + 1];
        return ( a + ( b - a ) * tx ) * ( 1.0 - ty )
             + ( c + ( d - c ) * tx ) * ty;
    }


    /**
     * タイルの一辺 (セル数) を選ぶ。
     *
     * 帯に掛かりうるタイル (窓に岸の区間か水面高を超える地形があるもの) の数が
     * MAX_TILE_LAYERS に収まる最小の大きさ。マップ全体で 1 タイルまで大きくすれば
     * 必ず収まる。
     */
    private static _chooseTileCells( size: number, cell: number, margin: number,
                                     ox: number, oy: number,
                                     chunks: readonly Float64Array[],
                                     grid: WaterShoreMap.TerrainGrid | null,
                                     land_limit: number ): number
    {
        for ( let T = Math.min( size, WaterShoreMap.MIN_TILE_CELLS ); T < size; T *= 2 ) {
            const n = size / T;
            const W = T + 2 * margin;
            let count = 0;
            for ( let tj = 0; tj < n && count <= WaterShoreMap.MAX_TILE_LAYERS; ++tj ) {
                for ( let ti = 0; ti < n; ++ti ) {
                    const gx0 = ti * T - margin, gy0 = tj * T - margin;
                    if ( WaterShoreMap._chunksTouch( chunks, ox + gx0 * cell, oy + gy0 * cell, W * cell, 2.0 * cell )
                      || ( grid !== null && WaterShoreMap._gridExceeds( grid, size, gx0, gy0, W, land_limit ) ) ) {
                        ++count;
                    }
                }
            }
            if ( count <= WaterShoreMap.MAX_TILE_LAYERS ) {
                return T;
            }
        }
        return size;
    }


    /**
     * 中身の無い汀線マップのテクスチャ (インデックス 0 = タイルなし が 1 テクセル)。
     *
     * 整数サンプラは束縛されたテクスチャの型が合わないと描画が INVALID_OPERATION に
     * なるので、マップを持たない水面もこれを束縛する。
     */
    static getEmptyTextures( device: Device ): WaterShoreMap.Textures
    {
        let tex = WaterShoreMap._empty_textures.get( device );
        if ( !tex ) {
            tex = WaterShoreMap.createEmptyTextures( device );
            WaterShoreMap._empty_textures.set( device, tex );
        }
        return tex;
    }


    /**
     * 中身の無いテクスチャはデバイスごとに 1 組で足りる。マテリアルごとに
     * 作ると、汀線マップを引く材質が増えるたびに組が増え、解放も各自の仕事になる。
     */
    private static readonly _empty_textures = new WeakMap<Device, WaterShoreMap.Textures>();


    /**
     * 中身の無い汀線マップのテクスチャを新しく作る。破棄は呼び出し側。
     *
     * 共有でよければ {@link getEmptyTextures} を使う。
     */
    static createEmptyTextures( device: Device ): WaterShoreMap.Textures
    {
        const index = WaterShoreMap.createShoreTexture( device, {
            width: 1, height: 1, format: TextureFormat.Format.R16UI, sampler: SamplerState.NEAREST_CLAMP,
        }, new Uint16Array( 1 ) );
        const tiles = WaterShoreMap.createShoreTexture( device, {
            width: 1, height: 1, layers: 1, format: TextureFormat.Format.RGBA8, sampler: SamplerState.LINEAR_CLAMP,
        }, new Uint8Array( [ 128, 128, 255, 0 ] ) );
        const depth = WaterShoreMap.createShoreTexture( device, {
            width: 1, height: 1, format: TextureFormat.Format.R8, sampler: SamplerState.LINEAR_CLAMP,
        }, new Uint8Array( 1 ) );
        return { index, tiles, depth, tiles_per_side: 1, tile_cells: 1 };
    }


    /**
     * 汀線マップのテクスチャを 1 枚作って書き込む。
     *
     * @param device - デバイス
     * @param option - 生成オプション
     * @param data   - 全体のピクセル
     */
    static createShoreTexture( device: Device, option: GpuTexture.Option, data: ArrayBufferView ): GpuTexture
    {
        const texture = device.createTexture( option );
        texture.writeData( data );
        return texture;
    }


    /**
     * 岸の区間が窓 (余白 pad 込み) に掛かるか。
     */
    private static _chunksTouch( chunk_groups: readonly Float64Array[],
                                 wx: number, wy: number, w_size: number, pad: number ): boolean
    {
        const x0 = wx - pad, y0 = wy - pad, x1 = wx + w_size + pad, y1 = wy + w_size + pad;
        for ( const chunks of chunk_groups ) {
            for ( let e = 0; e + 3 < chunks.length; e += 4 ) {
                const ax = chunks[e], ay = chunks[e + 1], bx = chunks[e + 2], by = chunks[e + 3];
                if ( Math.max( ax, bx ) < x0 || Math.min( ax, bx ) > x1
                  || Math.max( ay, by ) < y0 || Math.min( ay, by ) > y1 ) continue;
                return true;
            }
        }
        return false;
    }


    /**
     * 窓の中に水面高を超える地形があるか (粗い格子で見る)。
     */
    private static _gridExceeds( grid: WaterShoreMap.TerrainGrid, size: number,
                                 gx0: number, gy0: number, W: number, limit: number ): boolean
    {
        const G = grid.g;
        const scale = ( G - 1 ) / size;
        const i0 = Math.max( Math.floor( gx0 * scale ), 0 );
        const j0 = Math.max( Math.floor( gy0 * scale ), 0 );
        const i1 = Math.min( Math.ceil( ( gx0 + W ) * scale ), G - 1 );
        const j1 = Math.min( Math.ceil( ( gy0 + W ) * scale ), G - 1 );
        for ( let j = j0; j <= j1; ++j ) {
            for ( let i = i0; i <= i1; ++i ) {
                if ( grid.elev[j * G + i] > limit ) return true;
            }
        }
        return false;
    }


    /**
     * 3x3 の二項フィルタを passes 回かける。
     *
     * 分離型なので O(セル数)。半径は 2 セル程度で、汀線帯 (12 セル) に対して
     * 十分小さい。これ以上広げると汀線の位置そのものが内側へ寄る。
     */
    private static _blur( a: Float32Array, tmp: Float32Array, size: number,
                          passes: number, rect: WaterShoreMap.Rect ): void
    {
        // 矩形の縁はパス数ぶん汚れるので、呼ぶ側はそのぶん広げた矩形を渡す。
        cfa_assert( passes <= WaterShoreMap.BLUR_MARGIN );
        const { x0, x1, y0, y1 } = rect;
        for ( let pass = 0; pass < passes; ++pass ) {
            for ( let j = y0; j < y1; ++j ) {
                const row = j * size;
                for ( let i = x0; i < x1; ++i ) {
                    const l = a[row + Math.max( i - 1, 0 )];
                    const r = a[row + Math.min( i + 1, size - 1 )];
                    tmp[row + i] = 0.25 * l + 0.5 * a[row + i] + 0.25 * r;
                }
            }
            for ( let j = y0; j < y1; ++j ) {
                const up = Math.max( j - 1, 0 ) * size;
                const dn = Math.min( j + 1, size - 1 ) * size;
                const row = j * size;
                for ( let i = x0; i < x1; ++i ) {
                    a[row + i] = 0.25 * tmp[up + i] + 0.5 * tmp[row + i] + 0.25 * tmp[dn + i];
                }
            }
        }
    }


    /**
     * 汀線帯を十分刻める解像度を選ぶ。
     *
     * 広いポリゴンでも汀線付近だけは解像したいので、extent ではなく帯の幅を
     * 基準にする。
     */
    private static _chooseSize( extent: number, max_shore_dist: number ): number
    {
        // 帯を何セルで刻むか。
        //
        // 決めているのはセルの大きさ (max_shore_dist / CELLS_PER_BAND) で、
        // 帯の幅そのものではない。max_shore_dist を狭めたときに本数を据え置くと
        // セルが細かくなり、同じ水域でテクスチャが 4 倍になる。セルを 10m 前後に
        // 保つよう本数を合わせる。
        const CELLS_PER_BAND = 12;
        const MIN = 128;
        const MAX = 2048;
        const want = extent / ( max_shore_dist / CELLS_PER_BAND );
        const pow2 = Math.pow( 2, Math.ceil( Math.log2( Math.max( want, 1 ) ) ) );
        return Math.min( MAX, Math.max( MIN, pow2 ) );
    }


    /**
     * 水深 [m] を 8bit へ詰める。
     *
     * 平方根で詰めるのは、浅い所ほど細かく要るため。線形だと 64m / 255 = 0.25m 刻みに
     * なり、砕波が判定する 1m 前後で段が見える。平方根なら 1m で 0.06m 刻みになる。
     */
    private static _depthToByte( h: number ): number
    {
        const t = Math.min( h, WaterShoreMap.DEPTH_SCALE ) / WaterShoreMap.DEPTH_SCALE;
        return Math.round( Math.sqrt( Math.max( t, 0.0 ) ) * 255 );
    }


    /**
     * 地図全体の粗い水深を作る。タイルを持たない沖で引く。
     *
     * タイルと同じ式から作るので、タイルの端で値が繋がる。粗さは 1 テクセル
     * 数十 m で、ここで見るのは帯の外だけなので足りる。
     */
    private static _bakeDepthMap( cd: number,
                                  water_groups: readonly ( readonly Float64Array[] )[],
                                  all_chunks: readonly Float64Array[],
                                  ox: number, oy: number, ccell: number,
                                  bed_slope: number,
                                  terrain_grid: WaterShoreMap.TerrainGrid | null,
                                  size: number, scale: number,
                                  use_real: boolean, mixed: boolean,
                                  water_h: number, land_limit: number ): Uint8Array
    {
        const n_cell = cd * cd;
        const scr = {
            acc:    new Uint8Array( n_cell ),
            inside: new Uint8Array( n_cell ),
            xs:     new Float64Array( 0 ),
        };
        // 粗い水深は地図全体を 1 枚の窓で作るので、はみ出しは無い。
        const scan = water_groups.map( r => WaterShoreMap._buildScanIndex( r, 0, cd, oy, ccell ) );
        const inside = WaterShoreMap._buildUnionMask( water_groups, scan, 0, oy, cd, ox, oy, ccell, scr );

        let terrain_edge = false;
        if ( terrain_grid ) {
            for ( let j = 0; j < cd; ++j ) {
                for ( let i = 0; i < cd; ++i ) {
                    const k = j * cd + i;
                    if ( !inside[k] ) continue;
                    if ( WaterShoreMap._terrainAt( terrain_grid, size, i * scale, j * scale ) > land_limit ) {
                        inside[k] = 0; terrain_edge = true;
                    }
                }
            }
        }

        const off = WaterShoreMap._buildOffsetField(
            all_chunks, inside, terrain_edge, cd, ox, oy, ccell, new Float64Array( n_cell * 2 ) );

        const out = new Uint8Array( n_cell );
        for ( let j = 0; j < cd; ++j ) {
            for ( let i = 0; i < cd; ++i ) {
                const k = j * cd + i;
                if ( !inside[k] ) continue;
                const dx = off[k * 2], dy = off[k * 2 + 1];
                let h = bed_slope * Math.sqrt( dx * dx + dy * dy ) * ccell;
                if ( use_real && terrain_grid ) {
                    const e = WaterShoreMap._terrainAt( terrain_grid, size, i * scale, j * scale );
                    const real = water_h - e;
                    if ( WaterShoreMap._hasBathymetry( e, mixed ) && real > 0.0 ) {
                        h = real;
                    }
                }
                out[k] = WaterShoreMap._depthToByte( h );
            }
        }
        return out;
    }


    /**
     * 各セルから最近傍の境界までのオフセット (セル単位) を求める。
     *
     * 境界の近くは線分までの厳密距離で種を撒き、遠方は 8SSEDT
     * (8 点走査のユークリッド距離変換) で伝播させる。総当たりだと
     * O(セル数 x 境界点数) になるが、これは O(セル数)。
     */
    private static _buildOffsetField( chunk_groups: readonly Float64Array[],
                                      inside: Uint8Array,
                                      terrain_edge: boolean,
                                      size: number,
                                      ox: number, oy: number, cell: number,
                                      off: Float64Array ): Float64Array
    {
        const BIG = 1e9;
        off.fill( BIG );

        const put = ( i: number, j: number, dx: number, dy: number ) => {
            if ( i < 0 || j < 0 || i >= size || j >= size ) return;
            const k = ( j * size + i ) * 2;
            if ( dx * dx + dy * dy < off[k] * off[k] + off[k + 1] * off[k + 1] ) {
                off[k] = dx; off[k + 1] = dy;
            }
        };

        // 種撒き: 各区間の近傍セルに厳密なオフセットを入れる。区間は
        // classifyShore() が選んだ「陸に接するところ」だけなので、水面どうしの
        // 継ぎ目や外洋側のデータの端はここに来ない。
        const pad = 2.0 * cell;
        const map_x1 = ox + size * cell, map_y1 = oy + size * cell;
        for ( const chunks of chunk_groups ) {
        for ( let e = 0; e + 3 < chunks.length; e += 4 ) {
            const x0 = chunks[e], y0 = chunks[e + 1];
            const x1 = chunks[e + 2], y1 = chunks[e + 3];
            // マップの外の区間は種にならない。汀線帯へ範囲を絞ったぶん、
            // 大半の区間がここで落ちる。
            if ( Math.max( x0, x1 ) < ox - pad || Math.min( x0, x1 ) > map_x1 + pad
              || Math.max( y0, y1 ) < oy - pad || Math.min( y0, y1 ) > map_y1 + pad ) {
                continue;
            }
            const seg_len = Math.hypot( x1 - x0, y1 - y0 );
            if ( seg_len < 1e-9 ) continue;
            const steps = Math.max( 1, Math.ceil( seg_len / ( cell * 0.5 ) ) );
            for ( let s = 0; s <= steps; ++s ) {
                const t = s / steps;
                const px = x0 + ( x1 - x0 ) * t;
                const py = y0 + ( y1 - y0 ) * t;
                // セル座標 (セル中心が +0.5)
                const gx = ( px - ox ) / cell - 0.5;
                const gy = ( py - oy ) / cell - 0.5;
                const ci = Math.round( gx );
                const cj = Math.round( gy );
                for ( let dj = -1; dj <= 1; ++dj ) {
                    for ( let di = -1; di <= 1; ++di ) {
                        put( ci + di, cj + dj, gx - ( ci + di ), gy - ( cj + dj ) );
                    }
                }
            }
        }
        }

        // 地形で削れた縁からも種を撒く。こちらは線分が無いのでセル単位。
        // DEM 自体がセルより粗いので、これ以上の精度は元から無い。
        if ( terrain_edge ) {
            for ( let j = 0; j < size; ++j ) {
                for ( let i = 0; i < size; ++i ) {
                    if ( !inside[j * size + i] ) continue;
                    const l = i > 0        ? inside[j * size + i - 1] : 0;
                    const r = i < size - 1 ? inside[j * size + i + 1] : 0;
                    const u = j > 0        ? inside[( j - 1 ) * size + i] : 0;
                    const d = j < size - 1 ? inside[( j + 1 ) * size + i] : 0;
                    if ( l && r && u && d ) continue;
                    // 陸側の隣へ半セルぶん向けたオフセットを種にする。
                    const nx = ( l ? 0 : -1 ) + ( r ? 0 : 1 );
                    const ny = ( u ? 0 : -1 ) + ( d ? 0 : 1 );
                    const len = Math.hypot( nx, ny );
                    if ( len < 1e-9 ) continue;
                    put( i, j, 0.5 * nx / len, 0.5 * ny / len );
                }
            }
        }

        // 8SSEDT の伝播。
        //
        // 保持しているのは「セル -> 最近傍の境界」のベクトル。隣接セル n が
        // 自セル + o の位置にあるとき、境界は n + off[n] にあるので、自セルから
        // 見たベクトルは off[n] + o になる。o の符号を逆にすると距離が
        // 1〜2 セルぶん狂い、向きは伝播した領域で反転する。
        // 比較は閉包に切り出さずベタに書く。前後の走査を合わせるとセルあたり 10 回で、
        // 全タイルでは呼び出しが数千万回になる。
        // 同じセルへの更新は逐次なので、行内で最良値をローカルに持って最後に 1 回書く。
        const stride = size * 2;
        for ( let j = 0; j < size; ++j ) {
            const row = j * stride;
            const up  = row - stride;
            for ( let i = 0; i < size; ++i ) {
                const k = row + i * 2;
                let bx = off[k], by = off[k + 1];
                let best = bx * bx + by * by;
                if ( i > 0 ) {
                    const s = k - 2;
                    const nx = off[s] - 1, ny = off[s + 1];
                    const d = nx * nx + ny * ny;
                    if ( d < best ) { best = d; bx = nx; by = ny; }
                }
                if ( j > 0 ) {
                    const s = up + i * 2;
                    const nx = off[s], ny = off[s + 1] - 1;
                    const d = nx * nx + ny * ny;
                    if ( d < best ) { best = d; bx = nx; by = ny; }
                    if ( i > 0 ) {
                        const s2 = s - 2;
                        const nx2 = off[s2] - 1, ny2 = off[s2 + 1] - 1;
                        const d2 = nx2 * nx2 + ny2 * ny2;
                        if ( d2 < best ) { best = d2; bx = nx2; by = ny2; }
                    }
                    if ( i + 1 < size ) {
                        const s2 = s + 2;
                        const nx2 = off[s2] + 1, ny2 = off[s2 + 1] - 1;
                        const d2 = nx2 * nx2 + ny2 * ny2;
                        if ( d2 < best ) { best = d2; bx = nx2; by = ny2; }
                    }
                }
                off[k] = bx; off[k + 1] = by;
            }
            for ( let i = size - 2; i >= 0; --i ) {
                const k = row + i * 2, s = k + 2;
                const nx = off[s] + 1, ny = off[s + 1];
                if ( nx * nx + ny * ny < off[k] * off[k] + off[k + 1] * off[k + 1] ) {
                    off[k] = nx; off[k + 1] = ny;
                }
            }
        }
        for ( let j = size - 1; j >= 0; --j ) {
            const row = j * stride;
            const dn  = row + stride;
            for ( let i = size - 1; i >= 0; --i ) {
                const k = row + i * 2;
                let bx = off[k], by = off[k + 1];
                let best = bx * bx + by * by;
                if ( i + 1 < size ) {
                    const s = k + 2;
                    const nx = off[s] + 1, ny = off[s + 1];
                    const d = nx * nx + ny * ny;
                    if ( d < best ) { best = d; bx = nx; by = ny; }
                }
                if ( j + 1 < size ) {
                    const s = dn + i * 2;
                    const nx = off[s], ny = off[s + 1] + 1;
                    const d = nx * nx + ny * ny;
                    if ( d < best ) { best = d; bx = nx; by = ny; }
                    if ( i + 1 < size ) {
                        const s2 = s + 2;
                        const nx2 = off[s2] + 1, ny2 = off[s2 + 1] + 1;
                        const d2 = nx2 * nx2 + ny2 * ny2;
                        if ( d2 < best ) { best = d2; bx = nx2; by = ny2; }
                    }
                    if ( i > 0 ) {
                        const s2 = s - 2;
                        const nx2 = off[s2] - 1, ny2 = off[s2 + 1] + 1;
                        const d2 = nx2 * nx2 + ny2 * ny2;
                        if ( d2 < best ) { best = d2; bx = nx2; by = ny2; }
                    }
                }
                off[k] = bx; off[k + 1] = by;
            }
            for ( let i = 1; i < size; ++i ) {
                const k = row + i * 2, s = k - 2;
                const nx = off[s] - 1, ny = off[s + 1];
                if ( nx * nx + ny * ny < off[k] * off[k] + off[k + 1] * off[k + 1] ) {
                    off[k] = nx; off[k + 1] = ny;
                }
            }
        }

        return off;
    }


    /**
     * 地図の範囲と解像度を決める。{@link buildSteps} と {@link prefetchTerrain} が
     * 同じ格子を引くよう、1 箇所で決める。汀線帯を持たないポリゴンは null。
     */
    private static _planGrid( rings: readonly ArrayLike<number>[],
                              options?: WaterShoreMap.Option )
    {
        if ( rings.length === 0 ) {
            return null;
        }

        // --- ローカル ENU 平面へ落とす ---
        // ポリゴン規模の範囲なら平面近似で十分。緯度経度のまま距離を測ると
        // 経度方向が緯度で伸縮して歪む。
        let lon_sum = 0, lat_sum = 0, n_pt = 0;
        for ( const pts of rings ) {
            for ( let i = 0; i + 2 < pts.length; i += 3 ) {
                lon_sum += pts[i]; lat_sum += pts[i + 1]; ++n_pt;
            }
        }
        if ( n_pt < 3 ) {
            return null;
        }
        const lon0 = lon_sum / n_pt;
        const lat0 = lat_sum / n_pt;

        const DEG = Math.PI / 180.0;
        const R   = GeoMath.EARTH_RADIUS;
        const mx  = Math.cos( lat0 * DEG ) * R * DEG;   // 経度 1 度あたりの東方向 [m]
        const my  = R * DEG;                            // 緯度 1 度あたりの北方向 [m]

        const toLocal = ( pts: ArrayLike<number> ): Float64Array => {
            const n = Math.floor( pts.length / 3 );
            const arr = new Float64Array( n * 2 );
            for ( let i = 0; i < n; ++i ) {
                arr[i * 2    ] = ( pts[i * 3    ] - lon0 ) * mx;
                arr[i * 2 + 1] = ( pts[i * 3 + 1] - lat0 ) * my;
            }
            return arr;
        };

        // このポリゴンが占める範囲。汀線帯を挟み込むのに使う。
        let poly_x0 = Infinity, poly_y0 = Infinity;
        let poly_x1 = -Infinity, poly_y1 = -Infinity;
        for ( const pts of rings ) {
            const arr = toLocal( pts );
            for ( let i = 0; i < arr.length; i += 2 ) {
                const x = arr[i], y = arr[i + 1];
                if ( x < poly_x0 ) poly_x0 = x;
                if ( y < poly_y0 ) poly_y0 = y;
                if ( x > poly_x1 ) poly_x1 = x;
                if ( y > poly_y1 ) poly_y1 = y;
            }
        }

        const all_water = options?.all_water ?? [ rings ];

        const max_shore_dist = options?.max_shore_dist ?? WaterShoreMap.MAX_SHORE_DIST;

        // --- 陸に接する区間を選ぶ ---
        // ここで作るのは単独で作る場合の保険で、全ポリゴンに同じ water_height を
        // 当てることになる。通常は呼び出し側が 1 回分類して渡す。
        const shore_segs = options?.shore_segments ?? WaterShoreMap.classifyShore(
            all_water, options?.terrain ? all_water.map( () => options.terrain ) : undefined );

        const toLocalChunks = ( geo: Float64Array ): Float64Array => {
            const arr = new Float64Array( geo.length );
            for ( let i = 0; i < geo.length; i += 2 ) {
                arr[i    ] = ( geo[i    ] - lon0 ) * mx;
                arr[i + 1] = ( geo[i + 1] - lat0 ) * my;
            }
            return arr;
        };

        const own_index = all_water.indexOf( rings );
        const own_geo = own_index >= 0
            ? shore_segs.per_group[own_index]
            : WaterShoreMap.classifyShore( [ rings ],
                  options?.terrain ? [ options.terrain ] : undefined ).per_group[0];
        const own_chunks = toLocalChunks( own_geo );

        // 陸に接する区間が無いポリゴンは沖合・外洋なので、汀線マップを持たない。
        if ( own_chunks.length === 0 ) {
            return null;
        }

        // --- 汀線帯だけを覆う ---
        // ポリゴン全体の bbox で作ると、離れたポリゴンがあるだけで extent が
        // 数十 km に広がり、固定解像度の 1 セルが数十 m に薄まる。岸の効果が
        // 届くのは max_shore_dist の帯だけなので、そこへ解像度を集中させる。
        let min_x = Infinity, min_y = Infinity, max_x = -Infinity, max_y = -Infinity;
        for ( let i = 0; i < own_chunks.length; i += 2 ) {
            const x = own_chunks[i], y = own_chunks[i + 1];
            if ( x < min_x ) min_x = x;
            if ( y < min_y ) min_y = y;
            if ( x > max_x ) max_x = x;
            if ( y > max_y ) max_y = y;
        }
        const band = max_shore_dist * WaterShoreMap.SHORE_BAND_MARGIN;
        // 帯はポリゴンの内側にしか無いので、ポリゴンの bbox で挟む。挟まないと
        // 小さな池で帯のぶんだけ陸を覆い、解像度をそこへ使ってしまう。
        min_x = Math.max( min_x - band, poly_x0 );
        min_y = Math.max( min_y - band, poly_y0 );
        max_x = Math.min( max_x + band, poly_x1 );
        max_y = Math.min( max_y + band, poly_y1 );

        // 正方形で覆う。余白を入れて汀線がちょうど端に来ないようにする。
        const span = Math.max( max_x - min_x, max_y - min_y );
        if ( !( span > 0 ) ) {
            return null;
        }
        const extent = span * 1.1;
        const cx = 0.5 * ( min_x + max_x );
        const cy = 0.5 * ( min_y + max_y );
        const ox = cx - 0.5 * extent;
        const oy = cy - 0.5 * extent;

        // 解像度は「汀線帯を何セルで刻めるか」で決める。固定値にすると、広い
        // ポリゴンでセルが帯より粗くなって距離が階段状になる。
        const size = options?.size ?? WaterShoreMap._chooseSize( extent, max_shore_dist );

        const cell = extent / size;

        return { lon0, lat0, mx, my, toLocal, toLocalChunks, all_water, max_shore_dist, shore_segs,
                 own_index, own_chunks, band, extent, ox, oy, size, cell };
    }


    /**
     * {@link buildSteps} が引く標高の格子を、間引いて先に引く。
     *
     * 標高の問い合わせ ({@link Terrain.sample}) が足りない DEM を要求して待つ仕組みを
     * 持つとき、作り始める前に要るタイルを揃えるのに使う。作りながらだと、足りないことが
     * ポリゴン 1 枚ぶんずつしか分からない。
     *
     * 格子は間隔の半分の細かさで引くので、DEM のタイル 1 枚 (標高点 256 個) は格子の
     * 64 間隔以上を覆う。16 間隔ごとに引けば、格子が掛かるタイルをすべて踏む。
     */
    static prefetchTerrain( rings: readonly ArrayLike<number>[], options: WaterShoreMap.Option ): void
    {
        const terrain = options.terrain;
        if ( !terrain ) {
            return;
        }
        const plan = WaterShoreMap._planGrid( rings, options );
        if ( plan === null ) {
            return;
        }
        const { lon0, lat0, mx, my, ox, oy, size, cell } = plan;
        const G = Math.min( 256, size );
        const step = ( size * cell ) / ( G - 1 );
        const STRIDE = 16;
        const idx: number[] = [];
        for ( let i = 0; i < G; i += STRIDE ) idx.push( i );
        if ( idx[idx.length - 1] !== G - 1 ) idx.push( G - 1 );

        const n = idx.length * idx.length;
        const lons = new Float64Array( n );
        const lats = new Float64Array( n );
        let k = 0;
        for ( const j of idx ) {
            for ( const i of idx ) {
                lons[k] = lon0 + ( ox + i * step ) / mx;
                lats[k] = lat0 + ( oy + j * step ) / my;
                ++k;
            }
        }
        terrain.sample( lons, lats, new Float64Array( n ), step * 0.5 );
    }


    /**
     * 標高を粗い格子で引く。
     *
     * セルごとには引かない。DEM の解像度 (10〜30m) はマップのセルより粗いうえ、
     * 2048^2 セルぶん引くと数百万回の問い合わせになる。格子から双一次で持ち上げる。
     */
    private static *_sampleTerrainGridSteps( size: number, ox: number, oy: number, cell: number,
                                             lon0: number, lat0: number, mx: number, my: number,
                                             terrain: WaterShoreMap.Terrain ): Generator<void, WaterShoreMap.TerrainGrid, void>
    {
        const G = Math.min( 256, size );
        const step = ( size * cell ) / ( G - 1 );
        const elev = new Float64Array( G * G );

        // まとめて引くと 256^2 点の問い合わせが 1 フレームに乗るので、行を分けて制御を返す。
        const ROWS = 8;
        const lons = new Float64Array( G * ROWS );
        const lats = new Float64Array( G * ROWS );
        for ( let j0 = 0; j0 < G; j0 += ROWS ) {
            const rows = Math.min( ROWS, G - j0 );
            for ( let j = 0; j < rows; ++j ) {
                const y = oy + ( j0 + j ) * step;
                for ( let i = 0; i < G; ++i ) {
                    const k = j * G + i;
                    lons[k] = lon0 + ( ox + i * step ) / mx;
                    lats[k] = lat0 + y / my;
                }
            }
            const n = rows * G;
            // 格子の間隔より細かい起伏は格子に乗らないので、間隔の半分の DEM で足りる。
            terrain.sample( lons.subarray( 0, n ), lats.subarray( 0, n ), elev.subarray( j0 * G, j0 * G + n ), step * 0.5 );
            yield;
        }
        return { g: G, elev };
    }


    /**
     * 窓の中で標高が水面高を超えるセルを陸にする。返値は実際に削れたか。
     *
     * DEM の誤差で水面を陸と誤判定すると水域が欠けるので、明らかに高いところ
     * (limit = 水面高 + margin) だけを陸にする。
     */
    private static _cutByTerrainGrid( inside: Uint8Array, W: number, gx0: number, gy0: number,
                                      grid: WaterShoreMap.TerrainGrid, size: number,
                                      limit: number ): boolean
    {
        let cut = false;
        for ( let j = 0; j < W; ++j ) {
            for ( let i = 0; i < W; ++i ) {
                const k = j * W + i;
                if ( !inside[k] ) continue;
                if ( WaterShoreMap._terrainAt( grid, size, gx0 + i, gy0 + j ) > limit ) {
                    inside[k] = 0; cut = true;
                }
            }
        }
        return cut;
    }


    /**
     * ポリゴンごとの内外判定の和集合。接するポリゴンの間に開く隙間を埋めるため
     * 1 セル膨らませる。
     */
    private static _buildUnionMask( groups: readonly ( readonly Float64Array[] )[],
                                    scan: readonly WaterShoreMap.ScanIndex[],
                                    gy0: number, map_oy: number,
                                    size: number, ox: number, oy: number,
                                    cell: number,
                                    scr: WaterShoreMap.MaskScratch ): Uint8Array
    {
        const acc = scr.acc;
        acc.fill( 0 );
        const x1 = ox + size * cell, y1 = oy + size * cell;
        for ( let g = 0; g < groups.length; ++g ) {
            const rings = groups[g];
            // このマップの範囲に掛からないポリゴンは見るだけ無駄。離れた
            // ポリゴンが多いほど効く。
            let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
            for ( const r of rings ) {
                for ( let i = 0; i < r.length; i += 2 ) {
                    if ( r[i]     < bx0 ) bx0 = r[i];
                    if ( r[i]     > bx1 ) bx1 = r[i];
                    if ( r[i + 1] < by0 ) by0 = r[i + 1];
                    if ( r[i + 1] > by1 ) by1 = r[i + 1];
                }
            }
            if ( bx1 < ox || bx0 > x1 || by1 < oy || by0 > y1 ) continue;

            // 各水域は 1 しか書かないので、共通の acc へ直に重ねれば和集合になる。
            // 水域ごとにマスクを作って OR で合成すると、窓の全セルを水域の数だけ
            // 0 埋めして走ることになり、水域が多い地図ではここが最も重い。
            WaterShoreMap._fillInside( rings, scan[g], gy0, size, ox, map_oy, cell, scr, acc );
        }
        const out = scr.inside;
        for ( let j = 0; j < size; ++j ) {
            for ( let i = 0; i < size; ++i ) {
                let v = 0;
                for ( let dj = -1; dj <= 1 && !v; ++dj ) {
                    const jj = j + dj;
                    if ( jj < 0 || jj >= size ) continue;
                    for ( let di = -1; di <= 1; ++di ) {
                        const ii = i + di;
                        if ( ii < 0 || ii >= size ) continue;
                        if ( acc[jj * size + ii] ) { v = 1; break; }
                    }
                }
                out[j * size + i] = v;
            }
        }
        return out;
    }


    /**
     * 走査線の塗りつぶし用に、線分を「地図の行」へ振り分けた索引を作る。
     *
     * 行の格子は地図全体で共通 (py = oy + (行 + 0.5) * cell) なので、タイルの窓が
     * どこにあっても同じ索引を引ける。地図ごとに 1 回作れば全タイルで使い回せる。
     *
     * これが無いと、1 行を塗るたびにその水域の全線分を見ることになる。水域が多い
     * 地図では、そこがマップ作成の半分以上を占める。
     */
    private static _buildScanIndex( rings: readonly Float64Array[],
                                    row0: number, n_rows: number,
                                    oy: number, cell: number ): WaterShoreMap.ScanIndex
    {
        const ex: number[] = [];
        for ( const r of rings ) {
            const n = r.length / 2;
            for ( let a = 0; a < n; ++a ) {
                const b = ( a + 1 ) % n;
                const y0 = r[a * 2 + 1], y1 = r[b * 2 + 1];
                if ( y0 === y1 ) continue;      // 水平な辺は交差を作らない
                ex.push( r[a * 2], y0, r[b * 2], y1 );
            }
        }
        const n_edge = ex.length / 4;
        const counts = new Int32Array( n_rows );
        const row_of = ( y: number ) => ( y - oy ) / cell - 0.5;

        // 1 回目: 行ごとの本数を数える。範囲外の線分はどの行にも入らない。
        const r0s = new Int32Array( n_edge ), r1s = new Int32Array( n_edge );
        for ( let e = 0; e < n_edge; ++e ) {
            const y0 = ex[e * 4 + 1], y1 = ex[e * 4 + 3];
            let a = Math.ceil( row_of( Math.min( y0, y1 ) ) ) - row0;
            let b = Math.floor( row_of( Math.max( y0, y1 ) ) ) - row0;
            // Int32 へ詰める前に範囲へ丸める。丸めないと桁があふれて、
            // 数える側と詰める側で食い違う。
            if ( a < 0 ) a = 0;
            if ( a > n_rows ) a = n_rows;
            if ( b > n_rows - 1 ) b = n_rows - 1;
            if ( b < -1 ) b = -1;
            r0s[e] = a; r1s[e] = b;
            for ( let r = a; r <= b; ++r ) ++counts[r];
        }

        // 2 回目: 連続した 1 本の配列へ詰める (行ごとに配列を作らない)
        const starts = new Int32Array( n_rows + 1 );
        for ( let r = 0; r < n_rows; ++r ) starts[r + 1] = starts[r] + counts[r];
        const items = new Int32Array( starts[n_rows] );
        const fill_at = starts.slice( 0, n_rows );
        for ( let e = 0; e < n_edge; ++e ) {
            for ( let r = r0s[e]; r <= r1s[e]; ++r ) items[fill_at[r]++] = e;
        }
        return { edges: Float64Array.from( ex ), row0, starts, items };
    }


    /**
     * セル中心が水の内側かどうか (偶奇規則)。
     *
     * 外周リングの内側かつ内周リング (島) の外側なら水。
     */
    private static _fillInside( rings: readonly Float64Array[],
                                ix: WaterShoreMap.ScanIndex, gy0: number,
                                size: number,
                                ox: number, map_oy: number, cell: number,
                                scr: WaterShoreMap.MaskScratch,
                                out: Uint8Array ): void
    {
        // 走査線で塗る。セルごとに全線分を見ると O(セル数 x 線分数) で実用にならない。
        // 行ごとに交点を 1 回求めれば O(行数 x 線分数 + セル数) で済む。さらに索引で、
        // その行を跨ぐ線分だけを見る。
        const edges = ix.edges;
        let cap = 0;
        for ( const r of rings ) cap += r.length / 2;
        if ( scr.xs.length < cap ) scr.xs = new Float64Array( cap );
        const xs = scr.xs;

        for ( let j = 0; j < size; ++j ) {
            // 索引は窓がはみ出す範囲まで含む。そこから外れた行には線分が無い。
            const r = gy0 + j - ix.row0;
            if ( r < 0 || r >= ix.starts.length - 1 ) continue;

            // 行の位置は地図の原点から数える。窓の原点から数えると、窓ごとに
            // 最後の桁がずれ、索引に入れた行と食い違うことがある。
            const py = map_oy + ( gy0 + j + 0.5 ) * cell;
            let m = 0;
            const e0 = ix.starts[r], e1 = ix.starts[r + 1];
            for ( let t = e0; t < e1; ++t ) {
                const e = ix.items[t] * 4;
                const y0 = edges[e + 1], y1 = edges[e + 3];
                if ( ( y0 > py ) === ( y1 > py ) ) continue;
                const x0 = edges[e], x1 = edges[e + 2];
                xs[m++] = x0 + ( py - y0 ) / ( y1 - y0 ) * ( x1 - x0 );
            }
            if ( m < 2 ) continue;
            // 挿入ソートは O(m^2) だが、1 本の走査線が汀線を横切る回数は
            // 入り組んだ岸でも数十で、比較関数を渡す Array.sort の呼び出しより安い。
            for ( let a = 1; a < m; ++a ) {
                const v = xs[a];
                let b = a - 1;
                while ( b >= 0 && xs[b] > v ) { xs[b + 1] = xs[b]; --b; }
                xs[b + 1] = v;
            }
            const row = j * size;
            for ( let e = 0; e + 1 < m; e += 2 ) {
                let i0 = Math.ceil( ( xs[e]     - ox ) / cell - 0.5 );
                let i1 = Math.floor( ( xs[e + 1] - ox ) / cell - 0.5 );
                if ( i0 < 0 ) i0 = 0;
                if ( i1 > size - 1 ) i1 = size - 1;
                for ( let i = i0; i <= i1; ++i ) out[row + i] = 1;
            }
        }
    }
}


namespace WaterShoreMap {

export interface Terrain {

    /** 水面の標高 [m]。 */
    water_height: number;

    /**
     * 陸と判定する余裕 [m]。DEM の誤差で汀線がぶれるので、水面高より
     * これだけ高いところから陸にする。
     */
    margin: number;

    /**
     * 経度・緯度の並びに対する標高 [m] を out へ書く。
     *
     * resolution [m] は判定に要る細かさ。これより細かい DEM を読んでも判定は変わらず、
     * 読み込み待ちのタイルが増えるだけなので、この細かさの DEM で引いてよい。
     */
    sample: ( lons: Float64Array, lats: Float64Array, out: Float64Array, resolution: number ) => void;
}


/**
 * 海底の求め方。自動判定しない理由は {@link WaterPolygonEntityVisualizer.setSeabed}。
 */
export const Seabed = Enum( {

    /** 常に DEM を海底として扱う。内陸の湖・ダム・河川向け。 */
    REAL: "real",

    /** 常に岸からの距離 x 勾配で海底を作る。外洋向け。 */
    VIRTUAL: "virtual",

    /** DEM の標高が海面付近のセルだけ仮想にし、それ以外は DEM を使う。 */
    MIXED: "mixed",

} );
export type Seabed = EnumType<typeof Seabed>;


/**
 * 汀線マップの GPU 表現。
 *
 * @internal
 */
export interface Textures {
    /** タイル索引 (R16UI、tiles_per_side^2)。値はタイル番号 + 1、0 はタイルなし */
    index: GpuTexture;
    /** タイル (RGBA8 の 2D 配列、(tile_cells + 2)^2 x tile_count) */
    tiles: GpuTexture;
    /** 地図全体の粗い水深 (R8)。タイルを持たない沖で引く */
    depth: GpuTexture;
    tiles_per_side: number;
    tile_cells: number;
}


/**
 * 粗い標高格子。{@link WaterShoreMap.build} が窓ごとに双線形で引く。
 *
 * @internal
 */
export interface TerrainGrid {
    /** 一辺の標本数 */
    g: number;
    /** g x g の標高 [m] */
    elev: Float64Array;
}


/**
 * 走査線の塗りつぶし用に、線分を地図の行へ振り分けた索引。
 *
 * `items` は行ごとの線分番号を 1 本に詰めたもので、行 r のぶんは
 * `items[starts[r] .. starts[r+1])`。
 *
 * @internal
 */
export interface ScanIndex {
    /** x0, y0, x1, y1 の 4 個ずつ */
    edges: Float64Array;
    /** starts[0] が指す地図の行番号。窓は地図の外へも出るので負になる。 */
    row0: number;
    starts: Int32Array;
    items: Int32Array;
}


/**
 * セルの矩形 [x0, x1) x [y0, y1)。
 *
 * @internal
 */
export interface Rect {
    x0: number; y0: number; x1: number; y1: number;
}


/**
 * タイル間で使い回すマスクの作業領域。
 *
 * @internal
 */
export interface MaskScratch {
    acc: Uint8Array;
    inside: Uint8Array;
    /** 走査線の交点。線分数ぶん要るので、足りなければ作り直す。 */
    xs: Float64Array;
}


export interface TileField {
    ti: number;
    tj: number;
    /** 層 1 枚ぶん (向き・距離・水深)。 */
    rgba: Uint8Array;
}


/**
 * {@link WaterShoreMap.classifyShore} が選び出した、陸に接する境界の区間。
 *
 * @internal
 */
export interface ShoreSegments {

    /**
     * `all_water` と同じ並び。各要素は区間の端点 [lon0, lat0, lon1, lat1] の並び。
     */
    per_group: Float64Array[];
}


/**
 * 偶奇規則を引くための走査線索引。
 *
 * @internal
 */
export interface EdgeIndex {
    /** 線分 [x0, y0, x1, y1] の並び。 */
    edges: Float64Array;
    /** 行ごとに掛かる線分の番号。 */
    rows: Int32Array[];
    x_min: number;
    x_max: number;
    y_min: number;
    y_max: number;
    /** 1 行の高さの逆数。 */
    inv_h: number;
}


export interface Option {

    /**
     * 自分を含む、同じ水域の全ポリゴンの境界リング。
     *
     * 汀線は水面全体の外周であって個々のポリゴンの境界ではないので、
     * 継ぎ目を判定するのに要る。省略すると自分の境界だけを汀線とする。
     */
    all_water?: readonly ( readonly ArrayLike<number>[] )[];

    /**
     * {@link WaterShoreMap.classifyShore} の結果。`all_water` と同じ並び。
     *
     * 分類は水域全体で 1 つに決まるので、ポリゴンごとに作るときは呼び出し側が
     * 1 回作って渡す。省略するとここで作るが、そのとき全ポリゴンに同じ
     * `terrain` (= 同じ water_height) を当てることになる。
     */
    shore_segments?: ShoreSegments;

    /**
     * 地形から汀線を取るための問い合わせ。省略すると境界リングだけを汀線とする。
     */
    terrain?: Terrain;

    /** マップ全体のセル数 (一辺)。省略時は汀線帯を 12 セルで刻める 2 のべき乗。 */
    size?: number;
    /** 岸の影響が及ぶ最大距離 [m]。既定は 128。 */
    max_shore_dist?: number;

    /** 海底の求め方。既定 {@link Seabed.VIRTUAL}。 */
    seabed?: Seabed;

    /**
     * 仮想海底の勾配。既定 0.02 (砂浜)。
     *
     * 打ち寄せ波の波長と砕波判定が同じ海底を見るよう、両者でこの 1 本を使う。
     */
    bed_slope?: number;
}

} // namespace WaterShoreMap


export default WaterShoreMap;
