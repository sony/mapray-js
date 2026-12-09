// Viewer の初期化 (init) は非同期で、new Viewer が戻った後に走る。その間に利用者が
// 設定した値を、init で大気・太陽・月の可視化が後から上書きしないこと ("last set wins")。
//
// Viewer の constructor は `ParameterRouting.connectViewer` を同期で呼び、init() で
// 各 Visualizer と Atmosphere の init を呼ぶ。ここではその順序をスタブ viewer で再現する。
// 書き込み順の網羅は parameter_ownership_tests.js。
import Atmosphere from "../dist/es/Atmosphere";
import AtmosphereLUT from "../dist/es/AtmosphereLUT";
import Mesh from "../dist/es/Mesh";
import RenderEffects from "../dist/es/RenderEffects";
import Moon from "../dist/es/Moon";
import Sun from "../dist/es/Sun";
import SunVisualizer from "../dist/es/SunVisualizer";
import MoonVisualizer from "../dist/es/MoonVisualizer";
import * as ParameterRouting from "../dist/es/ParameterRouting";
import Viewer from "../dist/es/Viewer";
import GLEnv from "../dist/es/GLEnv";
import DeviceProfile from "../dist/es/DeviceProfile";
import WebGPUDevice from "../dist/es/gpu/webgpu/WebGPUDevice";

jest.mock( "../dist/es/AtmosphereLUT" );
jest.mock( "../dist/es/Mesh" );
jest.mock( "../dist/es/SkyMaterial" );
jest.mock( "../dist/es/SunMaterial" );
jest.mock( "../dist/es/MoonMaterial" );


function createStubViewer( render_effects = new RenderEffects() ) {
    return {
        glenv: { supports_hdr_render_target: true, context: {} },
        render_effects,
        sun: new Sun(),
        moon: new Moon(),
    };
}


describe( "Atmosphere attach / init order", () => {

    test( "values set after new Viewer survive the asynchronous init", () => {
        const atmosphere = new Atmosphere();
        atmosphere.applyPreset( { tonemap_mode: "exponential", moon_illuminance: 0.2 } );

        const viewer = createStubViewer();
        // Viewer constructor
        ParameterRouting.connectViewer( viewer, { atmosphere } );
        expect( viewer.render_effects.tonemap_mode ).toBe( "exponential" );
        expect( viewer.moon.illuminance ).toBeCloseTo( 0.2 );

        // 利用者が new Viewer の直後に設定
        viewer.render_effects.setTonemapMode( "aces" );
        viewer.moon.setIlluminance( 0.7 );

        // Viewer.init (非同期)
        atmosphere.init( viewer );

        expect( viewer.render_effects.tonemap_mode ).toBe( "aces" );
        expect( viewer.moon.illuminance ).toBeCloseTo( 0.7 );
    } );

    test( "the moon is not overwritten when the atmosphere never set it while detached", () => {
        const atmosphere = new Atmosphere();
        // 月以外は書いておき、保留が実際に流れたことを確かめる。
        atmosphere.applyPreset( { tonemap_mode: "exponential" } );
        const viewer = createStubViewer();
        viewer.moon.setIlluminance( 0.4 );
        ParameterRouting.connectViewer( viewer, { atmosphere } );
        atmosphere.init( viewer );
        expect( viewer.render_effects.tonemap_mode ).toBe( "exponential" );
        expect( viewer.moon.illuminance ).toBeCloseTo( 0.4 );
    } );

    test( "setters after attach reach the viewer directly", () => {
        const atmosphere = new Atmosphere();
        const viewer = createStubViewer();
        ParameterRouting.connectViewer( viewer, { atmosphere } );
        atmosphere.applyPreset( { moon_illuminance: 0.3, tonemap_mode: "exponential" } );
        expect( viewer.moon.illuminance ).toBeCloseTo( 0.3 );
        expect( viewer.render_effects.tonemap_mode ).toBe( "exponential" );
    } );

    test( "init without attach (direct call) still applies the pending tonemap", () => {
        const atmosphere = new Atmosphere();
        atmosphere.applyPreset( { tonemap_mode: "exponential" } );
        const viewer = createStubViewer();
        atmosphere.init( viewer );
        expect( viewer.render_effects.tonemap_mode ).toBe( "exponential" );
    } );

    test( "destroy() detaches from the viewer and does not carry the old viewer's moon over", () => {
        // 月光は破棄した Viewer の Moon に属する。手元へ写すと Atmosphere が 2 つ目の置き場になる。
        const atmosphere = new Atmosphere();
        const first = createStubViewer();
        ParameterRouting.connectViewer( first, { atmosphere } );
        atmosphere.init( first );
        first.moon.setIlluminance( 0.9 );
        atmosphere.destroy();

        expect( atmosphere._viewer ).toBeUndefined();
        expect( atmosphere.moon_illuminance ).toBeCloseTo( Moon.DEFAULT_ILLUMINANCE );

        const second = createStubViewer();
        ParameterRouting.connectViewer( second, { atmosphere } );
        expect( second.moon.illuminance ).toBeCloseTo( Moon.DEFAULT_ILLUMINANCE );
    } );

    test( "writes made between destroy() and the next viewer reach that viewer", () => {
        const atmosphere = new Atmosphere();
        const first = createStubViewer();
        ParameterRouting.connectViewer( first, { atmosphere } );
        atmosphere.destroy();
        atmosphere.applyPreset( { tonemap_mode: "exponential", moon_illuminance: 0.3 } );
        expect( first.render_effects.tonemap_mode ).toBe( "aces" );

        const second = createStubViewer();
        ParameterRouting.connectViewer( second, { atmosphere } );
        expect( second.render_effects.tonemap_mode ).toBe( "exponential" );
        expect( second.moon.illuminance ).toBeCloseTo( 0.3 );
    } );

    test( "destroy() before init() also detaches", () => {
        const atmosphere = new Atmosphere();
        const viewer = createStubViewer();
        atmosphere.attach( viewer );
        atmosphere.destroy();
        expect( atmosphere._viewer ).toBeUndefined();
    } );

    test( "a second live viewer throws and keeps the first", () => {
        const atmosphere = new Atmosphere();
        const first = createStubViewer();
        const second = createStubViewer();
        atmosphere.attach( first );
        AtmosphereLUT.mockClear();

        expect( () => atmosphere.checkAttachable( second ) ).toThrow( Error );
        expect( () => atmosphere.attach( second ) ).toThrow( Error );
        expect( () => atmosphere.init( second ) ).toThrow( Error );

        expect( atmosphere._viewer ).toBe( first );
        expect( AtmosphereLUT ).not.toHaveBeenCalled();
    } );

    test( "an initialized atmosphere throws for a second live viewer and keeps its state", () => {
        const atmosphere = new Atmosphere();
        const first = createStubViewer();
        const second = createStubViewer();
        atmosphere.attach( first );
        atmosphere.init( first );
        const lut = atmosphere._lut;
        AtmosphereLUT.mockClear();

        expect( () => atmosphere.init( second ) ).toThrow( /^Atmosphere is already attached/ );

        expect( atmosphere._viewer ).toBe( first );
        expect( atmosphere._glenv ).toBe( first.glenv );
        expect( atmosphere._lut ).toBe( lut );
        expect( AtmosphereLUT ).not.toHaveBeenCalled();
    } );

} );


describe( "Sun / Moon visualizer setters before init", () => {

    test( "values set before new Viewer reach the sun and moon at construction, not at init", () => {
        const sun_visualizer = new SunVisualizer();
        const moon_visualizer = new MoonVisualizer( "moon.jpg" );
        sun_visualizer.setGlowIntensity( 3.0 );
        moon_visualizer.setGlowIntensity( 2.0 );

        const viewer = createStubViewer();
        ParameterRouting.connectViewer( viewer, { sun_visualizer, moon_visualizer } );
        expect( viewer.sun.glow_intensity ).toBeCloseTo( 3.0 );
        expect( viewer.moon.glow_intensity ).toBeCloseTo( 2.0 );

        // 利用者が new Viewer の直後に持ち主へ直接設定した値を init が上書きしない。
        viewer.sun.setGlowIntensity( 1.5 );
        viewer.moon.setGlowIntensity( 0.1 );
        sun_visualizer.init( viewer );
        moon_visualizer.init( viewer );
        expect( viewer.sun.glow_intensity ).toBeCloseTo( 1.5 );
        expect( viewer.moon.glow_intensity ).toBeCloseTo( 0.1 );
    } );

    test( "SunVisualizer.setGlowIntensity before a direct init (without new Viewer) is applied at init", () => {
        const visualizer = new SunVisualizer();
        expect( () => visualizer.setGlowIntensity( 2.0 ) ).not.toThrow();

        const viewer = createStubViewer();
        visualizer.init( viewer );
        expect( viewer.sun.glow_intensity ).toBeCloseTo( 2.0 );
    } );

    test( "MoonVisualizer.setGlowIntensity before a direct init (without new Viewer) is applied at init", () => {
        const visualizer = new MoonVisualizer( "moon.jpg" );
        expect( () => visualizer.setGlowIntensity( 2.0 ) ).not.toThrow();

        const viewer = createStubViewer();
        visualizer.init( viewer );
        expect( viewer.moon.glow_intensity ).toBeCloseTo( 2.0 );
    } );

    test( "a visualizer without pending values leaves the sun and moon alone", () => {
        const viewer = createStubViewer();
        viewer.sun.setGlowIntensity( 1.5 );
        viewer.moon.setGlowIntensity( 0.2 );
        new SunVisualizer().init( viewer );
        new MoonVisualizer( "moon.jpg" ).init( viewer );
        expect( viewer.sun.glow_intensity ).toBeCloseTo( 1.5 );
        expect( viewer.moon.glow_intensity ).toBeCloseTo( 0.2 );
    } );

} );


// WebGPU のデバイスは init で非同期に付く。構築子の中でデバイスを読むと、GLEnv.device が例外を投げて new Viewer が失敗する
describe( "WebGPU device attach order", () => {

    afterEach( () => {
        jest.restoreAllMocks();
    } );

    test( "new Viewer on WebGPU builds the tile texture cache and the device capabilities without reading the device", () => {
        jest.spyOn( WebGPUDevice, "create" ).mockReturnValue( new Promise( () => {} ) );
        const device_reads = jest.spyOn( GLEnv.prototype, "device", "get" );
        const container = document.createElement( "div" );
        document.body.appendChild( container );

        const viewer = new Viewer( container, { backend: Viewer.Backend.WEBGPU } );

        expect( viewer.glenv.has_device ).toBe( false );
        expect( device_reads ).not.toHaveBeenCalled();
        expect( viewer.tile_texture_cache ).toBeDefined();
        // デバイスを渡さないときの判定 (UA だけ)
        expect( viewer.device_capabilities ).toEqual( DeviceProfile.detectCapabilities() );
        container.remove();
    } );

} );
