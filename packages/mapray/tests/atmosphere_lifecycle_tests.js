import Atmosphere from "../dist/es/Atmosphere";
import AtmosphereLUT from "../dist/es/AtmosphereLUT";
import * as AtmosphereLighting from "../dist/es/AtmosphereLighting";
import Mesh from "../dist/es/Mesh";
import SkyMaterial from "../dist/es/SkyMaterial";


// Atmosphere.destroy() が Viewer 破棄経路から呼ばれておらず、init() にも
// 再入ガードが無いと、AtmosphereLUT の fp16 FBO 5〜7 枚 (+ sky mesh) が
// Viewer を作り直すたびに GPU に残留リークする。
//
// AtmosphereLUT / Mesh は実 GL コンテキストが無いと構築できないため自動モック化し、
// 「何回構築されたか」「dispose が何回呼ばれたか」だけを実 GL 抜きで検証する。
// SkyMaterial も実 GL が要るので同じく自動モック化する。

jest.mock( "../dist/es/AtmosphereLUT" );
jest.mock( "../dist/es/Mesh" );
jest.mock( "../dist/es/SkyMaterial" );


function createStubViewer( { supports_hdr_render_target = true } = {} ) {
    return {
        glenv: { supports_hdr_render_target },
        material_cache: {},
        // hdr_mode AUTO (大気の要求に従う)
        render_effects: { setTonemapMode: jest.fn(), __isPipelineRequired: required => required },
    };
}


beforeEach( () => {
    AtmosphereLUT.mockClear();
    Mesh.mockClear();
    SkyMaterial.mockClear();
} );


test( "init() constructs exactly one AtmosphereLUT and one sky Mesh", () => {
    const atmosphere = new Atmosphere();
    atmosphere.init( createStubViewer() );

    expect( AtmosphereLUT ).toHaveBeenCalledTimes( 1 );
    expect( Mesh ).toHaveBeenCalledTimes( 1 );
} );


test( "a second init() call on an already-initialized instance is a no-op", () => {
    const atmosphere = new Atmosphere();
    const viewer = createStubViewer();

    atmosphere.init( viewer );
    atmosphere.init( viewer );

    // 二重 init のたびに LUT/mesh を作り直すと fp16 FBO がリークする。
    expect( AtmosphereLUT ).toHaveBeenCalledTimes( 1 );
    expect( Mesh ).toHaveBeenCalledTimes( 1 );
} );


test( "destroy() disposes the LUT, the sky mesh and the sky materials", () => {
    const atmosphere = new Atmosphere();

    atmosphere.init( createStubViewer() );
    atmosphere.destroy();

    const lut_instance = AtmosphereLUT.mock.instances[0];
    const mesh_instance = Mesh.mock.instances[0];

    expect( lut_instance.dispose ).toHaveBeenCalledTimes( 1 );
    expect( mesh_instance.dispose ).toHaveBeenCalledTimes( 1 );
    // 大気内・宇宙視点それぞれの空とマスク
    expect( SkyMaterial.mock.instances ).toHaveLength( 4 );
    for ( const material of SkyMaterial.mock.instances ) {
        expect( material.dispose ).toHaveBeenCalledTimes( 1 );
    }
} );


test( "destroy() called twice does not double-dispose (idempotent)", () => {
    const atmosphere = new Atmosphere();
    const viewer = createStubViewer();

    atmosphere.init( viewer );
    atmosphere.destroy();
    atmosphere.destroy();

    const lut_instance = AtmosphereLUT.mock.instances[0];
    const mesh_instance = Mesh.mock.instances[0];

    expect( lut_instance.dispose ).toHaveBeenCalledTimes( 1 );
    expect( mesh_instance.dispose ).toHaveBeenCalledTimes( 1 );
} );


test( "destroy() before init() is a safe no-op and does not throw", () => {
    const atmosphere = new Atmosphere();

    expect( () => atmosphere.destroy() ).not.toThrow();
    expect( AtmosphereLUT ).toHaveBeenCalledTimes( 0 );
    expect( Mesh ).toHaveBeenCalledTimes( 0 );
} );


test( "init() after destroy() re-creates the LUT and mesh (reuse pattern)", () => {
    const atmosphere = new Atmosphere();
    const viewer = createStubViewer();

    atmosphere.init( viewer );
    atmosphere.destroy();

    // Viewer を作り直して再接続する状況を模す。destroy() 後の再 init は
    // サポートされる再利用パターン (JSDoc 参照)。
    const viewer2 = createStubViewer();
    atmosphere.init( viewer2 );

    expect( AtmosphereLUT ).toHaveBeenCalledTimes( 2 );
    expect( Mesh ).toHaveBeenCalledTimes( 2 );

    const second_lut_instance = AtmosphereLUT.mock.instances[1];
    const second_mesh_instance = Mesh.mock.instances[1];
    atmosphere.destroy();
    expect( second_lut_instance.dispose ).toHaveBeenCalledTimes( 1 );
    expect( second_mesh_instance.dispose ).toHaveBeenCalledTimes( 1 );
} );


// --- RGBA16F を描画できない環境での縮退 ---------------------------
//
// EXT_color_buffer_float も EXT_color_buffer_half_float も無い環境では LUT の
// fp16 FBO が framebuffer-incomplete になり、大気は描画できない。落とさずに
// 「空と大気ライティングだけ消して地図は出す」へ縮退することを、GLEnv のフラグを
// 偽装して検証する。

// 実 GL を持たないダミー。_draw() がガードを抜けた場合だけ参照され TypeError になるので、
// 「空を描こうとしたか」の検出器として使う。
const DUMMY_RENDER_STAGE = {};
const IDENTITY = new Float64Array( [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1 ] );


test( "init() skips the LUT when no float colour buffer extension is available", () => {
    const atmosphere = new Atmosphere();

    atmosphere.init( createStubViewer( { supports_hdr_render_target: false } ) );

    // fp16 FBO を作ろうとしないこと。空メッシュとマテリアルは用意する
    // （environment_enabled を後から見る経路と構造を揃えるため）。
    expect( AtmosphereLUT ).toHaveBeenCalledTimes( 0 );
    expect( Mesh ).toHaveBeenCalledTimes( 1 );
} );


test( "a second init() is still a no-op when the LUT was skipped", () => {
    const atmosphere = new Atmosphere();
    const viewer = createStubViewer( { supports_hdr_render_target: false } );

    atmosphere.init( viewer );
    atmosphere.init( viewer );

    // 再入ガードが _lut の有無ではなく初期化済みフラグで効いていること
    // （LUT を作らない縮退時に空メッシュが二重生成されるのを防ぐ）。
    expect( Mesh ).toHaveBeenCalledTimes( 1 );
} );


test( "destroy() after a skipped LUT disposes the mesh without throwing", () => {
    const atmosphere = new Atmosphere();

    atmosphere.init( createStubViewer( { supports_hdr_render_target: false } ) );
    expect( () => atmosphere.destroy() ).not.toThrow();
    expect( Mesh.mock.instances[0].dispose ).toHaveBeenCalledTimes( 1 );
} );


test( "the atmosphere reports every render feature disabled without a float colour buffer", () => {
    const atmosphere = new Atmosphere();
    atmosphere.init( createStubViewer( { supports_hdr_render_target: false } ) );

    // Viewer はこれらを見て HDR パイプラインを張らず canvas 直描画 (LDR) にフォールバックする。
    expect( atmosphere.isEnvironmentActive() ).toBe( false );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( false );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( false );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
    expect( atmosphere.getEffectiveAerialBlend() ).toBe( 0.0 );
} );


test( "the same atmosphere reports every render feature enabled with a float colour buffer", () => {
    const atmosphere = new Atmosphere();
    atmosphere.init( createStubViewer( { supports_hdr_render_target: true } ) );

    // 縮退が拡張の有無だけで起きていること（既定設定では全部 true）を対で押さえる。
    expect( atmosphere.isEnvironmentActive() ).toBe( true );
    expect( AtmosphereLighting.isAtmosphereLightingEnabled( atmosphere ) ).toBe( true );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( true );
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( true );
} );


test( "selectGroundShader falls back to the non-scattering material without a float colour buffer", () => {
    const atmosphere = new Atmosphere();
    const viewer = createStubViewer( { supports_hdr_render_target: false } );
    viewer.material_cache.surface_ground_space_material = "space";
    viewer.material_cache.surface_ground_atmosphere_material = "atmosphere";
    atmosphere.init( viewer );

    // 大気 LUT テクスチャが存在しないので、地表は散乱なしの経路で描く。
    expect( atmosphere.selectGroundShader( IDENTITY ) ).toBe( "space" );
} );


test( "the sky is not drawn without a float colour buffer", () => {
    const degraded = new Atmosphere();
    degraded.init( createStubViewer( { supports_hdr_render_target: false } ) );

    // ガードを抜けると実 GL を持たない DUMMY_RENDER_STAGE を触って落ちる。
    expect( () => degraded.draw( DUMMY_RENDER_STAGE, IDENTITY, IDENTITY ) ).not.toThrow();
    expect( () => degraded.drawMask( DUMMY_RENDER_STAGE, IDENTITY, IDENTITY ) ).not.toThrow();

    // 対照: 拡張がある環境では同じ呼び出しがガードを抜けて描画へ進む
    // （＝上の not.toThrow がガードを本当に測っている証拠）。
    const normal = new Atmosphere();
    normal.init( createStubViewer( { supports_hdr_render_target: true } ) );
    expect( () => normal.draw( DUMMY_RENDER_STAGE, IDENTITY, IDENTITY ) ).toThrow();
} );


// --- 可視性 OFF の間は LUT を焼かない -------------------------
//
// setSkyVisibility(false) / setGroundVisibility(false) は絵を消すだけなので、ベイク側でも
// 見ないと Transmittance / Multi-Scattering / SkyView / 空気遠近のベイクが消費者ゼロのまま
// 毎フレーム走る。

function initializedAtmosphere() {
    const atmosphere = new Atmosphere();
    atmosphere.init( createStubViewer() );
    return { atmosphere, lut: AtmosphereLUT.mock.instances[0] };
}


test( "the LUT is baked while either the sky or the ground is visible", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.updateLUTWithMatrix( IDENTITY );
    atmosphere.setSkyVisibility( false );
    atmosphere.updateLUTWithMatrix( IDENTITY );  // 地表だけ可視。空気遠近が LUT を読む
    atmosphere.setSkyVisibility( true );
    atmosphere.setGroundVisibility( false );
    atmosphere.updateLUTWithMatrix( IDENTITY );  // 空だけ可視。SkyView が LUT を読む

    expect( lut.updateSkyViewLUTWithMatrix ).toHaveBeenCalledTimes( 3 );
} );


test( "the LUT bake stops while both the sky and the ground are hidden", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.setSkyVisibility( false );
    atmosphere.setGroundVisibility( false );
    atmosphere.updateLUTWithMatrix( IDENTITY );
    atmosphere.updateLUTWithMatrix( IDENTITY );

    expect( lut.updateSkyViewLUTWithMatrix ).not.toHaveBeenCalled();
    // 消費者が居ないので空気遠近も無効。残存テクスチャを合成しない。
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( false );
    expect( atmosphere.getEffectiveAerialBlend() ).toBe( 0.0 );
} );


test( "hiding both the sky and the ground stops every LUT bake like no atmosphere", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.setSkyVisibility( false );
    atmosphere.setGroundVisibility( false );
    atmosphere.updateLUTWithMatrix( IDENTITY );

    expect( lut.updateStaticLUT ).not.toHaveBeenCalled();
    expect( lut.updateSkyViewLUTWithMatrix ).not.toHaveBeenCalled();
} );


test( "the static (transmittance / multi-scattering) LUT keeps refreshing while both the sky and the ground are hidden with the environment on", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.setSkyVisibility( false );
    atmosphere.setGroundVisibility( false );
    atmosphere.setEnvironmentEnabled( true );
    atmosphere.updateLUTWithMatrix( IDENTITY );

    // 太陽の大気減光は sky/ground の可視性と無関係に Transmittance LUT を読むため、
    // SkyView 等の消費者がゼロでも軽量な静的 LUT は焼き続ける。
    expect( lut.updateStaticLUT ).toHaveBeenCalledTimes( 1 );
    // 一方、フレームごとの高コストな動的ベイク (SkyView/AP) は消費者が居ないので走らない。
    expect( lut.updateSkyViewLUTWithMatrix ).not.toHaveBeenCalled();
} );


test( "the LUT bake resumes when visibility comes back", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.setSkyVisibility( false );
    atmosphere.setGroundVisibility( false );
    atmosphere.updateLUTWithMatrix( IDENTITY );

    atmosphere.setSkyVisibility( true );
    atmosphere.updateLUTWithMatrix( IDENTITY );

    // 非表示の間に一度も焼いていなくても、再表示側の呼び出しで焼き直される
    // (AtmosphereLUT は未ベイク状態を _has_dynamic_lut_state で検出する)。
    expect( lut.updateSkyViewLUTWithMatrix ).toHaveBeenCalledTimes( 1 );
    expect( atmosphere.isAerialPerspectiveEnabled() ).toBe( true );
} );


// 環境シェーダー OFF では空も地表の大気表現も描かないので、LUT を 1 枚も焼かない。
// AtmosphereLUT はモックなので、ここで見るのは Atmosphere が LUT の更新を呼ぶかだけ
// (カメラの変化で焼き直すかの判定は atmosphere_lut_dynamic_update_tests.js)。

/** GOCS の x 方向へ offset_m だけ平行移動した view→GOCS 行列 */
function translatedView( offset_m ) {
    const m = new Float64Array( IDENTITY );
    m[12] = offset_m;
    return m;
}


test( "no LUT update is requested while the environment shader is disabled", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.setEnvironmentEnabled( false );
    for ( let i = 0; i < 5; ++i ) atmosphere.updateLUTWithMatrix( IDENTITY );

    expect( lut.updateSkyViewLUTWithMatrix ).not.toHaveBeenCalled();
    expect( lut.updateStaticLUT ).not.toHaveBeenCalled();
} );


test( "the LUT update is requested again with the current view once the environment shader is re-enabled", () => {
    const { atmosphere, lut } = initializedAtmosphere();

    atmosphere.setEnvironmentEnabled( false );
    atmosphere.updateLUTWithMatrix( translatedView( 1000.0 ) );
    atmosphere.setEnvironmentEnabled( true );
    atmosphere.updateLUTWithMatrix( translatedView( 2000.0 ) );

    expect( lut.updateSkyViewLUTWithMatrix ).toHaveBeenCalledTimes( 1 );
    expect( lut.updateSkyViewLUTWithMatrix.mock.calls[0][0] ).toEqual( translatedView( 2000.0 ) );
} );


test( "ground physical lighting stops while the ground is hidden even if the sky stays visible", () => {
    const { atmosphere } = initializedAtmosphere();

    atmosphere.setGroundVisibility( false );

    // 地表が見えない間は per-pixel の T_sun + Ψ_ms タップも払わない。
    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( false );
} );


test( "ground physical lighting resumes when the ground becomes visible again", () => {
    const { atmosphere } = initializedAtmosphere();

    atmosphere.setGroundVisibility( false );
    atmosphere.setGroundVisibility( true );

    expect( atmosphere.isGroundPhysicalLightingEnabled() ).toBe( true );
} );
