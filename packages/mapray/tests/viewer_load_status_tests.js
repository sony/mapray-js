// Viewer.load_status の B3D と 3D Tiles の集計
import Viewer from "../dist/es/Viewer";
import B3dScene from "../dist/es/B3dScene";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";


/** getNumRequested() だけを持つシーン。集計はクラスで振り分けるので本物のプロトタイプを使う */
function createSceneStub( SceneClass, num_requested )
{
    const scene = Object.create( SceneClass.prototype );
    scene.getNumRequested = () => num_requested;
    return scene;
}


/** _updateLoadStatus() が読む private フィールドを直接置く */
function createViewerStub( scenes, splat_loading )
{
    const viewer = Object.create( Viewer.prototype );
    viewer._load_status = {};
    viewer._globe = { getNumRequested: () => 0 };
    viewer._tile_texture_cache = { getNumRequested: () => 0 };
    viewer._layers = { getNumRequested: () => 0 };
    viewer._b3d_collection = {
        getIterator() {
            const it_raw = scenes.values();
            const it = {
                value: null,
                next() {
                    const ito = it_raw.next();
                    this.value = ito.done ? null : ito.value;
                },
            };
            it.next();
            return it;
        },
    };
    viewer._point_cloud_collection = { length: 0 };
    viewer._scene = { num_entities: 0 };
    viewer._vectile_manager = undefined;
    viewer._gaussian_splat_collection = { getNumLoading: () => splat_loading };
    return viewer;
}


const MIXED_SCENES = [
    [ B3dScene, 2 ],
    [ Tiles3DScene, 5 ],
    [ B3dScene, 3 ],
    [ Tiles3DScene, 7 ],
];

const TILES3D_ONLY_SCENES = [
    [ Tiles3DScene, 4 ],
];


function loadStatusOf( scene_specs, splat_loading )
{
    const viewer = createViewerStub( scene_specs.map( ( [ SceneClass, n ] ) => createSceneStub( SceneClass, n ) ), splat_loading );
    viewer._updateLoadStatus();
    return viewer.load_status;
}


test.each( [
    // 状況, 項目, シーン, 読み込み中の Gaussian splat の数, 期待値
    [ "mixed scenes", "b3d_loading", MIXED_SCENES, 0, 5 ],
    [ "mixed scenes", "tiles3d_loading", MIXED_SCENES, 0, 12 ],
    [ "mixed scenes", "total_loading", MIXED_SCENES, 0, 17 ],
    [ "only 3D Tiles scenes", "b3d_loading", TILES3D_ONLY_SCENES, 0, 0 ],
    [ "only 3D Tiles scenes", "tiles3d_loading", TILES3D_ONLY_SCENES, 0, 4 ],
    [ "only 3D Tiles scenes", "total_loading", TILES3D_ONLY_SCENES, 0, 4 ],
    [ "Gaussian splats loading", "splat_loading", TILES3D_ONLY_SCENES, 2, 2 ],
    [ "Gaussian splats loading", "total_loading", TILES3D_ONLY_SCENES, 2, 6 ],
] )( "load_status with %s reports %s", ( _label, key, scene_specs, splat_loading, expected ) => {
    expect( loadStatusOf( scene_specs, splat_loading )[key] ).toBe( expected );
} );
