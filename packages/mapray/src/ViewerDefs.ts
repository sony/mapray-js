import { Enum, type EnumType } from "./util/type";
import GeoMath, { Vector3 } from "./GeoMath";


/**
 * @enum
 * 表示対象の列挙型
 *
 * {@link Viewer.setVisibility} や {@link Viewer.getVisibility} などで利用される型である。
 *
 * @see {@link PickResult | PickResult.category}
 */
export const Category = Enum({
    /** 地表 (レイヤーも含む) */
    GROUND: "ground",
    /** エンティティ */
    ENTITY: "entity",
    /** 点群 */
    POINT_CLOUD: "point-cloud",
    /**
     * B3D シーン ({@link mapray.B3dScene})
     *
     * 3D Tiles ({@link mapray.Tiles3DScene}) は {@link TILES_3D} で扱う。
     */
    B3D_SCENE: "b3d-scene",
    /**
     * 3D Tiles シーン ({@link mapray.Tiles3DScene})
     * @see {@link B3dCollection.createTiles3DScene}
     */
    TILES_3D: "tiles-3d",
    /**
     * ベクトルタイル
     * @see {@link Viewer.setVectileManager},
     *      {@link Viewer.vectile_manager}
     */
    VECTILE: "vectile",
    /**
     * シーングラフのノード ({@link mapray.Node})
     *
     * 表示・ピックとも {@link ENTITY} とは独立に扱う。{@link ENTITY} を非表示にしたり
     * ピックから除外したりしても、ノードは描画され、ピックされる。
     */
    NODE: "node",
    /**
     * アプリケーションの GPU レイヤー (WebGPU バックエンドのみ。WebGL2 では登録されず、警告のログが出る)
     *
     * @see {@link Viewer.addGpuLayer}
     *
     * @experimental
     */
    GPU_LAYER: "gpu-layer",
    /**
     * 3D Gaussian Splatting のデータ ({@link mapray.GaussianSplat}。WebGPU バックエンドのみ)
     *
     * @see {@link Viewer.gaussian_splat_collection}
     *
     * @experimental
     */
    GAUSSIAN_SPLAT: "gaussian-splat",
});

/** @hidden */
export type Category = EnumType<typeof Category>;


/**
 * @enum
 * レンダリングモードの列挙型
 *
 * {@link Viewer.constructor} の `options.render_mode` パラメータ、または
 * {@link Viewer.render_mode} プロパティに指定する値の型である。
 */
export const RenderMode = Enum({
    /** ポリゴン面 (既定値) */
    SURFACE: "surface",
    /** ワイヤーフレーム */
    WIREFRAME: "wireframe",
});

/** @hidden */
export type RenderMode = EnumType<typeof RenderMode>;


/**
 * 北側と南側の極地に関するオプションの型
 *
 * @see {@link Option.pole}, {@link Viewer.constructor}, {@link PoleInfo}
 */
export interface PoleOption {
    /**
     * 北側極地の標高
     * @defaultValue 0.0
     */
    north_height?: number;

    /**
     * 南側極地の標高
     * @defaultValue 0.0
     */
    south_height?: number;

    /**
     * 北側極地の表示色
     * @defaultValue `[0.8, 0.8, 0.8]`
     */
    north_color?: Vector3;

    /**
     * 南側極地の表示色
     * @defaultValue `[0.8, 0.8, 0.8]`
     */
    south_color?: Vector3;
}


/**
 * 北側と南側の極地に関する情報
 *
 * 各プロパティの意味は {@link PoleOption} の同名のプロパティの説明を参照
 * のこと。
 *
 * @see {@link Viewer.setPole}, {@link PoleOption}
 */
export class PoleInfo {

    readonly enabled: boolean;
    readonly north_height: number;
    readonly south_height: number;
    readonly north_color: Vector3;
    readonly south_color: Vector3;

    /** @internal */
    constructor( options?: PoleOption )
    {
        const default_color: Vector3 = [0.8, 0.8, 0.8];

        this.enabled      = !!options;
        this.north_height = options?.north_height ?? 0.0;
        this.south_height = options?.south_height ?? 0.0;
        this.north_color  = GeoMath.createVector3( options?.north_color ?? default_color );
        this.south_color  = GeoMath.createVector3( options?.south_color ?? default_color );
    }

    /** @internal */
    imageEquals( info: PoleInfo ): boolean
    {
        if ( !this.enabled || !info.enabled ) {
            return this.enabled === info.enabled;
        }
        const n0 = this.north_color, n1 = info.north_color;
        const s0 = this.south_color, s1 = info.south_color;
        return (
            n0[0] === n1[0] && n0[1] === n1[1] && n0[2] === n1[2] &&
            s0[0] === s1[0] && s0[1] === s1[1] && s0[2] === s1[2]
        );
    }

    /** @internal */
    demEquals( info: PoleInfo ): boolean
    {
        if ( !this.enabled || !info.enabled ) {
            return this.enabled === info.enabled;
        }
        return this.north_height === info.north_height && this.south_height === info.south_height;
    }
}


/**
 * パスがエンコーダへ積んだ描画と、積めなかった描画の数
 *
 * 積めなかった描画は、点群では GL を直接呼ぶ描画で描き、エンティティでは描かない。
 *
 * @internal
 */
export type DrawCounts = { encoded: number, immediate: number };
