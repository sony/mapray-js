import ImageProvider from "./ImageProvider";
import EmptyImageProvider from "./EmptyImageProvider";
import TileTexture from "./TileTexture";
import GeoMath, { Vector3 } from "./GeoMath";
import GeoRegion from "./GeoRegion";
import GLEnv from "./GLEnv";
import Dom from "./util/Dom";
import type * as ViewerDefs from "./ViewerDefs";
import { GLOBE_BELT_LOWER_Y, GLOBE_BELT_UPPER_Y } from "./Globe";
import { cfa_assert } from "./util/assertion";
import GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";


/**
 * タイルテクスチャの管理
 *
 * @see {@link TileTexture}
 */
class TileTextureCache {

    /**
     * WebGL 環境
     *
     * @internal
     */
    public readonly glenv: GLEnv;

    /**
     * 通常領域の画像プロバイダ
     *
     * @internal
     */
    private _main_provider: ImageProvider;
    get main_provider() { return this._main_provider; }

    /**
     * 北側極地の画像プロバイダ
     *
     * @remarks
     *
     * 現在は Belt 間でインスタンスを共有する。
     *
     * @internal
     */
    get npole_provider() { return this._npole_provider; }
    private _npole_provider!: ImageProvider;
    private _npole_color: Vector3;

    /**
     * 南側極地の画像プロバイダ
     *
     * @remarks
     *
     * 現在は Belt 間でインスタンスを共有する。
     *
     * @internal
     */
    get spole_provider() { return this._spole_provider; }
    private _spole_provider!: ImageProvider;
    private _spole_color: Vector3;

    /**
     * Belt の Y 座標の下限
     */
    private _belt_lower_y: number;

    /**
     * Belt の Y 座標の上限
     */
    private _belt_upper_y: number;

    /**
     * すべての {@link Belt} インスタンス
     */
    private readonly _belts: Belt[];

    public readonly is_heightmap: boolean;


    /**
     * @param glenv    - WebGL 環境
     * @param provider - 地図画像プロバイダ
     * @param options  - 生成オプション
     */
    constructor( glenv: GLEnv,
                 provider: ImageProvider,
                 options?: Option )
    {
        // 極地オプション
        const pole_opts = options?.pole_info;

        this.glenv = glenv;
        this._main_provider = provider;
        this._npole_color = pole_opts?.north_color ?? DEFAULT_NPOLE_COLOR;
        this._spole_color = pole_opts?.south_color ?? DEFAULT_SPOLE_COLOR;

        const pole_enabled = pole_opts?.enabled ?? false;
        this._belt_lower_y = pole_enabled ? GLOBE_BELT_LOWER_Y : 0;
        this._belt_upper_y = pole_enabled ? GLOBE_BELT_UPPER_Y : 0;

        this.is_heightmap = options?.is_heightmap ?? false;

        this._belts = [];

        for ( let y = this._belt_lower_y; y <= this._belt_upper_y; ++y ) {
            this._belts.push( new Belt( this, y ) );
        }
    }


    /**
     * 地図画像・極の画像のプロバイダのどれかが初期化中かを返す
     * @internal
     */
    isInitializing(): boolean
    {
        return this._main_provider.isInitializing() || !!this._npole_provider?.isInitializing() || !!this._spole_provider?.isInitializing();
    }


    async init(): Promise<void>
    {
        this._npole_provider = new ImageProvider( new PoleImageProviderHook( this._main_provider, this._npole_color ) );
        this._spole_provider = new ImageProvider( new PoleImageProviderHook( this._main_provider, this._spole_color ) );

        await Promise.all( this._belts.map( belt => belt.init() ) );
    }


    /**
     * ImageProviderを切り替える
     *
     * @param provider  地図画像プロバイダ
     * @param pole_info Pole情報
     */
    async setProvider( provider: ImageProvider ): Promise<void>
    {
        if ( this._main_provider === provider ) {
            return;
        }
        this._main_provider = provider;

        // update belts
        for ( let i=0; i<this._belts.length; i++ ) {
            const belt = this._belts[i];
            if ( belt._belt_y === 0 ) {
                await belt.setProvider( this, provider );
            }
        }
    }


    /**
     * Pole を切り替える
     *
     * @param pole_info Pole情報
     */
    async setPole( pole_info: ViewerDefs.PoleInfo ): Promise<void>
    {
        this._npole_color = pole_info.north_color ?? DEFAULT_NPOLE_COLOR;
        this._spole_color = pole_info.south_color ?? DEFAULT_SPOLE_COLOR;
        this._npole_provider = new ImageProvider( new PoleImageProviderHook( this._main_provider, this._npole_color ) );
        this._spole_provider = new ImageProvider( new PoleImageProviderHook( this._main_provider, this._spole_color ) );
        const pole_enabled = pole_info.enabled;
        this._belt_lower_y = pole_enabled ? GLOBE_BELT_LOWER_Y : 0;
        this._belt_upper_y = pole_enabled ? GLOBE_BELT_UPPER_Y : 0;

        // delete unnecessarily belts
        for ( let i = 0; this._belts[i]._belt_y < this._belt_lower_y; ) {
            this._belts[i].dispose();
            this._belts.splice( i, 1 );
        }
        for ( let i = this._belts.length - 1; this._belt_upper_y < this._belts[i]._belt_y; --i ) {
            this._belts[i].dispose();
            this._belts.splice( i, 1 );
        }

        // insert or replace belts
        for ( let y = this._belt_lower_y; y <= this._belt_upper_y; ++y ) {
            if ( y === 0 ) continue; // keep the main belt
            const belt = new Belt( this, y );
            await belt.init();
            // switch after initialization is complete
            const index = y - this._belt_lower_y;
            if ( this._belts[index] && this._belts[index]._belt_y === y ) { // replace old belt
                if ( this._belts[index] ) this._belts[index].dispose();
                this._belts[index] = belt;
            }
            else {
                this._belts.splice( index, 0, belt ); // insert
            }
        }
    }


    /**
     * 領域 0/0/y に対応する `Belt` インスタンスを取得
     *
     * @param y - y 座標 (整数 [_belt_lower_y, _belt_upper_y])
     */
    private _belt( y: number ): Belt
    {
        cfa_assert( this._belt_lower_y <= y && y <= this._belt_upper_y );

        return this._belts[y - this._belt_lower_y];
    }


    /**
     * すべてのリクエストを取り消し、リソースを破棄する。
     */
    dispose(): void
    {
        for ( const belt of this._belts ) {
            belt.dispose();
        }
    }


    /**
     * LOD からテクスチャの Z レベルを計算するバイアス値を取得
     *
     * @return Log2[2Pi / size]
     */
    getImageZBias(): number
    {
        return this._belt( 0 ).getImageZBias();
    }


    /**
     * タイルのズームレベルの範囲
     */
    getZoomLevelRange(): ImageProvider.Range
    {
        return this._belt( 0 ).getZoomLevelRange();
    }


    /**
     * レスポンス待ちのリクエスト数を取得
     *
     * @return  レスポンス待ちのリクエスト数
     * @internal
     */
    getNumRequested(): number
    {
        let num_requested = 0;

        for ( const belt of this._belts ) {
            num_requested += belt.getNumRequested();
        }

        return num_requested;
    }


    /**
     * 先祖タイルテクスチャを検索
     *
     * `[x, y, z]` タイルの祖先の中で、現在キャッシュに存在する最大レ
     * ベルのタイルテクスチャを検索し、`hi` に設定する。
     *
     * ただし検索されるタイルのズームレベルが `Z` とすると、
     * `Z <= max( zlimit, this._min_image_z )`
     * という条件から検索し、存在しなければ `null` となる。
     *
     * `hi` より低いレベルにタイルが存在すれば、それを `lo` に設定し、
     * 存在しなければ `lo` に `hi` と同じタイルを設定する。
     *
     * プロバイダにもっと相応しいテクスチャが存在する可能性があれば、
     * そのテクスチャを要求する。
     *
     * 前提: `z >= this._min_image_z && z >= zlimit`
     *
     * @param z      - 地図ズームレベル
     * @param x      - X タイル座標
     * @param y      - Y タイル座標
     * @param zlimit - 先祖レベルの上限
     *
     * @returns 先祖タイルテクスチャ配列 `[hi, lo]`
     */
    findNearestAncestors( z:         number,
                          x:         number,
                          y:         number,
                          zlimit:    number ): [hi: FTile, lo: FTile]
    {
        const z_pot  = Math.round( Math.pow( 2, z ) );  // 2^z の厳密値
        const belt_y = Math.floor( y / z_pot );

        if ( this._belt_lower_y <= belt_y && belt_y <= this._belt_upper_y ) {
            const belt = this._belt( belt_y );
            return belt.findNearestAncestors( z_pot, x, y, zlimit );
        }
        else {
            // Belt が存在しない領域
            return [null, null];
        }
    }


    /**
     * フレームの最後の処理
     */
    endFrame(): void
    {
        for ( const belt of this._belts ) {
            belt.endFrame();
        }
    }


    /**
     * タイル画像のサンプラーの状態
     *
     * 標高タイルは補間しない。画像タイルは線形でサンプリングし、異方性フィルタはミップが無くても掛ける。
     *
     * @param option - タイルの種類
     *
     * @internal
     */
    static samplerStateFor( option: TileTextureCache.SamplerOption ): SamplerState
    {
        if ( option.heightmap ) {
            return SamplerState.NEAREST_CLAMP;
        }
        return new SamplerState( {
            mag_filter:     SamplerState.Filter.LINEAR,
            min_filter:     SamplerState.Filter.LINEAR,
            mip_filter:     option.mipmap ? SamplerState.MipFilter.LINEAR : SamplerState.MipFilter.NONE,
            max_anisotropy: Math.max( option.max_anisotropy, 1 ),
        } );
    }

}


namespace TileTextureCache {

/**
 * {@link TileTextureCache.samplerStateFor} のオプション
 *
 * @internal
 */
export interface SamplerOption {

    /** 標高タイルか */
    heightmap: boolean;

    /** ミップを作るか */
    mipmap: boolean;

    /** 異方性フィルタの上限 (0 は使わない) */
    max_anisotropy: number;

}

} // namespace TileTextureCache


const DEFAULT_NPOLE_COLOR = GeoMath.createVector3( [0.8, 0.8, 0.8] );
const DEFAULT_SPOLE_COLOR = GeoMath.createVector3( [0.8, 0.8, 0.8] );


/**
 * 生成オプションの型
 *
 * @see {@link TileTextureCache.constructor}
 */
export interface Option {

    /**
     * 極地情報
     *
     * @defaultValue {@link Viewer.PoleOption} の既定値
     */
    pole_info?: ViewerDefs.PoleInfo;

    is_heightmap?: boolean;

}


/**
 * 画像タイルのベルト単位の管理
 *
 * @see {@link TileTextureCache}, {@link TileTexture}
 */
class Belt {

    /**
     * @param owner  - 親 TileTextureCache インスタンス
     * @param belt_y - Belt の y 座標 (整数)
     */
    constructor( owner: TileTextureCache,
                 belt_y: number )
    {
        this._owner = owner;
        const  glenv = owner.glenv;

        this._belt_y      = belt_y;
        this._glenv       = glenv;
        this._min_image_z = 0;
        this._max_image_z = 0;
        this._image_zbias = 0;
        this._bounds      = WHOLE_REGION;
        this._is_heightmap = owner.is_heightmap;

        // キャッシュを初期化
        this._croot = new CacheNode();

        // キャッシュ制御変数
        this._max_accesses  = 0;  // 最近のフレームの最大アクセスノード数
        this._frame_counter = 0;  // 現行フレーム番号

        this._lower_bound   = 1.0;  // >= 1.0
        this._upper_bound   = 1.2;  // >= lower_bound

        // リクエスト制御変数
        this._num_requested = 0;   // 現在の REQUESTED 状態のノード数
        this._max_requested = 75;  // 最大 REQUESTED ノード数
        this._new_requested = [];  // 新規リクエストのリスト

        this._use_mipmap = false;
    }


    async init(): Promise<void>
    {
        const owner = this._owner;
        await this.setProvider( owner, (
            this._belt_y < 0 ? owner.npole_provider:
            this._belt_y > 0 ? owner.spole_provider:
            owner.main_provider
        ) );
    }


    /**
     * 画像プロバイダを再設定
     *
     * - `_provider`
     * - `_min_image_z`
     * - `_max_image_z`
     * - `_image_zbias`
     */
    private async _setProviderInner( provider: ImageProvider ): Promise<void>
    {
        const info = await provider.init();
        this._provider = provider;

        const range = info.zoom_level_range;
        this._min_image_z = range.min;
        this._max_image_z = range.max;
        this._bounds      = info.bounds;
        this._image_zbias = GeoMath.maprayLog2( 2 * Math.PI / info.image_size );

        if ( !( this._provider instanceof EmptyImageProvider ) ) {
            if ( range.min === 0 ) {
                this.findNearestAncestors( 1, 0, 0, 1, 100 );
            }
            else if ( range.min === 1 ) {
                this.findNearestAncestors( 2, 0, 0, 1, 100 );
                this.findNearestAncestors( 2, 0, 1, 1, 100 );
                this.findNearestAncestors( 2, 1, 0, 1, 100 );
                this.findNearestAncestors( 2, 1, 1, 1, 100 );
            }
        }
    }


    /**
     * すべてのリクエストを取り消し、ノードも解放する。
     */
    dispose(): void
    {
        new NodeCanceller( this, this._croot, true );  // リクエストを取り消す
        this._new_requested.length = 0;
        this._croot = new CacheNode();           // 取り消したノードは使えないので、単純にすべて捨てる
        this._max_accesses = 0;
        cfa_assert( this._num_requested === 0 );
    }


    /**
     * ImageProviderを切り替える
     * @param owner    TileTextureCache
     * @param provider ImageProvider
     */
    async setProvider( owner: TileTextureCache, provider: ImageProvider ): Promise<void>
    {
        new NodeReplacer( this, this._croot );
        this._new_requested.length = 0;

        try {
            await this._setProviderInner( new EmptyImageProvider() );

            await this._setProviderInner( provider );
        }
        catch ( error ) {
            // provider が READY 状態にならなかった
            console.error( "ImageProvider.Status.ERROR in TileTextureCache" );
        }
    }


    /**
     * LOD からテクスチャの Z レベルを計算するバイアス値を取得
     *
     * @return Log2[2Pi / size]
     */
    getImageZBias(): number
    {
        return this._image_zbias;
    }


    /**
     * タイルのズームレベルの範囲
     */
    getZoomLevelRange(): ImageProvider.Range
    {
        return this._provider.getInfo().zoom_level_range;
    }


    /**
     * @return タイル領域
     */
    getBounds(): GeoRegion
    {
        return this._bounds;
    }


    /**
     * リクエスト待ちのタイルの個数を取得
     *
     * @return リクエスト待ちのタイルの個数
     */
    getNumRequested(): number
    {
        return this._num_requested;
    }


    /**
     * 先祖タイルテクスチャを検索
     *
     * 基本的に {@link TileTextureCache.findNearestAncestors} と同じ仕様で
     * ある。
     *
     * ただしズームレベル `z` の代わりに 2 の `z` 乗である `z_pot` が
     * 使われる。
     *
     * `z_pot` は近似値ではなく厳密値でなければならない。厳密値は
     * `Math.round( Math.pow( 2, z ) )` のように求めることができる。
     *
     * @param z_pot     - 2^z (注意: 厳密値)
     * @param x         - X タイル座標
     * @param y         - Y タイル座標
     * @param zlimit    - 先祖レベルの上限
     * @param req_power - `node.req_power`
     *
     * @returns 先祖タイルテクスチャ配列 `[hi, lo]`
     */
    findNearestAncestors( z_pot:     number,
                          x:         number,
                          y:         number,
                          zlimit:    number,
                          req_power: number = -1 ): [hi: FTile, lo: FTile]
    {
        let   depth = 0;
        const d_min = this._min_image_z;

        let xo = 0;  // 現行領域の左上の X 座標 (座標はレベル z 基準)
        let yo = Math.floor( y / z_pot ) * z_pot;  // 上記の Y 座標版
        let csize = z_pot / 2;  // 子領域の寸法 (寸法はレベル z 基準)
        let scale = 1 / z_pot;  // 現行領域の XY 座標を計算するための倍率

        let node = this._croot;

        // 最小レベルのノード  --->  node, depth
        for ( ; depth < d_min; ++depth ) {
            const u = (x < xo + csize) ? 0 : 1;
            const v = (y < yo + csize) ? 0 : 1;
            const index = u + 2*v;

            const children = node.children;
            let      child = children[index];
            if ( child === null ) {
                child = new CacheNode();
                children[index] = child;
            }

            xo += u * csize;
            yo += v * csize;
            csize /= 2;
            scale *= 2;
            node = child;
        }

        const d_max = this._max_image_z;
        if ( isNaN( zlimit ) ) {
            // NaN のままだと、下の for ( ;; ) の終了条件 depth == d_lo が成り立たない
            zlimit = d_min;
        }
        const  d_lo = GeoMath.clamp( zlimit - 1, d_min, d_max );
        const  d_hi = GeoMath.clamp( zlimit,     d_min, d_max );
        let  tex_lo: CacheNode | null = null;
        let  tex_hi: CacheNode | null = null;

        if ( d_lo < d_hi ) {
            cfa_assert( (d_min < d_max) && (d_min < zlimit && zlimit <= d_max) );

            for ( ; depth <= d_lo; ++depth ) {
                if ( node.data ) {
                    // 候補テクスチャを更新
                    tex_lo = node;
                }

                if ( node.state === NodeState.NEED_REQUEST ) {
                    // 新規リクエスト
                    node.state     = NodeState.REQUESTED;
                    node.req_power = req_power !== -1 ? req_power : zlimit - depth;
                    this._new_requested.push( [node, depth, Math.floor( x * scale ), Math.floor( y * scale )] );
                }
                else if ( node.state === NodeState.REQUESTED ) {
                    // 要求度を更新
                    node.updateRequestPower( zlimit - depth );
                }

                const u = (x < xo + csize) ? 0 : 1;
                const v = (y < yo + csize) ? 0 : 1;
                const index = u + 2*v;

                const children = node.children;
                let      child = children[index];
                if ( child === null ) {
                    child = new CacheNode();
                    children[index] = child;
                }

                xo += u * csize;
                yo += v * csize;
                csize /= 2;
                scale *= 2;
                node = child;
            }

            tex_hi = tex_lo;

            if ( node.data ) {
                // 候補テクスチャを更新
                tex_hi = node;
            }

            if ( node.state === NodeState.NEED_REQUEST ) {
                // 新規リクエスト
                node.state     = NodeState.REQUESTED;
                node.req_power = req_power !== -1 ? req_power : zlimit - depth;
                this._new_requested.push( [node, depth, Math.floor( x * scale ), Math.floor( y * scale )] );
            }
            else if ( node.state === NodeState.REQUESTED ) {
                // 要求度を更新
                node.updateRequestPower( zlimit - depth );
            }
        }
        else {
            cfa_assert( d_lo === d_hi );
            cfa_assert( (d_min === d_max) || (zlimit <= d_min) || (zlimit > d_max) );

            for ( ;; ++depth ) {
                if ( node.data ) {
                    // 候補テクスチャを更新
                    tex_lo = node;
                }

                if ( node.state === NodeState.NEED_REQUEST ) {
                    // 新規リクエスト
                    node.state     = NodeState.REQUESTED;
                    node.req_power = req_power !== -1 ? req_power : zlimit - depth;
                    this._new_requested.push( [node, depth, Math.floor( x * scale ), Math.floor( y * scale )] );
                }
                else if ( node.state === NodeState.REQUESTED ) {
                    // 要求度を更新
                    node.updateRequestPower( zlimit - depth );
                }

                if ( depth == d_lo ) {
                    tex_hi = tex_lo;
                    break;
                }

                const u = (x < xo + csize) ? 0 : 1;
                const v = (y < yo + csize) ? 0 : 1;
                const index = u + 2*v;

                const children = node.children;
                let      child = children[index];
                if ( child === null ) {
                    child = new CacheNode();
                    children[index] = child;
                }

                xo += u * csize;
                yo += v * csize;
                csize /= 2;
                scale *= 2;
                node = child;
            }

            cfa_assert( tex_hi === tex_lo );
        }

        node.touch();

        const result = Belt._findNearestAncestors_result;

        cfa_assert( tex_hi === null || (tex_hi.data instanceof TileTexture) );
        cfa_assert( tex_lo === null || (tex_lo.data instanceof TileTexture) );

        result[0] = (tex_hi !== null) ? tex_hi.data : null;
        result[1] = (tex_lo !== null) ? tex_lo.data : null;

        return result;
    }


    /**
     * フレームの最後の処理
     */
    endFrame(): void
    {
        this._performNewRequests();

        const counter = new NodeCounter( this._croot, this._frame_counter );
        this._max_accesses = Math.max( counter.num_accesses, this._max_accesses );

        if ( counter.num_loadeds > this._upper_bound * this._max_accesses ) {
            var num_nodes = Math.floor( this._lower_bound * this._max_accesses );
            this._reduceCache( num_nodes );
        }

        ++this._frame_counter;
    }


    /**
     * 新規リクエストを実行
     */
    private _performNewRequests(): void
    {
        // リクエスト数
        const num_requests = Math.min( this._max_requested - this._num_requested, this._new_requested.length );

        // 基準に基づき、新規リクエストを前半 (num_requests 個) と後半に分割
        this._new_requested.sort( function( a, b ) {
            const anode = a[0];
            const bnode = b[0];
            return bnode.req_power - anode.req_power;
        } );

        // リクエストを実行
        var self = this;
        this._new_requested.slice( 0, num_requests ).forEach( function( req ) {
            const [node, z, x, y] = req;
            self._requestTileTexture( z, x, y, node );
        } );

        // リクエストしなかったノードを空に戻す
        this._new_requested.slice( num_requests ).forEach( function( req ) {
            const node = req[0];
            node.state = NodeState.NEED_REQUEST;
        } );

        // 新規リクエストのリストをクリア
        this._new_requested.length = 0;
    }


    /**
     * タイルテクスチャを要求
     *
     * @param z - 地図ズームレベル
     * @param x - X タイル座標
     * @param y - Y タイル座標
     * @param node - 対象ノード
     */
    private async _requestTileTexture( z: number,
                                 x: number,
                                 y: number,
                                 node: CacheNode ): Promise<void>
    {
        const bounds = this._bounds;
        if ( !bounds.is_whole ) {
            const pow = Math.pow( 2, 1 - z ); // @ToDo: merge
            const lon_min = ( x         * pow - 1 ) * 180;
            const lon_max = ( ( x + 1 ) * pow - 1 ) * 180;
            const lat_min = GeoMath.gudermannian( ( 1 - ( y + 1 ) * pow ) * Math.PI ) * 180 / Math.PI;
            const lat_max = GeoMath.gudermannian( ( 1 - y         * pow ) * Math.PI ) * 180 / Math.PI;
            if ( !bounds.intersects( [lon_min, lat_min, lon_max, lat_max] ) ) {
                node.data  = null;
                node.state = NodeState.FAILED;
                return;
            }
        }

        const abortController = new AbortController();
        const request = this._provider.requestTile( z, x, y, { signal: abortController.signal } );

        node.abort_ctl = abortController;

        ++this._num_requested;

        const current = () => node.abort_ctl === abortController;

        try {
            const image = await request;

            const error = (
                node.state !== NodeState.REQUESTED ||
                !current() ||
                !image
            );

            if ( error ) throw null;

            if ( node.data ) {
                node.data.dispose();
            }
            node.data  = new TileTexture( z, x, y, this._createTexture( image ) );
            node.state = NodeState.LOADED;
        }
        catch ( error ) {
            if ( current() ) {
                node.data  = null;
                node.state = NodeState.FAILED;
            }
        }
        if ( current() ) {
            node.abort_ctl = null;
            --this._num_requested;
        }
    }


    /**
     * タイルテクスチャの要求を取り消す
     *
     * @internal
     */
    cancelTileTexture( node: CacheNode ): void
    {
        if ( node.abort_ctl ) {
            node.abort_ctl.abort();
            node.abort_ctl = null;
            --this._num_requested;
        }
    }


    /**
     * テクスチャを生成
     *
     * @param image - 元画像
     *
     * @return 生成されたテクスチャ
     */
    private _createTexture( image: TexImageSource ): GpuTexture
    {
        // WebGPU のデバイスは Viewer の構築より後に付くので、構築子ではなくここで上限を読む
        const device  = this._glenv.device;
        const sampler = TileTextureCache.samplerStateFor( {
            heightmap:      this._is_heightmap,
            mipmap:         this._use_mipmap,
            max_anisotropy: device.limits.max_anisotropy,
        } );
        const [ width, height ] = GpuTexture.sizeOf( image );
        const texture = device.createTexture( {
            width,
            height,
            format:          TextureFormat.Format.RGBA8,
            mip_level_count: this._use_mipmap ? GpuTexture.mipLevelCount( width, height ) : 1,
            usage:           { render_target: this._use_mipmap },
            sampler,
        } );
        // WebGL2 は ImageBitmap に UNPACK_FLIP_Y_WEBGL を効かせない。アプリが ImageBitmap を返したときの向きを変えない
        const is_bitmap = typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap;
        texture.writeImage( image, { flip_y: !is_bitmap } );
        texture.generateMipmaps();

        return texture;
    }


    /**
     * キャッシュを削減
     *
     * @param num_cnodes - 目標ノード数
     */
    private _reduceCache( num_nodes: number ): void
    {
        const collector = new NodeCollector( this._croot );

        // 基準に基づき、ノードを前半 (num_cnodes 個) と後半に分割
        collector.nodes.sort( ( a, b ) => {
            cfa_assert( typeof a.aframe === 'number' && typeof b.aframe === 'number' );
            const aframe = b.aframe - a.aframe;
            if ( aframe == 0 ) {
                if ( (a.state === NodeState.LOADED) && (b.state === NodeState.LOADED) ) {
                    cfa_assert( a.data instanceof TileTexture && b.data instanceof TileTexture );
                    return a.data.z - b.data.z;
                }
            }
            return aframe;
        } );


        // 後半のノードを削除
        const force_keep_level = ( this._min_image_z <= 1 ) ? this._min_image_z : -1;

        collector.nodes.slice( num_nodes ).forEach( node => {
            if ( node.data ) {
                if ( node.data.z === force_keep_level ) {
                    return;
                }
                node.data.dispose();
            }
            node.state = NodeState.NEED_REQUEST;
            node.data  = null;
        } );

        // NodeState.NEED_REQUEST の葉ノードを消去
        collector.clean();
    }


    private readonly _owner: TileTextureCache;
    public readonly _glenv: GLEnv;

    public readonly _belt_y: number;

    private _provider!: ImageProvider;
    private _min_image_z: number;
    private _max_image_z: number;
    private _image_zbias: number;
    private _bounds: GeoRegion;

    private _croot: CacheNode;
    private _max_accesses: number;

    private _frame_counter: number;
    private readonly _lower_bound: number;
    private readonly _upper_bound: number;
    private          _num_requested: number;
    private readonly _max_requested: number;
    private readonly _new_requested: NewRequest[];

    private readonly _use_mipmap: boolean;

    private readonly _is_heightmap: boolean;

    private static readonly _findNearestAncestors_result: [hi: FTile, lo: FTile] = [null, null];

}


const WHOLE_REGION = new GeoRegion();
WHOLE_REGION.setWholeRegion();


/**
 * タイルの検索結果の要素
 */
type FTile = TileTexture | null;


/**
 * {@link TileTextureCache._new_requested} の要素の型
 */
type NewRequest = [node: CacheNode, z: number, x: number, y: number];


/**
 * キャッシュノード
 */
class CacheNode {

    /** 子ノード */
    readonly children: [
        CacheNode | null,
        CacheNode | null,
        CacheNode | null,
        CacheNode | null,
    ];


    /** ノード状態 */
    state: NodeState;


    /**
     * TileTexture オブジェクト、または取り消しオブジェクト
     */
    data: TileTexture | null;


    /** リクエストオブジェクト */
    abort_ctl: AbortController | null;


    /** 要求度 */
    req_power: number;


    /**
     * 最終アクセスフレーム
     *
     * アクセスしたときに `true` マークを付ける。
     * その後に実際の時刻に更新する。
     */
    aframe: number | true;


    constructor()
    {
        this.children  = [null, null, null, null];
        this.state     = NodeState.NEED_REQUEST;
        this.data      = null;  // TileTexture オブジェクト、または取り消しオブジェクト
        this.req_power = -1;    // 要求度
        this.aframe    = -1;    // 最終アクセスフレーム
        this.abort_ctl = null;
    }

    /**
     * 要求度を更新
     */
    updateRequestPower( req_power: number )
    {
        if ( req_power > this.req_power ) {
            this.req_power = req_power;
        }
    }

    /**
     * このタイルにアクセスしたことにする
     */
    touch()
    {
        this.aframe = true;
    }

}


/**
 * ノード数の計上
 *
 * アクセスがあったノードに対して `aframe` を更新する。
 */
class NodeCounter {

    /**
     * ロードされているタイル数
     */
    num_loadeds:  number;

    /**
     * ロードされているタイルのうち、アクセスされたタイル数
     */
    num_accesses: number;


    /**
     * @param root  - 最上位ノード
     * @param frame - 現在のフレーム
     */
    constructor( root: CacheNode,
                 frame: number )
    {
        this.num_loadeds  = 0;
        this.num_accesses = 0;
        this._frame       = frame;
        this._traverse( root );
    }


    /**
     * トラバース処理
     */
    private _traverse( node: CacheNode ): boolean
    {
        const children = node.children;
        let isAccessed = (node.aframe === true);

        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child !== null ) {
                isAccessed = this._traverse( child ) || isAccessed;
            }
        }

        if ( node.state === NodeState.LOADED ) {
            ++this.num_loadeds;
            if ( isAccessed ) {
                ++this.num_accesses;
            }
        }
        else if ( node.state === NodeState.FAILED ) {
            if ( isAccessed ) {
                // we need to count here because we need to know the tile is not accessible.
                ++this.num_accesses;
            }
        }

        if ( isAccessed ) {
            // アクセスフレームを更新
            node.aframe = this._frame;
        }

        return isAccessed;
    }


    private readonly _frame: number;

}


/**
 * ノード収集
 *
 * `NodeState.LOADED` または `NodeState.FAILED` のノードを
 * `this.nodes` に収集する。
 */
class NodeCollector {

    readonly nodes: CacheNode[];

    /**
     * @param root - 最上位ノード
     */
    constructor( root: CacheNode )
    {
        this._root = root;
        this.nodes = [];
        this._traverse( root );
    }

    private _traverse( node: CacheNode ): void
    {
        const state = node.state;
        if ( state === NodeState.LOADED || state === NodeState.FAILED ) {
            // LOADED または FAILED なら追加
            this.nodes.push( node );
        }

        const children = node.children;
        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child !== null ) {
                this._traverse( child );
            }
        }
    }

    /**
     * `NodeState.NEED_REQUEST` の葉ノードを消去
     */
    clean(): void
    {
        this._clean_recur( this._root );
    }

    /**
     * @return 自己と子孫がすべて `NodeState.NEED_REQUEST` のとき `true`,
     *         それ以外のとき `false`
     */
    private _clean_recur( node: CacheNode ): boolean
    {
        let isNodeNone = (node.state === NodeState.NEED_REQUEST);

        const children = node.children;
        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child !== null ) {
                const isChildNone = this._clean_recur( child );
                if ( isChildNone === true ) {
                    children[i] = null;
                }
                isNodeNone = isChildNone && isNodeNone;
            }
        }

        return isNodeNone;
    }

    private _root: CacheNode;

}


/**
 * すべてのリクエストを取り消す
 */
class NodeCanceller {

    /**
     * @param owner   - 管理者
     * @param root    - 最上位ノード
     * @param dispose - リソースを破棄する
     */
    constructor( owner: Belt, root: CacheNode, dispose: boolean = false )
    {
        this._belt = owner;
        this._dispose = dispose;
        this._traverse( root );
    }

    private _traverse( node: CacheNode ): void
    {
        const children = node.children;
        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child !== null ) {
                this._traverse( child );
            }
        }
        if ( this._dispose ) {
            if ( node.state === NodeState.REQUESTED ) {
                this._belt.cancelTileTexture( node );
            }
            if ( node.data ) {
                node.data.dispose();
                node.data = null;
            }
            node.state = NodeState.NEED_REQUEST;
        }
        else {
            if ( node.state === NodeState.REQUESTED ) {
                node.state = NodeState.NEED_REQUEST;
                this._belt.cancelTileTexture( node );
            }
        }
    }

    private readonly _belt: Belt;
    private readonly _dispose: boolean;
}


/**
 * すべてのリクエストを取り消し、新たに再リクエストするように設定する。
 * ただし、読み込み済みのリソースはそのまま保持し続ける
 */
class NodeReplacer {

    /**
     * @param owner - 管理者
     * @param root  - 最上位ノード
     */
    constructor( owner: Belt,
                 root: CacheNode )
    {
        this._belt = owner;
        this._traverse( root );
    }

    private _traverse( node: CacheNode ): void
    {
        const children = node.children;
        for ( let i = 0; i < 4; ++i ) {
            const child = children[i];
            if ( child !== null ) {
                this._traverse( child );
            }
        }

        if ( node.state === NodeState.REQUESTED ) {
            this._belt.cancelTileTexture( node );
        }

        node.state = NodeState.NEED_REQUEST;
    }

    private readonly _belt: Belt;
}


/**
 * ノード状態の列挙型
 */
const enum NodeState {
    //       .---------------------------------.
    //       v                                 |
    // NEED_REQUEST --> REQUESTED --> LOADED --'
    //                      |
    //                      '-------> FAILED

    /**
     * タイルを取得する必要があることを示す
     * 既にタイルが存在するが、再取得する必要がある場合もこの状態となる。
     */
    NEED_REQUEST = "@@_NEED_REQUEST",

    /**
     * タイルが存在する
     */
    LOADED = "@@_LOADED",

    /**
     * タイルをリクエスト中
     */
    REQUESTED = "@@_REQUESTED",

    /**
     * タイルのリクエストに失敗
     */
    FAILED = "@@_FAILED",

};


/**
 * 非中心ベルト用のデフォルトの画像プロバイダー
 *
 * 中心ベルト以外のベルトの画像プロバイダーは、以下の要件を満たさなけ
 * ればならない。中心ベルトの画像プロバイダーを `center` とする。
 *
 * - `getImageSize` が返す値は `center` と同じ
 * - `getZoomLevelRange` が返す値の `min` プロパティは `center` と同じ
 * - `requestTile` の `y` 引数に、そのベルトの範囲の座標を受け入れる
 */
class PoleImageProviderHook implements ImageProvider.Hook {

    /**
     * @param center - 参照する画像プロバイダ
     * @param color  - 地表の色
     */
    constructor( center: ImageProvider, color: Vector3 )
    {
        this._center = center;
        this._color = GeoMath.copyVector3( color, GeoMath.createVector3() );
    }

    async init(): Promise<ImageProvider.Info>
    {
        const centerInfo = await this._center.init();

        const image_size = centerInfo.image_size;
        const min_level = centerInfo.zoom_level_range.min;
        this._image = PoleImageProviderHook._createImage( image_size, this._color );
        const zoom_level_range = new ImageProvider.Range( min_level, min_level );

        return { image_size, zoom_level_range };
    }

    requestTile( _z: number, _x: number, _y: number )
    {
        return Promise.resolve( this._image );
    }

    /**
     * 単色画像を作成
     */
    private static _createImage( size: number,
                                 color: Vector3 ): HTMLCanvasElement
    {
        const conv = PoleImageProviderHook._convertColorToRGB;

        const ctx = Dom.createCanvasContext( size, size );

        ctx.fillStyle = `rgb(${conv(color[0])},${conv(color[1])},${conv(color[2])})`;
        ctx.fillRect( 0, 0, size, size );

        return ctx.canvas;
    }

    private static _convertColorToRGB( value: number ): number
    {
        return Math.round( 255 * value );
    }


    private _color: Vector3;
    private _center: ImageProvider;

    private _image!: HTMLCanvasElement;

}


export default TileTextureCache;
