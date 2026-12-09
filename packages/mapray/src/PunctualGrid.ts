import GeoMath, { Matrix, Vector3 } from "./GeoMath";
import type GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";
import GpuBuffer from "./gpu/GpuBuffer";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import { PUNCTUAL_FADE_START_RATIO as FADE_START_RATIO } from "./ShaderConstants";
import Light from "./Light";
import type GLEnv from "./GLEnv";
import type FrameTextures from "./FrameTextures";
import type RenderStage from "./RenderStage";
import type PointLight from "./PointLight";
import type SpotLight from "./SpotLight";
import type DirectionalLight from "./DirectionalLight";
import { MaprayError, LogCode, LogLevel, LogSource, OnceRecord } from "./MaprayError";


// 画面タイルの 1 辺 (画素)
const TILE_SIZE_PX = 32;

// 奥行きスライス数
const DEPTH_SLICES = 16;

// 1 セルに入るライト数の上限 (フラグメントのループ回数 = シェーディング予算の上限)
const MAX_LIGHTS_PER_CELL = 16;

// 1 フレームで扱う point/spot の上限。uniform block は 1 灯 vec4 × 4 = 64 バイトで 16 KB = WebGL2 が保証する下限
const MAX_POINT_SPOT = 256;
const LIGHT_VEC4S = 4;
const LIGHT_BYTES = LIGHT_VEC4S * 16;

/**
 * ライトの値の uniform ブロック `MaprayPunctualLights` の並び
 *
 * 詰め方はこのクラスが持つ (1 灯 vec4 × `LIGHT_VEC4S`)。WebGL2 の GLSL は `punctual.glsl` が同じ並びを自分で宣言する。
 *
 * @internal
 */
export const PUNCTUAL_LIGHTS_FORMAT = new UniformBufferFormat( [
    new UniformFormat( "u_punctual_lights", UniformBufferFormat.UniformType.VEC4, MAX_POINT_SPOT * LIGHT_VEC4S ),
] );

// ランプが届く最大距離 (m) の既定値。スライス式の F ({@link Scene.setPunctualDistance} で変更する)
export const DEFAULT_INFLUENCE_DISTANCE_M = 200;

// スライス式の最前面境界 (m)
export const MIN_INFLUENCE_DISTANCE_M = 1.0;
const Z0 = MIN_INFLUENCE_DISTANCE_M;

// 番号リストテクスチャの幅と容量 (2048 × 512)
// セル数 × MAX_LIGHTS_PER_CELL が容量以下なら灯数によらず打ち切りは起きない。覆えるのは 2560×1440 まで (4K は超える)
const LIST_WIDTH = 2048;
const LIST_CAPACITY = 1048576;

// 候補配列のストライド: pos_view(3) + r + d + fade + dir_view(3)
const CAND_STRIDE = 9;

/**
 * view 空間の前方距離からスライス番号を求める (GLSL 側と同一定数・同一式)
 *
 * @internal
 */
export function punctualSliceForDepth( z: number, influence_m: number = DEFAULT_INFLUENCE_DISTANCE_M ): number
{
    if ( z <= Z0 ) {
        return 0;
    }
    return Math.min( DEPTH_SLICES - 1,
                     Math.floor( Math.log( z / Z0 ) * DEPTH_SLICES / Math.log( influence_m / Z0 ) ) );
}


/**
 * 点光源を受けるシェーダーのマクロ (ライトグリッドの定数の単一情報源)
 *
 * 名前から値の文字列への表。点光源の経路を有効にする `HAS_PUNCTUAL` と、ライトグリッドの定数を持つ。
 * パイプラインのマクロとして、GLSL と WGSL の両方へ渡す。
 *
 * @internal
 */
export function punctualShaderDefines(): { [name: string]: string }
{
    return {
        HAS_PUNCTUAL:                 "",
        MAPRAY_PUNCTUAL_TILE_PX:      String( TILE_SIZE_PX ),
        MAPRAY_PUNCTUAL_DEPTH_SLICES: String( DEPTH_SLICES ),
        MAPRAY_PUNCTUAL_Z0:           Z0.toFixed( 1 ),
        MAPRAY_PUNCTUAL_LIST_W:       String( LIST_WIDTH ),
        MAPRAY_PUNCTUAL_LIST_SHIFT:   String( Math.log2( LIST_WIDTH ) ),
        MAPRAY_PUNCTUAL_MAX_LIGHTS:   String( MAX_POINT_SPOT ),
        MAPRAY_PUNCTUAL_LIGHT_VEC4S:  String( LIGHT_VEC4S ),
    };
}


/**
 * ライトグリッド
 *
 * 画面を TILE_SIZE_PX 角 × DEPTH_SLICES 段のセルに切り、セルごとに届く
 * point/spot ライトの番号リストを CPU で構築してテクスチャに書く。
 * {@link RenderStage.SceneRenderStage} だけが所有する (Pick/Mirror は非対応)。
 *
 * @internal
 */
class PunctualGrid {

    private readonly _glenv: GLEnv;

    private _enabled: boolean = false;

    // 影響距離 (m)・フェード開始距離・スライス境界の前方距離 (this._slice_z[s] ≤ z < this._slice_z[s+1] がスライス s。先頭 0、末尾 F。末尾スライスは F より奥も受け持つ: _sliceFar)
    private _influence_m: number = DEFAULT_INFLUENCE_DISTANCE_M;
    // 最後に取り込んだ Scene.punctual_distance (範囲外の値もそのまま)
    private _requested_influence_m: number = DEFAULT_INFLUENCE_DISTANCE_M;
    private _fade_start_m: number = DEFAULT_INFLUENCE_DISTANCE_M * FADE_START_RATIO;
    private readonly _slice_z = new Float64Array( DEPTH_SLICES + 1 );

    // 統計 (console には出さない)
    private _build_count: number = 0;
    private _list_overflow_count: number = 0;
    private _cell_overflow_count: number = 0;

    /** このグリッドが知らせた問題。単位はグリッド × 光源 × 値の名前 (色は成分ごと) なので、グリッドごとに持つ */
    private readonly _once = new OnceRecord();

    // dirty skip 用の前回入力 (light_version < 0 は無効)
    private _prev_light_version: number = -1;
    private _prev_width: number = 0;
    private _prev_height: number = 0;
    private readonly _prev_gocs_to_view = new Float64Array( 16 );
    private readonly _prev_view_to_clip = new Float64Array( 16 );

    // 採用した directional (view 空間)。lux 0 は無効
    private readonly _dir_view = GeoMath.createVector3f();
    private readonly _dir_color = GeoMath.createVector3f();
    private _dir_lux: number = 0;
    private _dir_mask: number = Light.ALL_LIGHT_CHANNELS;

    /** {@link uniformValues} が返す、使い回しのオブジェクト */
    private readonly _uniform_values: PunctualGrid.UniformValues = {
        u_punctual_inv_log_range: 0, u_punctual_dir_dir: this._dir_view, u_punctual_dir_color: this._dir_color,
        u_punctual_dir_lux: 0, u_punctual_dir_exclude: 0,
    };

    // 候補 (毎フレーム再利用)
    private readonly _cand_lights: ( PointLight | SpotLight )[] = [];
    private _cand_data = new Float64Array( 16 * CAND_STRIDE );
    private readonly _order: number[] = [];
    private readonly _compare_by_distance = ( a: number, b: number ) =>
        this._cand_data[a * CAND_STRIDE + 4] - this._cand_data[b * CAND_STRIDE + 4];

    // セル索引 (count | offset << 8)・fill カーソル・番号リスト・ライト値
    private _tiles_x: number = 0;
    private _tiles_y: number = 0;
    private _cell_data = new Uint32Array( 0 );
    private _cell_cursor = new Uint32Array( 0 );
    private _list_data = new Uint32Array( 0 );
    private readonly _light_values = new Float32Array( LIGHT_BYTES / 4 * MAX_POINT_SPOT );
    // ライト k のスライス範囲 (s0, s1) と、スライスごとのタイル矩形 (x0, x1, y0, y1。x1 < x0 は空)
    private readonly _light_slices = new Int32Array( 2 * MAX_POINT_SPOT );
    private readonly _light_ranges = new Int32Array( 4 * DEPTH_SLICES * MAX_POINT_SPOT );
    // タイル境界の view 空間 x/z, y/z (前方距離 z を掛けるとその深度での座標)
    private _tile_edges_x = new Float64Array( 0 );
    private _tile_edges_y = new Float64Array( 0 );
    private _list_used_rows: number = 0;

    // セルと並びのテクスチャ (最初に中身のある build で確保し、セルはタイル数が変わったら再生成する)
    private _cells: GpuTexture | null = null;
    private _list: GpuTexture | null = null;

    // ライト値の uniform ブロック `MaprayPunctualLights` のバッファ (最初に必要になったとき確保)
    private _lights: GpuBuffer | null = null;

    // グリッドの中身が有効か (directional 単独では空のまま)
    private _has_grid_data: boolean = false;


    constructor( glenv: GLEnv )
    {
        this._setInfluence( DEFAULT_INFLUENCE_DISTANCE_M );
        this._glenv = glenv;
    }


    /** グリッドが有効か (無効フレームは非グリッド variant で描く) */
    get enabled(): boolean { return this._enabled; }


    /** 現在の影響距離 (m)。{@link Scene.punctual_distance} を build で取り込んだ値 (範囲外なら既定値) */
    get influence_distance(): number { return this._influence_m; }


    /** 再構築の実行回数 (dirty skip の検証用統計) */
    get build_count(): number { return this._build_count; }


    /** 番号リスト容量あふれで捨てたエントリ数の累計 (統計) */
    get list_overflow_count(): number { return this._list_overflow_count; }


    /** セルのライト数上限で捨てた登録数の累計 (統計) */
    get cell_overflow_count(): number { return this._cell_overflow_count; }


    /** 採用した directional の view 空間の進行方向 (lux 0 のとき無効) */
    get directional_dir(): Vector3 { return this._dir_view; }


    /** 採用した directional の色 */
    get directional_color(): Vector3 { return this._dir_color; }


    /** 採用した directional の照度 (lux)。0 は無効 */
    get directional_lux(): number { return this._dir_lux; }


    /** 採用した directional のライトチャンネル ({@link Light.light_mask}) */
    get directional_mask(): number { return this._dir_mask; }


    /**
     * フレームのライト状態からグリッドを構築する
     *
     * punctual off または point/spot が 0 本のフレームは無効化してアップロード
     * しない。ライト状態 (light_version) と view 行列・ビューポートが前回と
     * 同一なら再構築をスキップする。
     */
    build( stage: RenderStage, lights: readonly Light[] ): void
    {
        const scene = stage.viewer.scene;

        if ( scene.punctual_quality === "off" ) {
            this._enabled = false;
            this._prev_light_version = -1;
            return;
        }

        let num_punctual = 0;
        let has_directional = false;
        for ( let i = 0; i < lights.length; ++i ) {
            if ( lights[i].type !== Light.Type.DIRECTIONAL ) {
                ++num_punctual;
            }
            else {
                has_directional = true;
            }
        }
        if ( num_punctual === 0 && !has_directional ) {
            this._enabled = false;
            this._prev_light_version = -1;
            return;
        }

        const requested = scene.punctual_distance;
        if ( !Object.is( requested, this._requested_influence_m ) ) {
            const previous = this._requested_influence_m;
            this._requested_influence_m = requested;
            // Z0 以下では 1/log(F/Z0) が発散または負になる。
            const valid = Number.isFinite( requested ) && requested > Z0;
            this._setInfluence( valid ? requested : DEFAULT_INFLUENCE_DISTANCE_M );
            this._prev_light_version = -1;
            if ( !valid && Number.isFinite( previous ) && previous > Z0 ) {
                scene.log( new MaprayError( LogCode.INVALID_VALUE,
                    `punctual distance is ${requested} m; rendering uses ${DEFAULT_INFLUENCE_DISTANCE_M} m instead`,
                    { level: LogLevel.WARNING, source: LogSource.RENDERING, feature: "Scene.setPunctualDistance()" } ) );
            }
        }

        if ( scene.light_version === this._prev_light_version &&
             stage.width === this._prev_width &&
             stage.height === this._prev_height &&
             matrixEquals( stage.gocs_to_view, this._prev_gocs_to_view ) &&
             matrixEquals( stage._view_to_clip, this._prev_view_to_clip ) ) {
            return;
        }
        this._prev_light_version = scene.light_version;
        this._prev_width = stage.width;
        this._prev_height = stage.height;
        copyMatrix16( stage.gocs_to_view, this._prev_gocs_to_view );
        copyMatrix16( stage._view_to_clip, this._prev_view_to_clip );

        this._rebuild( stage, lights );
    }


    /**
     * グリッドの 2 テクスチャとライト値バッファをフレームテクスチャテーブルへ登録する (マテリアルは名前でルックアップする)。
     * 空のグリッドではテクスチャを解除し、マテリアルはフォールバック (count = 0 でループは無処理) を参照する。
     * 有効なあいだは、空でもライト値バッファを登録する。
     * 無効なフレームでもバッファは最後に作ったものを残す (受光のバリアントを選んだ描画がバインドする先を失わない)。
     */
    registerTo( frame: FrameTextures ): void
    {
        if ( !this._enabled || !this._has_grid_data ) {
            frame.delete( "punctual_cells" );
            frame.delete( "punctual_list" );
        }
        else {
            frame.set( "punctual_cells", this._cells! );
            frame.set( "punctual_list",  this._list! );
        }
        if ( this._enabled ) {
            this._ensureLightsBuffer();
        }
        frame.setBuffer( "punctual_lights", this.lights_gpu_buffer );
    }


    /**
     * ライトの値のバッファ (uniform ブロック `MaprayPunctualLights`)。まだ確保していなければ `null`
     *
     * @internal
     */
    get lights_gpu_buffer(): GpuBuffer | null
    {
        return this._lights;
    }


    /** ライト値バッファを確保する (初回のみ) */
    private _ensureLightsBuffer(): void
    {
        if ( this._lights !== null ) {
            return;
        }
        this._lights = this._glenv.device.createBuffer( LIGHT_BYTES * MAX_POINT_SPOT, GpuBuffer.Usage.UNIFORM );
    }


    /**
     * 影響距離と採用した directional の uniform の値 (u_punctual_* は shader/common/punctual.glsl 側の宣言)。
     * エンコーダで描くマテリアルが uniform ブロックへ送る
     *
     * 返すオブジェクトは使い回すので、次の呼び出しまでに使い切ること。
     *
     * @internal
     */
    uniformValues(): PunctualGrid.UniformValues
    {
        const values = this._uniform_values;
        values.u_punctual_inv_log_range = 1 / Math.log( this._influence_m / Z0 );
        values.u_punctual_dir_dir       = this._dir_view;
        values.u_punctual_dir_color     = this._dir_color;
        values.u_punctual_dir_lux       = this._dir_lux;
        // 未設定の uniform (0) が「全チャンネル」になるよう補数で送る
        values.u_punctual_dir_exclude   = ~this._dir_mask;
        return values;
    }


    private _setInfluence( influence_m: number ): void
    {
        this._influence_m = influence_m;
        this._fade_start_m = influence_m * FADE_START_RATIO;
        const z = this._slice_z;
        z[0] = 0;
        for ( let s = 1; s < DEPTH_SLICES; ++s ) {
            z[s] = Z0 * Math.pow( influence_m / Z0, s / DEPTH_SLICES );
        }
        z[DEPTH_SLICES] = influence_m;
    }


    private _rebuild( stage: RenderStage, lights: readonly Light[] ): void
    {
        ++this._build_count;

        const g2v = stage.gocs_to_view;
        const cand = this._cand_lights;
        cand.length = 0;
        let dir_found = false;
        this._dir_lux = 0;
        this._dir_mask = Light.ALL_LIGHT_CHANNELS;

        for ( let i = 0; i < lights.length; ++i ) {
            const light = lights[i];

            if ( light.type === Light.Type.DIRECTIONAL ) {
                if ( dir_found ) {
                    // 再構築は毎フレーム起こりうるので、ライトごとに 1 回
                    if ( this._once.mark( light, "ignored DirectionalLight" ) ) {
                        stage.viewer.scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                            "only one DirectionalLight is supported; DirectionalLight '" + light.name + "' is ignored",
                            { feature: "DirectionalLight", target: light } ) );
                    }
                    continue;
                }
                dir_found = true;
                light.getWorldMatrix( TEMP_WORLD );
                // 光の進行方向 = ノードの -Z 軸 (KHR_lights_punctual)
                const dx = -TEMP_WORLD[8], dy = -TEMP_WORLD[9], dz = -TEMP_WORLD[10];
                let vx = g2v[0] * dx + g2v[4] * dy + g2v[ 8] * dz;
                let vy = g2v[1] * dx + g2v[5] * dy + g2v[ 9] * dz;
                let vz = g2v[2] * dx + g2v[6] * dy + g2v[10] * dz;
                const len = Math.hypot( vx, vy, vz );
                if ( len > 0 ) {
                    vx /= len; vy /= len; vz /= len;
                }
                this._dir_view[0] = vx;
                this._dir_view[1] = vy;
                this._dir_view[2] = vz;
                const color = light.color;
                this._dir_color[0] = this._renderValue( stage, light, "Light.setColor()", "the red of the color", color[0] );
                this._dir_color[1] = this._renderValue( stage, light, "Light.setColor()", "the green of the color", color[1] );
                this._dir_color[2] = this._renderValue( stage, light, "Light.setColor()", "the blue of the color", color[2] );
                this._dir_lux = Math.max( 0, this._renderValue( stage, light, "DirectionalLight.setIlluminance()",
                                                               "the illuminance", ( light as DirectionalLight ).illuminance ) );
                this._dir_mask = light.light_mask;
                continue;
            }

            const p_light = light as PointLight | SpotLight;
            // NaN はシェーダの d / range を壊すので止めて知らせる。0 以下はシェーダでもどこにも届かない (計算の結果の消灯) ので知らせない
            this._reportValue( stage, light, ( light.type === Light.Type.SPOT ? "SpotLight" : "PointLight" ) + ".setRange()",
                               "the range", p_light.range, !Number.isNaN( p_light.range ), "0 (unlit)" );
            const r = Math.min( p_light.range, this._influence_m );
            if ( !( r > 0 ) ) continue;

            light.getWorldMatrix( TEMP_WORLD );
            const wx = TEMP_WORLD[12], wy = TEMP_WORLD[13], wz = TEMP_WORLD[14];
            // GOCS → view は f64 のまま合成し、格納の直前だけ f32 へ落とす
            const px = g2v[0] * wx + g2v[4] * wy + g2v[ 8] * wz + g2v[12];
            const py = g2v[1] * wx + g2v[5] * wy + g2v[ 9] * wz + g2v[13];
            const pz = g2v[2] * wx + g2v[6] * wy + g2v[10] * wz + g2v[14];

            const z_fwd = -pz;
            if ( z_fwd - r > this._influence_m ) continue;  // 影響開始が F より奥
            if ( z_fwd + r < 0 ) continue;                     // 影響球が完全にカメラ後方

            const d = Math.hypot( px, py, pz );
            const fade = 1 - smoothstep( this._fade_start_m, this._influence_m, d );
            if ( fade <= 0 ) continue;

            let dvx = 0, dvy = 0, dvz = 0;
            if ( light.type === Light.Type.SPOT ) {
                const dx = -TEMP_WORLD[8], dy = -TEMP_WORLD[9], dz = -TEMP_WORLD[10];
                dvx = g2v[0] * dx + g2v[4] * dy + g2v[ 8] * dz;
                dvy = g2v[1] * dx + g2v[5] * dy + g2v[ 9] * dz;
                dvz = g2v[2] * dx + g2v[6] * dy + g2v[10] * dz;
                const len = Math.hypot( dvx, dvy, dvz );
                if ( len > 0 ) {
                    dvx /= len; dvy /= len; dvz /= len;
                }
            }

            const n = cand.length;
            if ( ( n + 1 ) * CAND_STRIDE > this._cand_data.length ) {
                const grown = new Float64Array( this._cand_data.length * 2 );
                grown.set( this._cand_data );
                this._cand_data = grown;
            }
            const o = n * CAND_STRIDE;
            const data = this._cand_data;
            data[o    ] = px;
            data[o + 1] = py;
            data[o + 2] = pz;
            data[o + 3] = r;
            data[o + 4] = d;
            data[o + 5] = fade;
            data[o + 6] = dvx;
            data[o + 7] = dvy;
            data[o + 8] = dvz;
            cand.push( p_light );
        }

        if ( cand.length === 0 ) {
            if ( dir_found ) {
                // directional 単独。グリッドは空のまま有効化し、sampler にはフォールバックのテクスチャを bind する
                this._has_grid_data = false;
                this._enabled = true;
                return;
            }
            // 全ライトが影響範囲外。dirty skip キーは維持する (毎フレームの再構築を防ぐ)
            this._enabled = false;
            return;
        }

        // 近い順 (>256 は近い 256 本、セル cap も先着 = 近い順で満たすため)
        const order = this._order;
        order.length = cand.length;
        for ( let i = 0; i < cand.length; ++i ) order[i] = i;
        order.sort( this._compare_by_distance );
        const count = Math.min( cand.length, MAX_POINT_SPOT );
        if ( cand.length > MAX_POINT_SPOT && this._once.mark( this, "point and spot lights" ) ) {
            stage.viewer.scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                cand.length + " point and spot lights are in range; only the nearest " + MAX_POINT_SPOT + " are used",
                { feature: "point and spot lights" } ) );
        }

        const cell_overflow = this._cell_overflow_count;
        const list_overflow = this._list_overflow_count;
        this._packLights( stage, order, count );
        this._buildCells( stage, order, count );
        this._upload( count );
        if ( this._cell_overflow_count !== cell_overflow && this._once.mark( this, "lights per cell" ) ) {
            stage.viewer.scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                "more than " + MAX_LIGHTS_PER_CELL + " lights fall in one cell of the light grid; the farther ones are not drawn there",
                { feature: "lights per cell" } ) );
        }
        if ( this._list_overflow_count !== list_overflow && this._once.mark( this, "light grid list" ) ) {
            stage.viewer.scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                "the light grid list is full; some lights are not drawn in some cells", { feature: "light grid list" } ) );
        }

        cand.length = 0;
        this._has_grid_data = true;
        this._enabled = true;
    }


    /**
     * ライトの色・光度・照度をシェーダに渡す値にする。
     *
     * NaN と float32 で無限大になる値は照らした面の色を NaN にする (無限大は減衰 0 との積が NaN) ので、0 (消灯) に置き換え、
     * `invalid_value` の warning をライトと feature ごとに 1 回出す。
     * 無限大の近くで計算が続く有限の値は減衰と BRDF の大きさで決まり、根拠のある値が無いので消灯にしている。
     */
    private _renderValue( stage: RenderStage, light: Light, feature: string, subject: string, value: number ): number
    {
        const valid = Number.isFinite( Math.fround( value ) );
        this._reportValue( stage, light, feature, subject, value, valid, "0 (unlit)" );
        return valid ? value : 0;
    }


    /**
     * スポットのコーン角 (度) の cos をシェーダに渡す値にする。
     *
     * NaN と無限大の角度は cos が NaN になり、シェーダの減衰 smoothstep( cos_outer, cos_inner, cosθ ) の比較が
     * すべて偽になって、両方 NaN では全方向を照らし (点光源と同じ)、片方では円錐の縁が壊れる。
     * 計算が続く近い値が無いので既定値 (内側 0 度・外側 45 度) に置き換え、warning を出す。
     * 範囲外でも有限の角度は cos が [-1, 1] に入って計算が続くので、そのまま使う。
     */
    private _coneCos( stage: RenderStage, light: SpotLight, feature: string, subject: string, angle: number, fallback: number ): number
    {
        const valid = Number.isFinite( angle );
        this._reportValue( stage, light, feature, subject, angle, valid, fallback + " degrees" );
        return Math.cos( ( valid ? angle : fallback ) * GeoMath.DEGREE );
    }


    /**
     * 描画の計算を壊す値を置き換えたことを、ライトと値 (feature と subject) ごとに 1 回 `invalid_value` の warning で知らせる。
     * 値が有効に戻ったら通知済みの記録を消す。再び無効になったときは通知する。
     */
    private _reportValue( stage: RenderStage, light: Light, feature: string, subject: string,
                          value: number, valid: boolean, used: string ): void
    {
        // 有効に戻った成分だけ通知済みの記録を消せるよう、色の成分ごとに状態を保持する。
        const id = feature + " " + subject;
        if ( valid ) {
            this._once.forget( light, id );
            return;
        }
        if ( this._once.mark( light, id ) ) {
            stage.viewer.scene.log( new MaprayError( LogCode.INVALID_VALUE,
                subject + " of light '" + light.name + "' is " + value + ", which rendering cannot compute; " + used + " is used instead",
                { level: LogLevel.WARNING, source: LogSource.RENDERING, feature, target: light } ) );
        }
    }


    /** ライト値バッファの内容 (vec4 × LIGHT_VEC4S × count) を組み立てる */
    private _packLights( stage: RenderStage, order: number[], count: number ): void
    {
        const data = this._cand_data;
        const values = this._light_values;

        for ( let k = 0; k < count; ++k ) {
            const ci = order[k];
            const o = ci * CAND_STRIDE;
            const light = this._cand_lights[ci];
            const is_spot = light.type === Light.Type.SPOT;

            let cos_inner = -1;
            let cos_outer = -1;
            if ( is_spot ) {
                const spot = light as SpotLight;
                cos_outer = this._coneCos( stage, spot, "SpotLight.setOuterConeAngle()", "the outer cone angle", spot.outer_cone_angle, 45 );
                cos_inner = this._coneCos( stage, spot, "SpotLight.setInnerConeAngle()", "the inner cone angle", spot.inner_cone_angle, 0 );
                // smoothstep(edge0 > edge1) は未定義のため inner を outer 以上に矯正する
                if ( cos_inner < cos_outer ) cos_inner = cos_outer;
            }

            const color = light.color;
            const v = k * 16;
            values[v     ] = data[o];
            values[v +  1] = data[o + 1];
            values[v +  2] = data[o + 2];
            values[v +  3] = data[o + 3];
            values[v +  4] = this._renderValue( stage, light, "Light.setColor()", "the red of the color", color[0] );
            values[v +  5] = this._renderValue( stage, light, "Light.setColor()", "the green of the color", color[1] );
            values[v +  6] = this._renderValue( stage, light, "Light.setColor()", "the blue of the color", color[2] );
            const feature = ( is_spot ? "SpotLight" : "PointLight" ) + ".setLuminousIntensity()";
            const intensity = this._renderValue( stage, light, feature, "the luminous intensity",
                                                  ( light as PointLight | SpotLight ).luminous_intensity );
            values[v +  7] = Math.max( 0, intensity ) * data[o + 5];
            values[v +  8] = data[o + 6];
            values[v +  9] = data[o + 7];
            values[v + 10] = data[o + 8];
            values[v + 11] = cos_inner;
            values[v + 12] = cos_outer;
            values[v + 13] = is_spot ? 1 : 0;
            // ライトチャンネルは float で正確に表せる 16 bit ずつに分ける
            const mask = light.light_mask;
            values[v + 14] = mask & 0xFFFF;
            values[v + 15] = mask >>> 16;
        }
    }


    /** セル索引と番号リストを構築する (count パス → prefix sum → fill パス) */
    private _buildCells( stage: RenderStage, order: number[], count: number ): void
    {
        const tiles_x = Math.ceil( stage.width / TILE_SIZE_PX );
        const tiles_y = Math.ceil( stage.height / TILE_SIZE_PX );
        this._tiles_x = tiles_x;
        this._tiles_y = tiles_y;

        const num_cells = tiles_x * tiles_y * DEPTH_SLICES;
        if ( this._cell_data.length < num_cells ) {
            this._cell_data = new Uint32Array( num_cells );
            this._cell_cursor = new Uint32Array( num_cells );
        }
        // エントリ数は「セル数 × セル上限」を超えない。行の整数倍は texSubImage2D の行数分を満たすため
        const list_capacity = Math.min( LIST_CAPACITY,
                                        Math.ceil( num_cells * MAX_LIGHTS_PER_CELL / LIST_WIDTH ) * LIST_WIDTH );
        if ( this._list_data.length < list_capacity ) {
            this._list_data = new Uint32Array( list_capacity );
        }
        const cells = this._cell_data;
        cells.fill( 0, 0, num_cells );
        this._cell_cursor.fill( 0, 0, num_cells );

        // タイル境界を view 空間の x/z, y/z に戻す (ndc = P0 x/z − P8 の逆)
        if ( this._tile_edges_x.length < tiles_x + 1 ) this._tile_edges_x = new Float64Array( tiles_x + 1 );
        if ( this._tile_edges_y.length < tiles_y + 1 ) this._tile_edges_y = new Float64Array( tiles_y + 1 );
        const v2c = stage._view_to_clip;
        const edges_x = this._tile_edges_x;
        const edges_y = this._tile_edges_y;
        for ( let tx = 0; tx <= tiles_x; ++tx ) {
            edges_x[tx] = ( tx * TILE_SIZE_PX / stage.width * 2 - 1 + v2c[8] ) / v2c[0];
        }
        for ( let ty = 0; ty <= tiles_y; ++ty ) {
            edges_y[ty] = ( ty * TILE_SIZE_PX / stage.height * 2 - 1 + v2c[9] ) / v2c[5];
        }

        // count パス
        for ( let k = 0; k < count; ++k ) {
            this._computeRanges( stage, k, order[k] );
            this._visitCells( k, order[k], false );
        }

        // prefix sum: count → count | (offset << 8)。容量を超えたら append 停止
        let total = 0;
        for ( let c = 0; c < num_cells; ++c ) {
            let cnt = cells[c];
            if ( total + cnt > list_capacity ) {
                const allowed = list_capacity - total;
                this._list_overflow_count += cnt - allowed;
                cnt = allowed;
            }
            cells[c] = cnt | ( total << 8 );
            total += cnt;
        }

        // fill パス (count パスと同一順序なので先着 = 近い順)
        for ( let k = 0; k < count; ++k ) {
            this._visitCells( k, order[k], true );
        }

        this._list_used_rows = Math.ceil( total / LIST_WIDTH );
    }


    /**
     * スライス s の奥側境界
     *
     * 末尾スライスは F より奥のフラグメントも受け持つ (F 以内のランプは F の先の面も照らす) ので、
     * そのライトの影響球の奥端 sphere_far まで伸ばす。
     */
    private _sliceFar( s: number, sphere_far: number ): number
    {
        const z_hi = this._slice_z[s + 1];
        return s === DEPTH_SLICES - 1 ? Math.max( z_hi, sphere_far ) : z_hi;
    }


    /** ライト k の影響球をスライスごとに投影し、スライス範囲とタイル矩形を求める */
    private _computeRanges( stage: RenderStage, k: number, ci: number ): void
    {
        const data = this._cand_data;
        const o = ci * CAND_STRIDE;
        const px = data[o], py = data[o + 1], z_fwd = -data[o + 2];
        const r = data[o + 3];
        const v2c = stage._view_to_clip;
        const width = stage.width;
        const height = stage.height;
        const tiles_x = this._tiles_x;
        const tiles_y = this._tiles_y;

        const s0 = punctualSliceForDepth( Math.max( z_fwd - r, 0 ), this._influence_m );
        const s1 = punctualSliceForDepth( Math.min( z_fwd + r, this._influence_m ), this._influence_m );
        this._light_slices[2 * k] = s0;
        this._light_slices[2 * k + 1] = s1;

        const ranges = this._light_ranges;
        for ( let s = s0; s <= s1; ++s ) {
            const rk = ( k * DEPTH_SLICES + s ) * 4;
            // 球とスライスの共通部分の AABB: 奥行き [z_min, z_max]、横は断面半径 rs
            const z_lo = this._slice_z[s], z_hi = this._sliceFar( s, z_fwd + r );
            const z_min = Math.max( z_lo, z_fwd - r );
            const z_max = Math.min( z_hi, z_fwd + r );
            const dz = z_fwd < z_lo ? z_lo - z_fwd : z_fwd > z_hi ? z_fwd - z_hi : 0;
            const rs2 = r * r - dz * dz;
            if ( z_min > z_max || rs2 < 0 ) {
                ranges[rk] = 1; ranges[rk + 1] = 0; ranges[rk + 2] = 1; ranges[rk + 3] = 0;
                continue;
            }
            if ( z_min <= 0 ) {
                // 球がカメラ平面に達すると投影が発散するので全タイル
                ranges[rk] = 0; ranges[rk + 1] = tiles_x - 1; ranges[rk + 2] = 0; ranges[rk + 3] = tiles_y - 1;
                continue;
            }
            const rs = Math.sqrt( rs2 );
            const x_lo = px - rs, x_hi = px + rs;
            const y_lo = py - rs, y_hi = py + rs;
            // AABB の x/z, y/z の範囲: 負側は手前の面が、正側は奥の面が外側になる
            const nx0 = v2c[0] * ( x_lo < 0 ? x_lo / z_min : x_lo / z_max ) - v2c[8];
            const nx1 = v2c[0] * ( x_hi > 0 ? x_hi / z_min : x_hi / z_max ) - v2c[8];
            const ny0 = v2c[5] * ( y_lo < 0 ? y_lo / z_min : y_lo / z_max ) - v2c[9];
            const ny1 = v2c[5] * ( y_hi > 0 ? y_hi / z_min : y_hi / z_max ) - v2c[9];
            // gl_FragCoord と同じ左下原点のピクセル座標 → タイル (画面外は x1 < x0 になる)
            ranges[rk    ] = Math.min( tiles_x, Math.max( 0, Math.floor( ( nx0 * 0.5 + 0.5 ) * width / TILE_SIZE_PX ) ) );
            ranges[rk + 1] = Math.max( -1, Math.min( tiles_x - 1, Math.floor( ( nx1 * 0.5 + 0.5 ) * width / TILE_SIZE_PX ) ) );
            ranges[rk + 2] = Math.min( tiles_y, Math.max( 0, Math.floor( ( ny0 * 0.5 + 0.5 ) * height / TILE_SIZE_PX ) ) );
            ranges[rk + 3] = Math.max( -1, Math.min( tiles_y - 1, Math.floor( ( ny1 * 0.5 + 0.5 ) * height / TILE_SIZE_PX ) ) );
        }
    }


    /**
     * ライト k の影響球が交差するセルを数える (fill = false) か番号リストに書く (fill = true)
     *
     * セルは view 空間の AABB (タイル境界 × スライスの深度範囲) とし、球の中心との
     * 最短距離² ≤ r² のセルだけを対象にする。count と fill で判定を共有する。
     */
    private _visitCells( k: number, ci: number, fill: boolean ): void
    {
        const data = this._cand_data;
        const o = ci * CAND_STRIDE;
        const px = data[o], py = data[o + 1], z_fwd = -data[o + 2];
        const r2 = data[o + 3] * data[o + 3];
        const tiles_x = this._tiles_x;
        const tiles_y = this._tiles_y;
        const edges_x = this._tile_edges_x;
        const edges_y = this._tile_edges_y;
        const ranges = this._light_ranges;
        const cells = this._cell_data;
        const cursor = this._cell_cursor;
        const list = this._list_data;

        const s0 = this._light_slices[2 * k], s1 = this._light_slices[2 * k + 1];
        for ( let s = s0; s <= s1; ++s ) {
            const rk = ( k * DEPTH_SLICES + s ) * 4;
            const x0 = ranges[rk], x1 = ranges[rk + 1];
            const y0 = ranges[rk + 2], y1 = ranges[rk + 3];
            if ( x1 < x0 || y1 < y0 ) continue;

            const z_lo = this._slice_z[s], z_hi = this._sliceFar( s, z_fwd + data[o + 3] );
            const dz = z_fwd < z_lo ? z_lo - z_fwd : z_fwd > z_hi ? z_fwd - z_hi : 0;
            const rem_z = r2 - dz * dz;
            if ( rem_z < 0 ) continue;

            for ( let tx = x0; tx <= x1; ++tx ) {
                // 錐台セルの x 範囲は負側が奥の面、正側も奥の面で最大になる
                const e0 = edges_x[tx], e1 = edges_x[tx + 1];
                const x_lo = e0 < 0 ? e0 * z_hi : e0 * z_lo;
                const x_hi = e1 > 0 ? e1 * z_hi : e1 * z_lo;
                const dx = px < x_lo ? x_lo - px : px > x_hi ? px - x_hi : 0;
                const rem_x = rem_z - dx * dx;
                if ( rem_x < 0 ) continue;

                for ( let ty = y0; ty <= y1; ++ty ) {
                    const f0 = edges_y[ty], f1 = edges_y[ty + 1];
                    const y_lo = f0 < 0 ? f0 * z_hi : f0 * z_lo;
                    const y_hi = f1 > 0 ? f1 * z_hi : f1 * z_lo;
                    const dy = py < y_lo ? y_lo - py : py > y_hi ? py - y_hi : 0;
                    if ( dy * dy > rem_x ) continue;

                    const c = tiles_x * ( ty + tiles_y * s ) + tx;
                    if ( fill ) {
                        const cur = cursor[c];
                        if ( cur < ( cells[c] & 0xFF ) ) {
                            list[( cells[c] >>> 8 ) + cur] = k;
                            cursor[c] = cur + 1;
                        }
                    }
                    else if ( cells[c] < MAX_LIGHTS_PER_CELL ) {
                        ++cells[c];
                    }
                    else {
                        ++this._cell_overflow_count;
                    }
                }
            }
        }
    }


    /** 2 テクスチャとライト値バッファの確保と更新 */
    private _upload( count: number ): void
    {
        const device = this._glenv.device;

        if ( this._list === null ) {
            this._list = device.createTexture( {
                width:   LIST_WIDTH,
                height:  LIST_CAPACITY / LIST_WIDTH,
                format:  TextureFormat.Format.R32UI,
                usage:   { sampled: true },
                sampler: SamplerState.NEAREST_CLAMP,
            } );
        }
        if ( this._cells === null || this._cells.width !== this._tiles_x || this._cells.height !== this._tiles_y ) {
            this._cells?.destroy();
            this._cells = device.createTexture( {
                width:   this._tiles_x,
                height:  this._tiles_y,
                depth:   DEPTH_SLICES,
                format:  TextureFormat.Format.R32UI,
                usage:   { sampled: true },
                sampler: SamplerState.NEAREST_CLAMP,
            } );
        }
        this._ensureLightsBuffer();

        this._cells.writeData( this._cell_data.subarray( 0, this._tiles_x * this._tiles_y * DEPTH_SLICES ) );
        if ( this._list_used_rows > 0 ) {
            this._list.writeData( this._list_data, { height: this._list_used_rows } );
        }
        this._lights!.write( this._light_values.subarray( 0, LIGHT_BYTES / 4 * count ) );
    }


    /**
     * 確保したリソース (テクスチャとライト値バッファ) をすべて破棄する。dispose 後も build / registerTo で再確保される。
     */
    dispose(): void
    {
        this._cells?.destroy();
        this._list?.destroy();
        this._cells = null;
        this._list = null;
        if ( this._lights !== null ) {
            this._lights.destroy();
            this._lights = null;
        }
        this._has_grid_data = false;
    }

}




function smoothstep( edge0: number, edge1: number, x: number ): number
{
    const t = Math.min( Math.max( ( x - edge0 ) / ( edge1 - edge0 ), 0 ), 1 );
    return t * t * ( 3 - 2 * t );
}


function matrixEquals( a: Matrix, b: Float64Array ): boolean
{
    for ( let i = 0; i < 16; ++i ) {
        if ( a[i] !== b[i] ) return false;
    }
    return true;
}


function copyMatrix16( src: Matrix, dst: Float64Array ): void
{
    for ( let i = 0; i < 16; ++i ) {
        dst[i] = src[i];
    }
}


// getWorldMatrix 用の一時領域
const TEMP_WORLD = GeoMath.createMatrix();


namespace PunctualGrid {


/**
 * {@link PunctualGrid.uniformValues} の値。名前は `common/punctual.glsl` の uniform
 *
 * @internal
 */
export type UniformValues = {
    u_punctual_inv_log_range: number;
    u_punctual_dir_dir:       Vector3;
    u_punctual_dir_color:     Vector3;
    u_punctual_dir_lux:       number;
    u_punctual_dir_exclude:   number;
};


} // namespace PunctualGrid


export default PunctualGrid;
