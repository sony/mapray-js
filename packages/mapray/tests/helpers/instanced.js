import InstancedMeshNode from "../../dist/es/InstancedMeshNode";
import PbrMaterial from "../../dist/es/PbrMaterial";


/**
 * 幾何誤差 0 のレベルを 1 つ持ち、その部品が mesh (既定は 1 m の箱) 1 つの InstancedMeshNode
 *
 * part は部品の残りのフィールド (material・material_hook・cast_shadows・transform) を上書きする。
 */
export function singlePartNode( scene, capacity, part = {} )
{
    const mesh = part.mesh ?? scene.createBoxMesh();
    return new InstancedMeshNode( capacity, { levels: [ { geometric_error: 0, parts: [ { mesh, material: new PbrMaterial(), ...part } ] } ] } );
}
