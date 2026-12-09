import DeviceProfile from "../dist/es/DeviceProfile";
import LightShadow from "../dist/es/LightShadow";
import Viewer from "../dist/es/Viewer";
import CloudVisualizer from "../dist/es/CloudVisualizer";
import PMREMGenerator from "../dist/es/PMREMGenerator";
import B3dCollection from "../dist/es/B3dCollection";
import B3dScene from "../dist/es/B3dScene";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import RenderEffects from "../dist/es/RenderEffects";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createDeviceStub } from "./mocks/glenv-stub.js";


// --- ヘルパー ---------------------------------------------------------

/** UserAgent / maxTouchPoints を一時的に差し替えて fn を実行 */
function withNavigator( user_agent, max_touch_points, fn )
{
    Object.defineProperty( window.navigator, "userAgent", { value: user_agent, configurable: true } );
    Object.defineProperty( window.navigator, "maxTouchPoints", { value: max_touch_points, configurable: true } );
    try {
        return fn();
    }
    finally {
        delete window.navigator.userAgent;
        delete window.navigator.maxTouchPoints;
    }
}


const UA_IPHONE  = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
const UA_IPAD    = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
// iPadOS 13+ は Macintosh を名乗る (maxTouchPoints > 1 で判別)
const UA_IPADOS  = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
// Safari の版数 (Version/NN) は iPadOS の OS トークンと別物。iPad Pro 9.7 はこれが 16 のまま更新できない
const UA_IPADOS_SAFARI16 = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15";
const UA_IPADOS_SAFARI17 = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0";


/** DeviceProfile.autoDetect / detectCapabilities に渡す、GL のスタブの上の WebGL2 のデバイス */
function createDeviceMock( { max_units = 16, max_combined_units = 32, max_texture_size = 16384, has_s3tc = true } = {} )
{
    const stub = createGLStub( {
        max_texture_image_units:          max_units,
        max_combined_texture_image_units: max_combined_units,
        max_texture_size,
        extensions: has_s3tc ? { WEBGL_compressed_texture_s3tc: {} } : {},
    } );
    return createDeviceStub( stub.gl );
}


const ALL_BUILTIN_PROFILES = [
    DeviceProfile.IOS_MOBILE,
    DeviceProfile.IPAD_LOW,
    DeviceProfile.IPAD_STANDARD,
    DeviceProfile.IPAD_HIGH,
    DeviceProfile.DESKTOP_STANDARD,
    DeviceProfile.DESKTOP_ULTRA,
    DeviceProfile.MINIMAL,
];

const MIB = 1024 * 1024;


// --- 既製プロファイル -------------------------------------------------

// 自動判定は iPad の世代を見分けられないので、iOS には多数を占める現行の世代 (IPAD_STANDARD) を返す
test( "IOS_MOBILE has the values of IPAD_STANDARD as a separate object", () => {
    expect( DeviceProfile.IOS_MOBILE ).toEqual( DeviceProfile.IPAD_STANDARD );
    // 同じ参照だと、当てたプロファイルの名前を参照で引く側 (debug-viewer) が区別できない
    expect( DeviceProfile.IOS_MOBILE ).not.toBe( DeviceProfile.IPAD_STANDARD );
    expect( DeviceProfile.IOS_MOBILE.tiles3d ).not.toBe( DeviceProfile.IPAD_STANDARD.tiles3d );
    expect( DeviceProfile.IOS_MOBILE.pbr ).not.toBe( DeviceProfile.IPAD_STANDARD.pbr );
    expect( DeviceProfile.IOS_MOBILE.shadow ).not.toBe( DeviceProfile.IPAD_STANDARD.shadow );
} );


test( "IOS_MOBILE keeps PBR at standard, the shadow at low and the env map stride at 16", () => {
    const p = DeviceProfile.IOS_MOBILE;
    expect( p.pbr ).toEqual( { quality: "standard", env_map_stride: 16 } );      // iridescence (texunit 16-17) を抑止
    expect( p.shadow ).toEqual( { quality: "low", resolution: 1024 } );
} );


test.each( [ "IPAD_LOW", "IPAD_STANDARD", "IPAD_HIGH", "IOS_MOBILE", "DESKTOP_STANDARD", "DESKTOP_ULTRA", "MINIMAL" ] )( "%s is frozen including its nested settings", ( name ) => {
    const profile = DeviceProfile[name];
    expect( Object.isFrozen( profile ) ).toBe( true );
    for ( const key of [ "pbr", "punctual", "shadow", "tiles3d", "b3d", "terrain", "point_cloud", "scene_graph" ] ) {
        if ( profile[key] ) expect( Object.isFrozen( profile[key] ) ).toBe( true );
    }
    // 展開したコピーは書き換えられる
    const copy = { ...profile, tiles3d: { ...profile.tiles3d } };
    copy.tiles3d.sse_threshold = 1;
    expect( copy.tiles3d.sse_threshold ).toBe( 1 );
} );


test.each( [
    [ "pixel_ratio",              p => p.pixel_ratio,             "rises" ],
    [ "tiles3d.max_cache_bytes",  p => p.tiles3d.max_cache_bytes, "rises" ],
    [ "tiles3d.max_content_bytes", p => p.tiles3d.max_content_bytes, "rises" ],
    [ "tiles3d.sse_threshold",              p => p.tiles3d.sse_threshold,             "falls" ],
] )( "iPad tiers order %s so that it strictly %s from IPAD_LOW to IPAD_HIGH", ( _name, get, direction ) => {
    const { IPAD_LOW, IPAD_STANDARD, IPAD_HIGH } = DeviceProfile;
    const sign = direction === "rises" ? 1 : -1;
    expect( sign * ( get( IPAD_STANDARD ) - get( IPAD_LOW ) ) ).toBeGreaterThan( 0 );
    expect( sign * ( get( IPAD_HIGH ) - get( IPAD_STANDARD ) ) ).toBeGreaterThan( 0 );
} );


test( "iPad tiers cap tile textures at 1024", () => {
    // A16 の iPad 実機では 2048 にすると最初の視点でタブが落ちるかコンテキストが失われた
    expect( DeviceProfile.IPAD_LOW.tiles3d.max_texture_size ).toBe( 1024 );
    expect( DeviceProfile.IPAD_STANDARD.tiles3d.max_texture_size ).toBe( 1024 );
    expect( DeviceProfile.IPAD_HIGH.tiles3d.max_texture_size ).toBe( 1024 );
} );


test( "IPAD_HIGH raises the shadow resolution and the cloud quality above IPAD_STANDARD", () => {
    const p = DeviceProfile.IPAD_HIGH;
    expect( p.pbr ).toEqual( { quality: "standard", env_map_stride: 16 } );
    expect( p.shadow ).toEqual( { quality: "low", resolution: 2048 } );
    expect( p.cloud ).toBe( "medium" );
    expect( DeviceProfile.IPAD_STANDARD.shadow ).toEqual( { quality: "low", resolution: 1024 } );
    expect( DeviceProfile.IPAD_STANDARD.cloud ).toBe( "low" );
} );


test( "DESKTOP_STANDARD is medium and DESKTOP_ULTRA is high", () => {
    const s = DeviceProfile.DESKTOP_STANDARD;
    const u = DeviceProfile.DESKTOP_ULTRA;
    expect( [ s.atmosphere, s.post_process, s.water ] ).toEqual( [ "medium", "medium", "medium" ] );
    expect( [ u.atmosphere, u.post_process, u.water ] ).toEqual( [ "high", "high", "high" ] );
    expect( [ s.pbr.quality, u.pbr.quality ] ).toEqual( [ "full", "full" ] );
} );


test( "MINIMAL runs atmosphere, post-process and water at minimal", () => {
    const p = DeviceProfile.MINIMAL;
    expect( [ p.atmosphere, p.post_process, p.water ] ).toEqual( [ "minimal", "minimal", "minimal" ] );
    expect( p.pbr ).toEqual( { quality: "essential", env_map_stride: 16 } );
    expect( p.shadow ).toEqual( { quality: "low", resolution: 1024 } );
    expect( p.cloud ).toBe( "low" );
} );


test( "no built-in profile has a value that turns a feature off", () => {
    for ( const p of ALL_BUILTIN_PROFILES ) {
        expect( [ p.pbr.quality, p.pbr.env_map_stride, p.shadow.quality, p.cloud ] ).not.toContain( "off" );
        expect( Object.keys( p.punctual ) ).toEqual( [ "distance" ] );
    }
} );


test( "every built-in profile uses valid quality values", () => {
    const valid = [ "minimal", "low", "medium", "high" ];
    for ( const p of ALL_BUILTIN_PROFILES ) {
        expect( valid ).toContain( p.atmosphere );
        expect( valid ).toContain( p.post_process );
        expect( valid ).toContain( p.water );
    }
} );


// --- autoDetect -------------------------------------------------------

test( "autoDetect returns IOS_MOBILE for iPhone user agents", () => {
    const p = withNavigator( UA_IPHONE, 5, () => DeviceProfile.autoDetect() );
    expect( p ).toBe( DeviceProfile.IOS_MOBILE );
} );


// Safari は古い iPad と M シリーズの iPad を見分ける情報を出さないため、IPAD_HIGH は返さない
test( "autoDetect returns IOS_MOBILE for iPad user agents", () => {
    const p = withNavigator( UA_IPAD, 5, () => DeviceProfile.autoDetect( createDeviceMock() ) );
    expect( p ).toBe( DeviceProfile.IOS_MOBILE );
} );


test( "autoDetect detects iPadOS pretending to be a Mac via maxTouchPoints", () => {
    const p = withNavigator( UA_IPADOS, 5, () => DeviceProfile.autoDetect( createDeviceMock() ) );
    expect( p ).toBe( DeviceProfile.IOS_MOBILE );

    // タッチなしの本物の Mac は desktop
    const mac = withNavigator( UA_IPADOS, 0, () => DeviceProfile.autoDetect() );
    expect( mac ).toBe( DeviceProfile.DESKTOP_STANDARD );
} );


test( "autoDetect falls back to IOS_MOBILE when texture unit numbers 16/17 are unavailable", () => {
    const device = createDeviceMock( { max_combined_units: 16 } );
    const p = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect( device ) );
    expect( p ).toBe( DeviceProfile.IOS_MOBILE );
} );


test( "autoDetect suggests DESKTOP_STANDARD when texture unit numbers 20-24 are unavailable, since a profile does not turn lights off", () => {
    const device = createDeviceMock( { max_combined_units: 24 } );
    const p = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect( device ) );
    expect( p ).toBe( DeviceProfile.DESKTOP_STANDARD );
} );


test( "autoDetect treats a 16-sampler GPU with 32 combined units as a capable desktop", () => {
    // Apple M2 Pro (ANGLE Metal) の実測値。MAX_TEXTURE_IMAGE_UNITS=16 は GPU の強弱の指標にならない
    const device = createDeviceMock( { max_units: 16, max_combined_units: 32 } );
    const p = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect( device ) );
    expect( p ).toBe( DeviceProfile.DESKTOP_STANDARD );
} );


test( "autoDetect returns MINIMAL for very weak GPUs", () => {
    const device = createDeviceMock( { max_texture_size: 2048 } );
    const p = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect( device ) );
    expect( p ).toBe( DeviceProfile.MINIMAL );
} );


test( "autoDetect returns DESKTOP_STANDARD for capable desktop GPUs", () => {
    const device = createDeviceMock();
    const p = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect( device ) );
    expect( p ).toBe( DeviceProfile.DESKTOP_STANDARD );

    // GPU デバイスがない場合もユーザーエージェントから desktop と判定する。
    const no_device = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect() );
    expect( no_device ).toBe( DeviceProfile.DESKTOP_STANDARD );
} );


// --- detectCapabilities ----------------------------------------------

test( "autoDetect returns the same reference as detectCapabilities().suggested_profile", () => {
    const device = createDeviceMock();
    const profile = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.autoDetect( device ) );
    const caps     = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities( device ) );
    expect( caps.suggested_profile ).toBe( profile );
    expect( caps.suggested_profile ).toBe( DeviceProfile.DESKTOP_STANDARD );
} );


test( "detectCapabilities treats iPhone as weak with high confidence", () => {
    const caps = withNavigator( UA_IPHONE, 5, () => DeviceProfile.detectCapabilities() );
    expect( caps.tier ).toBe( DeviceProfile.Tier.WEAK );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.HIGH );
    expect( caps.evidence ).toEqual( [ DeviceProfile.Evidence.IOS ] );
    expect( caps.suggested_profile ).toBe( DeviceProfile.IOS_MOBILE );
} );


test( "detectCapabilities treats iPadOS stuck on Safari 16 as weak with low confidence and limits tiles3d", () => {
    const caps = withNavigator( UA_IPADOS_SAFARI16, 5, () => DeviceProfile.detectCapabilities() );
    expect( caps.tier ).toBe( DeviceProfile.Tier.WEAK );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.LOW );
    expect( caps.evidence ).toContain( DeviceProfile.Evidence.IOS_SAFARI_16_OR_OLDER );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.LIMITED );
    expect( caps.features.tiles3d.reasons ).toContain( DeviceProfile.Evidence.IOS_SAFARI_16_OR_OLDER );
    // 古い iPad と M シリーズを見分けられないため、現行の世代に合わせた IOS_MOBILE を返す
    expect( caps.suggested_profile ).toBe( DeviceProfile.IOS_MOBILE );
} );


test( "detectCapabilities does not treat iPadOS on Safari 17+ as weak", () => {
    const caps = withNavigator( UA_IPADOS_SAFARI17, 5, () => DeviceProfile.detectCapabilities() );
    expect( caps.tier ).not.toBe( DeviceProfile.Tier.WEAK );
    expect( caps.evidence ).toContain( DeviceProfile.Evidence.IOS_SAFARI_17_OR_NEWER );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.SUPPORTED );
    // Safari 版数では M シリーズも確定できないため、プロファイルは同じ IOS_MOBILE
    expect( caps.suggested_profile ).toBe( DeviceProfile.IOS_MOBILE );
} );


test( "detectCapabilities(null) treats a failed WebGL2 context request as unsupported", () => {
    const caps = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities( null ) );
    expect( caps.tier ).toBe( DeviceProfile.Tier.WEAK );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.HIGH );
    expect( caps.evidence ).toEqual( [ DeviceProfile.Evidence.WEBGL2_MISSING ] );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.UNSUPPORTED );
    expect( caps.features.tiles3d.reasons ).toEqual( [ DeviceProfile.Evidence.WEBGL2_MISSING ] );
} );


// WebGL2 の生成失敗は UA より確かなので、iOS の分岐より先に効く
test.each( [
    [ "iPhone", UA_IPHONE ],
    [ "iPad", UA_IPAD ],
    [ "iPadOS on Safari 17", UA_IPADOS_SAFARI17 ],
] )( "detectCapabilities(null) treats a failed WebGL2 context request on %s as unsupported", ( _label, user_agent ) => {
    const caps = withNavigator( user_agent, 5, () => DeviceProfile.detectCapabilities( null ) );
    expect( caps.tier ).toBe( DeviceProfile.Tier.WEAK );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.HIGH );
    expect( caps.evidence ).toEqual( [ DeviceProfile.Evidence.WEBGL2_MISSING ] );
    expect( caps.suggested_profile ).toBe( DeviceProfile.MINIMAL );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.UNSUPPORTED );
} );


test( "detectCapabilities marks tiles3d unsupported when MAX_TEXTURE_SIZE is below 4096", () => {
    const device = createDeviceMock( { max_texture_size: 2048 } );
    const caps = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities( device ) );
    expect( caps.tier ).toBe( DeviceProfile.Tier.WEAK );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.HIGH );
    expect( caps.evidence ).toContain( DeviceProfile.Evidence.MAX_TEXTURE_SIZE_BELOW_4096 );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.UNSUPPORTED );
} );


test( "detectCapabilities reports standard/supported with non-empty evidence for an ordinary desktop GPU", () => {
    // 20〜24 本しか無いテクスチャユニット (M2 Pro より下位の想定)。DESKTOP_STANDARD には乗るが根拠は残る
    const device = createDeviceMock( { max_combined_units: 24 } );
    const caps = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities( device ) );
    expect( caps.tier ).toBe( DeviceProfile.Tier.STANDARD );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.HIGH );
    expect( caps.evidence.length ).toBeGreaterThan( 0 );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.SUPPORTED );
    expect( caps.features.tiles3d.reasons ).toEqual( [] );
} );


test( "detectCapabilities reports empty evidence for a fully capable desktop GPU", () => {
    const device = createDeviceMock();
    const caps = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities( device ) );
    expect( caps.tier ).toBe( DeviceProfile.Tier.STANDARD );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.HIGH );
    expect( caps.evidence ).toEqual( [] );
} );


test( "detectCapabilities records no_s3tc without changing the tier", () => {
    const device = createDeviceMock( { has_s3tc: false } );
    const caps = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities( device ) );
    expect( caps.tier ).toBe( DeviceProfile.Tier.STANDARD );
    expect( caps.evidence ).toEqual( [ DeviceProfile.Evidence.NO_S3TC ] );
    expect( caps.features.tiles3d.status ).toBe( DeviceProfile.FeatureStatus.SUPPORTED );
} );


// iOS の Safari は S3TC を持たず ETC2 で圧縮する。iOS の分岐でも根拠に残す (ガイドの記載どおり)
test.each( [
    [ "an iPhone", UA_IPHONE, [ DeviceProfile.Evidence.IOS ] ],
    [ "an iPad with Safari 17", UA_IPADOS_SAFARI17, [ DeviceProfile.Evidence.IPAD, DeviceProfile.Evidence.IOS_SAFARI_17_OR_NEWER ] ],
    [ "an iPad with Safari 16", UA_IPADOS_SAFARI16, [ DeviceProfile.Evidence.IPAD, DeviceProfile.Evidence.IOS_SAFARI_16_OR_OLDER ] ],
] )( "detectCapabilities records no_s3tc on %s without changing the tier", ( _label, user_agent, ios_evidence ) => {
    const without_s3tc = withNavigator( user_agent, 5, () => DeviceProfile.detectCapabilities( createDeviceMock( { has_s3tc: false } ) ) );
    const with_s3tc = withNavigator( user_agent, 5, () => DeviceProfile.detectCapabilities( createDeviceMock() ) );
    expect( without_s3tc.evidence ).toEqual( [ ...ios_evidence, DeviceProfile.Evidence.NO_S3TC ] );
    expect( with_s3tc.evidence ).toEqual( ios_evidence );
    expect( without_s3tc.tier ).toBe( with_s3tc.tier );
} );


test( "detectCapabilities leaves no_s3tc out on an iPad when the device is omitted", () => {
    const caps = withNavigator( UA_IPADOS_SAFARI17, 5, () => DeviceProfile.detectCapabilities() );
    expect( caps.evidence ).toEqual( [ DeviceProfile.Evidence.IPAD, DeviceProfile.Evidence.IOS_SAFARI_17_OR_NEWER ] );
} );


test( "detectCapabilities returns unknown/low when the device is omitted", () => {
    const caps = withNavigator( UA_DESKTOP, 0, () => DeviceProfile.detectCapabilities() );
    expect( caps.tier ).toBe( DeviceProfile.Tier.UNKNOWN );
    expect( caps.confidence ).toBe( DeviceProfile.Confidence.LOW );
    // デバイスが無くても desktop UA なら DESKTOP_STANDARD を返す
    expect( caps.suggested_profile ).toBe( DeviceProfile.DESKTOP_STANDARD );
} );


test( "detectCapabilities freezes its result so mutation does not change it", () => {
    const caps = DeviceProfile.detectCapabilities( createDeviceMock() );
    expect( Object.isFrozen( caps ) ).toBe( true );
    expect( Object.isFrozen( caps.evidence ) ).toBe( true );
    expect( Object.isFrozen( caps.features ) ).toBe( true );
    expect( Object.isFrozen( caps.features.tiles3d ) ).toBe( true );
    expect( Object.isFrozen( caps.features.tiles3d.reasons ) ).toBe( true );
} );


// --- pixel_ratio / tiles3d / b3d / terrain / point_cloud の配線 ---

/**
 * 公開 API では観測できない配線を見るため private フィールドを直接置く。
 * b3d_collection と point_cloud_collection への呼び出しは calls に、scene への呼び出しは scene_calls に記録する
 */
function createViewerFake( calls = [], scene_calls = [] )
{
    const viewer = Object.create( Viewer.prototype );
    viewer._device_profile = null;
    viewer._device_capabilities = DeviceProfile.detectCapabilities();
    viewer._atmosphere = null;
    viewer._post_process_pipeline = null;
    viewer._render_effects = new RenderEffects();
    viewer._water_quality = undefined;
    viewer._light_shadow = null;
    viewer._cloudVisualizer = null;
    viewer._pixel_ratio = 1;
    viewer._ω_limit = 6;
    viewer._dots_per_pixel = 1;
    viewer._camera = {
        pixel_ratio: undefined,
        setCanvasPixelRatio( pixel_ratio ) { this.pixel_ratio = pixel_ratio; },
    };
    viewer._canvas_element = { clientWidth: 100, clientHeight: 50, width: 100, height: 50 };
    viewer._glenv = { has_device: false };
    viewer._scene = {
        setPbrQuality( v ) { scene_calls.push( [ "pbr.quality", v ] ); },
        setPunctualQuality( v ) { scene_calls.push( [ "punctual.quality", v ] ); },
        setPunctualDistance( v ) { scene_calls.push( [ "punctual.distance", v ] ); },
        setGroundPunctualEnabled( v ) { scene_calls.push( [ "punctual.ground", v ] ); },
        setAtmosphereDrivenStrideCap( v ) { scene_calls.push( [ "pbr.env_map_stride", v ] ); },
        setDefaultLodFactor( v ) { scene_calls.push( [ "scene_graph.lod_factor", v ] ); },
    };
    viewer._b3d_collection = {
        setDefaultSseThreshold( v ) { calls.push( [ "tiles3d.sse_threshold", v ] ); },
        setDefaultB3dLodFactor( v ) { calls.push( [ "b3d.lod_factor", v ] ); },
        setDefaultMaxTextureSize( v ) { calls.push( [ "tiles3d.max_texture_size", v ] ); },
        setDefaultMaxCacheBytes( v ) { calls.push( [ "tiles3d.max_cache_bytes", v ] ); },
        setDefaultMaxContentBytes( v ) { calls.push( [ "tiles3d.max_content_bytes", v ] ); },
        setDefaultLoaderThreads( v ) { calls.push( [ "tiles3d.loader_threads", v ] ); },
    };
    viewer._point_cloud_collection = {
        setDefaultPointsPerPixel( v ) { calls.push( [ "point_cloud.points_per_pixel", v ] ); },
    };
    return viewer;
}


// 既製プロファイルは Profile の全項目を持つ
test.each( [ "IPAD_LOW", "IPAD_STANDARD", "IPAD_HIGH", "IOS_MOBILE", "DESKTOP_STANDARD", "DESKTOP_ULTRA", "MINIMAL" ] )( "%s has every field", ( name ) => {
    const p = DeviceProfile[name];
    expect( p.pixel_ratio ).toBeDefined();
    expect( Object.keys( p.tiles3d ).sort() ).toEqual( [ "loader_threads", "max_cache_bytes", "max_content_bytes", "max_texture_size", "sse_threshold" ] );
    expect( Object.keys( p.b3d ) ).toEqual( [ "lod_factor" ] );
    expect( Object.keys( p.terrain ).sort() ).toEqual( [ "dots_per_pixel", "omega_limit" ] );
    expect( Object.keys( p.point_cloud ) ).toEqual( [ "points_per_pixel" ] );
    expect( Object.keys( p.pbr ).sort() ).toEqual( [ "env_map_stride", "quality" ] );
    expect( Object.keys( p.punctual ) ).toEqual( [ "distance" ] );
    expect( Object.keys( p.shadow ).sort() ).toEqual( [ "quality", "resolution" ] );
    expect( p.cloud ).toBeDefined();
    expect( Object.keys( p.scene_graph ) ).toEqual( [ "lod_factor" ] );
} );


test( "desktop profiles use the scene defaults except the texture size limit", () => {
    for ( const p of [ DeviceProfile.DESKTOP_STANDARD, DeviceProfile.DESKTOP_ULTRA ] ) {
        expect( p.pixel_ratio ).toBe( 1 );
        // テクスチャ上限だけは既定より絞る (4096 の転送が 1 枚 50ms 前後かかるため)。ほかはシーンの既定値
        expect( p.tiles3d ).toEqual( {
            sse_threshold: Tiles3DScene.DEFAULT_SSE_THRESHOLD, max_texture_size: 2048,
            max_cache_bytes: Tiles3DScene.DEFAULT_MAX_CACHE_BYTES, max_content_bytes: Tiles3DScene.DEFAULT_MAX_CONTENT_BYTES,
            // B3dCollection が読み込みワーカを作るときの既定の本数
            loader_threads: 4,
        } );
        // 環境マップの再焼成は抑えず、影は既定の解像度
        expect( p.pbr.env_map_stride ).toBe( 1 );
        expect( p.shadow.resolution ).toBe( 2048 );
    }
    // b3d・地形・点群・シーングラフと局所光源の距離・地表は端末ごとの値が未計測なので、既製プロファイルすべてで各オブジェクトの既定値
    for ( const p of ALL_BUILTIN_PROFILES ) {
        expect( p.b3d ).toEqual( { lod_factor: B3dScene.DEFAULT_LOD_FACTOR } );
        expect( p.terrain ).toEqual( { omega_limit: 6, dots_per_pixel: 1 } );
        expect( p.point_cloud ).toEqual( { points_per_pixel: 0.7 } );
        expect( p.scene_graph ).toEqual( { lod_factor: 1 } );
        expect( p.punctual ).toEqual( { distance: 200 } );
    }
} );


test( "applying DESKTOP_STANDARD after IPAD_LOW leaves none of the iPad values", () => {
    const calls = [];
    const scene_calls = [];
    const viewer = createViewerFake( calls, scene_calls );
    const shadow_calls = [];
    viewer._light_shadow = createLightShadowFake( shadow_calls );

    viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );
    calls.length = 0;
    scene_calls.length = 0;
    shadow_calls.length = 0;
    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );

    expect( scene_calls ).toEqual( [
        [ "pbr.quality", "full" ], [ "punctual.distance", 200 ],
        [ "pbr.env_map_stride", 1 ], [ "scene_graph.lod_factor", 1 ],
    ] );
    expect( shadow_calls ).toEqual( [ [ "preset", "medium" ], [ "resolution", 2048 ] ] );

    expect( viewer.pixel_ratio ).toBe( 1 );
    expect( viewer._canvas_element.width ).toBe( 100 );
    expect( viewer._canvas_element.height ).toBe( 50 );
    expect( calls ).toEqual( [
        [ "tiles3d.max_texture_size", 2048 ], [ "tiles3d.sse_threshold", Tiles3DScene.DEFAULT_SSE_THRESHOLD ],
        [ "tiles3d.max_cache_bytes", Number.POSITIVE_INFINITY ], [ "tiles3d.max_content_bytes", Number.POSITIVE_INFINITY ],
        [ "tiles3d.loader_threads", 4 ], [ "b3d.lod_factor", B3dScene.DEFAULT_LOD_FACTOR ], [ "point_cloud.points_per_pixel", 0.7 ],
    ] );
} );


test( "applyDeviceProfile wires pixel_ratio to the canvas and camera", () => {
    const viewer = createViewerFake();

    viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );

    expect( viewer.pixel_ratio ).toBe( 0.75 );
    expect( viewer._camera.pixel_ratio ).toBe( 0.75 );
    expect( viewer._canvas_element.width ).toBe( 100 * 0.75 );
    // 37.5 はキャンバスに入らない (寸法は整数)
    expect( viewer._canvas_element.height ).toBe( 37 );
} );


test( "applyDeviceProfile forwards the tiles3d, b3d, terrain and point_cloud settings", () => {
    const calls = [];
    const viewer = createViewerFake( calls );

    viewer.applyDeviceProfile( {
        ...DeviceProfile.DESKTOP_STANDARD,
        tiles3d: {
            max_texture_size: 2048, sse_threshold: 20,
            max_cache_bytes: 32 * MIB, max_content_bytes: 8 * MIB, loader_threads: 3,
        },
        b3d: { lod_factor: 3 },
        terrain: { omega_limit: 4, dots_per_pixel: 2 },
        point_cloud: { points_per_pixel: 0.5 },
    } );
    expect( calls ).toEqual( [
        [ "tiles3d.max_texture_size", 2048 ], [ "tiles3d.sse_threshold", 20 ],
        [ "tiles3d.max_cache_bytes", 32 * MIB ], [ "tiles3d.max_content_bytes", 8 * MIB ], [ "tiles3d.loader_threads", 3 ],
        [ "b3d.lod_factor", 3 ], [ "point_cloud.points_per_pixel", 0.5 ],
    ] );
    expect( viewer.getOmegaLimit() ).toBe( 4 );
    expect( viewer.getDotsPerPixel() ).toBe( 2 );

    calls.length = 0;
    viewer.applyDeviceProfile( DeviceProfile.IPAD_HIGH );
    expect( calls ).toEqual( [
        [ "tiles3d.max_texture_size", 1024 ], [ "tiles3d.sse_threshold", 45 ], [ "tiles3d.max_cache_bytes", 512 * MIB ],
        [ "tiles3d.max_content_bytes", 128 * MIB ], [ "tiles3d.loader_threads", 2 ],
        [ "b3d.lod_factor", B3dScene.DEFAULT_LOD_FACTOR ], [ "point_cloud.points_per_pixel", 0.7 ],
    ] );
    expect( viewer.getOmegaLimit() ).toBe( 6 );
    expect( viewer.getDotsPerPixel() ).toBe( 1 );
} );


test( "applyDeviceProfile forwards scene_graph.lod_factor to the scene, and an override without it leaves the scene alone", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );

    viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, scene_graph: { lod_factor: 2.5 } } );
    expect( scene_calls.filter( ( [ name ] ) => name === "scene_graph.lod_factor" ) ).toEqual( [ [ "scene_graph.lod_factor", 2.5 ] ] );

    scene_calls.length = 0;
    viewer.overrideDeviceProfile( { scene_graph: {} } );
    expect( scene_calls ).toEqual( [] );
} );


// --- cloud → CloudVisualizer 配線 ---------------------------------------

/** 実 CloudVisualizer の可視性まわりをコンストラクタ (WebGL 必須) なしで得る */
function createCloudVisualizerFake( visible )
{
    const cloud = Object.create( CloudVisualizer.prototype );
    cloud._visibility = visible;
    return cloud;
}


test( "applyDeviceProfile keeps a hidden cloud layer hidden (non-'off' preset)", () => {
    const cloud = createCloudVisualizerFake( false );
    const viewer = createViewerFake();
    viewer._cloudVisualizer = cloud;

    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_ULTRA );   // cloud: "high"

    expect( cloud.visibility ).toBe( false );
} );


test( "applyDeviceProfile keeps a visible cloud layer visible with every built-in profile", () => {
    const cloud = createCloudVisualizerFake( true );
    const viewer = createViewerFake();
    viewer._cloudVisualizer = cloud;

    for ( const p of ALL_BUILTIN_PROFILES ) {
        viewer.applyDeviceProfile( p );
        expect( cloud.visibility ).toBe( true );
    }
} );


test( "applyDeviceProfile keeps a visible cloud layer visible (non-'off' preset)", () => {
    const cloud = createCloudVisualizerFake( true );
    const viewer = createViewerFake();
    viewer._cloudVisualizer = cloud;

    viewer.applyDeviceProfile( DeviceProfile.IOS_MOBILE );      // cloud: "low"

    expect( cloud.visibility ).toBe( true );
} );


// 後処理の品質はプロファイルが render_effects に設定し、その後はアプリが変えられる
test( "applyDeviceProfile sets the post-process quality on render_effects, which the application can change afterwards", () => {
    const viewer = createViewerFake();
    expect( viewer.render_effects.post_process_quality ).toBeUndefined();

    viewer.applyDeviceProfile( DeviceProfile.IPAD_LOW );
    expect( viewer.render_effects.post_process_quality ).toBe( "minimal" );

    viewer.render_effects.setPostProcessQuality( "high" );
    expect( viewer.render_effects.post_process_quality ).toBe( "high" );

    // もう一度当てるとプロファイルの値に戻る
    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );
    expect( viewer.render_effects.post_process_quality ).toBe( "medium" );
} );


test( "RenderEffects.setPostProcessQuality rejects an unknown quality and accepts undefined", () => {
    const effects = new RenderEffects();
    expect( () => effects.setPostProcessQuality( "ultra" ) ).toThrow();
    effects.setPostProcessQuality( "low" );
    effects.setPostProcessQuality( undefined );
    expect( effects.post_process_quality ).toBeUndefined();
} );


test( "applyDeviceProfile records the water quality with a newer stamp each time", () => {
    const viewer = createViewerFake();
    expect( viewer.__water_quality ).toBeUndefined();

    viewer.applyDeviceProfile( DeviceProfile.IPAD_STANDARD );
    const first = viewer.__water_quality;
    expect( first.quality ).toBe( "low" );

    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_ULTRA );
    expect( viewer.__water_quality.quality ).toBe( "high" );
    expect( viewer.__water_quality.stamp ).toBeGreaterThan( first.stamp );
} );


test( "applyDeviceProfile records the profile and applyAutoDeviceProfile returns it", () => {
    const viewer = createViewerFake();
    // device_capabilities は生成時に 1 回判定した値を使う (毎回呼び直さない)
    viewer._device_capabilities = withNavigator( UA_IPAD, 5, () => DeviceProfile.detectCapabilities( createDeviceMock() ) );

    expect( viewer.device_profile ).toBeNull();

    const p = viewer.applyAutoDeviceProfile();
    expect( p ).toBe( DeviceProfile.IOS_MOBILE );
    expect( viewer.device_profile ).toBe( DeviceProfile.IOS_MOBILE );
} );


test( "device_capabilities returns the value captured at construction time, unchanged on repeated reads", () => {
    const viewer = createViewerFake();
    viewer._device_capabilities = withNavigator( UA_IPAD, 5, () => DeviceProfile.detectCapabilities() );

    const first = viewer.device_capabilities;
    const second = viewer.device_capabilities;
    expect( first ).toBe( second );
    expect( first.tier ).toBe( DeviceProfile.Tier.WEAK );
} );


test( "B3dCollection default setters update only the matching scene type", () => {
    // 重い実コンストラクタを避け、プロトタイプ + 内部フィールドの最小フェイクを使う
    const tiles = Object.create( Tiles3DScene.prototype );
    tiles._sse_threshold = 10;
    tiles._lod_factor = 1;
    tiles._max_cache_bytes = Number.POSITIVE_INFINITY;
    tiles._max_content_bytes = Number.POSITIVE_INFINITY;

    const b3d = Object.create( B3dScene.prototype );
    b3d._lod_factor = 2;

    const collection = Object.create( B3dCollection.prototype );
    collection._b3d_scenes = new Set( [ tiles, b3d ] );
    collection._default_sse_threshold = undefined;
    collection._default_b3d_lod_factor = undefined;
    collection._default_max_texture_size = undefined;
    collection._default_max_cache_bytes = undefined;
    collection._default_loader_threads = undefined;

    collection.setDefaultSseThreshold( 32 );
    expect( tiles.sse_threshold ).toBe( 32 );
    expect( b3d.lod_factor ).toBe( 2 );

    collection.setDefaultB3dLodFactor( 4 );
    expect( b3d.lod_factor ).toBe( 4 );
    expect( tiles.lod_factor ).toBe( 1 );
    expect( tiles.sse_threshold ).toBe( 32 );

    collection.setDefaultMaxTextureSize( 2048 );
    expect( tiles.max_texture_size ).toBe( 2048 );
    expect( b3d.lod_factor ).toBe( 4 );

    collection.setDefaultMaxCacheBytes( 512 * MIB );
    expect( tiles.max_cache_bytes ).toBe( 512 * MIB );
    expect( b3d.lod_factor ).toBe( 4 );

    collection.setDefaultMaxContentBytes( 64 * MIB );
    expect( tiles.max_content_bytes ).toBe( 64 * MIB );
    expect( b3d.lod_factor ).toBe( 4 );

    // 読み込みワーカはシーンではなく共有 MeshLoader に効く
    const thread_counts = [];
    collection._tiles3d_mesh_loader = { setThreadCount( v ) { thread_counts.push( v ); } };
    collection.setDefaultLoaderThreads( 1 );
    expect( thread_counts ).toEqual( [ 1 ] );
    expect( collection._default_loader_threads ).toBe( 1 );
} );


// --- pbr.env_map_stride → atmosphere-driven bake 配線 ------------------------

/** 実 PMREMGenerator (WebGL 必須) なしで bake 状態機構だけを得る */
function createGeneratorFake( bakes = [] )
{
    const gen = Object.create( PMREMGenerator.prototype );
    gen._atm_driven_envs = new Map();
    gen._atm_stride_cap = undefined;
    gen.bakeEnvironmentMapFromAtmosphere = ( id ) => bakes.push( id );
    return gen;
}


/**
 * bake はスタブするので、大気は Sky-View LUT の計算回数だけを持つ。
 * changing = true なら tick の前に毎回 LUT を計算し直したものとして回数を進める
 */
function createAtmosphereFake( changing = true )
{
    const lut = { sky_view_generation: 0 };
    return { getLUT: () => ( changing ? { sky_view_generation: ++lut.sky_view_generation } : lut ) };
}

const ATM_FAKE = createAtmosphereFake();


test( "applyDeviceProfile forwards pbr.env_map_stride as a stride cap", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );

    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );
    viewer.applyDeviceProfile( DeviceProfile.IPAD_HIGH );
    viewer.applyDeviceProfile( DeviceProfile.IOS_MOBILE );

    expect( scene_calls.filter( ( [ name ] ) => name === "pbr.env_map_stride" ).map( ( [ , v ] ) => v ) ).toEqual( [ 1, 16, 16 ] );
} );


test( "overrideDeviceProfile without pbr.env_map_stride keeps the bake cadence", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );

    viewer.overrideDeviceProfile( { pbr: { quality: "essential" } } );

    expect( scene_calls ).toEqual( [ [ "pbr.quality", "essential" ] ] );
} );


test( "stride cap suppresses a denser app stride but keeps a sparser one", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );

    // アプリは毎フレーム更新を要求、プロファイルは 4 フレーム毎に抑制
    gen.enableAtmosphereDrivenBake( "dense", ATM_FAKE, 1 );
    gen.setAtmosphereDrivenStrideCap( 4 );
    bakes.length = 0;
    for ( let i = 0; i < 8; i++ ) gen.tickAtmosphereDrivenBakes( ATM_FAKE );
    expect( bakes ).toEqual( [ "dense", "dense" ] );

    // アプリ設定 (16) が cap (4) より疎ならアプリ設定を維持する
    const bakes2 = [];
    const gen2 = createGeneratorFake( bakes2 );
    gen2.enableAtmosphereDrivenBake( "sparse", ATM_FAKE, 16 );
    gen2.setAtmosphereDrivenStrideCap( 4 );
    bakes2.length = 0;
    for ( let i = 0; i < 16; i++ ) gen2.tickAtmosphereDrivenBakes( ATM_FAKE );
    expect( bakes2 ).toEqual( [ "sparse" ] );
} );


test.each( [
    [ 2.7, 2 ],
    [ 0, 1 ],
    [ -3, 1 ],
    [ NaN, 1 ],
] )( "a bake stride of %p is held as given and rebakes every %p frames", ( stride, used ) => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, stride );
    expect( gen._atm_driven_envs.get( "env" ).stride ).toBe( stride );
    bakes.length = 0;
    for ( let i = 0; i < 4; i++ ) gen.tickAtmosphereDrivenBakes( ATM_FAKE );
    expect( bakes.length ).toBe( 4 / used );
} );


test( "registering an already registered id does not bake again", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 100000 );
    expect( bakes ).toEqual( [ "env" ] );

    // 呼び直しでその場で焼き直すと、間隔を変えただけのつもりの呼び出しでモデルに映る空が飛ぶ
    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 100000 );
    expect( bakes ).toEqual( [ "env" ] );
} );


test( "registering an already registered id applies the new stride to the later ticks", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 4 );
    bakes.length = 0;

    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 2 );
    expect( gen._atm_driven_envs.get( "env" ).stride ).toBe( 2 );
    for ( let i = 0; i < 8; i++ ) gen.tickAtmosphereDrivenBakes( ATM_FAKE );
    expect( bakes.length ).toBe( 4 );
} );


test( "disabling an id and registering it again bakes once more", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 100000 );
    gen.disableAtmosphereDrivenBake( "env" );
    bakes.length = 0;

    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 100000 );
    expect( bakes ).toEqual( [ "env" ] );
} );


test( "stride cap 'off' bakes once and stops the auto rebake", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    gen.enableAtmosphereDrivenBake( "env", ATM_FAKE, 1 );
    bakes.length = 0;

    // 1-shot: 適用時点で 1 回だけ焼き直し、以後 tick では焼かない
    gen.setAtmosphereDrivenStrideCap( "off", ATM_FAKE );
    expect( bakes ).toEqual( [ "env" ] );
    for ( let i = 0; i < 8; i++ ) gen.tickAtmosphereDrivenBakes( ATM_FAKE );
    expect( bakes ).toEqual( [ "env" ] );

    // 登録は維持されるため、数値の cap に戻せば自動再焼成が再開する
    gen.setAtmosphereDrivenStrideCap( 1 );
    gen.tickAtmosphereDrivenBakes( ATM_FAKE );
    expect( bakes ).toEqual( [ "env", "env" ] );
} );


// 環境マップは世界の向きで焼くので、Sky-View LUT を計算し直さないフレーム (カメラの回転だけなど) は焼かない
test( "the auto rebake waits for the Sky-View LUT to be recomputed", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    const still = createAtmosphereFake( false );
    gen.enableAtmosphereDrivenBake( "env", still, 1 );
    bakes.length = 0;

    for ( let i = 0; i < 8; i++ ) gen.tickAtmosphereDrivenBakes( still );
    expect( bakes ).toEqual( [] );

    still.getLUT().sky_view_generation += 1;
    gen.tickAtmosphereDrivenBakes( still );
    gen.tickAtmosphereDrivenBakes( still );
    expect( bakes ).toEqual( [ "env" ] );
} );


// LUT の入力が揃わず焼けなかった番号は焼いたことにしない (次の tick で焼き直す)
test( "a bake that could not run is retried on the next tick", () => {
    const bakes = [];
    const gen = createGeneratorFake( bakes );
    let ready = false;
    gen.bakeEnvironmentMapFromAtmosphere = ( id ) => ready && bakes.push( id ) > 0;
    const still = createAtmosphereFake( false );
    gen.enableAtmosphereDrivenBake( "env", still, 1 );
    expect( bakes ).toEqual( [] );

    ready = true;
    gen.tickAtmosphereDrivenBakes( still );
    gen.tickAtmosphereDrivenBakes( still );
    expect( bakes ).toEqual( [ "env" ] );
} );


// --- tiles3d.max_cache_bytes → 作成済み Tiles3DScene への配線 ----------------------
// (createTiles3DScene で後から作るシーンへの既定値は device_profile_collection_tests.js)

/** 公開 API では観測できない配線を見るため private フィールドを直接置く */
function createCollectionFake()
{
    const collection = Object.create( B3dCollection.prototype );
    collection._b3d_scenes = new Set();
    collection._default_sse_threshold = undefined;
    collection._default_max_texture_size = undefined;
    collection._default_max_cache_bytes = undefined;
    collection._default_b3d_lod_factor = undefined;
    collection._default_loader_threads = undefined;
    return collection;
}


function createTilesSceneFake( max_cache_bytes = Tiles3DScene.DEFAULT_MAX_CACHE_BYTES )
{
    const tiles = Object.create( Tiles3DScene.prototype );
    tiles._sse_threshold = Tiles3DScene.DEFAULT_SSE_THRESHOLD;
    tiles._max_texture_size = 0;
    tiles._max_cache_bytes = max_cache_bytes;
    return tiles;
}


test( "applyDeviceProfile with tiles3d.max_cache_bytes calls setMaxCacheBytes on existing scenes", () => {
    const tiles = createTilesSceneFake();
    const collection = createCollectionFake();
    collection._b3d_scenes.add( tiles );

    const viewer = createViewerFake();
    viewer._b3d_collection = collection;

    viewer.applyDeviceProfile( DeviceProfile.IPAD_HIGH );

    expect( tiles.max_cache_bytes ).toBe( 512 * MIB );
    expect( tiles.sse_threshold ).toBe( 45 );
    expect( tiles.max_texture_size ).toBe( 1024 );
} );


// --- overrideDeviceProfile (部分適用) -----------------------------------

test( "overrideDeviceProfile applies only the changed field and keeps the other tiles3d fields", () => {
    const calls = [];
    const viewer = createViewerFake( calls );

    viewer.applyDeviceProfile( DeviceProfile.MINIMAL );
    calls.length = 0;

    viewer.overrideDeviceProfile( { tiles3d: { sse_threshold: 16 } } );

    expect( calls ).toEqual( [ [ "tiles3d.sse_threshold", 16 ] ] );
    expect( viewer.device_profile.tiles3d.sse_threshold ).toBe( 16 );
    // オブジェクトごとの項目は 1 段だけ合成する。記録上は base の他の項目を引き継ぐ
    expect( viewer.device_profile.tiles3d.max_cache_bytes ).toBe( 256 * MIB );
    expect( viewer.device_profile.tiles3d.loader_threads ).toBe( 1 );
    // 既製プロファイル自体は書き換えない
    expect( DeviceProfile.MINIMAL.tiles3d.sse_threshold ).toBe( 91 );
} );


test.each( [ "pbr", "punctual", "shadow", "tiles3d", "b3d", "terrain", "point_cloud", "scene_graph" ] )(
    "overrideDeviceProfile and applyDeviceProfile reject a string for the %s group", ( key ) => {
    const viewer = createViewerFake();
    expect( () => viewer.overrideDeviceProfile( { [key]: "off" } ) ).toThrow( TypeError );
    expect( () => viewer.overrideDeviceProfile( { [key]: "off" } ) ).toThrow( `DeviceProfile.${key} must be an object, not string` );
    expect( () => viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, [key]: "off" } ) ).toThrow( TypeError );
    expect( viewer.device_profile ).toBeNull();
} );


// 当てていないプロファイルの値 (大気など) を、当てたことにしない
test( "overrideDeviceProfile records only the overrides when nothing was applied", () => {
    const viewer = createViewerFake();

    viewer.overrideDeviceProfile( { tiles3d: { max_cache_bytes: 128 * MIB } } );

    expect( viewer.device_profile ).toEqual( { tiles3d: { max_cache_bytes: 128 * MIB } } );
} );


test( "device_profile does not follow later mutation of the object passed to applyDeviceProfile", () => {
    const viewer = createViewerFake();
    const profile = {
        ...DeviceProfile.DESKTOP_STANDARD,
        pixel_ratio: 0.5,
        tiles3d: { ...DeviceProfile.DESKTOP_STANDARD.tiles3d, sse_threshold: 40 },
    };

    viewer.applyDeviceProfile( profile );
    profile.pixel_ratio = 2;
    profile.tiles3d.sse_threshold = 1;

    expect( viewer.device_profile.pixel_ratio ).toBe( 0.5 );
    expect( viewer.device_profile.tiles3d.sse_threshold ).toBe( 40 );
    expect( Object.isFrozen( viewer.device_profile ) ).toBe( true );
    expect( Object.isFrozen( viewer.device_profile.tiles3d ) ).toBe( true );
} );


test( "device_profile after overrideDeviceProfile does not follow later mutation of the overrides", () => {
    const viewer = createViewerFake();
    const overrides = { tiles3d: { sse_threshold: 16 } };

    viewer.overrideDeviceProfile( overrides );
    overrides.tiles3d.sse_threshold = 99;

    expect( viewer.device_profile.tiles3d.sse_threshold ).toBe( 16 );
} );


test( "overrideDeviceProfile records only the PBR override when nothing was applied", () => {
    const viewer = createViewerFake();

    viewer.overrideDeviceProfile( { pbr: { quality: "essential" } } );

    expect( viewer.device_profile ).toEqual( { pbr: { quality: "essential" } } );
} );


test( "overrideDeviceProfile does not reapply the base cloud preset", () => {
    const cloud = createCloudVisualizerFake( true );
    const viewer = createViewerFake();
    viewer._cloudVisualizer = cloud;

    viewer.applyDeviceProfile( DeviceProfile.MINIMAL );      // cloud: "low"
    cloud._visibility = false;
    viewer.overrideDeviceProfile( { shadow: { quality: "high" } } );

    expect( cloud.visibility ).toBe( false );
    // shadow も 1 段だけ合成する。記録上は base の resolution を引き継ぐ
    expect( viewer.device_profile.shadow ).toEqual( { quality: "high", resolution: 1024 } );
    expect( viewer.device_profile.cloud ).toBe( "low" );    // 記録上は base を引き継ぐ
} );


// --- shadow.resolution 配線 ---------------------------------------------

/** LightShadow への呼び出しを記録する最小フェイク */
function createLightShadowFake( calls )
{
    return {
        _enabled: false,
        get enabled() { return this._enabled; },
        setEnabled( v ) { this._enabled = v; },
        setQualityPreset( preset ) { calls.push( [ "preset", preset ] ); },
        setResolution( resolution ) { calls.push( [ "resolution", resolution ] ); },
    };
}


test( "low-end profiles lower the shadow resolution and the others keep the default", () => {
    expect( DeviceProfile.IOS_MOBILE.shadow.resolution ).toBe( 1024 );
    expect( DeviceProfile.MINIMAL.shadow.resolution ).toBe( 1024 );

    // IPAD_HIGH / DESKTOP_* は既定の 2048
    expect( DeviceProfile.IPAD_HIGH.shadow.resolution ).toBe( 2048 );
    expect( DeviceProfile.DESKTOP_STANDARD.shadow.resolution ).toBe( 2048 );
    expect( DeviceProfile.DESKTOP_ULTRA.shadow.resolution ).toBe( 2048 );
} );


test( "applyDeviceProfile forwards shadow.quality and shadow.resolution to the light shadow", () => {
    const calls = [];
    const viewer = createViewerFake();
    viewer._light_shadow = createLightShadowFake( calls );

    viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, shadow: { quality: "medium", resolution: 512 } } );
    expect( calls ).toEqual( [ [ "preset", "medium" ], [ "resolution", 512 ] ] );

    calls.length = 0;
    viewer.applyDeviceProfile( DeviceProfile.IOS_MOBILE );
    expect( calls ).toEqual( [ [ "preset", "low" ], [ "resolution", 1024 ] ] );
} );


test( "overrideDeviceProfile with only shadow.resolution keeps the shadow quality", () => {
    const calls = [];
    const viewer = createViewerFake();
    viewer._light_shadow = createLightShadowFake( calls );

    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_ULTRA );
    calls.length = 0;

    viewer.overrideDeviceProfile( { shadow: { resolution: 512 } } );

    // 品質のプリセットは当て直さない
    expect( calls ).toEqual( [ [ "resolution", 512 ] ] );
    expect( viewer.device_profile.shadow ).toEqual( { quality: "high", resolution: 512 } );
} );


// --- shadow 有効状態の維持 ----------------------------------------------

/** 実 LightShadow の preset / enable 挙動をコンストラクタ (WebGL 必須) なしで得る */
function createLightShadowSemanticsFake( enabled )
{
    const shadow = Object.create( LightShadow.prototype );
    shadow._enabled = enabled;
    shadow._pcfRadiusTexels = -1;
    shadow._cascadeFadeStart = -1;
    shadow._normalBias = -1;
    shadow._paramsRevision = 0;
    shadow.setResolution = () => {};   // WebGL 資源の再生成はここでは対象外
    return shadow;
}


test( "applyDeviceProfile keeps disabled shadows disabled but applies the quality", () => {
    const shadow = createLightShadowSemanticsFake( false );
    const viewer = createViewerFake();
    viewer._light_shadow = shadow;

    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_ULTRA );   // shadow: "high"

    expect( shadow.enabled ).toBe( false );
    // 品質パラメータは反映済み (後で有効化したときにプロファイル品質が効く)
    expect( shadow.pcf_kernel ).toBe( 5 );
} );


test( "applyDeviceProfile keeps enabled shadows enabled with every built-in profile, and MINIMAL then DESKTOP_STANDARD keeps them on", () => {
    const shadow = createLightShadowSemanticsFake( true );
    const viewer = createViewerFake();
    viewer._light_shadow = shadow;

    for ( const p of ALL_BUILTIN_PROFILES ) {
        viewer.applyDeviceProfile( p );
        expect( shadow.enabled ).toBe( true );
    }
    viewer.applyDeviceProfile( DeviceProfile.MINIMAL );
    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );
    expect( [ shadow.enabled, shadow.pcf_kernel ] ).toEqual( [ true, 3 ] );
} );


test( "applyDeviceProfile keeps enabled shadows enabled and changes the quality", () => {
    const shadow = createLightShadowSemanticsFake( true );
    const viewer = createViewerFake();
    viewer._light_shadow = shadow;

    viewer.applyDeviceProfile( DeviceProfile.IPAD_HIGH );        // shadow: "low"

    expect( shadow.enabled ).toBe( true );
    expect( shadow.pcf_kernel ).toBe( 1 );
} );


// --- punctual.distance / punctual.ground 配線 ----------------------------

test( "applyDeviceProfile forwards punctual.distance to the scene and never switches the lights", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );

    viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, punctual: { distance: 80 } } );

    expect( scene_calls.filter( ( [ name ] ) => name.startsWith( "punctual." ) ) ).toEqual( [ [ "punctual.distance", 80 ] ] );
} );


test( "overrideDeviceProfile with only punctual.distance records it and applies only it", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );
    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );
    scene_calls.length = 0;

    viewer.overrideDeviceProfile( { punctual: { distance: 350 } } );

    expect( scene_calls ).toEqual( [ [ "punctual.distance", 350 ] ] );
    expect( viewer.device_profile.punctual ).toEqual( { distance: 350 } );
} );


test( "the light shadow created with the viewer takes options.light_shadow and a later profile changes only its quality", () => {
    const viewer = createViewerFake();
    viewer._glenv = createGLEnvStub( createGLStub() );
    viewer._light_shadow_resolution = 2048;
    viewer._createLightShadow( { enabled: true, quality: "high", resolution: 1024 } );

    const shadow = viewer._light_shadow;
    expect( [ shadow.enabled, shadow.pcf_kernel, shadow.resolution ] ).toEqual( [ true, 5, 1024 ] );

    viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, shadow: { quality: "low", resolution: 512 } } );
    expect( [ shadow.enabled, shadow.pcf_kernel, shadow.resolution ] ).toEqual( [ true, 1, 512 ] );
} );


test( "the light shadow created without options.light_shadow is off, and a profile does not turn it on", () => {
    const viewer = createViewerFake();
    viewer._glenv = createGLEnvStub( createGLStub() );
    viewer._light_shadow_resolution = 2048;
    viewer._createLightShadow();
    expect( [ viewer._light_shadow.enabled, viewer._light_shadow.resolution ] ).toEqual( [ false, 2048 ] );

    viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, shadow: { quality: "low", resolution: 512 } } );
    expect( viewer._light_shadow.enabled ).toBe( false );
} );


test( "new Viewer throws before touching the container when options.light_shadow asks for an enabled shadow with quality off", () => {
    expect( () => new Viewer( "no-such-container", { light_shadow: { enabled: true, quality: "off" } } ) )
        .toThrow( 'Viewer: options.light_shadow.enabled is true but options.light_shadow.quality is "off"' );
} );



// --- プロファイルの形と値の検査 ----------------------------------------------

/** 当てた形跡 (Scene・コレクションへの呼び出しと記録) */
function appliedState( calls, scene_calls, viewer )
{
    return JSON.stringify( { calls, scene_calls, profile: viewer.device_profile } );
}

test.each( [
    [ "a missing field",              p => { const { shadow, ...rest } = p; void shadow; return rest; }, TypeError, "DeviceProfile.shadow is required" ],
    [ "a missing nested field",       p => ( { ...p, pbr: { quality: "full" } } ), TypeError, "DeviceProfile.pbr.env_map_stride is required" ],
    [ "an unknown field",             p => ( { ...p, shadows: { quality: "low", resolution: 512 } } ), TypeError, "DeviceProfile.shadows is not a DeviceProfile field" ],
    [ "an array for a group",         p => ( { ...p, shadow: [] } ), TypeError, "DeviceProfile.shadow must be an object, not an array" ],
    [ "a removed on/off field",       p => ( { ...p, punctual: { distance: 200, quality: "off" } } ), TypeError, "DeviceProfile.punctual.quality is not a DeviceProfile field" ],
    [ "an off shadow quality",        p => ( { ...p, shadow: { quality: "off", resolution: 1024 } } ), RangeError, "DeviceProfile.shadow.quality is out of range: off" ],
    [ "an off cloud",                 p => ( { ...p, cloud: "off" } ), RangeError, "DeviceProfile.cloud is out of range: off" ],
    [ "an off env map stride",        p => ( { ...p, pbr: { quality: "full", env_map_stride: "off" } } ), TypeError, "DeviceProfile.pbr.env_map_stride has the wrong type: off" ],
    [ "an unknown shadow preset",     p => ( { ...p, shadow: { quality: "ultra", resolution: 2048 } } ), RangeError, "DeviceProfile.shadow.quality is out of range: ultra" ],
    [ "a string shadow resolution",   p => ( { ...p, shadow: { quality: "low", resolution: "1024" } } ), TypeError, "DeviceProfile.shadow.resolution has the wrong type: 1024" ],
    [ "a string scene graph LOD factor", p => ( { ...p, scene_graph: { lod_factor: "1" } } ), TypeError, "DeviceProfile.scene_graph.lod_factor has the wrong type: 1" ],
] )( "applyDeviceProfile with %s throws before applying anything", ( _label, make, type, message ) => {
    const calls = [];
    const scene_calls = [];
    const viewer = createViewerFake( calls, scene_calls );
    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_ULTRA );
    const before = appliedState( calls, scene_calls, viewer );

    let thrown;
    try { viewer.applyDeviceProfile( make( DeviceProfile.MINIMAL ) ); } catch ( error ) { thrown = error; }
    expect( thrown ).toBeInstanceOf( type );
    expect( thrown.message ).toBe( message );
    expect( appliedState( calls, scene_calls, viewer ) ).toBe( before );
} );


test( "applyDeviceProfile rejects a value that is not a profile object", () => {
    const viewer = createViewerFake();
    expect( () => viewer.applyDeviceProfile( "DESKTOP_STANDARD" ) ).toThrow( "DeviceProfile must be an object, not string" );
    expect( () => viewer.applyDeviceProfile( null ) ).toThrow( "DeviceProfile must be an object, not null" );
    expect( viewer.device_profile ).toBeNull();
} );


test( "overrideDeviceProfile accepts a partial profile, ignores undefined values and rejects off", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );
    viewer.applyDeviceProfile( DeviceProfile.DESKTOP_STANDARD );
    scene_calls.length = 0;

    viewer.overrideDeviceProfile( { atmosphere: undefined, shadow: { quality: undefined }, punctual: { distance: 120 } } );
    expect( viewer.device_profile.atmosphere ).toBe( "medium" );
    expect( viewer.device_profile.shadow ).toEqual( { quality: "medium", resolution: 2048 } );
    expect( scene_calls ).toEqual( [ [ "punctual.distance", 120 ] ] );

    expect( () => viewer.overrideDeviceProfile( { cloud: "off" } ) ).toThrow( RangeError );
    expect( () => viewer.overrideDeviceProfile( { pbr: [] } ) ).toThrow( TypeError );
    expect( viewer.device_profile.cloud ).toBe( "medium" );
} );



test( "applyDeviceProfile keeps out-of-range numbers as given, like the setters it calls", () => {
    const scene_calls = [];
    const viewer = createViewerFake( [], scene_calls );
    viewer.applyDeviceProfile( { ...DeviceProfile.DESKTOP_STANDARD, punctual: { distance: -5 }, scene_graph: { lod_factor: 0 } } );
    expect( scene_calls ).toEqual( expect.arrayContaining( [ [ "punctual.distance", -5 ], [ "scene_graph.lod_factor", 0 ] ] ) );
    expect( viewer.device_profile.punctual.distance ).toBe( -5 );
} );
