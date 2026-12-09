// 同じバリアントではディスクリプタを再利用し、MSAA の構成が異なる場合は別のシェーダを使う。
import { RenderPass, TextureFormat } from "../dist/es/gpu/index";
import SnapshotPipeline from "../dist/es/SnapshotPipeline";


const PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );

const VARIANTS = [
    ...[ false, true ].flatMap( color_msaa => [ false, true ].map( depth_msaa => ( { color_msaa, depth_msaa } ) ) ),
    ...[ false, true ].map( depth_msaa => ( { color_msaa: false, depth_msaa, depth_only: true } ) ),
];


test( "ask for the six variants twice with equal but separate variant objects and check each gets one description", () => {
    const first = VARIANTS.map( variant => SnapshotPipeline.optionFor( PASS, variant ) );
    expect( new Set( first ).size ).toBe( 6 );

    VARIANTS.forEach( ( variant, i ) => {
        expect( SnapshotPipeline.optionFor( PASS, { ...variant } ) ).toBe( first[i] );
    } );
} );


const COLOR_SINGLE = { color_msaa: false, depth_msaa: false };
const COLOR_MSAA   = { color_msaa: true, depth_msaa: false };
const DEPTH_ONLY   = { color_msaa: false, depth_msaa: true, depth_only: true };


test( "ask for a color variant and a depth-only variant and check each is labeled by what it copies", () => {
    expect( SnapshotPipeline.optionFor( PASS, COLOR_SINGLE ).label ).toBe( "snapshot" );
    expect( SnapshotPipeline.optionFor( PASS, DEPTH_ONLY ).label ).toBe( "snapshot_depth" );
} );


test.each( [
    [ "multisampled color", COLOR_MSAA ],
    [ "depth only",         DEPTH_ONLY ],
] )( "ask for the %s variant and check its fragment shader differs from the single-sample color copy", ( _, variant ) => {
    expect( SnapshotPipeline.optionFor( PASS, variant ).shader.fragment_wgsl )
        .not.toBe( SnapshotPipeline.optionFor( PASS, COLOR_SINGLE ).shader.fragment_wgsl );
} );
