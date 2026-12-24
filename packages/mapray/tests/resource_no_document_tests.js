/**
 * @jest-environment node
 */
import { URLResource } from "../dist/es/Resource";


// jest-environment-jsdom 30 では window.document を消せないため、document の無い環境 (Web Worker) は node 環境で再現する
const BASE = "https://good.example/data/tileset.json";


afterEach( () => {
    delete global.fetch;
    delete global.location;
} );


// fetch はワーカのスクリプトの url (location.href) を基準にする
test( "a scheme-only reference is judged against location.href when there is no document", async () => {
    global.location = { href: "http://localhost/" };
    global.fetch = jest.fn();
    const filter = jest.fn( () => false );
    const resource = new URLResource( BASE );
    resource.setFilter( filter );

    await expect( resource.loadSubResourceAsJson( "http:good.example/data/a.bin" ) ).rejects.toThrow();

    expect( filter ).toHaveBeenCalledWith( "http://localhost/good.example/data/a.bin" );
    expect( fetch ).not.toHaveBeenCalled();
} );
