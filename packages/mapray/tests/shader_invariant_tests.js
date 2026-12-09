// ファイルを跨いで守らなければならない約束を、コメントではなくテストで押さえる。
//
// これらは 1 つのファイルを読むだけでは破れたと分からない。片方のファイルで実装を変えても、
// それを説明したコメントや前提にしたコードは別ファイルに黙って残る。
import fs from "fs";
import path from "path";

import Atmosphere from "../dist/es/Atmosphere";
import WaterPolygonEntityVisualizer from "../dist/es/WaterPolygonEntityVisualizer";
import Entity from "../dist/es/Entity";
import ModelEntity from "../dist/es/ModelEntity";
import WaterPolygonEntity from "../dist/es/WaterPolygonEntity";
import SunMaterial from "../dist/es/SunMaterial";
import Sun from "../dist/es/Sun";
import SnapshotPipeline from "../dist/es/SnapshotPipeline";
import { RenderPass, TextureFormat } from "../dist/es/gpu/index";

const SRC_DIR    = path.join( __dirname, "..", "src" );
const SHADER_DIR = path.join( SRC_DIR, "shader" );

// 検査はコメントを除いたコードに対して行う。コメントへ移した式や定義に一致させないため。
const stripComments = src => src.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );
const readSrcText = name => fs.readFileSync( path.join( SRC_DIR, name ), "utf8" );
const readSrc    = name => stripComments( readSrcText( name ) );

// scene_referred はインスタンス化に Scene と GL 環境が要るので prototype から呼ぶ。
const sceneReferred = ( cls, self = {} ) => {
    let proto = cls.prototype;
    while ( proto && !Object.getOwnPropertyDescriptor( proto, "scene_referred" ) ) {
        proto = Object.getPrototypeOf( proto );
    }
    expect( proto ).not.toBeNull();
    return Object.getOwnPropertyDescriptor( proto, "scene_referred" ).get.call( self );
};
const readShaderText = name => fs.readFileSync( path.join( SHADER_DIR, name ), "utf8" );
const readShader = name => stripComments( readShaderText( name ) );


describe( "Transmittance LUT UV mapping", () => {

    // 頂点シェーダーは atmosphere_ground.glsl を取り込めないので、この写像は
    // 複製されている。生成側と消費側でずれると透過率が別のテクセルを指す。
    const COPIES = [
        "common/atmosphere_math.glsl",
        "common/atmosphere_ground.glsl",
        "atmosphere.frag",
        "moon.vert",
        "sun.vert",
    ];

    function uvBody( source )
    {
        const m = source.match( /vec2\s+(?:mapray_)?transmittance_lut_uv\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/ );
        expect( m ).not.toBeNull();
        // 定数名の接頭辞 (MAPRAY_) と空白の違いは無視する。
        return m[1].replace( /MAPRAY_/g, "" ).replace( /\s+/g, " " ).trim();
    }


    test( "every copy of transmittance_lut_uv has the same expression", () => {
        const bodies = COPIES.map( f => uvBody( readShader( f ) ) );
        for ( const body of bodies ) {
            expect( body ).toBe( bodies[0] );
        }
    } );


} );


describe( "sun disc HDR radiance fits in fp16", () => {

    const FP16_MAX = 65504;

    test( "HDR_FP16_SAFE_MAX leaves fp16 headroom and does not clamp the default sun", () => {
        expect( SunMaterial.HDR_FP16_SAFE_MAX ).toBeLessThanOrEqual( 2 ** 15 );
        expect( SunMaterial.HDR_FP16_SAFE_MAX ).toBeGreaterThan( 1.0 / new Sun().solid_angle );
    } );


    test( "setParameter clamps u_disc_radiance to HDR_FP16_SAFE_MAX for a small sun", () => {
        // GL を持たない偽の material で setParameter を実際に通し、渡った値を見る。
        const calls = {};
        // sendUniforms はブロックの値を名前の辞書で受ける
        const material = new Proxy( Object.create( SunMaterial.prototype ), {
            get: ( target, key ) => key === "sendUniforms" ? ( _format, values ) => { Object.assign( calls, values ); }
                : ( typeof key === "string" && /^(set|bind|send)/.test( key ) && key !== "setParameter" )
                ? ( name, value ) => { calls[name] = value; }
                : target[key],
        } );
        const viewer = { sun: { illuminance: 1.0 }, camera: { near: 1.0, far: 3.0 } };
        material._viewer = viewer;
        const sun = new Sun();
        sun.setAngularDiameterDegree( 0.1 );
        const view_to_gocs = new Float64Array( [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1 ] );
        SunMaterial.prototype.setParameter.call( material, { viewer, ldr_output: false },
                                                 view_to_gocs, view_to_gocs, sun, {} );
        // 上限が無ければ 1 / Omega (> fp16 の最大値、下のテスト) になる。
        expect( calls["u_disc_radiance"] ).toBe( SunMaterial.HDR_FP16_SAFE_MAX );
    } );


    test( "a reachable angular diameter would exceed fp16 without the limit", () => {
        // 視直径を縮めると L = E / Omega は Omega に反比例して増える。上限が
        // 飾りでないことを、公開 API で作れる値で示す。
        const small = Sun.solidAngleOf( 0.1 );      // debug-viewer のスライダー最小値
        expect( 1.0 / small ).toBeGreaterThan( FP16_MAX );

        const normal = Sun.solidAngleOf( Sun.DEFAULT_ANGULAR_DIAMETER_DEGREE );
        expect( 1.0 / normal ).toBeLessThan( FP16_MAX );
    } );

} );


describe( "default values stated in shader comments", () => {

    // コメントは古くなっても誰も気づかないので、シェーダーのコメントに書いた既定値を
    // 実際の既定値と突き合わせる。
    const CASES = [
        [ "atmosphere.frag",              /u_sun_aureole_intensity.*既定 ([\d.]+)/, "Sun.glow_intensity", () => new Sun().glow_intensity ],
        [ "common/atmosphere_ground.glsl", /ground_exposure.*既定 ([\d.]+)/,     "ground_lighting_exposure", () => new Atmosphere().ground_lighting_exposure ],
        [ "common/atmosphere_math.glsl",   /u_multi_scattering_factor[\s\S]{0,200}?既定 ([\d.]+)/, "multi_scattering", () => new Atmosphere().multi_scattering ],
    ];

    for ( const [ file, pattern, param, read ] of CASES ) {
        test( `${file} states the same default for ${param} as the code`, () => {
            const m = readShaderText( file ).match( pattern );
            expect( m ).not.toBeNull();
            expect( parseFloat( m[1] ) ).toBe( read() );
        } );
    }

    test( "SkyMaterial.ts comments do not state a stale default glow", () => {
        expect( readSrcText( "SkyMaterial.ts" ) ).not.toMatch( /既定 1\.0/ );
    } );

} );


describe( "screen-space reflection step counts", () => {

    // 歩数は品質プロファイルが uniform で渡す。シェーダー側の上限を下回ると、
    // 高品質を選んでも歩数が黙って切り捨てられる。
    //
    // 品質を掛けた歩数は visualizer の実効値から実際に読む。ソースの数値を正規表現で
    // 拾う形だと、名前付き定数で書いたプロファイルを黙って取りこぼし、少ない対象を
    // 検査したまま緑になる。
    const shader = readShader( "water.frag" );

    /** 全品質と既定が置く歩数。 */
    const askedSteps = () => {
        const out = [ new WaterPolygonEntityVisualizer().getResolvedFeatures().reflection_steps ];
        for ( const q of Object.values( WaterPolygonEntityVisualizer.Quality ) ) {
            const vis = new WaterPolygonEntityVisualizer();
            vis.setQuality( q );
            out.push( vis.getResolvedFeatures().reflection_steps );
        }
        return out;
    };

    test( "the shader step limit covers the largest quality preset", () => {
        const max   = Number( shader.match( /#define\s+SSR_STEPS_MAX\s+(\d+)/ )[1] );
        const steps = askedSteps();

        expect( new Set( steps ).size ).toBeGreaterThan( 1 );   // 品質で振れている
        expect( Math.max( ...steps ) ).toBeLessThanOrEqual( max );
    } );


    // 二分探索の回数は品質では振らないので、既定値だけを拘束する。
    test( "the shader refine limit covers the default refine count", () => {
        const max = Number( shader.match( /#define\s+SSR_REFINE_MAX\s+(\d+)/ )[1] );
        expect( new WaterPolygonEntityVisualizer().reflection_refine ).toBeLessThanOrEqual( max );
    } );


    // 上限はシェーダーの #define・SDK の公開定数・UI のスライダの 3 箇所で使う。
    // 公開定数を唯一の出どころにしてあるので、シェーダーとの一致だけ押さえれば
    // UI はそれを読む。setter がクランプすることも併せて見る。
    test( "the public limits match the shader #defines and the setters clamp to them", () => {
        expect( WaterPolygonEntityVisualizer.REFLECTION_STEPS_MAX )
            .toBe( Number( shader.match( /#define\s+SSR_STEPS_MAX\s+(\d+)/ )[1] ) );
        expect( WaterPolygonEntityVisualizer.REFLECTION_REFINE_MAX )
            .toBe( Number( shader.match( /#define\s+SSR_REFINE_MAX\s+(\d+)/ )[1] ) );

        const vis = new WaterPolygonEntityVisualizer();
        vis.setQuality( WaterPolygonEntityVisualizer.Quality.HIGH );
        vis.setReflectionSteps( 9999 );
        expect( vis.reflection_steps ).toBe( WaterPolygonEntityVisualizer.REFLECTION_STEPS_MAX );
        // 品質 high は置いた歩数を切り詰めない。
        expect( vis.getResolvedFeatures().reflection_steps ).toBe( WaterPolygonEntityVisualizer.REFLECTION_STEPS_MAX );
        vis.setReflectionRefine( 9999 );
        expect( vis.reflection_refine ).toBe( WaterPolygonEntityVisualizer.REFLECTION_REFINE_MAX );
        vis.setReflectionRefine( 0 );
        expect( vis.reflection_refine ).toBe( 1 );   // シェーダー側も 1 で clamp する
        // NaN は無視して直前の値を保つ (上下限と区別するため中間の値から試す)。
        vis.setReflectionRefine( 3 );
        vis.setReflectionRefine( NaN );
        expect( vis.reflection_refine ).toBe( 3 );
        vis.setReflectionSteps( 20 );
        vis.setReflectionSteps( NaN );
        expect( vis.reflection_steps ).toBe( 20 );
    } );


    // 拘束するのは探索する中で最も歩幅が粗い品質。歩数が多いほど残差は小さい。
    test( "the default refine count keeps the residual under one texel on a 4K diagonal ray", () => {
        const refine = new WaterPolygonEntityVisualizer().reflection_refine;
        const steps  = Math.min( ...askedSteps().filter( n => n > 0 ) );

        expect( Math.hypot( 3840, 2160 ) / steps / 2 ** refine ).toBeLessThan( 1 );
    } );

} );


describe( "water tonemapping follows the same path as its surroundings", () => {

    // 水面は HDR パスでは線形のまま書き (tonemap が 1 回掛ける)、LDR 直描画では
    // 空と同じ mapray_ldr_tonemap で終わる。自前の gamma (mapray_ldr_encode) や
    // 近似の decode が戻ると、同じ輝度が空と別の明るさで出る。
    test( "water.frag uses mapray_ldr_tonemap instead of mapray_ldr_encode / mapray_ldr_decode", () => {
        const water = readShader( "water.frag" );
        expect( water ).not.toMatch( /mapray_ldr_encode/ );
        expect( water ).not.toMatch( /mapray_ldr_decode/ );
        expect( water ).toMatch( /mapray_ldr_tonemap\( ap_color \)/ );
        expect( water ).toMatch( /mapray_ldr_tonemap_inverse\( c \)/ );
    } );

    test( "the LDR tonemap and its inverse go through the shared curve with the same white point", () => {
        const ldr   = readShader( "common/ldr_output.glsl" );
        const curve = readShader( "common/tonemap_curve.glsl" );
        expect( ldr ).toMatch( /vec3 mapray_ldr_tonemap_inverse\( vec3 display_rgb \)/ );
        expect( ldr ).not.toMatch( /vec3 mapray_ldr_decode/ );
        expect( curve ).toContain( "ldr = vec3( 1.0 ) - exp( -exposed / MAPRAY_TONEMAP_WHITE_POINT );" );
        expect( curve ).toContain( "return -log( vec3( 1.0 ) - l ) * MAPRAY_TONEMAP_WHITE_POINT;" );
    } );

    test( "water is drawn in the HDR pass (RenderStage calls Scene.drawPbrMeshes)", () => {
        const scene = readSrc( "Scene.ts" );
        const stage = readSrc( "RenderStage.ts" );
        expect( scene ).toMatch( /drawPbrMeshes\( stage: RenderStage \)/ );
        // 対象の選び方は具象クラスではなくエンティティのプロパティ。
        expect( scene ).toMatch( /if \( !entity\.scene_referred \) continue;/ );
        expect( sceneReferred( WaterPolygonEntity ) ).toBe( true );
        expect( stage ).toMatch( /this\._scene\.drawPbrMeshes\( this \)/ );
        // 写しは写し元と同じ形式の 2 枚 (線形 RGBA16F と表示色 RGBA8)
        expect( scene ).toMatch( /_frame_buffer_for_scene_snapshot_hdr = snapshot\( TextureFormat\.Format\.RGBA16F \)/ );
        expect( scene ).toMatch( /_frame_buffer_for_scene_snapshot_ldr = snapshot\( TextureFormat\.Format\.RGBA8 \)/ );
    } );

} );


describe( "the moon is treated as a light source the same way as the sun", () => {

    test( "atmosphere.frag and atmosphere_ground.glsl use the same moonlight tint", () => {
        // 値は ShaderConstants.MOONLIGHT_TINT の 1 箇所。両シェーダはマクロを使い、自前の定義を持たない。
        for ( const file of [ "atmosphere.frag", "common/atmosphere_ground.glsl" ] ) {
            const src = readShader( file );
            expect( src ).toMatch( /MAPRAY_MOONLIGHT_TINT/ );
            expect( src ).not.toMatch( /MOONLIGHT_TINT\s*=/ );
        }
    } );

    test( "the moon disc radiance is L = E/Ω from the Moon illuminance and solid angle, with no constants of its own", () => {
        const src = readSrc( "MoonMaterial.ts" );
        expect( src ).not.toMatch( /FULL_MOON_ILLUMINANCE/ );
        expect( src ).not.toMatch( /MOON_SOLID_ANGLE/ );
        // 照度は他の消費者と同じ実効値 (太陽仰角の暗順応込み) を読む。設定値を直接読まない。
        expect( src ).toMatch( /resolveMoonIlluminance\( this\._viewer \) \/ moon\.solid_angle/ );
        expect( src ).not.toMatch( /moon\.illuminance/ );
    } );

    test( "3D models draw in the HDR pass before the water and stay physical", () => {
        const scene = readSrc( "Scene.ts" );
        // 既定は表示色。モデルは物理輝度だが、最前面へ重ねる anchor_mode は対象外。
        expect( sceneReferred( Entity ) ).toBe( false );
        expect( sceneReferred( ModelEntity, { anchor_mode: false } ) ).toBe( true );
        expect( sceneReferred( ModelEntity, { anchor_mode: true } ) ).toBe( false );
        // 描画順: 不透明 (モデル・木) → スナップショット → 写しを読む面 (水面) → 半透明。
        // 写しを撮る位置が水面より後ろへ回ると反射が 1 フレーム古い絵になり、木より前へ回ると
        // 木が反射に映らないので、前後関係すべてを押さえる。
        const draw = scene.slice( scene.indexOf( "_draw_primitive_lists( stage: RenderStage" ) );
        const at = needle => {
            const i = draw.indexOf( needle );
            expect( i ).toBeGreaterThanOrEqual( 0 );
            return i;
        };
        expect( at( "stage.encodeOpaquePrimitives( prims.opaque, opaque_state )" ) )
            .toBeLessThan( at( "_draw_opaque_renderables( stage, op_renderables, true, opaque_state )" ) );
        expect( at( "_draw_opaque_renderables( stage, op_renderables, true, opaque_state )" ) )
            .toBeLessThan( at( "stage.captureSceneSnapshot()" ) );
        expect( at( "stage.captureSceneSnapshot()" ) )
            .toBeLessThan( at( "stage.encodeOpaquePrimitives( prims.snapshot, opaque_state )" ) );
        expect( at( "stage.encodeOpaquePrimitives( prims.snapshot, opaque_state )" ) )
            .toBeLessThan( at( "_draw_translucent_primitives( stage, prims.translucent )" ) );
        // 照明結果は物理輝度なので、LDR 直描画では空・水面と同じ tonemap で終わる。
        // 表示色の変換 (u_inv_ldr_exposure) を掛けるのは表示色の 3 箇所だけ:
        // unlit の基本色、重み 0 の自己発光、大気ライティングなしの固定陰影 (B3D と同じ約束事)。
        const frag = readShader( "model.frag" );
        expect( frag ).toMatch( /lit = mapray_ldr_tonemap\( lit \);/ );
        expect( frag.match( /u_inv_ldr_exposure/g ) ).toHaveLength( 3 );
        // 表示色の符号化は GPU の sRGB 復号の逆関数 (正確な sRGB) で、2.2 乗の近似ではない
        expect( frag ).toMatch( /mapray_display_to_scene_additive\( model_linear_to_srgb\( emissive \), emissive, u_inv_ldr_exposure \)/ );
        expect( frag ).not.toMatch( /pow\( [a-z_.]+, vec3\( 1\.0 \/ 2\.2 \) \)/ );
        // LDR 直描画の大気なしでは加算項 (1/露出 で入った表示色の自己発光と局所光源) にも同じ露出 + tonemap を通す。
        expect( frag ).toMatch( /return base_srgb \* dlit \+ mapray_ldr_tonemap\( additive \);/ );
        expect( frag ).toMatch( /mapray_display_to_scene\( base_srgb, base\.rgb, u_inv_ldr_exposure \)/ );
        expect( frag ).toMatch( /mapray_display_to_scene\( base_srgb \* dlit, base_linear \* dlit, u_inv_ldr_exposure \)/ );
        // u_ldr_output は、モデルのパイプラインが読む u_ldr の値を、ステージがいまの ldr_output の表で作る
        expect( readSrc( "ModelPipeline.ts" ) ).toMatch( /SHARED_BLOCK_ENTRIES\.ldr_output,/ );
        expect( readSrc( "RenderStage.ts" ) ).toMatch( /return this\._stage_uniforms\[this\.ldr_output \? 1 : 0\];/ );
    } );


    test( "water receives the moon the same way as the sun (diffuse, glint, crest transmission, foam, reflected sky)", () => {
        const water = readShader( "water.frag" );
        expect( water ).toMatch( /u_moon_illuminance/ );
        expect( water ).toMatch( /u_moon_angular_radius/ );
        expect( water ).toMatch( /MAPRAY_MOONLIGHT_TINT/ );
        // 経路ごとに、月の方向と透過率を太陽と同じ関数へ渡していること。
        const code = water.replace( /\/\/[^\n]*/g, "" );
        const paths = {
            diffuse:      /downwellingFrom\(\s*flat_norm,\s*g_moon_light_v,\s*g_T_moon,/,
            glint:        /calcSpecularGGX\(\s*norm,\s*g_moon_light_v,[^;]*\*\s*g_T_moon\b/,
            column:       /downwellingDirect\(\s*n_v,\s*g_moon_light_v,\s*g_T_moon\s*\)/,
            crest:        /crestTransmission\([^;]*g_moon_light_v,\s*g_T_moon,/,
            foam:         /float\s+ndm\s*=\s*max\(\s*dot\(\s*norm_v,\s*g_moon_light_v\s*\)[\s\S]{0,80}?ndm\s*\*\s*g_T_moon/,
        };
        for ( const [ name, re ] of Object.entries( paths ) ) {
            expect( [ name, re.test( code ) ] ).toEqual( [ name, true ] );
        }
        const ground = readShader( "common/atmosphere_ground.glsl" );
        expect( ground ).toMatch( /u_moon_sky_view_lut/ );
        // 月の照度の解決は 1 点
        const lighting = readSrc( "AtmosphereLighting.ts" );
        expect( lighting ).toMatch( /export function resolveMoonIlluminance/ );
        expect( readSrc( "AtmosphereLUT.ts" ) ).toMatch( /resolveMoonIlluminance/ );
        expect( readSrc( "Atmosphere.ts" ) ).toMatch( /resolveMoonIlluminance/ );
    } );

} );


describe( "water Fresnel clamps cos to [0, 1] before subtracting", () => {

    // 内積は丸めで 1 を 1ulp 超えうる。1 - cos が負になると、平均したフレネルの
    // pow() が NaN を返し、bloom が画面の矩形へ広げる。
    test( "one_minus_cos is computed from the clamped dot product", () => {
        const water = readShader( "water.frag" );
        expect( water ).toMatch( /float one_minus_cos = 1\.0 - clamp\( dot\( norm, -eye \), 0\.0, 1\.0 \);/ );
        expect( water ).toMatch( /pow\( one_minus_cos, / );
    } );

} );


// 固定ライティングの式は B3D と 3D Tiles のシェーダに別々にあり、片方だけ変えると両形式の継ぎ目に色の段差が出る。
describe( "B3D and 3D Tiles shade a building with the same expression", () => {

    const b3d   = readShader( "b3d_basic.frag" );
    const tiles = readShader( "tiles3d_basic.frag" );
    const b3d_off   = b3d.slice( b3d.indexOf( "vec3 b3d_offlike_color(" ), b3d.indexOf( "void\nmain()" ) );
    const tiles_off = tiles.slice( tiles.indexOf( "vec3 tiles3d_offlike_color(" ), tiles.indexOf( "\n}\n", tiles.indexOf( "vec3 tiles3d_offlike_color(" ) ) );

    test( "the fixed-lighting path uses the same constant light and the same display mapping", () => {
        for ( const src of [ b3d_off, tiles_off ] ) {
            // 影は固定光の項にだけ掛かる (環境光の項は影でも残る)
            expect( src ).toMatch( /normal\.z \* MAPRAY_OFF_LIGHT_SHARE \* shadow_vis \+ MAPRAY_OFF_AMBIENT_SHARE/ );
            expect( src ).not.toMatch( /u_light_dir/ );
            expect( src ).toMatch( /if \( u_ldr_output \)/ );
            expect( src ).toMatch( /mapray_display_to_scene\(/ );
            expect( src ).not.toMatch( /u_sun_dir_gocs/ );
        }
        // 3D Tiles は線形で持つ色を表示色へ戻してから、B3D のテクスチャ色と同じ扱いにする
        expect( tiles_off ).toMatch( /vec3 display = pow\( albedo_linear, vec3\( 1\.0 \/ 2\.2 \) \);/ );
        expect( tiles_off ).toMatch( /return display \* dlit/ );
        // LDR 直描画は sRGB × 陰影。影は陰影に掛け、局所光源は後ろに足す
        expect( b3d_off ).toMatch( /return txi_srgb \* dlit \+ sign\( additive \) \* pow\( abs\( additive \), vec3\( 1\.0 \/ 2\.2 \) \);/ );
        expect( tiles_off ).toMatch( /return display \* dlit \+ sign\( additive \) \* pow\( abs\( additive \), vec3\( 1\.0 \/ 2\.2 \) \);/ );
    } );

    // SIMPLE は PHYSICAL から空気遠近の合成だけを除いたもの。別の正規化を持つと、
    // 同じ建物がモードの切り替えだけで明るさを変える。
    test( "SIMPLE lights with the shared irradiance and skips only the aerial perspective in both", () => {
        for ( const src of [ b3d, tiles ] ) {
            expect( ( src.match( /MaprayIrradiance E = mapray_irradiance\(/g ) ?? [] ).length ).toBe( 1 );
            expect( src ).toMatch( /= mapray_lambert\(/ );
            expect( src ).not.toMatch( /mapray_atmosphere_physical_light\(/ );
            expect( src ).toMatch( /#ifndef ATMOSPHERE_SIMPLE\n[^#]*mapray_atmosphere_compose_AP_linear\(/ );
            expect( src ).not.toMatch( /midday/ );
            expect( src ).not.toMatch( /u_display_to_scene;/ );
        }
    } );

    test( "the point cloud SIMPLE path uses the same physical function as its PHYSICAL path", () => {
        const pc = readSrc( "PointCloudMaterial.ts" );
        // GLSL の applyAtmosphereLighting と WGSL の mapray_pc_light に 1 つずつ
        expect( ( pc.match( /mapray_atmosphere_physical_light\(/g ) ?? [] ).length ).toBe( 2 );
        expect( pc ).toMatch( /const wgsl_lighting_func = `fn mapray_pc_light\(/ );
        expect( pc ).not.toMatch( /midday/ );
        expect( pc ).toMatch( /const fs_lit = is_simple\n\s*\? `o_color = vec4\( applyAtmosphereLighting\(/ );
    } );

    test( "neither shader re-encodes the output for LDR at the end of main", () => {
        // LDR 直描画は固定ライティングの経路が表示色を書き、大気の経路は HDR のフレームでしか通らない
        const tiles_main = tiles.slice( tiles.indexOf( "void\nmain()" ) );
        expect( tiles_main ).not.toMatch( /pow\( max\( out_color/ );
        expect( tiles_main ).not.toMatch( /mapray_ldr_encode\(/ );
    } );

} );


describe( "the building reflectance limit applies only where the atmosphere lights buildings", () => {

    // 固定ライティングの経路 (大気なし・OFF・LDR 直描画・大気の無い HDR) の色は上限で
    // 変えない約束がある。上限をテクスチャ色そのものに掛けると、その経路まで暗くなる。
    const code = readShader( "b3d_basic.frag" );
    const offlike = code.slice( code.indexOf( "vec3 b3d_offlike_color(" ), code.indexOf( "void\nmain()" ) );
    const lit_begin = code.indexOf( "if ( u_atmosphere_active ) {" );
    const lit_end   = code.indexOf( "else {", lit_begin );
    const lit = code.slice( lit_begin, lit_end );

    test( "the fixed-lighting path does not read the limit", () => {
        expect( offlike ).toMatch( /txi_srgb \* dlit/ );
        expect( offlike ).not.toMatch( /u_building_reflectance_limit/ );
    } );

    test( "the lit path caps linear reflectance once and PHYSICAL and SIMPLE use it", () => {
        expect( lit_begin ).toBeGreaterThan( 0 );
        expect( lit ).toMatch( /vec3 txi_linear = min\( pow\( txi_srgb, vec3\( 2\.2 \) \), vec3\( u_building_reflectance_limit \) \);/ );
        // 上限を通らない線形化が照らす経路に残ると、片方のモードだけ光る。
        expect( ( lit.match( /pow\( txi_srgb/g ) ?? [] ).length ).toBe( 1 );
        expect( lit ).toMatch( /mapray_lambert\( txi_linear,/ );
        // main の外でも使っていない (宣言 1 + 照らす経路 1)。
        expect( ( code.match( /u_building_reflectance_limit/g ) ?? [] ).length ).toBe( 2 );
    } );

    test( "the limit is bound in the shared binding so B3D and 3D Tiles get the same value", () => {
        expect( readSrc( "AtmosphereLighting.ts" ) ).toMatch(
            /u_building_reflectance_limit = atmosphere \? buildingReflectanceLimitOf\( atmosphere \) : 1\.0;/ );
    } );

} );


// glTF の COLOR_0 は VEC3 でも VEC4 でもよく、4 成分とも基本色に掛かる。vec3 で受けると、頂点色のアルファで
// 消すべき MASK の面が残る。OPAQUE は仕様上アルファを無視するので、テクスチャのアルファと同じ扱いにする。
describe( "3D Tiles vertex color carries its alpha", () => {

    const vert = readShader( "tiles3d_basic.vert" );
    const frag = readShader( "tiles3d_basic.frag" );

    test( "the vertex color attribute and varying are vec4", () => {
        expect( vert ).toMatch( /in vec4 a_vertex_color;/ );
        expect( vert ).toMatch( /out vec4 v_vertex_color;/ );
        expect( frag ).toMatch( /in vec4 v_vertex_color;/ );
    } );

    test( "the vertex alpha multiplies the alpha before the MASK cutoff except on OPAQUE materials", () => {
        const multiply = frag.indexOf( "color.a   *= u_ignore_texture_alpha > 0.5 ? 1.0 : v_vertex_color.a;" );
        expect( multiply ).toBeGreaterThan( 0 );
        expect( frag ).toMatch( /color\.rgb \*= v_vertex_color\.rgb;/ );
        expect( multiply ).toBeLessThan( frag.indexOf( "if ( color.a < u_alpha_cutoff ) {" ) );
    } );

} );


// MASK で残した画素の alpha を残すと、ブレンドやフレームバッファの alpha で背景が透ける。
// 閾値は素材の alpha に掛けるもので、スタイルの alpha は不透明にした後で掛ける。
describe( "3D Tiles MASK fragments are opaque", () => {

    const frag = readShader( "tiles3d_basic.frag" );

    test( "a fragment that passes the MASK cutoff gets an alpha of one", () => {
        expect( frag ).toMatch( /if \( color\.a < u_alpha_cutoff \) \{\s*discard;\s*\}\s*color\.a = 1\.0;/ );
    } );

    test( "the MASK cutoff runs before the feature style alpha is applied", () => {
        const cutoff = frag.indexOf( "if ( color.a < u_alpha_cutoff ) {" );
        expect( cutoff ).toBeGreaterThan( 0 );
        expect( cutoff ).toBeLessThan( frag.indexOf( "color.a * feature_style.a" ) );
    } );

} );


// glTF の doubleSided は、裏面の法線を反転してから陰影を計算する。反転しないと、裏から見た面は光源の反対を向き、
// 大気なしの固定ライティングでは真っ黒になる。陰影の経路 (固定ライティング / 大気 / 鏡面) はどれも TILES3D_SHADING_NORMAL を通す。
describe( "3D Tiles back faces flip the shading normal", () => {

    const frag = readShader( "tiles3d_basic.frag" );

    test( "the facing normal is reversed on back faces", () => {
        expect( frag ).toMatch( /vec3 tiles3d_facingNormal\( vec3 normal \)\s*\{\s*return gl_FrontFacing \? normal : -normal;\s*\}/ );
    } );

    test( "the vertex normal shading normal goes through the facing normal", () => {
        expect( frag ).toMatch( /#define TILES3D_SHADING_NORMAL\s+tiles3d_facingNormal\( normalize\( v_gocs_normal \) \)/ );
    } );

    test( "the normal mapped shading normal goes through the facing normal", () => {
        expect( frag ).toMatch( /return tiles3d_facingNormal\( normal_gocs \);/ );
    } );

    // 宣言・上の #define・tiles3d_shadingNormal の先頭・影の normal offset の 4 か所だけ。ほかで頂点法線を直接読むと、裏面で反転されない。
    // 影の normal offset も反転した幾何の法線を使う (下の describe)
    test( "no lighting path reads the vertex normal around the facing normal", () => {
        expect( frag.match( /\bv_gocs_normal\b/g ) ).toHaveLength( 4 );
        expect( frag.match( /csmSampleVisibility\( v_view_position, tiles3d_facingNormal\( normalize\( v_gocs_normal \) \) \)/g ) ).toHaveLength( 1 );
    } );

} );


// 影の normal-offset bias は幾何の面から参照点をずらす。法線マップやフックの後の法線を渡すと、
// 同じ面でも描画経路によって影の欠け方が変わり、フックで裏返した法線では向きが逆になる。
// 両面の材質の裏面では幾何の法線を視点の側へ反転する。反転しないと、日の当たる裏面は参照点が面の奥へずれて自分の影に入る。
// B3D は裏面を描かないので反転しない。
describe( "the shadow normal offset uses the geometric normal on every path", () => {

    const offsetNormals = name => [ ...readShader( name ).matchAll( /csmSampleVisibility\( v_view_position, ((?:[^()]|\((?:[^()]|\([^()]*\))*\))*) \)/g ) ].map( m => m[1] );

    test( "models, B3D and 3D Tiles pass the vertex normal before normal maps and hooks", () => {
        expect( offsetNormals( "model.frag" ) ).toEqual( [ "model_facing_geometric_normal()" ] );
        expect( offsetNormals( "b3d_basic.frag" ) ).toEqual( [ "v_gocs_normal", "v_gocs_normal" ] );
        expect( offsetNormals( "tiles3d_basic.frag" ) ).toEqual( [ "tiles3d_facingNormal( normalize( v_gocs_normal ) )" ] );
    } );

    test( "the model shadow normal is reversed on back faces of double-sided smooth-normal materials", () => {
        expect( readShader( "model.frag" ) ).toMatch(
            /vec3 model_facing_geometric_normal\(\)\s*\{\s*vec3 n = mapray_geometric_normal\(\);\s*#if defined\( DOUBLE_SIDED \) && !defined\( FLAT_NORMAL \)\s*if \( !gl_FrontFacing \) n = -n;\s*#endif\s*return n;\s*\}/ );
    } );

} );


// 影は影の地図を焼いた光源の直射にだけ掛かる。全体に掛ける底 (0.4) は物理に対応する量が無いので持たない。
describe( "the shadow darkens only the direct light of the light that baked the map", () => {

    const ground = readShader( "common/atmosphere_ground.glsl" );
    const surface = readShader( "surface.frag" );
    const b3d = readShader( "b3d_basic.frag" );
    const tiles = readShader( "tiles3d_basic.frag" );
    const model = readShader( "model.frag" );

    test( "no shader and no constant carries a shadow floor", () => {
        const files = [];
        const walk = dir => {
            for ( const e of fs.readdirSync( dir, { withFileTypes: true } ) ) {
                const p = path.join( dir, e.name );
                if ( e.isDirectory() ) walk( p );
                else if ( /\.(frag|vert|glsl)$/.test( e.name ) ) files.push( p );
            }
        };
        walk( SHADER_DIR );
        expect( files.length ).toBeGreaterThan( 0 );
        for ( const file of files ) {
            expect( [ file, fs.readFileSync( file, "utf8" ) ] ).not.toMatchObject( [ file, expect.stringMatching( /SHADOW_DARKNESS/ ) ] );
        }
        expect( readSrc( "ShaderConstants.ts" ) ).not.toMatch( /SHADOW_DARKNESS/ );
    } );

    test( "the shared irradiance applies the shadow visibility per light and the sky visibility to the sky", () => {
        expect( ground ).toMatch( /uniform vec2\s+u_shadow_light_select;/ );
        expect( ground ).toContain( "    return E.sun  * mix( 1.0, V_shadow, u_shadow_light_select.x )\n"
                                  + "         + E.moon * mix( 1.0, V_shadow, u_shadow_light_select.y )\n"
                                  + "         + E.sky  * V_sky;" );
        // 影を受けない面の関数はその合成 (可視性 1) で、別の式を持たない
        expect( ground ).toMatch( /mapray_shadowed_irradiance\( mapray_irradiance\( normal_gocs, world_position \), 1\.0, 1\.0 \)/ );
    } );

    test( "the ground, B3D and 3D Tiles pass the CSM visibility to the shared irradiance and never scale the whole result", () => {
        expect( surface ).toMatch( /mapray_shadowed_irradiance\( E, shadow_vis, 1\.0 \)/ );
        expect( b3d ).toMatch( /mapray_shadowed_irradiance\( E, csm_vis, 1\.0 \)/ );
        expect( tiles ).toMatch( /mapray_shadowed_irradiance\( E, csm_vis, 0\.0 \)/ );
        expect( tiles ).toMatch( /vec3 e_sky\s+= E\.sky \* sky_vis;/ );
        for ( const src of [ surface, b3d, tiles ] ) {
            expect( src ).not.toMatch( /\*= *csm_shadow_factor|\* *mix\( *MAPRAY_SHADOW/ );
        }
        // 3D Tiles は透過率を取り直さない (mapray_irradiance の 1 回だけ)
        expect( tiles ).not.toMatch( /mapray_atmosphere_T_to_top/ );
    } );

    test( "the glTF PBR model multiplies the sun and the moon terms by their own visibility", () => {
        expect( model ).toMatch( /float sun_vis\s+= mix\( 1\.0, shadow_vis, u_shadow_light_select\.x \);/ );
        expect( model ).toMatch( /float moon_vis = mix\( 1\.0, shadow_vis, u_shadow_light_select\.y \);/ );
        expect( model ).toMatch( /sun_irradiance = NdotL \* T_sun \* sun_above \* u_sun_illuminance \* sun_vis;/ );
        expect( model ).toMatch( /u_moon_illuminance \* MAPRAY_MOONLIGHT_TINT \* moon_vis\n/ );
        expect( model ).not.toMatch( /Lo_direct\s*\*=\s*shadow_vis/ );
        // 遮蔽は環境光にだけ
        expect( model ).toMatch( /Lo_ambient \*= occlusion;/ );
    } );

    test( "the fixed lighting paths apply the shadow to the fixed light share only", () => {
        expect( surface ).toMatch( /return MAPRAY_OFF_LIGHT_SHARE \* shadow_vis \+ MAPRAY_OFF_AMBIENT_SHARE;/ );
        expect( model ).toMatch( /N_view\.z \* MAPRAY_OFF_LIGHT_SHARE \* shadow_vis \+ MAPRAY_OFF_AMBIENT_SHARE/ );
        expect( tiles ).toMatch( /float dlit = MAPRAY_OFF_LIGHT_SHARE \* shadow_vis \+ MAPRAY_OFF_AMBIENT_SHARE;/ );
    } );

    test( "the light selection is bound once, in the shared atmosphere binding", () => {
        const lighting = readSrc( "AtmosphereLighting.ts" );
        expect( lighting ).toMatch( /u_shadow_light_select = \( viewer\.light_shadow\?\.light_select \?\? NO_SHADOW_LIGHT_SELECT \)/ );
        for ( const file of [ "SurfaceMaterial.ts", "B3dMaterial.ts", "3dtiles/Tiles3DMaterial.ts", "ModelMaterial.ts", "ReceiverLighting.ts", "StageBlocks.ts" ] ) {
            expect( readSrc( file ) ).not.toMatch( /u_shadow_light_select/ );
        }
        // シャドウマップを描画した光源が無いフレームは受光側も参照しない
        expect( readSrc( "StageBlocks.ts" ) ).toMatch( /ls\.active/ );
        // 影を受けるパイプラインは u_shadow を読み、値はステージが作る
        for ( const file of [ "SurfacePipeline.ts", "B3dPipeline.ts", "3dtiles/Tiles3DPipeline.ts", "ModelPipeline.ts" ] ) {
            expect( readSrc( file ) ).toMatch( /SHARED_BLOCK_ENTRIES\.shadow,/ );
        }
        expect( readSrc( "StageBlocks.ts" ) ).toMatch( /StageUniforms\.register\( SHADOW_BLOCK,\s+shadowValues \);/ );
    } );

} );


describe( "WGSL reads screen positions in the GL orientation where the value depends on them", () => {

    const WGSL_DIR = path.join( SHADER_DIR, "wgsl" );
    const wgslFiles = fs.readdirSync( WGSL_DIR ).filter( f => f.endsWith( ".wgsl" ) ).map( f => `wgsl/${f}` );

    // 空気遠近の画面座標とディザは `gl_FragCoord` の向きで決まる (common/atmosphere_ground.wgsl)。
    test( "every aerial perspective call passes a GL-oriented position", () => {
        let calls = 0;
        const not_gl = [];
        for ( const file of wgslFiles ) {
            const src = readShader( file );
            const gl_vars = [ ...src.matchAll( /let\s+(\w+)\s*=\s*mapray_gl_frag_coord\(/g ) ].map( m => m[1] );
            for ( const m of src.matchAll( /mapray_atmosphere_(?:compose_AP_linear|compose_AP|sample_AP)\(\s*([^,]+?),/g ) ) {
                ++calls;
                const arg = m[1].trim();
                if ( !arg.startsWith( "mapray_gl_frag_coord(" ) && !gl_vars.includes( arg ) ) not_gl.push( `${file}: ${arg}` );
            }
        }
        expect( not_gl ).toEqual( [] );
        expect( calls ).toBeGreaterThan( 0 );
    } );

    test( "the water reflection jitter hashes the GL-oriented pixel", () => {
        const water = readShader( "wgsl/water.frag.wgsl" );
        const m = water.match( /let\s+fc\s*=\s*vec2<u32>\(([^;]*)\);\s*var\s+h\s*=\s*fc\.x \* 1973u/ );
        expect( m ).not.toBeNull();
        expect( m[1] ).toMatch( /^\s*mapray_gl_frag_coord\(/ );
    } );

} );


describe( "the WebGPU scene snapshot resolves color like blitFramebuffer", () => {

    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ],
                                   depth_stencil: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const fragmentOf = variant => stripComments( SnapshotPipeline.option( pass, SnapshotPipeline.RENDER_STATE, variant ).shader.fragment_wgsl );

    test( "a multisampled color source averages every sample", () => {
        const fs_msaa = fragmentOf( { color_msaa: true, depth_msaa: true } );
        expect( fs_msaa ).toMatch( /let n = textureNumSamples\( u_scene_color \);/ );
        expect( fs_msaa ).toMatch( /for \( var i = 0u; i < n; i\+\+ \) \{\s*sum \+= textureLoad\( u_scene_color, at, i \);\s*\}/ );
        expect( fs_msaa ).toMatch( /return sum \/ f32\( n \);/ );
    } );

    test( "a single-sample color source is read once", () => {
        const fs_single = fragmentOf( { color_msaa: false, depth_msaa: true } );
        expect( fs_single ).not.toMatch( /textureNumSamples/ );
        expect( fs_single ).toMatch( /return textureLoad\( u_scene_color, at, 0 \);/ );
    } );

} );


// 局所光源の光度と色は負の値もそのまま描く。gamma の pow の底が負だと GLSL では未定義 (NaN になりうる) なので、
// 負になりうる値は符号を保って写す。
describe( "gamma encoding keeps the sign of values that can be negative", () => {

    test.each( [
        [ "common/tonemap_curve.glsl", "ldr" ],
        [ "surface.frag",              "punctual" ],
        [ "b3d_basic.frag",            "additive" ],
        [ "tiles3d_basic.frag",        "additive" ],
    ] )( "%s encodes %s with sign and abs", ( file, name ) => {
        const src = readShader( file );
        const signed = new RegExp( `sign\\( ${name} \\) \\* pow\\( abs\\( ${name} \\), vec3\\( 1\\.0 / 2\\.2 \\) \\)` );
        expect( src ).toMatch( signed );
        expect( src ).not.toMatch( new RegExp( `pow\\( ${name}\\s*,` ) );
    } );

} );
