// 雲 (上空レイヤ) の深度書き込み。
//
// エンティティをトーンマップ後に描くフレームでは、雲がエンティティより先に HDR FBO へ入り、
// LDR FBO はその深度を共有する。雲殻 (高度約 10 km の全球) が深度を書くと、雲より上から
// 見たとき地表付近のピン・ポリゴン・文字・ベクトルタイルが全部深度テストで落ちる。
import RenderStage from "../dist/es/RenderStage";
import { RenderState } from "../dist/es/gpu/index";


/** 雲を描くときに積んだレンダーステートと、extras のパスの中で描いたか */
function drawSkyLayer( defer_entity_draws ) {
    const draws = [];
    let in_pass = false;
    const stage = Object.create( RenderStage.prototype );
    Object.assign( stage, {
        _defer_entity_draws: defer_entity_draws,
        _withExtrasPass: body => { in_pass = true; try { body(); } finally { in_pass = false; } },
        _viewer: {
            cloudVisualizer: {
                visibility: true,
                draw: render_stage => draws.push( { state: render_stage.sky_layer_state, in_pass } ),
            },
        },
    } );
    stage._draw_sky_layer();
    return draws;
}


test( "clouds do not write depth when entity draws are deferred past the tonemap", () => {
    const draws = drawSkyLayer( true );
    expect( draws.map( d => d.in_pass ) ).toEqual( [ true ] );
    expect( draws[0].state.depth_write ).toBe( false );
} );


test( "clouds keep writing depth in non-deferred frames (the cloud is the last draw)", () => {
    const draws = drawSkyLayer( false );
    expect( draws.map( d => d.in_pass ) ).toEqual( [ true ] );
    expect( draws[0].state.depth_write ).toBe( true );
} );


// α合成 (フレームバッファのαは保つ)・両面 (殻を内側からも見る)・深度は LEQUAL で比べる (地表とモデルに隠れる)
test( "the cloud state blends with alpha, draws both faces and tests depth with less-equal", () => {
    for ( const defer of [ false, true ] ) {
        const { state } = drawSkyLayer( defer )[0];
        expect( state.blend ).toEqual( {
            src_color: RenderState.BlendFactor.SRC_ALPHA, dst_color: RenderState.BlendFactor.ONE_MINUS_SRC_ALPHA,
            src_alpha: RenderState.BlendFactor.ZERO,      dst_alpha: RenderState.BlendFactor.ONE,
        } );
        expect( state.cull ).toBe( RenderState.CullMode.NONE );
        expect( state.depth_test ).toBe( true );
        expect( state.depth_func ).toBe( RenderState.CompareFunc.LESS_EQUAL );
    }
} );


test( "the sky layer draws nothing when the clouds are hidden", () => {
    const draws = [];
    const stage = Object.assign( Object.create( RenderStage.prototype ), {
        _defer_entity_draws: false,
        _withExtrasPass: () => draws.push( "pass" ),
        _viewer: { cloudVisualizer: { visibility: false, draw: () => draws.push( "draw" ) } },
    } );
    stage._draw_sky_layer();
    expect( draws ).toEqual( [] );
} );
