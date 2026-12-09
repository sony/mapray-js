// 3D Tiles の影の深度 variant の切り抜き (alphaMode MASK) のユニットテスト。
//
// TileRenderer が MASK のタイルに切り抜きの深度 variant を選び、α に掛けるテクスチャと頂点色を主描画と同じ条件で決めること、
// 切り抜きの深度シェーダが主描画 (tiles3d_basic.frag) と同じ α で discard すること、切り抜き無しの深度シェーダは変わらないこと、
// 描画ごとの α の入力の束縛を固定する。
import { createGLStub, StubTexture } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture = StubTexture;

import Tiles3DMaterial from "../dist/es/3dtiles/Tiles3DMaterial";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import StyleApplier from "../dist/es/3dtiles/style/StyleApplier";
import { PbrShaderBit } from "../dist/es/3dtiles/primitiveMaterial";
import GeoMath from "../dist/es/GeoMath";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { recordDraw } from "./helpers/shadow_stage";


/** 深度 variant を作り、パイプラインのディスクリプタの GLSL を返す */
function depthSources( options )
{
    const material = new Tiles3DMaterial( createGLEnvStub( createGLStub() ), { depth_only: true, ...options } );
    const { vertex, fragment } = pipelineGlslOf( material );
    return { vs: vertex, fs: fragment };
}


/** _getOrCreateDepthMaterial を単体で動かす renderer の最小組 (実 Tiles3DMaterial を生成する) */
function createRendererFixture( blend = "mix" )
{
    const stub = createGLStub();
    const viewer = { glenv: createGLEnvStub( stub ) };
    const renderer = Object.create( TileRenderer.prototype );
    renderer._viewer = viewer;
    renderer._shader_cache = {};
    renderer._style_applier = new StyleApplier( {}, viewer.glenv );
    renderer._style_applier._style_color_blend = blend;
    return renderer;
}

const TEXTURE = { handle: { target: 0x0DE1, handle: new StubTexture() } };

function maskTile( extra = {} )
{
    return { material: { alpha_mode: "MASK", alpha_cutoff: 0.4, base_color: [0.2, 0.3, 0.4, 0.7] }, texture: TEXTURE, has_vertex_color: true, ...extra };
}


test( "the plain depth shaders read no UV and never discard by alpha", () => {
    for ( const options of [ {}, { depth_feature_style: true } ] ) {
        const { vs, fs } = depthSources( options );
        expect( vs ).not.toContain( "#define DEPTH_ALPHA_CUTOFF" );
        expect( fs ).not.toContain( "#define DEPTH_ALPHA_CUTOFF" );
        expect( vs ).not.toContain( "#define TEXTURE" );
    }
} );


test( "the plain depth variant ignores the texture and vertex color options", () => {
    const { vs } = depthSources( { use_texture: true, use_vertex_color: true } );
    expect( vs ).not.toContain( "#define TEXTURE" );
    expect( vs ).not.toContain( "#define VERTEX_COLOR" );
} );


test( "the MASK depth shader multiplies base color, texture and vertex color alpha and discards below u_alpha_cutoff", () => {
    const { vs, fs } = depthSources( { depth_alpha_cutoff: true, use_texture: true, use_vertex_color: true } );
    expect( vs ).toContain( "#define DEPTH_ALPHA_CUTOFF" );
    expect( vs ).toContain( "#define TEXTURE" );
    expect( vs ).toContain( "#define VERTEX_COLOR" );
    expect( fs ).toContain( "float alpha = u_base_color.a;" );
    expect( fs ).toContain( "alpha *= texture( u_teximage, uv ).a;" );
    expect( fs ).toContain( "alpha *= v_vertex_alpha;" );
    expect( fs ).toMatch( /if \( alpha < u_alpha_cutoff \) \{\s*discard;\s*\}/ );
} );


test( "the MASK depth shader reads TEXCOORD_1 and the UV transform only when the PBR bits ask for them", () => {
    const plain = depthSources( { depth_alpha_cutoff: true, use_texture: true } );
    expect( plain.vs ).not.toContain( "#define BASE_COLOR_UV1" );
    expect( plain.vs ).not.toContain( "#define TEXTURE_TRANSFORM" );

    const bits = PbrShaderBit.BASE_COLOR_UV1 | PbrShaderBit.TEXTURE_TRANSFORM;
    const uv1 = depthSources( { depth_alpha_cutoff: true, use_texture: true, pbr_bits: bits } );
    expect( uv1.vs ).toContain( "#define BASE_COLOR_UV1" );
    expect( uv1.vs ).toContain( "#define TEXTURE_TRANSFORM" );
} );


test( "the MASK depth shader without texture defines neither TEXCOORD_1 nor the UV transform", () => {
    const bits = PbrShaderBit.BASE_COLOR_UV1 | PbrShaderBit.TEXTURE_TRANSFORM;
    const { vs } = depthSources( { depth_alpha_cutoff: true, pbr_bits: bits } );
    expect( vs ).toContain( "#define DEPTH_ALPHA_CUTOFF" );
    expect( vs ).not.toContain( "#define TEXTURE" );
    expect( vs ).not.toContain( "#define BASE_COLOR_UV1" );
    expect( vs ).not.toContain( "#define TEXTURE_TRANSFORM" );
} );


test( "a MASK tile gets a cutout depth variant that uses its texture and vertex color", () => {
    const renderer = createRendererFixture();
    const material = renderer._getOrCreateDepthMaterial( false, maskTile() );
    expect( material._options ).toEqual( {
        depth_only: true, depth_feature_style: false, depth_alpha_cutoff: true, use_texture: true, use_vertex_color: true, pbr_bits: 0,
    } );
} );


test.each( [
    [ "OPAQUE", { alpha_mode: "OPAQUE", alpha_cutoff: 0.4 } ],
    [ "BLEND", { alpha_mode: "BLEND", alpha_cutoff: 0.4 } ],
    [ "no material", undefined ],
] )( "a tile with %s shares the plain depth variant", ( _label, material ) => {
    const renderer = createRendererFixture();
    const plain = renderer._getOrCreateDepthMaterial( false, { texture: TEXTURE, has_vertex_color: true } );
    expect( renderer._getOrCreateDepthMaterial( false, maskTile( { material } ) ) ).toBe( plain );
    expect( plain._options.depth_alpha_cutoff ).toBeUndefined();
} );


test( "a styled MASK tile in replace mode drops the texture and vertex color like the main pass", () => {
    const renderer = createRendererFixture( "replace" );
    const material = renderer._getOrCreateDepthMaterial( true, maskTile() );
    expect( material._options.depth_alpha_cutoff ).toBe( true );
    expect( material._options.use_texture ).toBe( false );
    expect( material._options.use_vertex_color ).toBe( false );
} );


test( "the cutout depth variant keeps only the base color UV bits of the material", () => {
    const renderer = createRendererFixture();
    const shader_bits = PbrShaderBit.FACTORS | PbrShaderBit.BASE_COLOR_UV1 | PbrShaderBit.TEXTURE_TRANSFORM;
    const tile = maskTile();
    tile.material.maps = { shader_bits };
    const material = renderer._getOrCreateDepthMaterial( false, tile );
    expect( material._options.pbr_bits ).toBe( PbrShaderBit.BASE_COLOR_UV1 | PbrShaderBit.TEXTURE_TRANSFORM );
} );


test( "MASK tiles with the same inputs share one cutout depth variant", () => {
    const renderer = createRendererFixture();
    const first = renderer._getOrCreateDepthMaterial( false, maskTile() );
    expect( renderer._getOrCreateDepthMaterial( false, maskTile() ) ).toBe( first );
    expect( renderer._getOrCreateDepthMaterial( false, maskTile( { texture: undefined } ) ) ).not.toBe( first );
} );


test( "setShadowCutout sends the base color alpha and cutoff and binds the base texture", () => {
    const material = new Tiles3DMaterial( createGLEnvStub( createGLStub() ), { depth_only: true, depth_alpha_cutoff: true, use_texture: true } );
    const sent = recordDraw( material, material.draw_uniforms, () => material.setShadowCutout( maskTile().material, TEXTURE ) );

    expect( sent.uniform( "u_base_color" ) ).toEqual( [ 0.2, 0.3, 0.4, 0.7 ].map( Math.fround ) );
    expect( sent.uniform( "u_alpha_cutoff" ) ).toEqual( [ Math.fround( 0.4 ) ] );
    expect( [ ...sent.textures.values() ] ).toEqual( [ TEXTURE.handle ] );
} );


test( "setShadowCutout on a plain depth variant sends nothing", () => {
    const stub = createGLStub( { resolve_uniforms: true } );
    const material = new Tiles3DMaterial( createGLEnvStub( stub ), { depth_only: true } );
    const before = stub.calls.length;
    material.setShadowCutout( maskTile().material, TEXTURE );
    expect( stub.calls.length ).toBe( before );
} );


test( "encodeShadowCasters sends each MASK tile's own material and texture before drawing it", () => {
    const renderer = createRendererFixture();
    // GOCS 行列の組み立ては影の切り抜きと無関係なので単位行列で置き換える (node が無いタイルはカリングもしない)
    renderer._createGocsMatrix = ( _tile, dst ) => GeoMath.setIdentity( dst );
    const stage = {
        shadow_light_view_proj: GeoMath.setIdentity( GeoMath.createMatrix() ),
        shadow_pass: { encodeMesh: ( material, mesh, _state, send ) => { recordDraw( material, material.draw_uniforms, send ); mesh.draw( material ); return true; } },
    };
    renderer._shadow_gocs_scratch = GeoMath.createMatrix();
    renderer._shadow_clip_scratch = GeoMath.createMatrix();

    const log = [];
    const spy = jest.spyOn( Tiles3DMaterial.prototype, "setShadowCutout" )
        .mockImplementation( ( material, texture ) => { log.push( [ "cutout", material, texture ] ); } );
    try {
        const tex_b = { handle: new StubTexture() };
        const a = maskTile();
        const b = maskTile( { texture: tex_b, material: { alpha_mode: "MASK", alpha_cutoff: 0.6, base_color: [0.5, 0.6, 0.7, 0.8] } } );
        for ( const [ name, tile ] of [ [ "a", a ], [ "b", b ] ] ) {
            tile.mesh = { draw: () => { log.push( [ "draw", name ] ); }, hasAttribute: () => true };
        }
        renderer.encodeShadowCasters( stage, [ a, b ] );

        expect( log ).toEqual( [
            [ "cutout", a.material, a.texture ], [ "draw", "a" ],
            [ "cutout", b.material, tex_b ],     [ "draw", "b" ],
        ] );
    }
    finally {
        spy.mockRestore();
    }
} );


/** TEXTURE_TRANSFORM 付きの切り抜きの深度 variant にマテリアルを送り、base color の UV 変換の uniform の値を返す */
function sentUvTransform( material )
{
    const depth = new Tiles3DMaterial( createGLEnvStub( createGLStub() ), {
        depth_only: true, depth_alpha_cutoff: true, use_texture: true, pbr_bits: PbrShaderBit.TEXTURE_TRANSFORM,
    } );
    const sent = recordDraw( depth, depth.draw_uniforms, () => depth.setShadowCutout( material, TEXTURE ) );
    return { xform: sent.uniform( "u_base_color_uv_xform" ), offset: sent.uniform( "u_base_color_uv_offset" ) };
}


test( "setShadowCutout sends the base color texture transform of the material", () => {
    const material = { ...maskTile().material, base_color_texture: { uv_transform: { matrix: [2, 0, 0, 4], offset: [0.25, 0.5], texcoord_index: 0 } } };
    expect( sentUvTransform( material ) ).toEqual( { xform: [2, 0, 0, 4], offset: [0.25, 0.5] } );
} );


test( "setShadowCutout sends the identity transform for a material without one", () => {
    expect( sentUvTransform( maskTile().material ) ).toEqual( { xform: [1, 0, 0, 1], offset: [0, 0] } );
} );
