// 文字・SimpleText・ピン・画像アイコンのマテリアル (PointEntityMaterial の子) が描画ごとに送る値。
// 期待値はシェーダーが読むものから決める。rid.frag は u_rid だけを読み、RID のレイアウトは画像を宣言しない。
// image_icon_rid.frag は画像の α とマスク色で抜くので、RID でも画像と閾値・マスク色を読む。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import RenderStage from "../dist/es/RenderStage";
import TextMaterial from "../dist/es/TextMaterial";
import SimpleTextMaterial from "../dist/es/SimpleTextMaterial";
import PinMaterial from "../dist/es/PinMaterial";
import ImageIconMaterial from "../dist/es/ImageIconMaterial";
import TextPipeline from "../dist/es/TextPipeline";
import ImageIconPipeline from "../dist/es/ImageIconPipeline";
import RenderPipeline from "../dist/es/gpu/RenderPipeline";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";


const IMAGE = { handle: "image" };
const UNIT_IMAGE = TextPipeline.TEXTURE_UNITS.require( "u_image" );


/** マテリアルが送った uniform (名前 → 値) とバインドしたテクスチャ (ユニット → テクスチャ) を残す */
function recording( Cls, options )
{
    const material = new Cls( createGLEnvStub( createGLStub() ), options );
    const sent = {};
    const bound = {};
    material.sendUniforms = ( format, values ) => {
        expect( format ).toBe( material.draw_uniforms );
        for ( const [ name, value ] of Object.entries( values ) ) {
            sent[name] = ( typeof value === "number" ) ? value : Array.from( value );
        }
    };
    material.bindGpuTexture = ( unit, texture ) => { bound[unit] = texture; };
    return { material, sent, bound };
}


function stageOf( target, translucent = false )
{
    return {
        _width: 800, _height: 400,
        gocs_to_clip: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ],
        display_to_scene: 2.0,
        getRenderTarget: () => target,
        getTranslucentMode: () => translucent,
        getTranslucentAlpha: () => 0.25,
    };
}


function primitiveOf( properties )
{
    return { rid: 1, transform: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ], properties };
}


const SPARAM = [ 2 / 800, 2 / 400 ];


describe.each( [
    [ "TextMaterial",       TextMaterial,       { enable_bg: false, image: IMAGE } ],
    [ "SimpleTextMaterial", SimpleTextMaterial, { image: IMAGE } ],
    [ "PinMaterial",        PinMaterial,        { image: IMAGE } ],
] )( "%s", ( name, Cls, properties ) => {

    test( "the scene draw sends the screen parameter, the translucency and the image, and leaves the display factor to the view block", () => {
        const { material, sent, bound } = recording( Cls );
        material.setParameters( stageOf( RenderStage.RenderTarget.SCENE, true ), primitiveOf( properties ) );
        expect( material.draw_uniforms ).toBe( TextPipeline.DRAW_UNIFORMS );
        expect( Array.from( sent.u_sparam ) ).toEqual( SPARAM.map( Math.fround ) );
        expect( sent.u_trans_factor ).toBe( 0.25 );
        expect( sent ).not.toHaveProperty( "u_display_to_scene" );
        expect( TextPipeline.DRAW_BINDINGS.entries ).toContain( SHARED_BLOCK_ENTRIES.view );
        expect( sent.u_obj_to_clip ).toHaveLength( 16 );
        expect( bound ).toEqual( { [UNIT_IMAGE]: IMAGE.handle } );
    } );

    test( "an opaque scene draw sends the translucency 1", () => {
        const { material, sent } = recording( Cls );
        material.setParameters( stageOf( RenderStage.RenderTarget.SCENE, false ), primitiveOf( properties ) );
        expect( sent.u_trans_factor ).toBe( 1.0 );
    } );

    test( "the pick draw sends the RID and the screen parameter, and binds no image", () => {
        const { material, sent, bound } = recording( Cls, { ridMaterial: true } );
        material.setParameters( stageOf( RenderStage.RenderTarget.RID, true ), primitiveOf( properties ) );
        expect( Object.keys( sent ).sort() ).toEqual( [ "u_obj_to_clip", "u_rid", "u_sparam" ] );
        expect( bound ).toEqual( {} );
    } );

} );


describe( "ImageIconMaterial", () => {

    const UNIT_ICON_IMAGE = RenderPipeline.textureUnits( ImageIconPipeline.LAYOUTS ).require( "u_image" );

    test( "the image icon binds the image on the unit of its own pipeline", () => {
        expect( UNIT_ICON_IMAGE ).toBe( UNIT_IMAGE );
    } );

    test.each( [ RenderStage.RenderTarget.SCENE, RenderStage.RenderTarget.RID ] )(
        "the %s draw sends the clip threshold, the mask color, the translucency and the image", target => {
        const { material, sent, bound } = recording( ImageIconMaterial, { ridMaterial: target === RenderStage.RenderTarget.RID } );
        const properties = { image: IMAGE, alpha_clipping: true, alpha_clip_threshold: 0.5, mask_color: [ 0.1, 0.2, 0.3 ] };
        material.setParameters( stageOf( target, true ), primitiveOf( properties ) );
        expect( material.draw_uniforms ).toBe( ImageIconPipeline.DRAW_UNIFORMS );
        expect( sent.u_alpha_clip_threshold ).toBe( 0.5 );
        expect( sent.u_mask_color ).toEqual( [ 0.1, 0.2, 0.3 ] );
        expect( sent.u_trans_factor ).toBe( 0.25 );
        expect( Array.from( sent.u_sparam ) ).toEqual( SPARAM.map( Math.fround ) );
        expect( bound ).toEqual( { [UNIT_ICON_IMAGE]: IMAGE.handle } );
    } );

    // image_icon.frag は `α <= 閾値` で抜き、マスク色との差が 1/510 未満で抜く。-1 はどちらも抜かない値
    test( "without clipping and mask color, the threshold and the mask color never discard", () => {
        const { material, sent } = recording( ImageIconMaterial );
        material.setParameters( stageOf( RenderStage.RenderTarget.SCENE ),
                                primitiveOf( { image: IMAGE, alpha_clipping: false, alpha_clip_threshold: 0.5 } ) );
        expect( sent.u_alpha_clip_threshold ).toBe( -1 );
        expect( sent.u_mask_color ).toEqual( [ -1, -1, -1 ] );
    } );

} );


test( "isTranslucent follows the shader of each material", () => {
    const stage = stageOf( RenderStage.RenderTarget.SCENE );
    const of = ( Cls, properties ) => new Cls( createGLEnvStub( createGLStub() ) ).isTranslucent( stage, primitiveOf( properties ) );
    expect( of( TextMaterial, { enable_bg: false } ) ).toBe( true );
    expect( of( TextMaterial, { enable_bg: true } ) ).toBe( false );
    expect( of( SimpleTextMaterial, {} ) ).toBe( true );
    expect( of( PinMaterial, {} ) ).toBe( false );
    expect( of( ImageIconMaterial, {} ) ).toBe( false );
} );
