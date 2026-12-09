// 点群のコンピュート描画で使うデータの配置と、クアッドへの切り替えを検証する。
// コンピュートシェーダが中心ピクセルに書き込んだ深度と色を、解決パスが近傍に広げる。
// 書き込み側と読み出し側が同じデータ配置を使うよう、PointCloudComputeRaster と WGSL の定数を比較する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { createGLEnvStub } from "./mocks/glenv-stub.js";
import Device from "../dist/es/gpu/Device";
import PointCloud from "../dist/es/PointCloud";
import PointCloudComputePipeline from "../dist/es/PointCloudComputePipeline";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import PointCloudComputeRaster from "../dist/es/PointCloudComputeRaster";
import PointCloudComputeConstants from "../dist/es/PointCloudComputeConstants";
import PointCloudMaterial from "../dist/es/PointCloudMaterial";
import { reprojectWorkgroups } from "../dist/es/PointCloudComputeEncoder";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";

const RENDER_TARGET_SCENE = "SCENE";
const RENDER_TARGET_RID   = "RID";


/** compute が使えることになっている環境 */
function createViewer( supports_compute = true )
{
    const stub  = createGLStub();
    const glenv = createGLEnvStub( stub );
    // 本物の WebGL2Device の features に COMPUTE は無い。compute の枝を通すために被せる
    Object.defineProperty( glenv.device, "features", {
        value: new Set( supports_compute ? [ Device.Feature.COMPUTE ] : [] ),
    } );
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


function createBox( shape = PointCloud.PointShapeType.CIRCLE,
                    lighting = AtmosphereLightingMode.SIMPLE )
{
    return {
        owner: {
            atmosphere_lighting_mode: lighting,
            getPointShape: () => shape,
            getDebugPlugin: () => undefined,
        },
    };
}


// ---------------- リバース Z ----------------

test( "reversed depth grows toward the camera and keeps 0 reserved for the sky", () => {
    const near = PointCloudComputeRaster.encodeInvDepth( 0.1 );
    const far  = PointCloudComputeRaster.encodeInvDepth( 0.9 );

    expect( near ).toBeGreaterThan( far );
    // 最も奥 (深度 1) でも 0 にならない。0 は「そのピクセルに点が無い」の目印
    expect( PointCloudComputeRaster.encodeInvDepth( 1.0 ) ).toBeGreaterThan( 0 );
    // 32 bit の中に収まる。下位 8 bit は順位
    expect( PointCloudComputeRaster.encodeInvDepth( 0.0, 0xFF ) ).toBe( 0xFFFFFFFF );
} );


test( "at equal depth the point with the larger rank wins, and a depth difference takes precedence over rank", () => {
    const d = 0.5;
    expect( PointCloudComputeRaster.encodeInvDepth( d, 0x81 ) )
        .toBeGreaterThan( PointCloudComputeRaster.encodeInvDepth( d, 0x80 ) );
    // 1 刻み手前の点は順位が最小でも勝つ
    const nearer = d - 1 / PointCloudComputeRaster.DEPTH_SCALE;
    expect( PointCloudComputeRaster.encodeInvDepth( nearer, 0x80 ) )
        .toBeGreaterThan( PointCloudComputeRaster.encodeInvDepth( d, 0xFF ) );
    // 順位は最上位が立っていて 0 (空) にならず、点ごとにばらける
    const ties = new Set();
    for ( let i = 0; i < 1000; ++i ) {
        const t = PointCloudComputeRaster.tieOf( i, 3 );
        expect( t & 0x80 ).toBe( 0x80 );
        ties.add( t );
    }
    expect( ties.size ).toBe( 128 );
} );


test( "the rank formula matches WGSL", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    material.updatePointCloudMaterial( createStage( viewer ), createBox() );
    const src = material.computePipelineOptions().depth.shader.compute_wgsl;
    expect( src ).toContain( "( ( u_draw.u_first_point + index ) * 2654435761u + u_draw.u_slot * 40503u ) >> 25u" );
    expect( src ).toContain( "( mapray_pc_reverse_depth( ndc.z ) << 8u ) | tie" );
} );


test( "reversed depth is monotonic at 24-bit steps", () => {
    let prev = Infinity;
    for ( let i = 0; i <= 4096; ++i ) {
        const inv = PointCloudComputeRaster.encodeInvDepth( i / 4096 );
        expect( inv ).toBeLessThan( prev );
        prev = inv;
    }
} );


test( "out-of-range depth is clamped to the edge", () => {
    expect( PointCloudComputeRaster.encodeInvDepth( -1 ) )
        .toBe( PointCloudComputeRaster.encodeInvDepth( 0 ) );
    expect( PointCloudComputeRaster.encodeInvDepth( 2 ) )
        .toBe( PointCloudComputeRaster.encodeInvDepth( 1 ) );
} );


// ---------------- 点の属性 (大きさ・中心の小数部・形) ----------------

test( "point attributes fit in the upper 16 bits of the color word", () => {
    const bits = PointCloudComputeRaster.encodeAttributes( 2.5, 0.25, 0.75, true );
    expect( bits ).toBeGreaterThan( 0 );
    expect( bits ).toBeLessThan( 0x10000 );
} );


test( "point attributes round-trip through packing", () => {
    const a = PointCloudComputeRaster.decodeAttributes(
        PointCloudComputeRaster.encodeAttributes( 2.5, 0.25, 0.75, true ) );

    expect( a.size_px ).toBe( 2.5 );
    expect( a.circle ).toBe( true );
    // 小数部はバケットの中央で戻るので、バケットの幅の半分だけずれる
    expect( a.frac_x ).toBeCloseTo( 0.25 + 1 / 32, 6 );
    expect( a.frac_y ).toBeCloseTo( 0.75 + 1 / 32, 6 );

    const b = PointCloudComputeRaster.decodeAttributes(
        PointCloudComputeRaster.encodeAttributes( 1, 0.0, 0.0, false ) );
    expect( b.size_px ).toBe( 1 );
    expect( b.circle ).toBe( false );
} );


test( "attribute quantization error does not exceed half a bucket", () => {
    // 大きさは 7 bit で上限 10 px を持つため 1/8 px 刻み (バケットの半分は 1/16 px)。
    // 小数部は 4 bit + バケットの中央で戻すので 1/32 px
    for ( let i = 0; i < 128; ++i ) {
        const size = 1 + i * ( ( PointCloudComputePipeline.MAX_POINT_SIZE - 1 ) / 128 );
        const frac = i / 128;
        const a = PointCloudComputeRaster.decodeAttributes(
            PointCloudComputeRaster.encodeAttributes( size, frac, frac, false ) );

        expect( Math.abs( a.size_px - size ) )
            .toBeLessThanOrEqual( 0.5 / PointCloudComputeRaster.SIZE_STEP );
        expect( Math.abs( a.frac_x - frac ) ).toBeLessThanOrEqual( 1 / 32 );
        expect( Math.abs( a.frac_y - frac ) ).toBeLessThanOrEqual( 1 / 32 );
    }
} );


test( "the maximum handled size round-trips without saturating", () => {
    // 大きさは 7 bit しか無い。1/16 px 刻みだと 7.94 px で飽和し、10 px の点が
    // 8 px として resolve に読まれる (走査半径も 5 ではなく 4 になる)
    const a = PointCloudComputeRaster.decodeAttributes(
        PointCloudComputeRaster.encodeAttributes(
            PointCloudComputePipeline.MAX_POINT_SIZE, 0.5, 0.5, false ) );

    expect( a.size_px ).toBe( PointCloudComputePipeline.MAX_POINT_SIZE );
} );


test( "the 1 shape bit does not corrupt size or fraction position", () => {
    const square = PointCloudComputeRaster.decodeAttributes(
        PointCloudComputeRaster.encodeAttributes( 3, 0.5, 0.5, false ) );
    const circle = PointCloudComputeRaster.decodeAttributes(
        PointCloudComputeRaster.encodeAttributes( 3, 0.5, 0.5, true ) );

    expect( square.circle ).toBe( false );
    expect( circle.circle ).toBe( true );
    expect( circle.size_px ).toBe( square.size_px );
    expect( circle.frac_x ).toBe( square.frac_x );
} );


test( "the packing constants keep the layout the shaders were written for", () => {
    // 24 bit の深度、7 bit の大きさ、4 bit の小数部を前提にビットを割り振っている
    expect( PointCloudComputeRaster.DEPTH_SCALE ).toBe( 16777215 );
    expect( PointCloudComputeRaster.SIZE_STEP ).toBe( 8 );
    expect( PointCloudComputeRaster.FRAC_STEP ).toBe( 16 );
    expect( PointCloudComputeRaster.TILE_SIZE ).toBe( 16 );
} );


test( "the WGSL declarations carry the CPU packing constants", () => {
    const decl = PointCloudComputeConstants.wgsl();
    expect( decl ).toContain( `const MAPRAY_PC_DEPTH_SCALE : f32 = ${PointCloudComputeRaster.DEPTH_SCALE}.0;` );
    expect( decl ).toContain( `const MAPRAY_PC_SIZE_STEP : f32 = ${PointCloudComputeRaster.SIZE_STEP}.0;` );
    expect( decl ).toContain( `const MAPRAY_PC_FRAC_STEP : f32 = ${PointCloudComputeRaster.FRAC_STEP}.0;` );
    expect( decl ).toContain( `const MAPRAY_PC_TILE : i32 = ${PointCloudComputeRaster.TILE_SIZE};` );
} );


/** 既定のマテリアルの compute のディスクリプタ */
function computeOptions()
{
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    material.updatePointCloudMaterial( createStage( viewer ), createBox() );
    return material.computePipelineOptions();
}


test.each( [
    [ "compute depth pass", () => computeOptions().depth.shader.compute_wgsl ],
    [ "compute color pass", () => computeOptions().color.shader.compute_wgsl ],
    [ "resolve",            () => PointCloudComputePipeline.resolveOption( RESOLVE_PASS, new RenderState( {} ) ).shader.fragment_wgsl ],
    [ "reproject depth",    () => PointCloudComputePipeline.REPROJECT_DEPTH_OPTION.shader.compute_wgsl ],
    [ "reproject color",    () => PointCloudComputePipeline.REPROJECT_COLOR_OPTION.shader.compute_wgsl ],
] )( "the %s shader reads the packing constants from the shared declarations, not its own copy", ( _, sourceOf ) => {
    const src = sourceOf();
    // マテリアルの組み立てはコメントを空白に置き換えるので、宣言は 1 行ずつ探す
    for ( const line of PointCloudComputeConstants.wgsl().split( "\n" ).filter( l => l !== "" ) ) {
        expect( src ).toContain( line );
    }
    // 宣言は 1 か所だけ。複製が残ると片方だけ変えたときに気づけない
    expect( src.split( "const MAPRAY_PC_TILE" ).length ).toBe( 2 );
} );


test( "the tile is larger than the scan radius upper limit", () => {
    // resolve は自分と隣接 8 タイルしか見ない。タイルが走査半径以下だと、覆いうる点の
    // 中心が 9 タイルの外に出て取りこぼす
    expect( PointCloudComputeRaster.TILE_SIZE )
        .toBeGreaterThan( PointCloudComputePipeline.MAX_SCAN_RADIUS );
} );


// ---------------- 振り分け ----------------

test( "compute handles only rectangle and circle shapes", () => {
    expect( PointCloudComputePipeline.acceptsShape( PointCloud.PointShapeType.RECTANGLE ) ).toBe( true );
    expect( PointCloudComputePipeline.acceptsShape( PointCloud.PointShapeType.CIRCLE ) ).toBe( true );
    // 縁の色が座標で変わる形は、色を compute・覆うピクセルを resolve と分けられない
    expect( PointCloudComputePipeline.acceptsShape( PointCloud.PointShapeType.CIRCLE_WITH_BORDER ) ).toBe( false );
    expect( PointCloudComputePipeline.acceptsShape( PointCloud.PointShapeType.GRADIENT_CIRCLE ) ).toBe( false );
} );


test( "compute handles only points from 1px to 10px", () => {
    // 上限は FLEXIBLE の点の大きさの上限 (`getPointSizeLimit` の既定値) と同じ
    expect( PointCloudComputePipeline.MAX_POINT_SIZE ).toBe( 10 );

    for ( const [ point_size, expected ] of [
        [ -0.02, false ],   // MILLIMETERS の係数。px 幅がクリップ座標でしか決まらない
        [ 0.5,   false ],
        [ 1,     true  ],
        [ 2.4,   true  ],
        [ 3,     true  ],
        [ 9.5,   true  ],
        [ 10,    true  ],
        [ 10.5,  false ],
        [ 30,    false ],
    ] ) {
        expect( PointCloudComputePipeline.acceptsPointSize( point_size ) ).toBe( expected );
    }
} );


test( "dispatch checks both shape and size", () => {
    const S = PointCloud.PointShapeType;
    expect( PointCloudComputePipeline.accepts( S.CIRCLE, 2 ) ).toBe( true );
    expect( PointCloudComputePipeline.accepts( S.CIRCLE, 12 ) ).toBe( false );
    expect( PointCloudComputePipeline.accepts( S.GRADIENT_CIRCLE, 2 ) ).toBe( false );
} );


test( "the scan radius does not miss any pixel a point can cover", () => {
    // GL の点は「ピクセルの中心が一辺 size の正方形の中」で覆われる。
    // |dx + 0.5 - 小数部| < size / 2 を満たす整数 dx が半径の中に居ること
    for ( let i = 8; i <= 64; ++i ) {
        const size = i * 0.125;
        const R = PointCloudComputePipeline.scanRadius( size );
        for ( let f = 0; f < 1; f += 1 / 64 ) {
            for ( let dx = -R - 3; dx <= R + 3; ++dx ) {
                if ( Math.abs( dx + 0.5 - f ) < size / 2 ) {
                    expect( Math.abs( dx ) ).toBeLessThanOrEqual( R );
                }
            }
        }
    }
} );


test( "a 1px point looks only at its center pixel", () => {
    expect( PointCloudComputePipeline.scanRadius( 1 ) ).toBe( 0 );
    expect( PointCloudComputePipeline.scanRadius( 2 ) ).toBe( 1 );
    expect( PointCloudComputePipeline.scanRadius( 3 ) ).toBe( 1 );
    expect( PointCloudComputePipeline.scanRadius( 4 ) ).toBe( 2 );
    expect( PointCloudComputePipeline.MAX_SCAN_RADIUS ).toBe( 5 );
} );


// ---------------- マテリアルが返すディスクリプタ ----------------

test( "a compute descriptor is attached only to boxes WebGPU can handle", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );

    material.updatePointCloudMaterial( stage, createBox( PointCloud.PointShapeType.CIRCLE ) );
    const made = material.computePipelineOptions();
    expect( made ).not.toBeNull();
    expect( made.depth.shader.compute_wgsl ).toContain( "@compute" );
    expect( made.color.shader.compute_wgsl ).toContain( "@compute" );
    expect( made.depth.bind_group_layouts ).toHaveLength( 3 );
} );


test( "a point shape that cannot be handled gets no compute descriptor", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = createStage( viewer );

    material.updatePointCloudMaterial( stage,
        createBox( PointCloud.PointShapeType.CIRCLE_WITH_BORDER ) );
    expect( material.computePipelineOptions() ).toBeNull();

    material.updatePointCloudMaterial( stage,
        createBox( PointCloud.PointShapeType.GRADIENT_CIRCLE ) );
    expect( material.computePipelineOptions() ).toBeNull();
} );


test( "picking (RID) gets no compute descriptor", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );

    material.updatePointCloudMaterial( createStage( viewer, RENDER_TARGET_RID ), createBox() );
    expect( material.computePipelineOptions() ).toBeNull();
} );


test( "a backend without compute builds no descriptor", () => {
    const viewer = createViewer( false );
    const material = new PointCloudMaterial( viewer, {} );

    material.updatePointCloudMaterial( createStage( viewer ), createBox() );
    expect( material.computePipelineOptions() ).toBeNull();
} );


test( "a material with uniforms added at runtime gets no compute descriptor", () => {
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    material.registerUniform( { name: "u_extra", type: "float", initialValue: 1.0 } );

    material.updatePointCloudMaterial( createStage( viewer ), createBox() );
    expect( material.computePipelineOptions() ).toBeNull();
} );


// ---------------- compute の uniform ----------------

test( "the compute uniforms keep the quad path layout as their prefix", () => {
    // マテリアルはクアッドの経路の並びへ送り、compute はその領域に重ねて読む。
    // 先頭が食い違うと箱の行列や点の大きさが別の場所から読まれる
    for ( const quad of PointCloudPipeline.DRAW_UNIFORMS.uniforms ) {
        const compute = PointCloudComputePipeline.DRAW_UNIFORMS.get( quad.name );
        expect( compute ).toBeDefined();
        expect( compute.byte_offset ).toBe( quad.byte_offset );
        expect( compute.type ).toBe( quad.type );
    }

    expect( PointCloudComputePipeline.DRAW_UNIFORMS.get( "u_first_point" ) ).toBeDefined();
    expect( PointCloudComputePipeline.DRAW_UNIFORMS.get( "u_point_count" ) ).toBeDefined();
    expect( PointCloudComputePipeline.DRAW_UNIFORMS.byte_size )
        .toBeGreaterThanOrEqual( PointCloudPipeline.DRAW_UNIFORMS.byte_size );
} );


// ---------------- resolve のディスクリプタ ----------------

const RESOLVE_PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );


test( "the resolve scan is unrolled per radius at constant bounds", () => {
    const src = PointCloudComputePipeline
        .resolveOption( RESOLVE_PASS, new RenderState( {} ) ).shader.fragment_wgsl;

    // テンプレート (point_cloud_resolve.frag.wgsl) が呼ぶ走査はディスクリプタの側が組み立てる
    expect( src ).toContain( "fn mapray_pc_scan(" );
    expect( src ).toContain( "fn mapray_pc_tap(" );

    // 境界が uniform だとループが展開されず、タップあたりのコストが上がる
    for ( let radius = 0; radius <= PointCloudComputePipeline.MAX_SCAN_RADIUS; ++radius ) {
        expect( src ).toContain( `for ( var dy = ${-radius}; dy <= ${radius}; dy = dy + 1 )` );
    }
    expect( src ).not.toContain( "u_scan_radius" );
    expect( PointCloudComputePipeline.RESOLVE_UNIFORMS.get( "u_scan_radius" ) ).toBeUndefined();
} );


test( "resolve derives the scan radius from the per-tile maximum size", () => {
    const option = PointCloudComputePipeline.resolveOption( RESOLVE_PASS, new RenderState( {} ) );

    expect( option.shader.fragment_wgsl ).toContain( "var<storage, read> u_tile_size" );
    expect( option.shader.fragment_wgsl ).toContain( "fn mapray_pc_tile_radius(" );
    // compute の色パスは同じ実体へ atomicMax で書く
    expect( PointCloudComputePipeline.RASTER_BINDINGS.get( "u_tile_size" ) ).toBeDefined();
    expect( PointCloudComputePipeline.RESOLVE_RASTER_BINDINGS.get( "u_tile_size" ) ).toBeDefined();
} );


// 再投影では読み出し元の画面バッファから、ピクセルごとに 1 スレッドで書き込み先へ投影する。

test( "the reprojection uniforms hold the matrix, origin difference and screen size", () => {
    const uniforms = PointCloudComputePipeline.REPROJECT_UNIFORMS;
    expect( uniforms.get( "u_prev_to_clip" ).type ).toBe( "@@_UBF_MAT4" );
    expect( uniforms.get( "u_frame_shift" ).type ).toBe( "@@_UBF_VEC3" );
    expect( uniforms.get( "u_viewport_size" ).type ).toBe( "@@_UBF_VEC2" );

    expect( PointCloudComputePipeline.REPROJECT_BINDINGS.group ).toBe( 0 );
    expect( PointCloudComputePipeline.REPROJECT_RASTER_BINDINGS.group ).toBe( 1 );
    for ( const name of [ "u_inv_depth_read", "u_color_read", "u_position_read",
                          "u_inv_depth_write", "u_color_write", "u_position_write",
                          "u_tile_size" ] ) {
        expect( PointCloudComputePipeline.REPROJECT_RASTER_BINDINGS.get( name ) ).toBeDefined();
    }
} );


test( "depth and color reprojection use the same descriptor via different entry points", () => {
    const depth = PointCloudComputePipeline.REPROJECT_DEPTH_OPTION;
    const color = PointCloudComputePipeline.REPROJECT_COLOR_OPTION;

    expect( depth.entry_point ).toBe( "main_depth" );
    expect( color.entry_point ).toBe( "main_color" );
    // 再投影の判定は `mapray_pc_reproject` で共有し、各パスで深度または色を出力する。
    expect( depth.shader.compute_wgsl ).toContain( "fn mapray_pc_reproject(" );
    expect( depth.shader.compute_wgsl ).toContain( "fn main_depth(" );
    expect( depth.shader.compute_wgsl ).not.toContain( "fn main_color(" );
    expect( color.shader.compute_wgsl ).toContain( "fn main_color(" );
    expect( color.shader.compute_wgsl ).not.toContain( "fn main_depth(" );

    // 色は複製をそのまま書き、大きさの判定をやり直さない (前フレームの色パスが済ませている)
    expect( color.shader.compute_wgsl ).not.toContain( "mapray_pc_pack_attr" );
    expect( color.shader.compute_wgsl ).toContain( "u_color_read[k * 2u]" );
} );


test( "the depth pass skips pixels whose read-side inv_depth is 0", () => {
    const depth = PointCloudComputePipeline.REPROJECT_DEPTH_OPTION;
    expect( depth.shader.compute_wgsl ).toContain( "if ( u_inv_depth_read[k] == 0u ) { return; }" );
    expect( depth.shader.compute_wgsl ).toContain( "atomicMax( &u_inv_depth_write[hit.at], hit.inv_depth )" );
} );


test( "the color pass writes tile_size only for pixels whose write-side depth matches (same rule as the box color pass)", () => {
    const color = PointCloudComputePipeline.REPROJECT_COLOR_OPTION;
    expect( color.shader.compute_wgsl )
        .toContain( "if ( atomicLoad( &u_inv_depth_write[hit.at] ) != hit.inv_depth ) { return; }" );
    expect( color.shader.compute_wgsl )
        .toContain( "atomicMax( &u_tile_size[hit.tile], ( color1 >> 16u ) & 0x7Fu )" );
} );


test( "the color pass reads the positions written by the depth pass for next-frame reprojection", () => {
    // マテリアル側の compute_color_shader だけが位置を書く。深度パスが書くと
    // 残る点が決まる前に上書きされる恐れがある
    const viewer = createViewer();
    const material = new PointCloudMaterial( viewer, {} );
    const stage = { viewer, glenv: viewer.glenv, getRenderTarget: () => RENDER_TARGET_SCENE,
                    width: 4, height: 4, ldr_output: false, ldr_exposure: 1.0, pixel_step: 1.0 };
    const box = { owner: { atmosphere_lighting_mode: AtmosphereLightingMode.SIMPLE,
                           getPointShape: () => PointCloud.PointShapeType.CIRCLE,
                           getDebugPlugin: () => undefined } };

    const hooks = material.populateShaderHooks( stage, box );
    const color = material.createWgslShader( "compute_color_shader", hooks );
    const depth = material.createWgslShader( "compute_depth_shader", hooks );

    expect( color ).toContain( "u_position[hit.at * 4u]" );
    expect( color ).toContain( "hit.frame_pos" );
    expect( depth ).not.toContain( "u_position[" );
    // u_frame_delta は箱ごとの CPU の f64 差 (RenderStage._recordPointCloudCompute)
    expect( color ).toContain( "a_position.xyz * u_draw.u_vertex_scale + u_draw.u_frame_delta" );
    expect( PointCloudComputePipeline.DRAW_UNIFORMS.get( "u_frame_delta" ).type ).toBe( "@@_UBF_VEC3" );
} );


// ---------------- 画面バッファの読む側/書く側 (PointCloudComputeRaster) ----------------

/** createBuffer を記録するだけの最小デバイス */
function createFakeComputeDevice()
{
    const calls = [];
    const device = {
        createBuffer: ( byte_size, usage ) => {
            calls.push( { byte_size, usage } );
            return { byte_size, usage, destroyed: false, destroy() { this.destroyed = true; } };
        },
    };
    return { device, calls };
}


test( "depth, color and position have 2 sets (read/write side) and the tile has 1 set", () => {
    const { device, calls } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 4, 3 );

    expect( raster.invDepthBuffer( "read" ) ).toBeNull();
    expect( calls.length ).toBe( 0 );

    // push は画面バッファの確保だけ試す。material や buffer は使わないので気にしない
    raster.push( {}, {}, {}, 0, 1, () => {} );

    const pixels = 4 * 3;
    const byBytes = ( size ) => calls.filter( c => c.byte_size === size );
    expect( byBytes( pixels * 4 ).length ).toBe( 2 );   // inv_depth 2 組
    expect( byBytes( pixels * 8 ).length ).toBe( 2 );   // color 2 組
    expect( byBytes( pixels * 16 ).length ).toBe( 2 );  // position 2 組
    expect( byBytes( Math.ceil( 4 / 16 ) * Math.ceil( 3 / 16 ) * 4 ).length ).toBe( 1 ); // tile_size 1 組

    expect( raster.invDepthBuffer( "read" ) ).not.toBeNull();
    expect( raster.invDepthBuffer( "write" ) ).not.toBeNull();
    expect( raster.invDepthBuffer( "read" ) ).not.toBe( raster.invDepthBuffer( "write" ) );
} );


test( "swap exchanges the read side and the write side", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    raster.push( {}, {}, {}, 0, 1, () => {} );

    const read0  = raster.invDepthBuffer( "read" );
    const write0 = raster.invDepthBuffer( "write" );
    const tile   = raster.tile_size_buffer;
    raster.swap();

    expect( raster.invDepthBuffer( "read" ) ).toBe( write0 );
    expect( raster.invDepthBuffer( "write" ) ).toBe( read0 );
    // タイルは読む側/書く側を持たないので、swap しても実体は変わらない
    expect( raster.tile_size_buffer ).toBe( tile );
} );


test( "the frame origin is null until set, and is remembered as a copy", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    raster.push( {}, {}, {}, 0, 1, () => {} );

    expect( raster.prev_origin ).toBeNull();

    const origin = [ 1, 2, 3 ];
    raster.setOrigin( origin );
    expect( Array.from( raster.prev_origin ) ).toEqual( [ 1, 2, 3 ] );

    // 呼び出し側の使い回し領域を書き換えても、覚えた値は変わらない (複製している)
    origin[0] = 999;
    expect( raster.prev_origin[0] ).toBe( 1 );
} );


test( "a screen size change recreates the screen buffers and the frame origin", () => {
    const { device, calls } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    raster.push( {}, {}, {}, 0, 1, () => {} );
    raster.setOrigin( [ 1, 2, 3 ] );
    expect( raster.prev_origin ).not.toBeNull();

    const destroyed_before = calls.length;
    raster.setSize( 3, 3 );
    // 古いバッファは破棄され、新しい大きさで確保し直す (中身は 0 埋めなので読む側は空)
    raster.push( {}, {}, {}, 0, 1, () => {} );
    expect( raster.prev_origin ).toBeNull();
    expect( calls.length ).toBeGreaterThan( destroyed_before );
} );


/** 箱 1 つに要素 1 つ。点数だけが要る */
function pushBoxes( raster, points )
{
    const boxes = points.map( () => ( {} ) );
    boxes.forEach( ( box, i ) => raster.push( {}, box, {}, 0, points[i], () => {} ) );
    return boxes;
}

function selectedBoxes( raster, boxes )
{
    const out = [];
    for ( let i = 0; i < raster.num_entries; ++i ) {
        if ( raster.entryAt( i ).selected ) out.push( boxes.indexOf( raster.entryAt( i ).box ) );
    }
    return out;
}


test( "budget 0 draws all points (stride 1)", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    const boxes = pushBoxes( raster, [ 100, 200, 300 ] );
    raster.beginFrame();
    boxes.forEach( box => raster.slotOf( box, 0xFF ) );

    expect( raster.selectWithinBudget( 0 ) ).toBe( 600 );
    for ( let i = 0; i < 3; ++i ) expect( raster.entryAt( i ).stride ).toBe( 1 );
} );


test( "the budget draws every stride-th point, and the phase advances to cover all points in stride frames", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    const boxes = pushBoxes( raster, [ 100, 100, 100 ] );
    const frame = () => {
        raster.beginFrame();
        boxes.forEach( box => raster.slotOf( box, 0xFF ) );
        return raster.selectWithinBudget( 100 );
    };
    // 初回は全部のセルが未描画なので予算に関係なく全点
    expect( frame() ).toBe( 300 );
    // 以後は 300 / 100 = 3 個おき。位相は箱ごとにずれ、フレームで進む
    const seen = boxes.map( () => new Set() );
    for ( let f = 0; f < 3; ++f ) {
        expect( frame() ).toBe( 100 );   // ceil((100 − phase) / 3) の和 = 34 + 33 + 33
        for ( let i = 0; i < 3; ++i ) {
            const e = raster.entryAt( i );
            expect( e.stride ).toBe( 3 );
            seen[i].add( e.phase );
        }
    }
    // 3 フレームで各箱の位相 0,1,2 が全部出る = 全点が描かれる
    for ( const s of seen ) expect( [ ...s ].sort() ).toEqual( [ 0, 1, 2 ] );
} );


test( "a box with tiles not yet drawn draws all points regardless of the budget", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    const boxes = pushBoxes( raster, [ 100, 100, 100 ] );
    const frame = ( masks, budget ) => {
        raster.beginFrame();
        boxes.forEach( ( box, i ) => raster.slotOf( box, masks[i] ) );
        return raster.selectWithinBudget( budget );
    };
    frame( [ 0x01, 0x01, 0x01 ], 0 );
    // 描き終わった後は予算 50 → 6 個おき
    frame( [ 0x01, 0x01, 0x01 ], 50 );
    expect( raster.entryAt( 2 ).stride ).toBe( 6 );
    // 箱 2 に新しいセル (bit 1) が加わると、その箱は stride 1 で全点。他は残りの予算で間引く
    frame( [ 0x01, 0x01, 0x03 ], 50 );
    expect( raster.entryAt( 2 ).stride ).toBe( 1 );
    expect( raster.entryAt( 0 ).stride ).toBeGreaterThan( 1 );
} );


test( "sparse points draw with quads, and the path does not flip back and forth around the threshold", () => {
    const raster = new PointCloudComputeRaster( { createBuffer() {} } );
    const T = 1.8;   // 1 ピクセルあたりの点の数
    expect( raster.uses_compute ).toBe( false );   // 初めは密度が分からないので四角形

    raster.choosePath( 1.79, T );
    expect( raster.uses_compute ).toBe( false );
    raster.choosePath( 1.8, T );
    expect( raster.uses_compute ).toBe( true );

    // compute から戻るのは 2 割下回ってから
    raster.choosePath( 1.45, T );
    expect( raster.uses_compute ).toBe( true );
    raster.choosePath( 1.43, T );
    expect( raster.uses_compute ).toBe( false );
} );


test( "recreated screen buffers forget the drawn cells, so the next frame draws every point within the budget", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    const boxes = pushBoxes( raster, [ 100, 100, 100 ] );
    const frame = budget => {
        raster.beginFrame();
        boxes.forEach( box => raster.slotOf( box, 0x01 ) );
        return raster.selectWithinBudget( budget );
    };
    frame( 50 );
    expect( frame( 50 ) ).toBeLessThan( 300 );

    // 作り直した画面バッファには複製が無いので、間引くと穴が空く
    raster.setSize( 3, 3 );
    expect( frame( 50 ) ).toBe( 300 );
} );


test( "on the quad path, slots of destroyed boxes are released and slots of loaded boxes are kept", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    const loaded    = { is_loaded: true };
    const destroyed = { is_loaded: true };
    raster.beginFrame();
    const loaded_slot = raster.slotOf( loaded, 0x01 );
    raster.slotOf( destroyed, 0x01 );

    destroyed.is_loaded = false;
    raster.releaseDestroyedBoxes();

    expect( raster.slotOf( loaded, 0x01 ) ).toBe( loaded_slot );
    // 空いたスロットは次の箱が使う
    const next = { is_loaded: true };
    expect( raster.slotOf( next, 0x01 ) ).not.toBe( 0 );
    expect( raster.slotOf( next, 0x01 ) ).not.toBe( loaded_slot );
} );


test.each( [
    [ "1080p", 1920 * 1080 ],
    [ "a 6K screen at DPR 2", 6016 * 3384 ],
    [ "one pixel", 1 ],
] )( "the reprojection workgroups cover every pixel within the per-dimension limit for %s", ( _label, pixels ) => {
    const [ x, y ] = reprojectWorkgroups( pixels );
    expect( x ).toBeLessThanOrEqual( 65535 );
    expect( y ).toBeLessThanOrEqual( 65535 );
    expect( x * y * PointCloudComputePipeline.WORKGROUP_SIZE ).toBeGreaterThanOrEqual( pixels );
} );


test( "the reprojection shader numbers a pixel from both workgroup dimensions", () => {
    const wgsl = PointCloudComputePipeline.REPROJECT_DEPTH_OPTION.shader.compute_wgsl;
    expect( wgsl ).toContain( "@builtin(num_workgroups)" );
    expect( wgsl ).toContain( `let k = gid.y * groups.x * ${PointCloudComputePipeline.WORKGROUP_SIZE}u + gid.x;` );
} );



test( "a destroyed box keeps its slot out of use until reprojection has consumed its history", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device );
    raster.setSize( 2, 2 );
    raster.beginFrame();
    const destroyed = { is_loaded: true };
    const old_slot = raster.slotOf( destroyed, 0x01 );
    raster.setOrigin( [ 10, 20, 30 ] );
    raster.swap();

    destroyed.is_loaded = false;
    raster.releaseDestroyedBoxes();
    raster.beginFrame();
    expect( raster.slotOf( { is_loaded: true }, 0x01 ) ).not.toBe( old_slot );

    raster.swap();
    expect( raster.slotOf( { is_loaded: true }, 0x01 ) ).toBe( old_slot );
} );


test( "the compute raster accepts sizes within the storage binding limit after an oversized frame", () => {
    const { device } = createFakeComputeDevice();
    const raster = new PointCloudComputeRaster( device, 128 * 1024 * 1024 );

    raster.setSize( 4096, 2160 );
    expect( [ raster.width, raster.height ] ).toEqual( [ 0, 0 ] );

    raster.setSize( 4096, 2048 );
    expect( [ raster.width, raster.height ] ).toEqual( [ 4096, 2048 ] );
} );
