// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// 型エラーを期待する指示の行は、内部のクラスのメンバーや型が型定義に出ていないことを確かめる (出ると指示が余ってエラーになる)。

import mapray from "../../dist/es/@types/mapray";


/** Scene.createMesh と MeshNode の JSDoc どおり、メッシュを作ってノードに設定し、差し替えて破棄する。 */
export function buildAndReplace( scene: mapray.Scene, material: mapray.PbrMaterial ): mapray.MeshNode
{
    const triangle: mapray.ModelMesh = scene.createMesh( { vtype: "P", vertices: [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] } );
    const node = new mapray.MeshNode( triangle, material );
    const box = scene.createBoxMesh( { width: 2 } );
    node.setMesh( box );
    triangle.dispose();
    node.mesh.dispose();
    return node;
}


/** プリミティブの生成と、インスタンス描画の部品。 */
export function instancedParts( scene: mapray.Scene, material: mapray.PbrMaterial ): mapray.InstancedMeshNode
{
    const meshes: mapray.ModelMesh[] = [
        scene.createPlaneMesh(), scene.createSphereMesh(), scene.createCylinderMesh(),
        scene.createConeMesh(), scene.createTorusMesh(),
    ];
    const instanced = new mapray.InstancedMeshNode( 1 );
    instanced.addLevel( { geometric_error: 0, parts: meshes.map( mesh => ( { mesh, material } ) ) } );
    return instanced;
}


/** メッシュのクラス・GL の資源・初期化の型・内部のマテリアルは型定義から見えない (公開のメッシュの型は ModelMesh だけ)。 */
export function internalsAreHidden(): void
{
    // @ts-expect-error  メッシュのクラスは公開しない
    type MeshClass = import( "../../dist/es/@types/Mesh" ).default;
    // @ts-expect-error  Primitive.mesh は公開しない
    type PrimitiveMesh = import( "../../dist/es/@types/Primitive" ).default["mesh"];
    // @ts-expect-error  バッファの用途の列挙は公開しない
    type Target = import( "../../dist/es/@types/MeshBuffer" ).default.Target;
    // @ts-expect-error  初期化オブジェクトは公開しない
    type Initializer = import( "../../dist/es/@types/Mesh" ).default.Initializer;
    // @ts-expect-error  初期化のオプションは公開しない
    type IndexOption = import( "../../dist/es/@types/Mesh" ).IndexOption;
    // @ts-expect-error  描画モードの列挙は公開しない
    type DrawMode = import( "../../dist/es/@types/Mesh" ).default.DrawMode;
    // @ts-expect-error  要素型の列挙は公開しない
    type ComponentType = import( "../../dist/es/@types/Mesh" ).default.ComponentType;
    // @ts-expect-error  PBR の内部のマテリアルは公開しない
    mapray.ModelMaterial;
}
