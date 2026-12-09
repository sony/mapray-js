// 描画先のフォーマットやブレンド設定が異なるパイプラインを共有しないよう、3 つのキャッシュキーを検証する。
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import PipelineOptionCache from "../dist/es/gpu/PipelineOptionCache";


const HDR_PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ] } );
const LDR_PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );
const OPAQUE   = new RenderState( {} );
const BLENDED  = new RenderState( { blend: RenderState.ALPHA_BLEND } );


/** 呼ばれた組を記録し、組ごとに別のディスクリプタを返す */
function createBuilder()
{
    const calls = [];
    const build = ( pass, render_state, variant ) => {
        const option = { pass, render_state, variant };
        calls.push( option );
        return option;
    };
    return { calls, build };
}


/** 2 つのバリアント、2 つの描画先、2 つのレンダーステートのすべての組で get する */
function getAll( variants, build )
{
    const options = [];
    for ( const variant of variants ) {
        for ( const pass of [ HDR_PASS, LDR_PASS ] ) {
            for ( const state of [ OPAQUE, BLENDED ] ) {
                options.push( PipelineOptionCache.get( variant, pass, state, build ) );
            }
        }
    }
    return options;
}


test( "get every combination of variant, pass and state and check each gets its own description", () => {
    const { calls, build } = createBuilder();
    const options = getAll( [ {}, {} ], build );
    expect( calls.length ).toBe( 8 );
    expect( new Set( options ).size ).toBe( 8 );
} );


test( "get every combination twice and check the second round returns the cached descriptions without building", () => {
    const variants = [ {}, {} ];
    const { calls, build } = createBuilder();
    const first = getAll( variants, build );
    const second = getAll( variants, build );
    expect( second ).toEqual( first );
    second.forEach( ( option, i ) => expect( option ).toBe( first[i] ) );
    expect( calls.length ).toBe( 8 );
} );


test( "get a description and check build receives the pass, state and variant", () => {
    const variant = { name: "v" };
    const { calls, build } = createBuilder();
    PipelineOptionCache.get( variant, HDR_PASS, BLENDED, build );
    expect( calls ).toHaveLength( 1 );
    expect( calls[0].pass ).toBe( HDR_PASS );
    expect( calls[0].render_state ).toBe( BLENDED );
    expect( calls[0].variant ).toBe( variant );
} );


test( "store null for a variant and check find returns null, not undefined, for that combination only", () => {
    const variant = {};
    PipelineOptionCache.store( variant, HDR_PASS, OPAQUE, null );

    expect( PipelineOptionCache.find( variant, HDR_PASS, OPAQUE ) ).toBeNull();
    expect( PipelineOptionCache.find( variant, HDR_PASS, BLENDED ) ).toBeUndefined();
    expect( PipelineOptionCache.find( variant, LDR_PASS, OPAQUE ) ).toBeUndefined();
    expect( PipelineOptionCache.find( {}, HDR_PASS, OPAQUE ) ).toBeUndefined();
} );
