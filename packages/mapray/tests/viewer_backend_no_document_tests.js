/**
 * @jest-environment node
 */
import WebGL2Device from "../dist/es/gpu/webgl2/WebGL2Device";


// jest-environment-jsdom 30 では window.document を消せないため、document の無い環境は node 環境で再現する
// (Viewer は読み込み時に document を参照するので、Viewer.isBackendSupported が使う WebGL2Device を直接確かめる)
test( "WebGL2 is unsupported where there is no document", () => {
    expect( WebGL2Device.isSupported() ).toBe( false );
} );
