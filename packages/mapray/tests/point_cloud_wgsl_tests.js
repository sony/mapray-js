// 点群のフックから生成した WGSL に、テンプレートが参照する関数が定義され、GLSL の構文が混ざっていないことを確認する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { createGLEnvStub } from "./mocks/glenv-stub.js";
import PointCloudMaterial from "../dist/es/PointCloudMaterial";
import PointCloud from "../dist/es/PointCloud";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";

const RENDER_TARGET_SCENE = "SCENE";
const RENDER_TARGET_RID   = "RID";


function createViewer()
{
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    return {
        glenv,
        atmosphere: undefined,
        sun: { sun_direction: [ 0.0, 0.0, 1.0 ] },
        moon: undefined,
        scene: { _render_cache: {} },
        camera: { fov: 46.0 },
        canvas_element: { width: 600, height: 400 },
    };
}


function createStage( viewer, target = RENDER_TARGET_SCENE )
{
    return {
        viewer,
        glenv: viewer.glenv,
        getRenderTarget: () => target,
        width: 600, height: 400,
        ldr_output: false,
        ldr_exposure: 1.0,
        pixel_step: 1.0,
    };
}


function createBox( lighting = AtmosphereLightingMode.SIMPLE,
                    shape = PointCloud.PointShapeType.CIRCLE )
{
    return {
        owner: {
            atmosphere_lighting_mode: lighting,
            getPointShape: () => shape,
            getDebugPlugin: () => undefined,
        },
    };
}


/** テンプレートが呼ぶ関数。合成結果に全部定義されていなければ WGSL は成立しない */
const VERTEX_REQUIRED   = [ "mapray_pc_clip", "mapray_pc_point_size", "mapray_pc_color",
                            "mapray_pc_visibility", "mapray_pc_gocs" ];
const FRAGMENT_REQUIRED = [ "mapray_pc_keep", "mapray_pc_shade", "mapray_pc_post" ];

/** compute ラスタのテンプレートが呼ぶ関数 */
const COMPUTE_REQUIRED  = [ "mapray_pc_pack_attr", "mapray_pc_project", ...VERTEX_REQUIRED ];


function compose( material, stage, box, stage_name )
{
    const hooks = material.populateShaderHooks( stage, box );
    return material.createWgslShader( stage_name, hooks );
}


/** コメントを除く。「`gl_PointCoord` 相当」のような注記を拾わないため */
function code( src )
{
    return src.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );
}


describe.each( [
    [ "SCENE / SIMPLE",   RENDER_TARGET_SCENE, AtmosphereLightingMode.SIMPLE ],
    [ "SCENE / PHYSICAL", RENDER_TARGET_SCENE, AtmosphereLightingMode.PHYSICAL ],
    [ "SCENE / OFF",      RENDER_TARGET_SCENE, AtmosphereLightingMode.OFF ],
    [ "RID",              RENDER_TARGET_RID,   AtmosphereLightingMode.SIMPLE ],
] )( "%s", ( _name, target, lighting ) => {

    test( "every function the shader wrapper calls is defined", () => {
        const viewer = createViewer();
        const material = new PointCloudMaterial( viewer, {} );
        const stage = createStage( viewer, target );
        const box = createBox( lighting );

        const vs = compose( material, stage, box, "vertex_shader" );
        for ( const name of VERTEX_REQUIRED ) {
            expect( vs ).toContain( `fn ${name}(` );
        }

        const fs = compose( material, stage, box, "fragment_shader" );
        for ( const name of FRAGMENT_REQUIRED ) {
            expect( fs ).toContain( `fn ${name}(` );
        }
    } );


    test( "no GLSL syntax is mixed in", () => {
        const viewer = createViewer();
        const material = new PointCloudMaterial( viewer, {} );
        const stage = createStage( viewer, target );
        const box = createBox( lighting );

        for ( const which of [ "vertex_shader", "fragment_shader" ] ) {
            const src = code( compose( material, stage, box, which ) );
            // WGSL に無いもの
            expect( src ).not.toContain( "gl_Position" );
            expect( src ).not.toContain( "gl_PointSize" );
            expect( src ).not.toContain( "gl_PointCoord" );
            expect( src ).not.toContain( "gl_FragCoord" );
            // 前方宣言 (`fn 名( ... );`) を出してはいけない
            expect( src ).not.toMatch( /fn\s+\w+\s*\([^)]*\)\s*(->[^{;]*)?;/ );
        }
    } );


    test( "there is exactly one entry point each", () => {
        const viewer = createViewer();
        const material = new PointCloudMaterial( viewer, {} );
        const stage = createStage( viewer, target );
        const box = createBox( lighting );

        const vs = compose( material, stage, box, "vertex_shader" );
        expect( vs.match( /@vertex/g ) ).toHaveLength( 1 );

        const fs = compose( material, stage, box, "fragment_shader" );
        expect( fs.match( /@fragment/g ) ).toHaveLength( 1 );
    } );
} );


describe.each( [
    [ "SCENE / SIMPLE",   AtmosphereLightingMode.SIMPLE ],
    [ "SCENE / PHYSICAL", AtmosphereLightingMode.PHYSICAL ],
    [ "SCENE / OFF",      AtmosphereLightingMode.OFF ],
] )( "compute raster %s", ( _name, lighting ) => {

    test( "every function the shader wrapper calls is defined", () => {
        const viewer = createViewer();
        const material = new PointCloudMaterial( viewer, {} );
        const stage = createStage( viewer );
        const box = createBox( lighting );

        for ( const which of [ "compute_depth_shader", "compute_color_shader" ] ) {
            const src = compose( material, stage, box, which );
            for ( const name of COMPUTE_REQUIRED ) {
                expect( src ).toContain( `fn ${name}(` );
            }
        }

        // テンプレートは 1 ピクセルしか覆わない点を `mapray_pc_keep` で落とすので、**どちらのパスも**
        // 同じ判定を持たなければならない (色を書く点が深度に居ないことになる)
        for ( const which of [ "compute_depth_shader", "compute_color_shader" ] ) {
            const src = compose( material, stage, box, which );
            expect( src ).toContain( "fn mapray_pc_keep(" );
            expect( src ).toContain( "mapray_pc_keep( hit.vertex )" );
        }

        // 色を決めるのは色パスだけ
        const color = compose( material, stage, box, "compute_color_shader" );
        expect( color ).toContain( "mapray_pc_post( hit.vertex, mapray_pc_shade( hit.vertex ) )" );
        const depth = compose( material, stage, box, "compute_depth_shader" );
        expect( depth ).not.toContain( "mapray_pc_post( hit.vertex" );
    } );


    test( "there is one entry point and no render-stage entry point", () => {
        const viewer = createViewer();
        const material = new PointCloudMaterial( viewer, {} );
        const stage = createStage( viewer );
        const box = createBox( lighting );

        for ( const which of [ "compute_depth_shader", "compute_color_shader" ] ) {
            const src = compose( material, stage, box, which );
            expect( src.match( /@compute/g ) ).toHaveLength( 1 );
            expect( src ).not.toContain( "@vertex" );
            expect( src ).not.toContain( "@fragment" );
            // compute では入出力の属性を持たない構造体を使う
            expect( src ).not.toContain( "@location(" );
        }
    } );


    test( "no GLSL syntax is mixed in", () => {
        const viewer = createViewer();
        const material = new PointCloudMaterial( viewer, {} );
        const stage = createStage( viewer );
        const box = createBox( lighting );

        for ( const which of [ "compute_depth_shader", "compute_color_shader" ] ) {
            const src = code( compose( material, stage, box, which ) );
            expect( src ).not.toContain( "gl_Position" );
            expect( src ).not.toContain( "gl_PointSize" );
            expect( src ).not.toContain( "gl_PointCoord" );
            expect( src ).not.toContain( "gl_FragCoord" );
            expect( src ).not.toMatch( /fn\s+\w+\s*\([^)]*\)\s*(->[^{;]*)?;/ );
        }
    } );
} );


test( "the compute color pass writes only points whose depth matches", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const src = compose( material, createStage( viewer ), createBox(), "compute_color_shader" );

    // 残る点以外が色を書くと、手前の点が奥の色になる
    expect( src ).toContain( "atomicLoad( &u_inv_depth[hit.at] ) != hit.inv_depth" );
    expect( src ).toContain( "pack2x16float" );
    // 色を書いた点だけが resolve に採られうる。タイルの最大サイズが resolve の走査半径
    expect( src ).toContain( "atomicMax( &u_tile_size[hit.tile], hit.attr & 0x7Fu )" );
} );


test( "the compute depth pass decides with atomicMax on reversed depth", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const src = compose( material, createStage( viewer ), createBox(), "compute_depth_shader" );

    // 0 を「空」に空けるため反転する。atomicMin だと 0 埋めが最も手前になる
    expect( src ).toContain( "atomicMax( &u_inv_depth[hit.at], hit.inv_depth )" );
    expect( src ).toContain( "( mapray_pc_reverse_depth( ndc.z ) << 8u ) | tie" );
} );


test( "the rejection formula differs per point shape", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );

    const rect = compose( material, stage,
        createBox( AtmosphereLightingMode.SIMPLE, PointCloud.PointShapeType.RECTANGLE ),
        "fragment_shader" );
    expect( rect ).toContain( "return in.visibility >= 0.9;" );

    const grad = compose( material, stage,
        createBox( AtmosphereLightingMode.SIMPLE, PointCloud.PointShapeType.GRADIENT_CIRCLE ),
        "fragment_shader" );
    expect( grad ).toContain( "length( p ) < 1.0" );
} );


// フラグメントステージに `discard` が 1 つでも在ると early-Z が切れる。矩形の discard の判定は
// `in.visibility >= 0.9` だけで常に真なので、テンプレートは `discard` を書かない
test( "the rectangle shader writes no discard while the circle shader does", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );

    const rect = compose( material, stage,
        createBox( AtmosphereLightingMode.SIMPLE, PointCloud.PointShapeType.RECTANGLE ),
        "fragment_shader" );
    expect( code( rect ) ).not.toContain( "discard" );

    for ( const shape of [ PointCloud.PointShapeType.CIRCLE,
                           PointCloud.PointShapeType.CIRCLE_WITH_BORDER,
                           PointCloud.PointShapeType.GRADIENT_CIRCLE ] ) {
        const src = compose( material, stage,
            createBox( AtmosphereLightingMode.SIMPLE, shape ), "fragment_shader" );
        expect( code( src ) ).toContain( "if ( !mapray_pc_keep( in ) ) { discard; }" );
    }
} );


// ディスクリプタへ合成済みシェーダを渡した経路
const PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );


test( "the descriptor uses the composed shader as is and only adds a preamble", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );
    const box = createBox();

    material.updatePointCloudMaterial( stage, box );
    const option = material.pipelineOption( PASS, new RenderState( {} ) );
    expect( option ).not.toBeNull();

    // テンプレートが呼ぶ関数がディスクリプタの出力にも在る
    expect( option.shader.vertex_wgsl ).toContain( "fn mapray_pc_clip(" );
    expect( option.shader.fragment_wgsl ).toContain( "fn mapray_pc_keep(" );
    // プリアンブル (uniform 構造体とバインドの宣言) が足されている
    expect( option.shader.vertex_wgsl ).toContain( "var<uniform> u_draw" );
    expect( option.shader.fragment_wgsl ).toContain( "var<uniform> u_atmosphere" );
    // GLSL も合成済みのもの
    expect( option.shader.vertex_glsl ).toContain( "getPosition" );
} );


test( "calling before composition returns no descriptor", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    expect( material.pipelineOption( PASS, new RenderState( {} ) ) ).toBeNull();
} );


test( "the variant is determined by the box and the render target", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );

    // ピック時は大気の LUT を使わない。バインドグループは宣言したリソースをすべて要求するため、
    // ピック用のディスクリプタでは `u_transmittance_lut` を宣言しない。
    material.updatePointCloudMaterial( createStage( viewer, RENDER_TARGET_RID ), createBox() );
    const rid = material.pipelineOption( PASS, new RenderState( {} ) );
    expect( rid.bind_group_layouts ).toHaveLength( 1 );
    expect( JSON.stringify( rid.bind_group_layouts ) ).not.toContain( "u_transmittance_lut" );

    material.updatePointCloudMaterial(
        createStage( viewer ),
        createBox( AtmosphereLightingMode.PHYSICAL, PointCloud.PointShapeType.GRADIENT_CIRCLE ) );
    const scene = material.pipelineOption( PASS, new RenderState( {} ) );
    expect( scene.bind_group_layouts ).toHaveLength( 2 );
    expect( JSON.stringify( scene.bind_group_layouts ) ).toContain( "u_transmittance_lut" );
    expect( scene.shader.fragment_wgsl ).toContain( "length( p ) < 1.0" );
} );
