import RenderPassEncoder from "./gpu/RenderPassEncoder";
import GeoMath, { Vector3, Matrix } from "./GeoMath";
import AreaUtil, { Area } from "./AreaUtil";
import type GLEnv from "./GLEnv";
import type Globe from "./Globe";
import { cfa_assert } from "./util/assertion";
import { DemSamplerProvider } from "./DemSampler";
import DemUtil from "./DemUtil";
import BindGroupSlots from "./BindGroupSlots";
import GpuBuffer from "./gpu/GpuBuffer";
import type Device from "./gpu/Device";


/**
 * 地表断片メッシュ
 * @internal
 */
class FlakeMesh {

    /**
     * @param glenv - WebGL 環境
     * @param flake - 地表断片
     * @param dpows - 地表断片の分割指数
     * @param dem   - DEM バイナリ
     */
    constructor( glenv: GLEnv,
                 flake: Globe.Flake,
                 dpows: [number, number],
                 sampler_provider: DemSamplerProvider )
    {
        this._device = glenv.device;
        this._flake = flake;

        // オブジェクト座標系の中心位置 (GOCS)
        this._center = this._createCenter( flake );

        // 頂点データを生成
        const vdata = this._createVertices( flake, dpows, sampler_provider );
        this._vertices     = vdata.vertices;
        this._num_vertices = vdata.num_vertices;
        this._num_quads_x  = vdata.num_quads_x;
        this._num_quads_y  = vdata.num_quads_y;
        this.height_min    = vdata.height_min;
        this.height_max    = vdata.height_max;
        this.base_height   = vdata.base_height;
        cfa_assert( !isNaN( this.base_height ) );

        // インデックス型
        this._index_format = FlakeMesh.indexFormatFor( this._num_vertices );

        // インデックス (GL_TRIANGLES)
        this._indices     = null;
        this._num_indices = 0;
        this._num_indices_no_edge = 0;

        // インデックス (GL_LINES)
        this._wire_indices     = null;
        this._num_wire_indices = 0;
    }


    /**
     * 中心位置を生成
     *
     * @param area - 地表断片の領域
     *
     * @return 中心位置 (GOCS)
     */
    private _createCenter( area: Area ): Vector3
    {
        return AreaUtil.getCenter( area, GeoMath.createVector3() );
    }


    get center() { return this._center; }


    /**
     *  頂点データとその情報を作成
     */
    private _createVertices( area: Area,
                             dpows: [number, number],
                             sampler_provider: DemSamplerProvider ) /* auto-type */
    {
        const data = this._createVerticesData( area, dpows, sampler_provider );

        const vbo = this._device.createBuffer(
            GpuBuffer.alignedByteSize( data.array.byteLength ), GpuBuffer.Usage.VERTEX );
        vbo.write( data.array );

        return {
            vertices:     vbo,
            num_vertices: data.num_vertices,
            num_quads_x:  data.num_quads_x,
            num_quads_y:  data.num_quads_y,
            height_min:   data.height_min,
            height_max:   data.height_max,
            base_height:  data.base_height,
        };
    }


    /**
     * 地表メッシュの頂点と同じ格子で標高を引く
     *
     * 格子は縁の折り返し用に各辺 1 列ずつ広い。`height_min`・`height_max` は縁を除いた範囲で、
     * 地表メッシュが描く面の標高の範囲と一致する。標高が 1 点も引けないときは `height_min > height_max` になる。
     */
    static sampleHeightGrid( area: Area,
                             dpows: readonly number[],
                             sampler_provider: DemSamplerProvider ): FlakeMesh.HeightGrid
    {
        const  msize = Math.pow( 2, 1 - area.z ) * Math.PI;
        const mx_min = area.x * msize - Math.PI;
        const my_min = Math.PI - (area.y + 1) * msize;

        const u_count = 1 << dpows[0];
        const v_count = 1 << dpows[1];
        const mx_step = msize / u_count;
        const my_step = msize / v_count;

        const u_step_count = u_count + 2;
        const v_step_count = v_count + 2;

        const sampler = sampler_provider.newSampler( area.z + Math.max( dpows[0], dpows[1] ) );

        // 座標は高 LOD で精度が要るため float64 で引く。
        const grid_w = u_step_count + 1;
        const grid_h = v_step_count + 1;
        const heights = new Float32Array( grid_w * grid_h );

        let height_min = +Number.MAX_VALUE;
        let height_max = -Number.MAX_VALUE;

        for ( let iv = 0, my = my_min; iv < grid_h; ++iv, my += (iv === 1 || iv === v_step_count ? 0 : my_step) ) {
            for ( let iu = 0, mx = mx_min; iu < grid_w; ++iu, mx += (iu === 1 || iu === u_step_count ? 0 : mx_step) ) {
                const index = iv * grid_w + iu;
                heights[index] = sampler.sample( mx, my );
                const height = heights[index];
                const is_edge = iv === 0 || iv === v_step_count || iu === 0 || iu === u_step_count;
                if ( !is_edge ) {
                    if ( height_max < height ) height_max = height;
                    if ( height_min > height ) height_min = height;
                }
            }
        }

        return { heights, grid_w, height_min, height_max };
    }


    /**
     * 頂点データを作成
     *
     * 法線は DEM の標高グリッドの差分から頂点ごとに求め、`a_normal` 属性で渡す。
     * 物理ライティングで三角形ごとの陰影の段差が出ないよう、頂点間で連続にするため。
     *
     * 頂点レイアウト (stride 28 byte): 位置 3×float / uv 2×float / 高さ 1×float /
     * 法線 1×`INT_2_10_10_10_REV`。
     */
    private _createVerticesData( area: Area,
                                 dpows: [number, number],
                                 sampler_provider: DemSamplerProvider ) /* auto-type */
    {
        // 開始位置 (単位球メルカトル座標系)
        var  msize = Math.pow( 2, 1 - area.z ) * Math.PI;
        var mx_min = area.x * msize - Math.PI;
        var my_min = Math.PI - (area.y + 1) * msize;

        // 分割数
        var u_count = 1 << dpows[0];
        var v_count = 1 << dpows[1];

        // 刻み幅
        var u_step  = 1 / u_count;
        var v_step  = 1 / v_count;
        var mx_step = msize / u_count;
        var my_step = msize / v_count;

        const u_step_count = u_count + 2;   // for edge bending
        const v_step_count = v_count + 2;   // for edge bending

        var    center  = this._center;

        var num_vertices = (u_step_count + 1) * (v_step_count + 1);
        // 法線だけ INT_2_10_10_10_REV (4 byte) なので、同一バッファを float / int32 の
        // 2 ビューで書く。全要素が 4 byte 幅なので index は両ビューで共通に使える。
        const     buffer = new ArrayBuffer( FlakeMesh.VERTEX_BYTES * num_vertices );
        var        array = new Float32Array( buffer );
        const  array_i32 = new Int32Array( buffer );
        var        index = 0;

        const edge_depth = (GeoMath.EARTH_RADIUS * 0.1) / ((area.z + 1) * (area.z + 1));
        const angle = 2.0 * GeoMath.DEGREE;
        const angle_unit = Math.PI / (GeoMath.EARTH_RADIUS * Math.PI);
        const edge_length = edge_depth * angle * angle_unit;

        const { heights, grid_w, height_min, height_max } = FlakeMesh.sampleHeightGrid( area, dpows, sampler_provider );

        // ENU 基底 → GOCS への法線変換用の cos_phi 安全値 (極特異点ガード)。
        const COS_PHI_FLOOR = 1e-6;
        const inv_R = 1 / GeoMath.EARTH_RADIUS;

        let sum_height = 0.0;
        let sum_count  = 0;

        for ( var iv = 0, my = my_min; iv < v_step_count + 1; ++iv, my += (iv == 1 || iv == v_step_count ? 0 : my_step) ) {
            let my_edge = my;
            if ( iv === 0 ) { my_edge -= edge_length; };
            if ( iv === v_step_count ) { my_edge += edge_length; };

            var ey    = Math.exp( my_edge );
            var ey2   = ey * ey;
            var sinφ = (ey2 - 1) / (ey2 + 1);
            var cosφ =   2 * ey  / (ey2 + 1);
            for ( var iu = 0, mx = mx_min; iu < u_step_count + 1; ++iu, mx += (iu == 1 || iu == u_step_count ? 0 : mx_step) ) {

                let mx_edge = mx;
                if ( iu === 0 ) { mx_edge -= edge_length; };
                if ( iu === u_step_count ) { mx_edge += edge_length; };

                var sinλ = Math.sin( mx_edge );
                var cosλ = Math.cos( mx_edge );

                var is_edge = iv === 0 || iv === v_step_count || iu === 0 || iu === u_step_count;
                const h_raw = heights[iv * grid_w + iu];
                var height = is_edge ? h_raw - edge_depth : h_raw;

                if ( !is_edge && !isNaN( height ) ) {
                    sum_height += height;
                    sum_count++;
                }

                var radius = GeoMath.EARTH_RADIUS + height;

                // 法線 (GOCS)
                var nx = cosφ * cosλ;
                var ny = cosφ * sinλ;
                var nz = sinφ;

                // 位置 (GOCS)
                var gx = radius * nx;
                var gy = radius * ny;
                var gz = radius * nz;

                array[index++] = gx - center[0];  // x
                array[index++] = gy - center[1];  // y
                array[index++] = gz - center[2];  // z
                array[index++] = iu < 1 ? 0.0:
                                 iu > u_step_count - 1 ? 1.0:
                                 ( iu - 1 ) * u_step; // mu
                array[index++] = iv < 1 ? 0.0:
                                 iv > v_step_count - 1 ? 1.0:
                                 ( iv - 1 ) * v_step; // mv
                array[index++] = h_raw;   // height (生標高、edge_depth 非反映)

                // スカート (iu=0, u_step_count, iv=0, v_step_count) は内側可視頂点と同じ法線を使う。
                // 可視内部は中央差分、可視境界 (iu=1 / iu=u_step_count-1 等) は片側差分。
                // iu=0 と iu=1 は同じ mx を共有 (skip 規則) なので、可視境界の片側差分は
                // 物理的に有効な (iu=1, iu=2) ペアを使う。
                let nu = iu;
                let nv = iv;
                if ( nu === 0 ) nu = 1;
                if ( nu === u_step_count ) nu = u_step_count - 1;
                if ( nv === 0 ) nv = 1;
                if ( nv === v_step_count ) nv = v_step_count - 1;

                let h_left, h_right, du_cells;
                if ( nu === 1 ) {
                    h_left  = heights[nv * grid_w + 1];
                    h_right = heights[nv * grid_w + 2];
                    du_cells = 1;   // forward diff (nu=1 の左隣 nu=0 は同 mx で無効)
                }
                else if ( nu === u_step_count - 1 ) {
                    h_left  = heights[nv * grid_w + (u_step_count - 2)];
                    h_right = heights[nv * grid_w + (u_step_count - 1)];
                    du_cells = 1;   // backward diff
                }
                else {
                    h_left  = heights[nv * grid_w + (nu - 1)];
                    h_right = heights[nv * grid_w + (nu + 1)];
                    du_cells = 2;   // central diff
                }

                let h_down, h_up, dv_cells;
                if ( nv === 1 ) {
                    h_down = heights[1 * grid_w + nu];
                    h_up   = heights[2 * grid_w + nu];
                    dv_cells = 1;
                }
                else if ( nv === v_step_count - 1 ) {
                    h_down = heights[(v_step_count - 2) * grid_w + nu];
                    h_up   = heights[(v_step_count - 1) * grid_w + nu];
                    dv_cells = 1;
                }
                else {
                    h_down = heights[(nv - 1) * grid_w + nu];
                    h_up   = heights[(nv + 1) * grid_w + nu];
                    dv_cells = 2;
                }

                // 法線計算は自頂点の (φ, λ) を使う (skip 規則と無関係に正しい基底)。
                const cos_phi_safe = Math.max( Math.abs( cosφ ), COS_PHI_FLOOR );
                const inv_R_cosφ = inv_R / cos_phi_safe;
                const dh_east  = ( h_right - h_left ) * inv_R_cosφ / ( du_cells * mx_step );
                const dh_north = ( h_up    - h_down ) * inv_R_cosφ / ( dv_cells * my_step );

                // ENU → GOCS:
                //   east_gocs  = ( -sinλ, cosλ, 0 )
                //   north_gocs = ( -sinφ·cosλ, -sinφ·sinλ, cosφ )
                //   up_gocs    = (  cosφ·cosλ,  cosφ·sinλ, sinφ )    // 既存 nx,ny,nz と一致
                // n_local_ENU = (-dh_east, -dh_north, 1) → 基底変換
                let nrm_x = -dh_east * (-sinλ)        - dh_north * (-sinφ * cosλ) + nx;
                let nrm_y = -dh_east * ( cosλ)        - dh_north * (-sinφ * sinλ) + ny;
                let nrm_z = -dh_east * 0              - dh_north * ( cosφ)        + nz;
                const inv_len = 1 / Math.sqrt( nrm_x * nrm_x + nrm_y * nrm_y + nrm_z * nrm_z );

                array_i32[index++] = FlakeMesh.packNormal( nrm_x * inv_len,
                                                           nrm_y * inv_len,
                                                           nrm_z * inv_len );
            }
        }

        const representative = ( sum_count > 0 ) ?
            { base_height: sum_height / sum_count, height_min, height_max } :
            DemUtil.getNoDataRepresentative();

        return {
            array:        array,
            num_vertices: num_vertices,
            num_quads_x:  u_step_count,
            num_quads_y:  v_step_count,
            ...representative,
        };
    }


    /**
     * 単位法線を `INT_2_10_10_10_REV` (normalized) 1 語へ量子化する。
     *
     * 各成分は 10 bit 符号付きで `round( v * 511 )`、w は 0。GL の signed normalized
     * 逆変換は `max( c / 511, -1 )` なので、この符号化と往復する。最悪角度誤差は
     * 約 0.1 度で、DEM 由来の勾配誤差より 2 桁小さい。
     *
     * @param x - 法線の x 成分 (単位ベクトル)
     * @param y - 法線の y 成分 (単位ベクトル)
     * @param z - 法線の z 成分 (単位ベクトル)
     *
     * @returns 量子化した 32bit 語
     */
    static packNormal( x: number, y: number, z: number ): number
    {
        const qx = Math.round( Math.min( 1, Math.max( -1, x ) ) * 511 );
        const qy = Math.round( Math.min( 1, Math.max( -1, y ) ) * 511 );
        const qz = Math.round( Math.min( 1, Math.max( -1, z ) ) * 511 );

        return ( qx & 0x3ff ) | ( ( qy & 0x3ff ) << 10 ) | ( ( qz & 0x3ff ) << 20 );
    }


    /**
     * 頂点数 `num_vertices` のメッシュのインデックスのフォーマット。65536 未満なら 16 bit、それ以上は 32 bit
     *
     * @param num_vertices - 頂点数
     */
    static indexFormatFor( num_vertices: number ): RenderPassEncoder.IndexFormat
    {
        return ( num_vertices < 65536 )
             ? RenderPassEncoder.IndexFormat.UINT16
             : RenderPassEncoder.IndexFormat.UINT32;
    }


    /**
     * {@link packNormal} の逆変換 (GL の signed normalized 逆変換と同じ式)。
     *
     * @param packed - 量子化した 32bit 語
     * @param dst    - 結果を格納するベクトル
     *
     * @returns `dst`
     */
    static unpackNormal( packed: number, dst: Vector3 ): Vector3
    {
        // 10 bit を最上位へ寄せてから算術シフトで戻し、符号拡張する。
        dst[0] = Math.max( ( ( packed << 22 ) >> 22 ) / 511, -1 );
        dst[1] = Math.max( ( ( packed << 12 ) >> 22 ) / 511, -1 );
        dst[2] = Math.max( ( ( packed <<  2 ) >> 22 ) / 511, -1 );
        return dst;
    }


    static getCache( globe: Globe, size: number )
    {
      const key = "FLAKE_MESH_" + size;
      // @ts-ignore
      return globe.cache[key] ?? (globe.cache[key] = {}) as { [key: string] : GpuBuffer };
    }


    /** {@link getCache} が持っている頂点バッファを全て破棄する */
    static disposeCache( globe: Globe, _glenv: GLEnv ): void
    {
      for ( const size of [16, 32] ) {
        // @ts-ignore
        const cache = FlakeMesh.getCache( globe, size );
        for ( const key of Object.keys( cache ) ) {
          cache[key].destroy();
          delete cache[key];
        }
      }
    }


    /**
     * 頂点情報が他のFlakeMeshと共有されているかを意味する。
     */
    private _indices_shared: boolean = false;

    /**
     * `GL_TRIANGLES` 用のインデックス配列を生成
     *
     * `_indices` と `_num_indices` と `_num_indices_no_edge` を設定する。
     *
     * インデックス全体配列数 : 6 * this._num_quads_x * this._num_quads_y
     * インデックス中央配列数 : 6 * (this._num_quads_x-2) * (this._num_quads_y-2)
     * インデックスエッジ配列数 : 6 * (2 * this._num_quads_x + 2 * this._num_quads_y - 4)
     *
     * インデックスの並び方
     * |---- center(num_indices_no_edge) ---- | ---- edge ---- |
     * |------------- num_indices -----------------------------|
     *
     * 中央部分描画時は _num_indices_no_edge を使用
     * 中央部分＋エッジ部分描画時は _num_indices を使用
     */
    private _createIndices(): void
    {
        const num_quads = this._num_quads_x * this._num_quads_y;
        const num_middle_quads = ( this._num_quads_x - 2 ) * ( this._num_quads_y - 2 );
        this._num_indices_no_edge = num_middle_quads * 6;
        this._num_indices = num_quads * 6;

        const cache = FlakeMesh.getCache( this._flake.belt.globe, this._is_index32 ? 32 : 16 );

        if ( this._num_quads_x === this._num_quads_y ) {
            const c = cache[this._num_quads_x];
            if ( c ) {
                this._indices = c;
                this._indices_shared = true;
                return;
            }
        }

        const array = this._is_index32 ? new Int32Array( this._num_indices ) : new Int16Array( this._num_indices );
        let middle_index = 0;
        let edge_index = num_middle_quads * 6;

        const addQuad = ( x: number, y: number, index: number ) => {
            const i00 = ( this._num_quads_x + 1 ) * y + x;  // 左下頂点
            const i10 = i00 + 1;                            // 右下頂点
            const i01 = i00 + this._num_quads_x + 1;        // 左上頂点
            const i11 = i01 + 1;                            // 右上頂点

            // 左下三角形
            array[index++] = i00;
            array[index++] = i10;
            array[index++] = i01;

            // 右上三角形
            array[index++] = i01;
            array[index++] = i10;
            array[index++] = i11;
            return index;
        };

        const max_x = this._num_quads_x - 1;
        const max_y = this._num_quads_y - 1;

        for ( let y = 1; y < max_y; ++y ) {
            for ( let x = 1; x < max_x; ++x ) {
                middle_index = addQuad( x, y, middle_index );
            }
            edge_index = addQuad( 0, y, edge_index );
            edge_index = addQuad( max_x, y, edge_index );
        }

        for ( let x = 0; x < this._num_quads_x; ++x ) {
            edge_index = addQuad( x, 0, edge_index );
            edge_index = addQuad( x, max_y, edge_index );
        }

        const ibo = this._device.createBuffer(
            GpuBuffer.alignedByteSize( array.byteLength ), GpuBuffer.Usage.INDEX );
        ibo.write( array );

        this._indices = ibo;
        if ( this._num_quads_x === this._num_quads_y ) {
            cache[this._num_quads_x] = ibo;
            this._indices_shared = true;
        }
    }


    /**
     * `GL_LINES` 用のインデックス配列を生成
     *
     * `_wire_indices` と `_num_wire_indices` を設定する。
     */
    private _createWireIndices(): void
    {
        var  typedArray = this._is_index32 ? Int32Array : Int16Array;
        var num_indices = 2 * (2 * this._num_quads_x * this._num_quads_y + this._num_quads_x + this._num_quads_y);

        var array = new typedArray( num_indices );
        var index = 0;

        // 水平線
        for ( var y = 1; y < this._num_quads_y; ++y ) {
            for ( var x = 1; x < this._num_quads_x - 1; ++x ) {
                var i00 = (this._num_quads_x + 1) * y + x;  // 左下頂点
                var i10 = i00 + 1;                          // 右下頂点
                // 下水平線
                array[index++] = i00;
                array[index++] = i10;
            }
        }

        // 垂直線
        for ( x = 1; x < this._num_quads_x; ++x ) {
            for ( y = 1; y < this._num_quads_y - 1; ++y ) {
                var j00 = (this._num_quads_x + 1) * y + x;  // 左下頂点
                var j01 = j00 + this._num_quads_x + 1;      // 左上頂点
                // 左垂直線
                array[index++] = j00;
                array[index++] = j01;
            }
        }

        const ibo = this._device.createBuffer(
            GpuBuffer.alignedByteSize( array.byteLength ), GpuBuffer.Usage.INDEX );
        ibo.write( array );

        this._wire_indices     = ibo;
        this._num_wire_indices = num_indices;
    }

    /**
     * 頂点数
     */
    get num_vertices(): number
    {
        return this._num_vertices;
    }

    /**
     * インデックス (GL_TRIANGLES)
     */
    get indices(): GpuBuffer
    {
        if ( this._indices === null ) {
            this._createIndices();
            cfa_assert( this._indices !== null );
        }
        return this._indices;
    }


    /**
     * インデックス数 (`GL_TRIANGLES`)
     */
    get num_indices(): number
    {
        if ( this._indices === null ) {
            this._createIndices();
        }
        return this._num_indices;
    }


    /**
     * インデックス数 (`GL_TRIANGLES`) (no edge)
     */
    get num_indices_no_edge(): number
    {
        if ( this._indices === null ) {
            this._createIndices();
        }
        return this._num_indices_no_edge;
    }


    /**
     * インデックス (`GL_LINES`)
     */
    get wire_indices(): GpuBuffer
    {
        if ( this._wire_indices === null ) {
            this._createWireIndices();
            cfa_assert( this._wire_indices !== null );
        }
        return this._wire_indices;
    }


    /**
     * インデックス数 (`GL_LINES`)
     */
    get num_wire_indices(): number
    {
        if ( this._wire_indices === null ) {
            this._createWireIndices();
        }
        return this._num_wire_indices;
    }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        this._vertices.destroy();
        // @ts-ignore  - 以降、this のメソッドは呼び出されない約束なので OK
        this._vertices = null;

        if ( this._indices ) {
            if ( !this._indices_shared ) {
                this._indices.destroy();
            }
            this._indices = null;
        }

        if ( this._wire_indices ) {
            this._wire_indices.destroy();
            this._wire_indices = null;
        }
    }


    /**
     * 変換行列を計算
     *
     * `mat` に地表断片座標系から GOCS への変換行列を掛ける。
     *
     * @param mat - 行列
     * @param dst - 結果
     *
     * @return `dst`
     */
    mul_flake_to_gocs<DT extends Matrix>( mat: Matrix,
                                          dst: DT ): DT
    {
        const m00 = mat[ 0], m01 = mat[ 4], m02 = mat[ 8], m03 = mat[12],
              m10 = mat[ 1], m11 = mat[ 5], m12 = mat[ 9], m13 = mat[13],
              m20 = mat[ 2], m21 = mat[ 6], m22 = mat[10], m23 = mat[14],
              m30 = mat[ 3], m31 = mat[ 7], m32 = mat[11], m33 = mat[15];

        const t03 = this._center[0],
              t13 = this._center[1],
              t23 = this._center[2];

        dst[ 0] = m00;
        dst[ 1] = m10;
        dst[ 2] = m20;
        dst[ 3] = m30;

        dst[ 4] = m01;
        dst[ 5] = m11;
        dst[ 6] = m21;
        dst[ 7] = m31;

        dst[ 8] = m02;
        dst[ 9] = m12;
        dst[10] = m22;
        dst[11] = m32;

        dst[12] = m00*t03 + m01*t13 + m02*t23 + m03;
        dst[13] = m10*t03 + m11*t13 + m12*t23 + m13;
        dst[14] = m20*t03 + m21*t13 + m22*t23 + m23;
        dst[15] = m30*t03 + m31*t13 + m32*t23 + m33;

        return dst;
    }


    /**
     * エンコーダへ描画コマンドを積む
     *
     * 頂点の配置はパイプラインのディスクリプタが持っているので、
     * ここではバッファをバインドしてインデックスの数を渡すだけ。
     *
     * @param encoder - 積み先
     * @param is_wire - ワイヤーフレームのインデックスを使うか
     * @param no_edge - 中央部分だけ描くか
     */
    encode( encoder: RenderPassEncoder, is_wire: boolean, no_edge: boolean ): void
    {
        encoder.setVertexBuffer( 0, this._vertices );

        const indices = is_wire ? this.wire_indices : this.indices;
        encoder.setIndexBuffer( indices, this._index_format );

        encoder.drawIndexed(
            is_wire ? this._num_wire_indices :
            no_edge ? this._num_indices_no_edge : this._num_indices );
    }


    /** 中心位置 (GOCS) */
    private readonly _center: Vector3;

    /** 地表断片 */
    private readonly _flake: Globe.Flake;

    /** GPU デバイス */
    private readonly _device: Device;

    /**
     * この断片を描いたバインドグループ。断片の画像の組が変わらなければ次のフレームも使う
     *
     * @internal
     */
    readonly bind_groups = new BindGroupSlots();

    /** 頂点バッファ */
    private readonly _vertices: GpuBuffer;

    /** 頂点数 */
    private readonly _num_vertices: number;

    /** X グリッド数 */
    private readonly _num_quads_x: number;

    /** Y グリッド数 */
    private readonly _num_quads_y: number;

    /** インデックス型 */
    private readonly _index_format: RenderPassEncoder.IndexFormat;

    /** インデックスが 32 bit か。型の比較を 1 か所に閉じる */
    private get _is_index32(): boolean
    {
        return this._index_format === RenderPassEncoder.IndexFormat.UINT32;
    }

    base_height: number;

    height_min: number;

    height_max: number;

    // GL_TRIANGLES 用のインデックス配列
    private _indices: GpuBuffer | null;
    private _num_indices: number;
    private _num_indices_no_edge: number;

    // GL_LINES 用のインデックス配列
    private _wire_indices: GpuBuffer | null;
    private _num_wire_indices: number;


    /**
     * 1 頂点の 4 byte 語数 (位置 3 + uv 2 + 高さ 1 の float と、量子化法線 1 語)
     */
    public static readonly VERTEX_SIZE = 7;

    /**
     * 1 頂点のバイト数
     */
    private static readonly VERTEX_BYTES = 4 * FlakeMesh.VERTEX_SIZE;

    /**
     * 高さ座標のオフセット
     */
    public static readonly OFFSET_HEIGHT = 20;

}


/** @internal */
namespace FlakeMesh {

/** {@link FlakeMesh.sampleHeightGrid} の結果 */
export interface HeightGrid extends HeightRange {
    heights: Float32Array;
    grid_w: number;
}

export interface HeightRange {
    height_min: number;
    height_max: number;
}

} // namespace FlakeMesh


export default FlakeMesh;
