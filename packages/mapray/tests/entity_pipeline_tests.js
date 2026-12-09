// エンティティのパイプライン (EntityPipeline.describe の使い手) のディスクリプタ。
// ピックの描画先は RID と feature ID の 2 枚を持つが、エンティティのシェーダーは RID の 1 枚だけを書く。
// rid.frag は画像を読まないので、文字・SimpleText・ピンの RID は画像のバインディングを宣言しない
// (WebGPU のバインドグループは宣言したリソースを全部要求する)。画像アイコンとシンボルは RID でも画像で抜く。
import { StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";
import TextPipeline from "../dist/es/TextPipeline";
import SimpleTextPipeline from "../dist/es/SimpleTextPipeline";
import PinPipeline from "../dist/es/PinPipeline";
import ImageIconPipeline from "../dist/es/ImageIconPipeline";
import LinePipeline from "../dist/es/LinePipeline";
import PolygonPipeline from "../dist/es/PolygonPipeline";
import SymbolPipeline from "../dist/es/vectile/SymbolPipeline";


const PICK_PASS = new RenderPass( {
    color: [ { format: TextureFormat.Format.RGBA8 }, { format: TextureFormat.Format.RGBA8 } ],
    depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 },
} );
const STATE = new RenderState( {} );


/** レイアウトの並びが宣言するテクスチャの名前 */
function textureNames( option )
{
    return option.bind_group_layouts.flatMap( layout => layout.entries )
        .filter( entry => entry.kind === BindGroupLayout.Kind.TEXTURE )
        .map( entry => entry.name );
}


const PIPELINES = [
    [ "text",        rid => TextPipeline.option( PICK_PASS, STATE, { rid } ),       false ],
    [ "simple text", rid => SimpleTextPipeline.option( PICK_PASS, STATE, { rid } ), false ],
    [ "pin",         rid => PinPipeline.option( PICK_PASS, STATE, { rid } ),        false ],
    [ "image icon",  rid => ImageIconPipeline.option( PICK_PASS, STATE, { rid } ),  true ],
    [ "symbol",      rid => SymbolPipeline.option( PICK_PASS, STATE, { stype: "sdf", rid } ), true ],
];


describe.each( PIPELINES )( "the %s pipeline", ( name, option, rid_reads_image ) => {

    test.each( [ false, true ] )( "writes one color output (rid: %s)", rid => {
        expect( option( rid ).color_outputs ).toBe( 1 );
    } );

    test( "declares the image in the scene variant", () => {
        expect( textureNames( option( false ) ) ).toEqual( [ "u_image" ] );
    } );

    test( rid_reads_image ? "declares the image in the RID variant" : "declares no texture in the RID variant", () => {
        expect( textureNames( option( true ) ) ).toEqual( rid_reads_image ? [ "u_image" ] : [] );
    } );

} );


test.each( [ false, true ] )( "the line and polygon pipelines write one color output (rid: %s)", rid => {
    expect( LinePipeline.option( PICK_PASS, STATE, { rid, path: false } ).color_outputs ).toBe( 1 );
    expect( PolygonPipeline.option( PICK_PASS, STATE, { rid, prism: false } ).color_outputs ).toBe( 1 );
} );
