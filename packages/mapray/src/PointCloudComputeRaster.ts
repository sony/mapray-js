/**
 * 点群の compute ラスタが使う画面バッファと、1 フレーム分の積み (WebGPU 専用)
 *
 * compute は点の中心のピクセルにだけ深度と色を書き、全画面の resolve が近傍を走査して膨張させる。
 * 画面バッファは深度・色・フレーム原点からの位置を読む側/書く側の 2 組、タイルごとの最大サイズを 1 組持つ。
 *
 * `Device.features` が `COMPUTE` を持つときだけ作る。実体はフレームをまたいで生きるので
 * `PointCloudCollection` が持つ。
 *
 * @internal
 */

import type BindGroup from "./gpu/BindGroup";
import type Device from "./gpu/Device";
import DrawRecorder from "./DrawRecorder";
import GpuBuffer from "./gpu/GpuBuffer";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import GeoMath, { type Vector3 } from "./GeoMath";
import PointCloudComputeConstants from "./PointCloudComputeConstants";
import PointCloudComputePipeline from "./PointCloudComputePipeline";
import type PointCloud from "./PointCloud";
import type PointCloudMaterial from "./PointCloudMaterial";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";


class PointCloudComputeRaster {

    /**
     * @param device         - GPU デバイス
     * @param _storage_limit - 結合できるストレージバッファ 1 本の上限 [byte]
     */
    constructor( device: Device, private readonly _storage_limit: number = Infinity )
    {
        this._device      = device;
        this._width       = 0;
        this._height      = 0;
        this._inv_depth   = [ null, null ];
        this._color       = [ null, null ];
        this._position    = [ null, null ];
        this._tile_size   = null;
        this._read        = 0;
        this._prev_origin = null;
        this._entries     = [];
        this._num_used    = 0;
        this._slot_alive  = null;
        this._alive_words = new Uint32Array( PointCloudComputeRaster.MAX_SLOTS * 2 );
        this._slot_of     = new Map();
        this._box_of_slot = new Array( PointCloudComputeRaster.MAX_SLOTS ).fill( null );
        this._free_slots  = [];
        this._retired_slots = [];
        for ( let i = PointCloudComputeRaster.MAX_SLOTS - 1; i >= 1; --i ) this._free_slots.push( i );
        this._frame       = 0;
        this._drawn_mask  = new Uint8Array( PointCloudComputeRaster.MAX_SLOTS );
        this._budget_points = 0;
        this._uses_compute  = false;
    }


    /** 次のフレームを compute で描くか ({@link choosePath}) */
    get uses_compute(): boolean { return this._uses_compute; }


    /**
     * 点密度に応じて、次のフレームでクアッドとコンピュートシェーダのどちらで描画するかを決める。
     * クアッド描画の処理量は点数に、コンピュートシェーダの処理量はピクセル数に比例する。
     * 頻繁な切り替えを防ぐため、クアッドに戻すしきい値はコンピュートへ切り替える値より 2 割低い。
     *
     * @param density   - 描く対象にした点の数 ÷ 描画先のピクセル数
     * @param threshold - compute へ切り替える密度 ({@link Viewer.point_cloud_compute_density})
     */
    choosePath( density: number, threshold: number ): void
    {
        this._uses_compute = density >= ( this._uses_compute ? 0.8 * threshold : threshold );
    }


    /** 予算の自動調整が今使っている点数。0 は未設定 */
    get budget_points(): number { return this._budget_points; }
    set budget_points( value: number ) { this._budget_points = value; }


    /**
     * 予算に合わせて、要素ごとに「点を何個おきに描くか」(`stride` / `phase`) を決める
     *
     * 全部の箱を毎フレーム描くが、点は stride = ceil(点数 / 予算) 個おき。位相はフレームごとに進むので、
     * 静止していれば stride フレームで全点が描かれる。箱単位で間引くと寄ったときに描かれない箱の複製が
     * 塊で欠けるので、点単位で一様に薄める。
     * まだ一度も描いていないセルを持つ箱は複製が無いので、予算に関係なく全点描く。
     *
     * @param budget - 1 フレームに描く点数の上限。0 以下なら全部
     * @returns このフレームに描く点数 (見積もり)
     */
    selectWithinBudget( budget: number ): number
    {
        const num = this._num_used;
        let total = 0, mandatory = 0;
        for ( let i = 0; i < num; ++i ) {
            const entry = this._entries[i];
            entry.selected = true;
            total += entry.point_count;
            if ( this._hasUndrawnCell( entry.box as PointCloud.Box ) ) mandatory += entry.point_count;
        }
        // 未描画の箱の全点は予算の外 (描かないと穴になる)。残りを予算で割る
        const rest = total - mandatory;
        const stride = ( budget <= 0 || rest <= 0 ) ? 1 : Math.max( 1, Math.ceil( rest / budget ) );

        let drawn = 0;
        for ( let i = 0; i < num; ++i ) {
            const entry = this._entries[i];
            const box = entry.box as PointCloud.Box;
            if ( this._hasUndrawnCell( box ) || stride === 1 ) {
                entry.stride = 1;
                entry.phase  = 0;
            }
            else {
                entry.stride = stride;
                // 箱ごとに位相をずらし、同じフレームに同じ残余の点ばかりが並ばないようにする
                entry.phase  = ( this._frame + ( this._slot_of.get( box ) ?? 0 ) ) % stride;
            }
            drawn += Math.ceil( Math.max( 0, entry.point_count - entry.phase ) / entry.stride );
        }
        // セルの描いたマークは、この判定を全要素で済ませた後に付ける (同じ箱の別要素の判定を変えないため)
        for ( let i = 0; i < num; ++i ) this._markDrawn( this._entries[i].box as PointCloud.Box );
        return drawn;
    }


    /** 今フレームに描くセル (フレーム番号の表のマスク) のうち、まだ一度も描いていないものがあるか */
    private _hasUndrawnCell( box: PointCloud.Box ): boolean
    {
        const slot = this._slot_of.get( box );
        if ( slot === undefined ) return true;
        return ( this._alive_words[slot * 2 + 1] & ~this._drawn_mask[slot] & 0xFF ) !== 0;
    }


    private _markDrawn( box: PointCloud.Box ): void
    {
        const slot = this._slot_of.get( box );
        if ( slot !== undefined ) {
            this._drawn_mask[slot] |= this._alive_words[slot * 2 + 1];
        }
    }


    /** 箱ごとのフレーム番号の表 (スロットごとに [最後に描かれたフレーム番号, 描いたセルのマスク])。まだ確保していなければ `null` */
    get slot_alive_buffer(): GpuBuffer | null { return this._slot_alive; }


    /** 今フレームの番号。フレーム番号の表の値と比べる */
    get frame(): number { return this._frame; }


    /**
     * フレームを進め、しばらく描かれていない箱のスロットを返す
     *
     * 複製は箱が描かれなくなった次のフレームで消えるので、スロットは 2 フレーム空けて再利用する。
     */
    beginFrame(): void
    {
        ++this._frame;
        for ( let slot = 1; slot < PointCloudComputeRaster.MAX_SLOTS; ++slot ) {
            const box = this._box_of_slot[slot];
            if ( box !== null && this._frame - this._alive_words[slot * 2] > 2 ) {
                this._slot_of.delete( box );
                this._box_of_slot[slot] = null;
                this._drawn_mask[slot]  = 0;
                this._free_slots.push( slot );
            }
        }
    }


    /**
     * 破棄された箱のスロットを空ける
     *
     * {@link beginFrame} は compute のフレームでしか呼ばれないので、クワッド描画経路が続く間は外した点群の箱
     * (と CPU 側の点データ) をスロットが握り続ける。四角形のフレームで呼んで手放す。
     * 履歴にタグが残っている間は、破棄した箱のスロットを別の箱へ割り当てない。
     */
    releaseDestroyedBoxes(): void
    {
        if ( this._slot_of.size === 0 ) return;
        for ( let slot = 1; slot < PointCloudComputeRaster.MAX_SLOTS; ++slot ) {
            const box = this._box_of_slot[slot];
            // スロットを持つのは描いた (読み込み済みの) 箱だけなので、読み込み済みでなくなった箱は破棄されたもの
            if ( box !== null && !box.is_loaded ) {
                this._slot_of.delete( box );
                this._box_of_slot[slot] = null;
                this._drawn_mask[slot]  = 0;
                ( this._prev_origin === null ? this._free_slots : this._retired_slots ).push( slot );
            }
        }
    }


    /**
     * 箱のスロット番号。今フレームに描くセルをフレーム番号の表へ記す
     *
     * 0 は「スロット無し」(空きが無いとき)。0 の複製は次フレームで消える。
     *
     * @param cell_mask - 今フレームに描くセル (bit 0〜7)
     */
    slotOf( box: PointCloud.Box, cell_mask: number ): number
    {
        let slot = this._slot_of.get( box );
        if ( slot === undefined ) {
            slot = this._free_slots.pop() ?? 0;
            if ( slot !== 0 ) {
                this._slot_of.set( box, slot );
                this._box_of_slot[slot] = box;
            }
        }
        if ( slot !== 0 ) {
            if ( this._alive_words[slot * 2] !== this._frame ) {
                this._alive_words[slot * 2]     = this._frame;
                this._alive_words[slot * 2 + 1] = 0;
            }
            this._alive_words[slot * 2 + 1] |= cell_mask;
        }
        return slot;
    }


    /** フレーム番号の表を GPU へアップロードする。今フレームの箱を全部 {@link slotOf} した後に呼ぶ */
    uploadSlotAlive(): void
    {
        this._ensureBuffers();
        this._slot_alive!.write( this._alive_words );
    }


    /**
     * リバース Z のバッファ (W × H の `u32`)
     *
     * `which` は前フレームまでの結果 (read) かこのフレームが書く方 (write) か。{@link swap} で入れ替わる。
     * まだ確保していなければ `null`
     */
    invDepthBuffer( which: "read" | "write" ): GpuBuffer | null
    {
        return this._inv_depth[ this._indexOf( which ) ];
    }

    /** 色と点の属性のバッファ (W × H の `u32` 2 ワード)。{@link invDepthBuffer} と同じ読む/書く */
    colorBuffer( which: "read" | "write" ): GpuBuffer | null
    {
        return this._color[ this._indexOf( which ) ];
    }

    /**
     * フレーム原点から見たピクセルごとの位置のバッファ (W × H の `vec4<f32>`。w はタグ (スロット × 8 + セル))
     *
     * {@link invDepthBuffer} と同じ読む/書く。深度が一致した点の位置を色パスが書く。
     */
    positionBuffer( which: "read" | "write" ): GpuBuffer | null
    {
        return this._position[ this._indexOf( which ) ];
    }

    /** タイルごとの最大サイズのバッファ ({@link tiles_x} × {@link tiles_y} の `u32`)。毎フレーム消すので 1 組で足りる */
    get tile_size_buffer(): GpuBuffer | null { return this._tile_size; }

    /**
     * 読む側の画面バッファが基準にしたフレーム原点 (GOCS, f64)
     *
     * まだ描いていなければ `null`。このとき読む側は 0 埋めなのでリプロジェクションは何もしない。
     */
    get prev_origin(): Vector3 | null { return this._prev_origin; }

    /**
     * このフレームの書く側が基準にしたフレーム原点を覚える
     *
     * 呼んだ直後に {@link swap} すること。書く側が次フレームの読む側になる。
     *
     * @param origin - このフレームのフレーム原点 (GOCS, f64)
     */
    setOrigin( origin: Vector3 ): void
    {
        // 呼び出し側の使い回し領域をそのまま覚えると次フレームで値が変わってしまうので複製する
        this._prev_origin = GeoMath.copyVector3( origin, this._prev_origin ?? GeoMath.createVector3() );
    }

    /** 画面バッファの読む側と書く側を入れ替える */
    swap(): void
    {
        this._read = ( 1 - this._read ) as 0 | 1;
        this._reclaimRetiredSlots();
    }


    /** 破棄された箱のタグを持つ履歴を使い終えた時点で、スロットを再利用可能にする。 */
    private _reclaimRetiredSlots(): void
    {
        for ( const slot of this._retired_slots ) this._free_slots.push( slot );
        this._retired_slots.length = 0;
    }

    private _indexOf( which: "read" | "write" ): 0 | 1
    {
        return ( which === "read" ? this._read : 1 - this._read ) as 0 | 1;
    }

    /** タイルの数 (横) */
    get tiles_x(): number { return Math.ceil( this._width / PointCloudComputeRaster.TILE_SIZE ); }

    /** タイルの数 (縦) */
    get tiles_y(): number { return Math.ceil( this._height / PointCloudComputeRaster.TILE_SIZE ); }

    /** ストレージバッファを全体でバインドできるか。 */
    canBindStorage( bytes: number ): boolean { return bytes <= this._storage_limit; }


    /** 画面バッファの幅 */
    get width(): number { return this._width; }

    /** 画面バッファの高さ */
    get height(): number { return this._height; }

    /** このフレームに積んだまとまりの数 */
    get num_entries(): number { return this._num_used; }

    /**
     * 積んだまとまりを取得する
     *
     * 入れ物は使い回すので、有効なのは {@link num_entries} 未満のインデックスだけ。
     *
     * @param index - 何番目か
     */
    entryAt( index: number ): PointCloudComputeRaster.Entry
    {
        if ( index < 0 || index >= this._num_used ) {
            throw new Error( `mapray: the point cloud compute raster has no entry at ${index}` );
        }
        return this._entries[index];
    }


    /**
     * 画面バッファの大きさを合わせる
     *
     * **確保はしない。** ピクセルあたり 56 バイト (深度 4・色 8・位置 16 の 2 組) と 256 ピクセルあたり 4 バイト
     * (タイルごとの最大サイズ) が常駐するので、compute へ回る箱が無い場面では持たない。
     * 実際に積まれたときに {@link push} が確保する。位置バッファ 1 本がデバイスの上限を超える寸法は 0 にする。
     *
     * @param width  - 幅 [px]
     * @param height - 高さ [px]
     */
    setSize( width: number, height: number ): void
    {
        if ( !this.canBindStorage( width * height * 16 ) ) {
            this._uses_compute = false;
            width = height = 0;
        }
        if ( this._width === width && this._height === height ) return;

        this._destroyBuffers();
        this._width  = width;
        this._height = height;
    }


    /**
     * フレームの積みを空にする
     *
     * 溜めた要素の入れ物は使い回す (描画ループで確保しないため)。
     */
    reset(): void
    {
        for ( let i = 0; i < this._num_used; ++i ) {
            const entry = this._entries[i];
            entry.material      = null;
            entry.box           = null;
            entry.buffer        = null;
            entry.setParameters = null;
            // 領域はフレームごとに回収されるので参照を残さない
            entry.recorded.allocation = null;
            entry.recorded.groups.length = 0;
            entry.raster_group  = null;
            entry.options       = null;
            entry.selected      = false;
            entry.stride        = 1;
            entry.phase         = 0;
        }
        this._num_used = 0;
    }


    /**
     * まとまりを 1 つ積む
     *
     * @param material      - マテリアル
     * @param box           - 箱
     * @param buffer        - 箱の頂点バッファ
     * @param first_point   - 何番目の点から
     * @param point_count   - 点の数
     * @param setParameters - uniform とテクスチャをマテリアルへ送る処理
     */
    push( material:      PointCloudMaterial,
          box:           PointCloud.Box,
          buffer:        GpuBuffer,
          first_point:   number,
          point_count:   number,
          setParameters: () => void ): void
    {
        this._ensureBuffers();

        let entry = this._entries[this._num_used];
        if ( entry === undefined ) {
            entry = { material: null, box: null, buffer: null, first_point: 0,
                      point_count: 0, setParameters: null,
                      recorded: DrawRecorder.createRecorded(),
                      raster_group: null, options: null, selected: false, stride: 1, phase: 0 };
            this._entries.push( entry );
        }

        entry.material      = material;
        entry.box           = box;
        entry.buffer        = buffer;
        entry.first_point   = first_point;
        entry.point_count   = point_count;
        entry.setParameters = setParameters;

        ++this._num_used;
    }


    /**
     * resolve のディスクリプタ
     *
     * ディスクリプタはシェーダ全文を含み、毎フレーム組むとキーの組み立てがコストになるので描画先とレンダーステートごとに覚える。
     *
     * @param pass         - 描画先
     * @param render_state - レンダーステート
     */
    resolveOptionFor( pass: RenderPass, render_state: RenderState ): RenderPipeline.Option
    {
        return PipelineOptionCache.get( PointCloudComputePipeline.resolveOption, pass, render_state,
                                        PointCloudComputePipeline.resolveOption );
    }


    /** リソースを破棄 */
    dispose(): void
    {
        this._destroyBuffers();
        this._entries.length = 0;
        this._num_used = 0;
    }


    /**
     * 画面バッファを確保する
     *
     * 深度とタイルは 0 が「空」なので、消すのは `Device.clearBuffer` の 0 埋めで足りる。
     * 色の第 2 ワードの 0 は、色パスでピクセルの書き手がまだ決まっていないことを表す。
     */
    private _ensureBuffers(): void
    {
        if ( this._inv_depth[0] !== null ) return;

        const pixels = this._width * this._height;
        if ( pixels <= 0 ) {
            throw new Error( "mapray: the point cloud compute raster has no screen size yet" );
        }
        for ( let i = 0; i < 2; ++i ) {
            this._inv_depth[i] = this._device.createBuffer( pixels * 4, GpuBuffer.Usage.STORAGE );
            this._color[i]     = this._device.createBuffer( pixels * 8, GpuBuffer.Usage.STORAGE );
            this._position[i]  = this._device.createBuffer( pixels * 16, GpuBuffer.Usage.STORAGE );
        }
        this._tile_size = this._device.createBuffer( this.tiles_x * this.tiles_y * 4,
                                                     GpuBuffer.Usage.STORAGE );
        this._slot_alive = this._device.createBuffer( PointCloudComputeRaster.MAX_SLOTS * 8,
                                                      GpuBuffer.Usage.STORAGE );
        // 新しい画面バッファは前フレームの結果を持たない (中身は 0 埋め)
        this._prev_origin = null;
        this._read = 0;
    }


    private _destroyBuffers(): void
    {
        this._inv_depth[0]?.destroy();
        this._inv_depth[1]?.destroy();
        this._color[0]?.destroy();
        this._color[1]?.destroy();
        this._position[0]?.destroy();
        this._position[1]?.destroy();
        this._tile_size?.destroy();
        this._slot_alive?.destroy();
        this._slot_alive   = null;
        this._inv_depth[0] = null;
        this._inv_depth[1] = null;
        this._color[0]     = null;
        this._color[1]     = null;
        this._position[0]  = null;
        this._position[1]  = null;
        this._tile_size    = null;
        this._prev_origin  = null;
        this._reclaimRetiredSlots();
        // 作り直した画面バッファには複製が無いので、描いたセルの記録も捨てる (残すと予算の間引きが穴を空ける)
        this._drawn_mask.fill( 0 );
    }


    private readonly _device: Device;

    private _width:  number;
    private _height: number;

    /** 深度・色・位置。インデックスは「読む側/書く側」ではなく実体の側 ({@link _read} が読む側を指す) */
    private readonly _inv_depth: [ GpuBuffer | null, GpuBuffer | null ];
    private readonly _color:     [ GpuBuffer | null, GpuBuffer | null ];
    private readonly _position:  [ GpuBuffer | null, GpuBuffer | null ];

    /** タイルごとの最大サイズ。毎フレーム消すので読む側/書く側を持たない */
    private _tile_size: GpuBuffer | null;

    /** 読む側の実体のインデックス。{@link swap} が反転する */
    private _read: 0 | 1;

    private _uses_compute: boolean;

    private _slot_alive: GpuBuffer | null;
    private readonly _alive_words: Uint32Array;
    private readonly _slot_of: Map<PointCloud.Box, number>;
    private readonly _box_of_slot: ( PointCloud.Box | null )[];
    private readonly _free_slots: number[];
    private readonly _retired_slots: number[];
    private _frame: number;
    /** スロットの箱で一度でも描いたセル。無いセルの複製は存在しないので、その箱は予算に関係なく描く */
    private readonly _drawn_mask: Uint8Array;
    private _budget_points: number;


    /** 読む側の画面バッファが基準にしたフレーム原点。まだ無ければ `null` */
    private _prev_origin: Vector3 | null;

    /** 積んだまとまり。入れ物は使い回すので `_num_used` までが有効 */
    private readonly _entries: PointCloudComputeRaster.Entry[];

    private _num_used: number;


}


namespace PointCloudComputeRaster {


/** {@link PointCloudComputeConstants.DEPTH_SCALE} */
export const DEPTH_SCALE = PointCloudComputeConstants.DEPTH_SCALE;

/** {@link PointCloudComputeConstants.SIZE_STEP} */
export const SIZE_STEP = PointCloudComputeConstants.SIZE_STEP;

/** {@link PointCloudComputeConstants.FRAC_STEP} */
export const FRAC_STEP = PointCloudComputeConstants.FRAC_STEP;

/** {@link PointCloudComputeConstants.TILE_SIZE} */
export const TILE_SIZE = PointCloudComputeConstants.TILE_SIZE;

/** 箱に振るスロットの数。複製が元の箱を指すのに使う。0 は「スロット無し」 */
export const MAX_SLOTS = 4096;


/**
 * 深度と優先順位を一つの整数にパックする。上位 24 ビットはリバース Z で、`atomicMax` は最も近い点を選ぶ。
 * 下位 8 ビットは深度が同じ点を一つに絞る優先順位。順位の最上位ビット (0x80) を立て、未書き込みの値 0 と区別する。
 * WGSL の `mapray_pc_project` と同じ式を使う。
 *
 * @param depth01 - WebGPU のクリップ深度 [0,1]
 * @param tie     - 順位 ({@link tieOf})
 */
export function encodeInvDepth( depth01: number, tie: number = 0x80 ): number
{
    // 切り捨てで手前側に偏らないように丸める。WGSL の `mapray_pc_project` と揃える。
    const d = Math.round( Math.min( Math.max( depth01, 0 ), 1 ) * DEPTH_SCALE );
    return ( ( ( 0xFFFFFF - d ) << 8 ) | ( tie & 0xFF ) ) >>> 0;
}


/**
 * 同じ深度の点の順位。WGSL の `mapray_pc_project` と同じ式
 *
 * @param point_index - 箱の頂点バッファの中の点の番号
 * @param slot        - 箱のスロット番号
 */
export function tieOf( point_index: number, slot: number ): number
{
    const h = ( Math.imul( point_index, 2654435761 ) + Math.imul( slot, 40503 ) ) >>> 0;
    return 0x80 | ( h >>> 25 );
}


/**
 * 点の大きさと中心の小数部を色のワードの上位 16 bit へ詰める
 *
 * WGSL の `mapray_pc_pack_attr` と同じ式。
 *
 * @param size_px - 点の大きさ [px]
 * @param frac_x  - 中心の x の小数部 [0,1)
 * @param frac_y  - 中心の y の小数部 [0,1)
 * @param circle  - 円か (偽なら矩形)
 */
export function encodeAttributes( size_px: number, frac_x: number, frac_y: number,
                                  circle: boolean ): number
{
    const s  = Math.min( Math.round( size_px * SIZE_STEP ), 127 );
    // 小数部はバケットの番号で持ち、読む側はバケットの中央で戻す (誤差が片側に寄らない)
    const fx = Math.min( Math.floor( frac_x * FRAC_STEP ), 15 );
    const fy = Math.min( Math.floor( frac_y * FRAC_STEP ), 15 );
    return ( s | ( fx << 7 ) | ( fy << 11 ) | ( circle ? 0x8000 : 0 ) ) >>> 0;
}


/**
 * {@link encodeAttributes} を解く
 *
 * @param bits - 詰めた 16 bit
 */
export function decodeAttributes( bits: number ): Attributes
{
    return {
        size_px: ( bits & 0x7F ) / SIZE_STEP,
        frac_x:  ( ( ( bits >>> 7 ) & 0xF ) + 0.5 ) / FRAC_STEP,
        frac_y:  ( ( ( bits >>> 11 ) & 0xF ) + 0.5 ) / FRAC_STEP,
        circle:  ( bits & 0x8000 ) !== 0,
    };
}


/** {@link decodeAttributes} が返すもの */
export interface Attributes {
    size_px: number;
    frac_x:  number;
    frac_y:  number;
    circle:  boolean;
}


/**
 * 積んだまとまり
 *
 * 描画ループで確保しないよう入れ物を使い回すので、使い終わった要素は `null` で参照を切る。
 */
export interface Entry {
    material:      PointCloudMaterial | null;
    box:           PointCloud.Box | null;
    buffer:        GpuBuffer | null;
    first_point:   number;
    point_count:   number;
    setParameters: ( () => void ) | null;

    /** uniform と大気 LUT のバインドグループと動的オフセット。深度パスの記録で埋め、色パスが使い回す */
    readonly recorded: DrawRecorder.Recorded;

    /** 点と画面バッファのバインドグループ */
    raster_group:  BindGroup | null;

    /**
     * この箱の compute のディスクリプタ
     *
     * マテリアルは直前に選んだバリアントしか覚えないので、積んだ時点のディスクリプタを持たせる (後から訊くと最後の箱のディスクリプタが返る)。
     */
    options:       PointCloudMaterial.ComputeOptions | null;

    /** このフレームに描くか ({@link PointCloudComputeRaster.selectWithinBudget}) */
    selected:      boolean;

    /** 点を何個おきに描くか。1 で全点 */
    stride:        number;

    /** 何番目の点から描くか (0 ≤ phase < stride) */
    phase:         number;
}


} // namespace PointCloudComputeRaster


export default PointCloudComputeRaster;
