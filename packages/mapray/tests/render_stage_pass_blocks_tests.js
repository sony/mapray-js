// ステージごとの uniform ブロックの領域を、パスの記録 (DrawRecorder) がパスで 1 回確保してコピーすることを固定する。
//
// 領域の持ち主はステージの値の表 (ldr_output ごとに 1 つ) で、マテリアルは書かない。表をまたいで領域を共有すると、トーンマップ後に
// 描く描画が前の値で描かれる。両バックエンドに同じだけ出るので、バックエンドどうしの絵の比較では捕まらない。
import DrawRecorder from "../dist/es/DrawRecorder";
import StageUniforms from "../dist/es/StageUniforms";
import { BindGroupLayout, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { attachStageUniforms } from "./helpers/stage_uniforms";


const DRAW = new UniformBufferFormat( [ new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ) ] );
const ATMO = new UniformBufferFormat( [ new UniformFormat( "u_lut_camera_position", UniformBufferFormat.UniformType.VEC3 ),
                                        new UniformFormat( "u_ldr", UniformBufferFormat.UniformType.FLOAT ) ] );

const LAYOUT = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    { name: "u_atmo", binding: 1, format: ATMO, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
] );

const OPTION = { bind_group_layouts: [ LAYOUT ] };

const computed = [];
StageUniforms.register( ATMO, ( stage, ldr_output ) => {
    computed.push( ldr_output );
    return { u_lut_camera_position: [ stage.id, 2, 3 ], u_ldr: ldr_output ? 1 : 0 };
} );

beforeEach( () => { computed.length = 0; } );


/** 記録が触る分だけを持つデバイスで作る。領域はどれも同じページから切り出す */
function createRecorder( source )
{
    const page = {};
    let next_offset = 0;
    const device = {
        dynamic_buffers: { alloc: byte_size => {
            const f32 = new Float32Array( byte_size / 4 );
            return { page, byte_offset: ( next_offset += 256 ) - 256, byte_size, generation: 0, f32, i32: new Int32Array( f32.buffer ) };
        } },
        getPipeline: () => ( {} ),
        createBindGroup: ( layout, resources ) => ( { layout, resources } ),
    };
    return new DrawRecorder( device, undefined, source );
}


/** 記録の間に受け取った領域を覚えるマテリアル */
function createMaterial()
{
    return {
        recorded: null,
        beginRecording( uniforms ) { this.recorded = new Map( uniforms ); },
        endRecording() { return new Map(); },
    };
}


function createEncoder()
{
    return {
        groups: [],
        setPipeline() {},
        setBindGroup( index, group ) { this.groups.push( group ); },
    };
}


function encode( recorder, encoder, material )
{
    const source = { record: () => true, emit: () => {}, bind_groups: undefined };
    expect( recorder.encode( encoder, material, OPTION, DRAW, source ) ).toBe( true );
}


/** 領域の値。`u_ldr` は詰めた位置で読む */
function valuesOf( allocation )
{
    return { camera: Array.from( allocation.f32.subarray( 0, 3 ) ), ldr: allocation.f32[ATMO.get( "u_ldr" ).byte_offset >> 2] };
}


test( "record draws of two materials in one pass and check both bind one region holding the stage's values, which the materials do not receive", () => {
    const { stage } = attachStageUniforms( { id: 5 } );
    const recorder = createRecorder( stage );
    const encoder = createEncoder();
    const a = createMaterial();
    const b = createMaterial();

    encode( recorder, encoder, a );
    encode( recorder, encoder, b );
    encode( recorder, encoder, a );

    const [ first, second, third ] = encoder.groups;
    expect( second ).toBe( first );
    expect( third ).toBe( first );
    expect( valuesOf( first.resources.u_atmo ) ).toEqual( { camera: [ 5, 2, 3 ], ldr: 0 } );
    expect( first.resources.u_atmo.generation ).toBe( 1 );
    // マテリアルの記録先は描画ごとのブロックだけ
    expect( [ ...a.recorded.keys() ] ).toEqual( [ DRAW ] );
    expect( computed ).toEqual( [ false ] );
} );


test( "turn ldr_output on in the middle of a pass and check the next draw binds another region and group with the other table's values", () => {
    const { stage } = attachStageUniforms( { id: 5 } );
    const recorder = createRecorder( stage );
    const encoder = createEncoder();
    const material = createMaterial();

    encode( recorder, encoder, material );
    stage.ldr_output = true;
    encode( recorder, encoder, material );
    stage.ldr_output = false;
    encode( recorder, encoder, material );

    const [ hdr, ldr, again ] = encoder.groups;
    expect( ldr ).not.toBe( hdr );
    expect( ldr.resources.u_atmo ).not.toBe( hdr.resources.u_atmo );
    expect( valuesOf( hdr.resources.u_atmo ).ldr ).toBe( 0 );
    expect( valuesOf( ldr.resources.u_atmo ).ldr ).toBe( 1 );
    expect( again ).toBe( hdr );
    expect( computed ).toEqual( [ false, true ] );
} );


test( "close the pass, record again and check the region is allocated again with the same values, which are not computed again", () => {
    const { stage } = attachStageUniforms( { id: 5 } );
    const recorder = createRecorder( stage );
    const encoder = createEncoder();
    const material = createMaterial();

    encode( recorder, encoder, material );
    recorder.reset();
    encode( recorder, encoder, material );

    const [ before, after ] = encoder.groups;
    expect( after ).not.toBe( before );
    expect( after.resources.u_atmo ).not.toBe( before.resources.u_atmo );
    expect( valuesOf( after.resources.u_atmo ) ).toEqual( valuesOf( before.resources.u_atmo ) );
    expect( computed ).toEqual( [ false ] );
} );


test( "record a draw that reads a stage block in a pass without a table, or one whose format has no function, and check it throws with the entry name", () => {
    const encoder = createEncoder();
    expect( () => encode( createRecorder(), encoder, createMaterial() ) ).toThrow( /no uniform block was allocated for 'u_atmo'/ );

    const LOOSE = new UniformBufferFormat( [ new UniformFormat( "u_loose", UniformBufferFormat.UniformType.FLOAT ) ] );
    const loose = { bind_group_layouts: [ new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
        { name: "u_loose", binding: 1, format: LOOSE, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] ) ] };
    const { stage } = attachStageUniforms( { id: 5 } );
    const source = { record: () => true, emit: () => {}, bind_groups: undefined };
    expect( () => createRecorder( stage ).encode( encoder, createMaterial(), loose, DRAW, source ) )
        .toThrow( /no stage uniform values are registered for 'u_loose'/ );
    expect( encoder.groups ).toEqual( [] );
} );
