// HDR パイプラインを張るかどうかの判定 (Viewer が毎フレーム呼ぶ) を表で検査する。
//
// 入力は hdr_mode × 大気の状態 × RGBA16F 対応の 3 軸。大気の状態は
// 大気なし / 環境 OFF / 品質 4 段 (minimal だけが hdr_pipeline を許さない)。
import Atmosphere from "../dist/es/Atmosphere";
import RenderEffects from "../dist/es/RenderEffects";
import * as HDRPipelineDecision from "../dist/es/HDRPipelineDecision";


function atmosphereOf( state ) {
    if ( state === "none" ) return undefined;
    const atmosphere = new Atmosphere();
    if ( state === "env-off" ) {
        atmosphere.setEnvironmentEnabled( false );
    }
    else {
        atmosphere.setQuality( state );
    }
    return atmosphere;
}


// [ hdr_mode, 大気の状態, RGBA16F, 張るか, 品質, 描けない警告 ]
const TABLE = [];
for ( const rgba16f of [ true, false ] ) {
    for ( const [ state, quality, auto_wants ] of [
        [ "none",    "medium",  false ],
        [ "env-off", "medium",  false ],   // 既定の品質が残る
        [ "minimal", "minimal", false ],
        [ "low",     "low",     true  ],
        [ "medium",  "medium",  true  ],
        [ "high",    "high",    true  ],
    ] ) {
        TABLE.push( [ "auto", state, rgba16f, auto_wants && rgba16f, quality, auto_wants && !rgba16f ] );
        TABLE.push( [ "on",   state, rgba16f, rgba16f,               quality, !rgba16f ] );
        TABLE.push( [ "off",  state, rgba16f, false,                 quality, false ] );
    }
}


describe( "decideHDRPipeline", () => {

    test( "the table covers every combination", () => {
        expect( TABLE.length ).toBe( 36 );
    } );

    test.each( TABLE )( "hdr_mode=%s, atmosphere=%s, rgba16f=%s -> enabled=%s, quality=%s, unsupported=%s",
        ( hdr_mode, state, rgba16f, enabled, quality, unsupported ) => {
            const effects = new RenderEffects( { hdr_mode } );
            const dst = { enabled: !enabled, quality: "high", unsupported: !unsupported };
            const result = HDRPipelineDecision.decideHDRPipeline( effects, atmosphereOf( state ), rgba16f, dst );

            expect( result ).toBe( dst );
            expect( result.enabled ).toBe( enabled );
            expect( result.quality ).toBe( quality );
            expect( result.unsupported ).toBe( unsupported );
        } );

    test( "without an atmosphere the pipeline quality is fixed", () => {
        expect( HDRPipelineDecision.NO_ATMOSPHERE_QUALITY ).toBe( "medium" );
        // new Atmosphere() の既定と揃える (大気の有無で bloom・AA の段が変わらない)
        expect( new Atmosphere().quality ).toBe( HDRPipelineDecision.NO_ATMOSPHERE_QUALITY );
    } );

} );
