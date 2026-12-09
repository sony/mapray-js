import PointCloud from "../dist/es/PointCloud";
import { flushMicrotasks } from "./helpers/async";


// PointCloud のコンストラクタは Viewer / WebGL マテリアル生成 / Box 生成を伴い、
// jsdom 上でのフル生成は現実的でない。setMaterial が触れるのは _material だけなので、
// PointCloud.prototype をプロトタイプに持つ最小限のダミーオブジェクトで検証する。

function newFakeMaterial( option = {} )
{
    const material = {
        attached: [],
        detached: [],
        // _detach の同期部分が走った時点で点群が返していたマテリアル
        material_seen_on_detach: [],
        _attach: async point_cloud => {
            material.attached.push( point_cloud );
            if ( option.attach_error ) {
                throw option.attach_error;
            }
        },
        _detach: async point_cloud => {
            material.detached.push( point_cloud );
            material.material_seen_on_detach.push( point_cloud.getMaterial() );
            if ( option.detach_error ) {
                throw option.detach_error;
            }
        },
    };
    return material;
}


function newFakeTarget( material )
{
    const target = Object.create( PointCloud.prototype );
    target._material = material;
    // WebGL2 では継承したマテリアルも設定できる (ダミーのマテリアルは内蔵と見なされない)
    target._glenv = { assertWebGL2Only: () => {} };
    return target;
}


test( "setMaterial detaches the previous material and attaches the new one", () => {
    const first  = newFakeMaterial();
    const second = newFakeMaterial();
    const t = newFakeTarget( first );
    t.setMaterial( second );
    expect( first.detached ).toEqual( [ t ] );
    expect( second.attached ).toEqual( [ t ] );
    expect( t.getMaterial() ).toBe( second );
} );


test( "setMaterial detaches on every replacement, not only the first", () => {
    const first  = newFakeMaterial();
    const second = newFakeMaterial();
    const third  = newFakeMaterial();
    const t = newFakeTarget( first );
    t.setMaterial( second );
    t.setMaterial( third );
    expect( second.detached ).toEqual( [ t ] );
    expect( third.attached ).toEqual( [ t ] );
} );


test( "on_detach still sees the previous material through getMaterial", () => {
    const first  = newFakeMaterial();
    const second = newFakeMaterial();
    const t = newFakeTarget( first );
    t.setMaterial( second );
    expect( first.material_seen_on_detach ).toEqual( [ first ] );
} );


test( "setMaterial reports hook failures instead of leaving them unhandled", async () => {
    const first  = newFakeMaterial( { detach_error: new Error( "on_detach failed" ) } );
    const second = newFakeMaterial( { attach_error: new Error( "on_attach failed" ) } );
    const t = newFakeTarget( first );
    const spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    t.setMaterial( second );
    await flushMicrotasks();
    expect( spy.mock.calls.map( args => args[0].message ) ).toEqual( [ "on_detach failed", "on_attach failed" ] );
    spy.mockRestore();
    expect( t.getMaterial() ).toBe( second );
} );
