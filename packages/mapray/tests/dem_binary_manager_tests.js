import DemBinaryManager from "../dist/es/DemBinaryManager";
import { NanState } from "../dist/es/DemSampler";


/**
 * getDemLayerRepresentative が触るメンバだけを持つ層と管理者
 *
 * 本物の DemBinaryManager は Globe.Flake と DemLayerCollection が要るので、代わりに
 * prototype のメソッドをこの plain object に対して呼ぶ。
 */
function createManager( layers )
{
    return {
        getVisibleLayerIds: () => layers.map( ( _layer, id ) => id ),
        newBinaryLayer: id => layers[id],
    };
}


function createLayer( desc_nan_state, height_min, height_max, base_height )
{
    return {
        desc_nan_state,
        prevent_split: false,
        height_min,
        height_max,
        base_heights: [ base_height, base_height, base_height, base_height ],
    };
}


test( "DemBinaryManager.getDemLayerRepresentative returns height 0 when every visible layer is all NaN", () => {
    // ALL_NAN の層の範囲は使われないので、何が入っていても結果は変わらない
    const manager = createManager( [
        createLayer( NanState.ALL_NAN, 0, 0, NaN ),
        createLayer( NanState.ALL_NAN, 0, 0, NaN ),
    ] );

    const representative = DemBinaryManager.prototype.getDemLayerRepresentative.call( manager );

    expect( representative ).toEqual( { base_height: 0, height_min: 0, height_max: 0 } );
} );


test( "DemBinaryManager.getDemLayerRepresentative uses the layer that has data when another layer is all NaN", () => {
    const manager = createManager( [
        createLayer( NanState.NO_NAN, 100, 300, 200 ),
        createLayer( NanState.ALL_NAN, 0, 0, NaN ),
    ] );

    const representative = DemBinaryManager.prototype.getDemLayerRepresentative.call( manager );

    expect( representative ).toEqual( { base_height: 200, height_min: 100, height_max: 300 } );
} );
