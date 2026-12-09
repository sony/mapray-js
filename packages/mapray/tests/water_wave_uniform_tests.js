// 共有の波の場 (shader/common/water_wave.glsl) を使う material が、その uniform を
// 全部設定していることを検証する。
//
// 設定を落とすと GL の既定値 0 / false で評価される。0 は「Gerstner なし・波 0 本・
// 流れ無し」という別の波の場を意味するので、焼いた泡が見えている水面と
// 合わなくなる。既定値がたまたま正しい場合でも、明示しないとこの差に気づけない。
//
// 焼き付け側は実際に material を作って動かし、GL へ届いた uniform 名を数える。
// ソースの文字列を見る形では、if で守られた setter や、早期 return で飛ばした
// 設定を見逃す。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { createGLEnvStub } from "./mocks/glenv-stub.js";
import fs from "fs";
import path from "path";

import WaterFoamMaterial from "../dist/es/WaterFoamMaterial";
import WaterPipeline from "../dist/es/WaterPipeline";
import WaterFoamPipeline from "../dist/es/WaterFoamPipeline";
import FlatColorPipeline from "../dist/es/FlatColorPipeline";
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";

const SRC_DIR = path.join( __dirname, "..", "src" );
const readSrc = name => fs.readFileSync( path.join( SRC_DIR, name ), "utf8" );


// 汀線マップの引き当てに使う uniform。免除は手で並べず、material が
// 「汀線経路を使わない」と送ったかどうかから導く。並べると、新しい汀線 uniform を
// 足すたびに手で直すことになり、忘れると無関係な変更で赤くなる。
const SHORE_PREFIX = "u_shore_";

// 共有 glsl の sampleShore() / 打ち寄せ波の関数だけが読むもの。焼き付けの
// プログラムはその関数を呼ばないので、実ドライバはこれらの宣言を落とす。stub は
// 宣言をそのまま報告するため、ここだけ免除する。
//
// サンプラのユニット番号は、マテリアルではなくパイプラインが自分のレイアウトの並びから送るので、
// ディスクリプタのレイアウトにあるサンプラは数えない (u_shore_depth_map は sampleShore 専用)。
const UNREACHABLE = new Set( [
    "u_shore_depth_map",    // sampleShore のフォールバック
    "u_shore_origin_gocs",  // sampleShore の引き当て原点
    "u_shore_max_dist",     // shoreEffectiveDist
    "u_shore_deff_scale",   // shoreEffectiveDist
    "u_shore_wave_dir",     // shoreWave の遮蔽判定
] );


/** 波の場の値。0 や false を混ぜない (未設定と区別が付かなくなる)。 */
function waveParameter()
{
    return {
        time: 1.5, noise_grad_scale: 0.7, align_size: 16.0, wave_speed: 5.0,
        wave_cycle_sec: 4.0, wave_sharpness: 8.8, wave_height: 0.65,
        wave_steepness: 0.6, wave_count: 16, wave_self_disp: true,
        current: new Float64Array( [ 0.3, 0.2 ] ),
    };
}

function basisParameter()
{
    return {
        f_ag: new Float64Array( [ 1.0, 0.0, 0.0 ] ),
        s_ag: new Float64Array( [ 0.0, 1.0, 0.0 ] ),
        n_ag: new Float64Array( [ 0.0, 0.0, 1.0 ] ),
        plane_offset: 12.5,
    };
}


/**
 * material を 1 回動かして、GL へ届いた uniform 名と宣言済みの名前を返す。
 *
 * 内蔵のマテリアルは GL のプログラムを持たないので、描くパイプラインのディスクリプタの GLSL でプログラムを作って送らせる。
 *
 * @param make   glenv から material を作る
 * @param option material を描くディスクリプタ
 * @param drive  material に値を送る
 */
function runMaterial( make, option, drive )
{
    const stub = createGLStub( { resolve_uniforms: true } );
    const material = make( createGLEnvStub( stub ) );
    material.registerShader( "pipeline", option.shader.vertex_glsl, option.shader.fragment_glsl );
    material.useShader( "pipeline" );
    material.bindProgram();
    drive( material );
    return {
        assigned: stub.assignedUniformNames(),
        declared: stub.declaredUniformNames(),
        sent: name => stub.sentUniformValue( name ),
        samplers: new Set( option.bind_group_layouts.flatMap( layout => layout.entries )
            .filter( entry => entry.kind === BindGroupLayout.Kind.TEXTURE ).map( entry => entry.name ) ),
    };
}


const foamShore = () => ({
    textures: { index: new StubTexture(), tiles: new StubTexture(),
                depth: new StubTexture(), tiles_per_side: 8, tile_cells: 64 },
    rel_origin: new Float64Array( [ 1.0, 2.0, 3.0 ] ),
    east:  new Float64Array( [ 1.0, 0.0, 0.0 ] ),
    north: new Float64Array( [ 0.0, 1.0, 0.0 ] ),
    extent: 8192.0, depth_scale: 64.0,
    break_ratio: 0.8, shore_wash: 0.5,
});

const runFoam = shore => runMaterial(
    glenv => new WaterFoamMaterial( glenv ),
    WaterFoamPipeline.option( {}, {} ),
    m => m.setParameters(
        waveParameter(),
        { origin: new Float64Array( [ 10.0, 20.0 ] ), size: 320.0,
          prev_origin: new Float64Array( [ 9.0, 19.0 ] ), prev_size: 320.0,
          has_prev: true, texel: 0.625 },
        basisParameter(),
        { dt: 0.05, flow: new Float64Array( [ 0.1, 0.05 ] ), slope: 1.2,
          crest: 1.4, group: 0.5, life: 8.0, rise: 2.0 },
        shore ) );


const BAKE_MATERIALS = [
    // 泡は汀線マップの有無で経路が分かれる。両方を通す。渡す側だけを見ると
    // 渡さない経路の設定漏れを、渡さない側だけを見ると u_foam_shore の漏れを見逃す。
    { name: "WaterFoamMaterial (with shoreline)", run: () => runFoam( foamShore() ) },
    { name: "WaterFoamMaterial (without shoreline)", run: () => runFoam( undefined ) },
];


test( "the stub reports the uniforms declared by the shared wave field", () => {
    const { declared } = BAKE_MATERIALS[0].run();
    expect( declared.size ).toBeGreaterThan( 10 );
    expect( declared ).toContain( "u_current" );
    expect( declared ).toContain( "u_wave_self_disp" );
} );


for ( const { name, run } of BAKE_MATERIALS ) {
    test( `${name} sends every uniform it declares`, () => {
        const { assigned, declared, sent, samplers } = run();
        // 汀線の uniform を免除するのは、その material が汀線を読まないと送った
        // ときだけ。泡は共有 glsl の汀線経路を切ったうえで自前の汀線ブロックを
        // 持つので、自分のフラグで見る。共有のフラグで見ると、汀線マップを渡した
        // 経路でも免除になり、そこの設定漏れを見逃す。
        const own = sent( "u_foam_use_shore" );
        const shore_off = own !== undefined ? own === 0 : sent( "u_use_shore_map" ) === 0;
        const missing = [ ...declared ]
            .filter( u => !( shore_off && u.startsWith( SHORE_PREFIX ) ) )
            .filter( u => !UNREACHABLE.has( u ) )
            .filter( u => !samplers.has( u ) )
            .filter( u => !assigned.has( u ) );
        expect( missing ).toEqual( [] );
    } );
}


// 可視側 (WaterMaterial) は setParameters が RenderStage・Viewer・Primitive と
// 約 40 項目の property を要求する。それをテストで組むと、消したい手写しの重複を
// こちら側に作ることになるので、ここはソースの文字列で見る。
//
// なお可視側は共有の設定関数 (WaterWaveField) を通さず、同じ uniform 名を自前で
// 並べている。ベイク側とずれる余地がここに残っている。

/** WaterMaterial が uniform ブロックの値として書く名前 (`v.u_xxx = ...`) */
function waterMaterialSends()
{
    const src = readSrc( "WaterMaterial.ts" );
    const sent = new Set( [ ...src.matchAll( /\bv\.(u_\w+)\s*=/g ) ].map( m => m[1] ) );
    // 基底の EntityMaterial が送る分
    if ( src.includes( "this.setObjToClip(" ) ) sent.add( "u_obj_to_clip" );
    if ( src.includes( "this.setObjToView(" ) ) sent.add( "u_obj_to_view" );
    return sent;
}

/** 水面の GLSL が宣言する uniform。`[ 型, 名前 ]` */
function waterGlslUniforms()
{
    return [ "water.vert", "water.frag", path.join( "common", "water_wave.glsl" ) ]
        .map( name => readSrc( path.join( "shader", name ) ) )
        .flatMap( src => [ ...src.matchAll( /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*;/gm ) ] )
        .map( m => [ m[1], m[2] ] );
}

const SAMPLER_TYPES = new Set( [ "sampler2D", "sampler3D", "usampler2D", "sampler2DArray" ] );


test( "WaterMaterial lists every shared wave uniform in its own source", () => {
    const src = readSrc( "WaterMaterial.ts" );
    const sent = waterMaterialSends();
    const shared = readSrc( path.join( "shader", "common", "water_wave.glsl" ) );
    const declared = [ ...shared.matchAll( /^uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*;/gm ) ]
        .map( m => [ m[1], m[2] ] );
    // サンプラは、マテリアルがユニットを取得する表の元である水面のパイプラインのレイアウトに名前が出る
    const layouts = readSrc( "WaterPipeline.ts" );
    const missing = declared.filter( ( [ type, u ] ) => !sent.has( u ) && !src.includes( `"${u}"` )
                                                    && !( SAMPLER_TYPES.has( type ) && layouts.includes( `"${u}"` ) ) )
        .map( ( [ , u ] ) => u );
    expect( missing ).toEqual( [] );
} );


test( "every uniform WaterMaterial sends is in a WaterPipeline block", () => {
    const sent = [ ...waterMaterialSends() ];
    expect( sent.length ).toBeGreaterThan( 50 );   // 拾えていることの確認
    const missing = sent.filter( u => WaterPipeline.DRAW_UNIFORMS.get( u ) === undefined );
    expect( missing ).toEqual( [] );
} );


test( "WaterMaterial sends every uniform of WaterPipeline.DRAW_UNIFORMS", () => {
    // 送らない値はエンコーダの領域の 0 のまま WGSL へ届く。u_rid は基底が RID のときに送る
    const sent = waterMaterialSends();
    const unsent = WaterPipeline.DRAW_UNIFORMS.uniforms
        .map( u => u.name )
        .filter( name => name !== "u_rid" && !sent.has( name ) );
    expect( unsent ).toEqual( [] );
} );


test( "every uniform of the water GLSL is bound by WaterPipeline", () => {
    // 対応する WGSL はプリアンブルの構造体と宣言からしか値を読めない。無い名前は WebGPU で届かない
    const uniforms = waterGlslUniforms();
    expect( uniforms.length ).toBeGreaterThan( 60 );
    const missing = uniforms.filter( ( [ type, name ] ) => SAMPLER_TYPES.has( type )
        ? WaterPipeline.IMAGE_BINDINGS.get( name ) === undefined && WaterPipeline.FRAME_BINDINGS.get( name ) === undefined
        : WaterPipeline.DRAW_BINDINGS.entries.every( entry => entry.format?.get( name ) === undefined ) );
    expect( missing.map( ( [ type, name ] ) => `${type} ${name}` ) ).toEqual( [] );
} );


/** GLSL が参照する `MAPRAY_*` の名前のうち、同じソースで `#define` していないもの */
function undefinedShaderConstants( glsl )
{
    const code = glsl.replace( /\/\/.*$/gm, "" );
    const defined = new Set( [ ...code.matchAll( /^\s*#\s*define\s+(MAPRAY_\w+)/gm ) ].map( m => m[1] ) );
    const used = code.split( "\n" ).filter( line => !/^\s*#/.test( line ) )
        .flatMap( line => [ ...line.matchAll( /\bMAPRAY_\w+/g ) ].map( m => m[0] ) );
    return [ ...new Set( used ) ].filter( name => !defined.has( name ) );
}


// ディスクリプタの GLSL は Shader を通らないので、定数のプリアンブルはディスクリプタが差し込む。無いと WebGL2 でコンパイルが通らない
test.each( [
    [ "water",            () => WaterPipeline.option( {}, {}, {} ) ],
    [ "water RID",        () => WaterPipeline.option( {}, {}, { rid: true } ) ],
    [ "water foam",       () => WaterFoamPipeline.option( {}, {} ) ],
    [ "flat color",       () => FlatColorPipeline.option( {}, {} ) ],
] )( "the %s descriptor defines every shader constant it uses", ( _name, make ) => {
    const option = make();
    expect( undefinedShaderConstants( option.shader.vertex_glsl ) ).toEqual( [] );
    expect( undefinedShaderConstants( option.shader.fragment_glsl ) ).toEqual( [] );
} );
