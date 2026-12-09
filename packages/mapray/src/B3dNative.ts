import type { Vector3 } from "./GeoMath";
import type Ray from "./Ray";
import type { EmModule } from "./WasmTool";
import { cfa_assert } from "./util/assertion";


/**
 * b3dtile の wasm インスタンスを管理
 *
 * C++ のソースコードは packages/mapray/wasm/b3dtile/ にある。
 */
class B3dNative {

    private _emod: EmModule;

    // wasm とやり取りするための一時変数
    private _src_binary: Uint8Array | null;               // タイルデータ
    private _clip_result: B3dNative.ClipResult | null;    // クリッピング結果を受け取る関数
    private _ray_result: B3dNative.RayResult | null;      // レイ判定結果を受け取る関数


    /**
     * @param em_module  Emscripten モジュール
     */
    constructor( em_module: EmModule )
    {
        this._emod = em_module;

        this._src_binary  = null;
        this._clip_result = null;
        this._ray_result  = null;

        // 関数登録: Tile.hpp の binary_copy_func_t を参照
        const binary_copy = em_module.addFunction( (dst_begin: number) => {
            cfa_assert( this._src_binary !== null );
            this._emod.HEAPU8.set( this._src_binary, dst_begin );
            this._src_binary = null;
        }, "vi" );

        // 関数登録: Tile.hpp の clip_result_func_t を参照
        const clip_result = em_module.addFunction( (num_vertices: number, num_triangles: number, data: number) => {
            cfa_assert( this._clip_result !== null );
            this._clip_result.call( null, num_vertices, num_triangles, this._emod.HEAPU8.buffer, data );
            this._clip_result = null;
        }, "viii" );

        // 関数登録: Tile.hpp の ray_result_func_t を参照
        const ray_result = em_module.addFunction( (distance: number, id_0: number, id_1: number) => {
            cfa_assert( this._ray_result !== null );
            this._ray_result.call( null, distance, id_0, id_1 );
            this._ray_result = null;
        }, "vddd" );

        // b3dtile インスタンスを初期化
        em_module._initialize( binary_copy, clip_result, ray_result );
    }


    /**
     * バイナリデータを追加
     *
     * @param binary  タイルデータのバイナリデータ
     *
     * @return オブジェクトハンドル
     */
    addBinary( binary: Uint8Array ): number
    {
        this._src_binary = binary;  // 次の呼び出しから間接的に参照される
        return this._emod._tile_create( binary.byteLength );
    }


    /**
     * バイナリデータを消去
     *
     * @param handle  オブジェクトハンドル
     */
    removeBinary( handle: number ): void
    {
        this._emod._tile_destroy( handle );
    }


    /**
     * 子孫の最大深度を取得
     *
     * @see {@link B3dBinary.getDescendantDepth}
     */
    getDescendantDepth( handle: number, position: Vector3, limit: number ): number
    {
        const x = position[0];
        const y = position[1];
        const z = position[2];

        return this._emod._tile_get_descendant_depth( handle, x, y, z, limit );
    }


    /**
     * @see {@link B3dBinary.clip}
     *
     * @param handle  オブジェクトハンドル
     * @param origin  クリップ立方体の原点 (ALCS)
     * @param size  クリップ立方体の寸法 (ALCS)
     * @param options  読み込みオプション
     * @param fn_result  結果を受け取る関数
     */
    clip( handle: number,
          origin: Vector3,
          size: number,
          options: B3dNative.ClipOption | null,
          fn_result: B3dNative.ClipResult ): void
    {
        const x = origin[0];
        const y = origin[1];
        const z = origin[2];

        this._clip_result = fn_result;
        this._emod._tile_clip(
            handle, x, y, z, size,
            options?.load_custom_attribute     ?? false,
            options?.load_feature_id_attribute ?? false
        );
    }


    /**
     * ray, limit, rect_origin, rect_size は {@link B3dBinary.getRayIntersection} と同じ。
     *
     * @param handle  オブジェクトハンドル
     * @param fn_result  結果を受け取る関数
     */
    findRayDistance( handle: number,
                     ray: Ray, limit: number, rect_origin: Vector3, rect_size: number,
                     fn_result: B3dNative.RayResult ): void
    {
        this._ray_result = fn_result;

        this._emod._tile_find_ray_distance(
            handle,
            ray.position[0], ray.position[1], ray.position[2],
            ray.direction[0], ray.direction[1], ray.direction[2],
            limit,
            rect_origin[0], rect_origin[1], rect_origin[2], rect_size
        );
    }

}



namespace B3dNative {



/**
 * {@link B3dNative.clip} の読み込みオプション
 *
 * 各項目の意味は {@link B3dScene.Option} の同名の項目と同じ。
 */
export interface ClipOption {
    load_custom_attribute?: boolean;
    load_feature_id_attribute?: boolean;
}


/**
 * クリッピング結果を受け取る関数の型
 *
 * Tile.hpp の clip_result_func_t に対応する関数である。
 * ただし、データの先頭へのポインタは buffer と byte_offset で表現している。
 */
export type ClipResult = ( num_vertices: number,
                           num_triangles: number,
                           buffer: ArrayBuffer,
                           byte_offset: number ) => void;


/**
 * レイ判定結果を受け取る関数の型
 *
 * Tile.hpp の ray_result_func_t に対応する関数である。
 */
export type RayResult = ( distance: number,
                          id_0: number,
                          id_1: number ) => void;



} // namespace B3dNative



export default B3dNative;
