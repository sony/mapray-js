// ステージごとの uniform ブロックの値の表 (StageUniforms) を、ステージを作って描くまでの単位で固定する。
//
// 値はブロックのフォーマットごとに、ステージの間に 1 回だけ計算する。次のステージは表ごと再生成するので、前のステージの値は残らない。
import StageUniforms from "../dist/es/StageUniforms";
import GeoMath from "../dist/es/GeoMath";
import { PUNCTUAL_BLOCK, SHADOW_BLOCK } from "../dist/es/AtmosphereUniforms";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";
import { BindGroupLayout, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { attachStageUniforms } from "./helpers/stage_uniforms";

const T = UniformBufferFormat.UniformType;


/** 呼ばれるたびに `calls` へ `[ stage, ldr_output ]` を足し、`u_id` と `u_ldr` だけを返す値の関数のブロックと、それを読むエントリ */
function countedBlock( reads_frame_textures = false )
{
    const format = new UniformBufferFormat( [
        new UniformFormat( "u_id",       T.FLOAT ),
        new UniformFormat( "u_ldr",      T.BOOL ),
        new UniformFormat( "u_untouched", T.VEC4 ),
    ] );
    const calls = [];
    StageUniforms.register( format, ( stage, ldr_output ) => {
        calls.push( [ stage, ldr_output ] );
        return { u_id: stage.id, u_ldr: ldr_output ? 1 : 0 };
    }, reads_frame_textures );
    return { format, entry: { name: "u_counted", format }, calls };
}


function at( format, name )
{
    return format.get( name ).byte_offset >> 2;
}


test( "ask for a block from many draws of one stage and check its values are computed once and packed with zeros for the members the function leaves out", () => {
    const { format, entry, calls } = countedBlock();
    const { stage } = attachStageUniforms( { id: 7 } );

    const first = stage.stage_uniforms.blockOf( entry );
    for ( let i = 0; i < 5; ++i ) expect( stage.stage_uniforms.blockOf( entry ) ).toBe( first );

    expect( calls ).toEqual( [ [ stage, false ] ] );
    expect( first.f32[at( format, "u_id" )] ).toBe( 7 );
    expect( first.i32[at( format, "u_ldr" )] ).toBe( 0 );
    expect( Array.from( first.f32.subarray( at( format, "u_untouched" ), at( format, "u_untouched" ) + 4 ) ) ).toEqual( [ 0, 0, 0, 0 ] );
} );


test( "switch ldr_output in the middle of a stage and check each value is computed once per ldr_output in a block of its own", () => {
    const { format, entry, calls } = countedBlock();
    const { stage } = attachStageUniforms( { id: 1 } );

    const hdr = stage.stage_uniforms.blockOf( entry );
    stage.ldr_output = true;
    const ldr = stage.stage_uniforms.blockOf( entry );
    stage.ldr_output = false;
    expect( stage.stage_uniforms.blockOf( entry ) ).toBe( hdr );

    expect( ldr ).not.toBe( hdr );
    expect( hdr.i32[at( format, "u_ldr" )] ).toBe( 0 );
    expect( ldr.i32[at( format, "u_ldr" )] ).toBe( 1 );
    expect( calls.map( ( [ , ldr_output ] ) => ldr_output ) ).toEqual( [ false, true ] );
} );


test( "draw the next stage and check its table computes the values again instead of keeping the previous stage's", () => {
    const { format, entry, calls } = countedBlock();
    const first  = attachStageUniforms( { id: 1 } ).stage;
    const second = attachStageUniforms( { id: 2 } ).stage;

    expect( first.stage_uniforms.blockOf( entry ).f32[at( format, "u_id" )] ).toBe( 1 );
    expect( second.stage_uniforms.blockOf( entry ).f32[at( format, "u_id" )] ).toBe( 2 );
    expect( calls ).toHaveLength( 2 );
} );


test( "ask for a block that reads the frame textures before the stage registers them and check it throws, while other blocks are computed", () => {
    const reads = countedBlock( true );
    const plain = countedBlock();
    const { stage, tables } = attachStageUniforms( { id: 3 }, { frame_textures_ready: false } );

    // 太陽・月・星・空は、フレームのテクスチャの登録より前に記録する
    expect( stage.stage_uniforms.blockOf( plain.entry ).f32[at( plain.format, "u_id" )] ).toBe( 3 );
    expect( () => stage.stage_uniforms.blockOf( reads.entry ) )
        .toThrow( /stage uniform values were requested before the stage registered its frame textures/ );
    expect( reads.calls ).toEqual( [] );

    for ( const table of tables ) table.allowFrameTextureValues();
    expect( stage.stage_uniforms.blockOf( reads.entry ).f32[at( reads.format, "u_id" )] ).toBe( 3 );
} );


test( "ask for an entry whose format has no registered function and register a format twice and check both throw", () => {
    const format = new UniformBufferFormat( [ new UniformFormat( "u_x", T.FLOAT ) ] );
    const { stage } = attachStageUniforms( {} );

    expect( () => stage.stage_uniforms.blockOf( { name: "u_unlisted", format } ) )
        .toThrow( "mapray: no stage uniform values are registered for 'u_unlisted'" );

    StageUniforms.register( format, () => ( {} ) );
    expect( () => StageUniforms.register( format, () => ( {} ) ) ).toThrow( /already registered/ );
} );


// --- 受光の共有ブロック ------------------------------------------------------

const IDENTITY = GeoMath.setIdentity( GeoMath.createMatrix() );


/** 影の値の関数が読む分だけの影。`computeViewToShadowMatrices` を呼んだ回数を数える */
function createLightShadow()
{
    const light_shadow = {
        active: true, light_select: new Float32Array( 2 ), computed: 0,
        computeViewToShadowMatrices( _m, dst ) { ++light_shadow.computed; return dst; },
        cascade_split_distances: new Float32Array( 4 ), cascade_texel_world_sizes: new Float32Array( 4 ),
        light_direction: [ 0, 0, -1 ], texel_size: 1, depth_bias: 0, normal_bias: 0, normal_offset_max: 1, shader_normal_offset_max: 1,
        shader_depth_bias: 0, shader_normal_bias: 0, shadow_far: 3000,
        cascade_depth_world_sizes: new Float32Array( 4 ), pcf_kernel: 3, cascade_fade_start: 0.85, shadow_debug_index: 0,
    };
    return light_shadow;
}


test( "draw 3 ground flakes, 2 glTF meshes and 2 B3D meshes in each of two stages and check the shadow block is computed once per stage", () => {
    const light_shadow = createLightShadow();
    const viewer = { light_shadow };
    for ( const id of [ 1, 2 ] ) {
        const { stage } = attachStageUniforms( { id, viewer, view_to_gocs: IDENTITY, gocs_to_view: IDENTITY } );
        // 地表・glTF・B3D の描画はどれも同じフォーマットのブロックを読む
        const blocks = Array.from( { length: 7 }, () => stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.shadow ) );
        expect( new Set( blocks ).size ).toBe( 1 );
        expect( blocks[0].i32[at( SHADOW_BLOCK, "u_shadow_enabled" )] ).toBe( 1 );
        expect( light_shadow.computed ).toBe( id );
    }
} );


test( "draw with a NaN depth bias and a camera far nearer than max_shadow_distance and check the shadow block carries the values rendering uses", () => {
    const light_shadow = Object.assign( createLightShadow(), {
        depth_bias: NaN, normal_bias: NaN, shader_depth_bias: 0.05, shader_normal_bias: 1.5, shadow_far: 800,
    } );
    const { stage } = attachStageUniforms( { id: 1, viewer: { light_shadow }, view_to_gocs: IDENTITY, gocs_to_view: IDENTITY } );
    const block = stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.shadow );
    expect( block.f32[at( SHADOW_BLOCK, "u_shadowFar" )] ).toBe( 800 );
    expect( block.f32[at( SHADOW_BLOCK, "u_shadowDepthBias" )] ).toBe( Math.fround( 0.05 ) );
    expect( block.f32[at( SHADOW_BLOCK, "u_shadowNormalBias" )] ).toBe( 1.5 );
} );


test( "ask for u_punctual first while drawing into the structure frame buffer and check it still carries the grid's values", () => {
    const grid = {
        enabled: true,
        uniformValues: () => ( { u_punctual_inv_log_range: 0.5, u_punctual_dir_dir: [ 0, 0, 1 ], u_punctual_dir_color: [ 1, 1, 1 ],
                                 u_punctual_dir_lux: 12.5, u_punctual_dir_exclude: 0 } ),
    };
    // structure のフレームバッファへ描く間は、バリアントを選ぶ getter が格子を隠す
    const { stage } = attachStageUniforms( { punctual_grid: null, owned_punctual_grid: grid } );

    const block = stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.punctual );
    expect( block.f32[at( PUNCTUAL_BLOCK, "u_punctual_dir_lux" )] ).toBe( 12.5 );
    expect( block.f32[at( PUNCTUAL_BLOCK, "u_punctual_inv_log_range" )] ).toBe( 0.5 );
} );


// --- 表そのものの振る舞い ----------------------------------------------------

const K = BindGroupLayout.Kind;


/** The registry is keyed by format identity, so each test makes its own format. */
function createFormat()
{
    return new UniformBufferFormat( [ new UniformFormat( "u_a", T.VEC4 ), new UniformFormat( "u_b", T.FLOAT ) ] );
}


function entryOf( format, name = "u_block" )
{
    return { name, binding: 0, kind: K.UNIFORM_BUFFER, format };
}


/** Registers `compute` for a new format and records every call. */
function register( values, reads_frame_textures = false )
{
    const format = createFormat();
    const calls = [];
    StageUniforms.register( format, ( stage, ldr_output ) => {
        calls.push( [ stage, ldr_output ] );
        return values;
    }, reads_frame_textures );
    return { format, entry: entryOf( format ), calls };
}


test( "blockOf with a format that has no registered values and check it throws with the entry name", () => {
    const uniforms = new StageUniforms( { ldr_output: false }, false );
    expect( () => uniforms.blockOf( entryOf( createFormat(), "u_missing" ) ) )
        .toThrow( "no stage uniform values are registered for 'u_missing'" );
} );


test( "register the same format twice and check it throws", () => {
    const { format } = register( {} );
    expect( () => StageUniforms.register( format, () => ( {} ) ) )
        .toThrow( "already registered for this uniform block" );
} );


test( "create the table and check nothing is computed until a block is requested", () => {
    const { calls } = register( { u_a: [ 1, 2, 3, 4 ] } );
    new StageUniforms( { ldr_output: false }, false );
    expect( calls ).toHaveLength( 0 );
} );


test( "blockOf twice and check the values are computed once and the same block is returned", () => {
    const stage = { ldr_output: true };
    const { entry, calls } = register( { u_a: [ 1, 2, 3, 4 ] } );
    const uniforms = new StageUniforms( stage, true );

    const first = uniforms.blockOf( entry );
    expect( uniforms.blockOf( entry ) ).toBe( first );
    expect( calls ).toEqual( [ [ stage, true ] ] );
} );


test( "blockOf different formats and check each is computed on its own", () => {
    const a = register( { u_a: [ 1, 0, 0, 0 ] } );
    const b = register( { u_a: [ 2, 0, 0, 0 ] } );
    const uniforms = new StageUniforms( { ldr_output: false }, false );

    expect( uniforms.blockOf( a.entry ).f32[0] ).toBe( 1 );
    expect( a.calls ).toHaveLength( 1 );
    expect( b.calls ).toHaveLength( 0 );
    expect( uniforms.blockOf( b.entry ).f32[0] ).toBe( 2 );
    expect( a.calls ).toHaveLength( 1 );
    expect( b.calls ).toHaveLength( 1 );
} );


test( "blockOf from two tables and check each table computes its own block", () => {
    const { entry, calls } = register( { u_a: [ 1, 2, 3, 4 ] } );
    const first = new StageUniforms( { ldr_output: false }, false );
    const second = new StageUniforms( { ldr_output: false }, false );

    expect( second.blockOf( entry ) ).not.toBe( first.blockOf( entry ) );
    expect( calls ).toHaveLength( 2 );
} );


test( "blockOf and check the members the function returned are written and the others stay 0", () => {
    const values = { u_a: [ 1, 2, 3, 4 ] };
    const { entry } = register( values );
    const block = new StageUniforms( { ldr_output: false }, false ).blockOf( entry );

    expect( Array.from( block.f32 ) ).toEqual( [ 1, 2, 3, 4, 0, 0, 0, 0 ] );
    expect( block.i32.buffer ).toBe( block.f32.buffer );
    expect( block.values ).toBe( values );
} );


test( "blockOf a frame texture block before allowFrameTextureValues and check it throws without computing", () => {
    const { entry, calls } = register( { u_a: [ 1, 2, 3, 4 ] }, true );
    const uniforms = new StageUniforms( { ldr_output: false }, false );

    expect( () => uniforms.blockOf( entry ) ).toThrow( "before the stage registered its frame textures" );
    expect( calls ).toHaveLength( 0 );

    uniforms.allowFrameTextureValues();
    expect( uniforms.blockOf( entry ).f32[0] ).toBe( 1 );
    expect( calls ).toHaveLength( 1 );
} );


test( "blockOf a block that does not read frame textures and check it needs no preparation", () => {
    const { entry } = register( { u_a: [ 1, 2, 3, 4 ] } );
    expect( new StageUniforms( { ldr_output: false }, false ).blockOf( entry ).f32[0] ).toBe( 1 );
} );


/** 形式付きのブロックを 1 つだけ含み、ほかは除かれるべきエントリを並べたレイアウト */
function createMixedLayout()
{
    const format = createFormat();
    const plain = entryOf( format, "u_plain" );
    return new BindGroupLayout( 0, [
        { name: "u_image", binding: 0, kind: K.TEXTURE },
        { ...plain, binding: 1 },
        { name: "u_dynamic", binding: 2, kind: K.UNIFORM_BUFFER, format, has_dynamic_offset: true },
        { name: "u_whole", binding: 3, kind: K.UNIFORM_BUFFER, format, whole_buffer: true },
        { name: "u_unformatted", binding: 4, kind: K.UNIFORM_BUFFER },
    ] );
}


test( "entriesOf a layout and check only formatted blocks without a dynamic offset or whole buffer remain", () => {
    const entries = StageUniforms.entriesOf( createMixedLayout() );
    expect( entries.map( entry => entry.name ) ).toEqual( [ "u_plain" ] );
} );


test( "entriesOf the same layout twice and check it returns the cached array", () => {
    const layout = createMixedLayout();
    expect( StageUniforms.entriesOf( layout ) ).toBe( StageUniforms.entriesOf( layout ) );
} );


test( "entriesOf a layout and check the returned array is frozen", () => {
    expect( Object.isFrozen( StageUniforms.entriesOf( createMixedLayout() ) ) ).toBe( true );
} );
