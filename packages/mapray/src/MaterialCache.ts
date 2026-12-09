import type SurfaceMaterial from "./SurfaceMaterial";
import type WireframeMaterial from "./WireframeMaterial";
import type ContourSurfaceMaterial from "./ContourSurfaceMaterial";
import type PinMaterial from "./PinMaterial";
import type TextMaterial from "./TextMaterial";
import type SimpleTextMaterial from "./SimpleTextMaterial";
import type ImageIconMaterial from "./ImageIconMaterial";
import type PolygonMaterial from "./PolygonMaterial";
import type FlatColorMaterial from "./FlatColorMaterial";


/**
 * Viewer ごとに 1 つ作り、地表・レイヤー・エンティティの間で共有するマテリアル
 *
 * 各フィールドは最初に必要とした側が `??=` で作る。破棄は Viewer がまとめて行う。
 * @internal
 */
class MaterialCache {

    surface_material?: SurfaceMaterial;
    surface_pick_material?: SurfaceMaterial;
    surface_night_material?: SurfaceMaterial;
    surface_ground_space_material?: SurfaceMaterial;
    surface_ground_atmosphere_material?: SurfaceMaterial;
    translucent_surface_material?: SurfaceMaterial;
    wireframe_material?: WireframeMaterial;
    contour_surface_material?: ContourSurfaceMaterial;

    pin_material?: PinMaterial;
    pin_pick_material?: PinMaterial;
    text_material?: TextMaterial;
    text_pick_material?: TextMaterial;
    simple_text_material?: SimpleTextMaterial;
    simple_text_pick_material?: SimpleTextMaterial;
    image_icon_material?: ImageIconMaterial;
    image_icon_pick_material?: ImageIconMaterial;
    polygon_material?: PolygonMaterial;
    polygon_pick_material?: PolygonMaterial;
    flat_color_material?: FlatColorMaterial;


    /**
     * 作られたマテリアルをすべて破棄する
     */
    dispose(): void
    {
        // フィールドを足したときに解放を書き忘れないよう、名前を挙げずに列挙して解放する
        const materials = this as unknown as Record<string, { dispose(): void } | undefined>;
        for ( const key of Object.keys( materials ) ) {
            materials[key]?.dispose();
            materials[key] = undefined;
        }
    }

}



export default MaterialCache;
