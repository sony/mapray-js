// エンコーダへ積む 1 描画の手順 (DrawRecorder) を、地表の断片と点群の描画の単位で固定する。
import DrawRecorder from "../dist/es/DrawRecorder";
import { FlakeDrawSource, MeshDrawSource, PointsDrawSource, RenderableDrawSource } from "../dist/es/DrawSources";
import BindGroupSlots from "../dist/es/BindGroupSlots";
import StageUniforms from "../dist/es/StageUniforms";
import { attachStageUniforms } from "./helpers/stage_uniforms";
import { BindGroupLayout, GpuTexture, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";


const DRAW = new UniformBufferFormat( [ new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ) ] );

const DRAW_LAYOUT = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );

const IMAGE_LAYOUT = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_image", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
] );

const OPTION = { bind_group_layouts: [ DRAW_LAYOUT, IMAGE_LAYOUT ] };


/** 1 枚のページから 256 バイトずつ切り出し、作ったものを数えるデバイス */
function createDevice()
{
    const page = {};
    let next_offset = 0;
    const device = {
        pipelines: 0,
        dynamic_buffers: { alloc: byte_size => ( { page, byte_offset: ( next_offset += 256 ) - 256, byte_size,
                                                   f32: new Float32Array( byte_size / 4 ), i32: new Int32Array( byte_size / 4 ) } ) },
        getPipeline: option => { ++device.pipelines; return { option }; },
        createBindGroup: ( layout, resources ) => ( { layout, resources: snapshotResources( resources ) } ),
        fillBindGroupResources: () => {},
        getBindGroup: ( layout, resources ) => ( { layout, resources: snapshotResources( resources ) } ),
    };
    return device;
}


function snapshotResources( resources )
{
    const copy = {};
    for ( const key in resources ) {
        if ( resources[key] !== undefined ) copy[key] = resources[key];
    }
    return copy;
}


/** 積まれた呼び出しを並べる。動的オフセットは実際のエンコーダと同じく呼ばれた時点の値をコピーする */
function createEncoder()
{
    const log = [];
    return {
        log,
        setPipeline: pipeline => log.push( [ "setPipeline", pipeline ] ),
        setBindGroup: ( index, group, offsets ) => log.push( [ "setBindGroup", index, group, offsets ? offsets.slice() : [] ] ),
        setVertexBuffer: ( slot, buffer ) => log.push( [ "setVertexBuffer", slot, buffer ] ),
        drawPoints: ( count, first ) => log.push( [ "drawPoints", count, first ] ),
    };
}


/** 画像を 1 枚ユニット 0 へバインドする地表のマテリアル。`drawable` が偽なら断片を描かない */
function createFlakeMaterial( drawable )
{
    const texture = { name: "tile" };
    return {
        samplerOf: () => null,
        beginRecording() {},
        endRecording: () => new Map( [ [ 0, texture ] ] ),
        setFlakeParameter: () => drawable,
        isWireframe: () => false,
    };
}


function flakeSource( material, log )
{
    const source = new FlakeDrawSource();
    source.stage    = {};
    source.rflake   = {};
    source.material = material;
    source.mesh     = { bind_groups: new BindGroupSlots(), encode: () => log.push( [ "draw" ] ) };
    return source;
}


test( "record a flake whose material returns false from setFlakeParameter and check no pipeline or group is set and the encoder receives no draw", () => {
    const device   = createDevice();
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();
    const source   = flakeSource( createFlakeMaterial( false ), encoder.log );

    expect( recorder.encode( encoder, source.material, OPTION, DRAW, source ) ).toBe( false );
    expect( encoder.log ).toEqual( [] );
    expect( device.pipelines ).toBe( 0 );

    // 描く断片は 1 回の描画として積まれる (対照)
    const drawn = flakeSource( createFlakeMaterial( true ), encoder.log );
    expect( recorder.encode( encoder, drawn.material, OPTION, DRAW, drawn ) ).toBe( true );
    expect( encoder.log.map( ( [ op, index ] ) => op === "setBindGroup" ? `${op}:${index}` : op ) )
        .toEqual( [ "setPipeline", "setBindGroup:0", "setBindGroup:1", "draw" ] );
} );


test( "the dynamic offset passed to setBindGroup equals the allocation's byte_offset for each of two consecutive draws", () => {
    const device   = createDevice();
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();
    const allocations = [];
    const material = {
        samplerOf: () => null,
        beginRecording( uniforms ) { allocations.push( uniforms.get( DRAW ) ); },
        endRecording: () => new Map(),
    };
    const source = new PointsDrawSource();
    source.buffer = {};
    source.send   = () => {};

    for ( let i = 0; i < 2; ++i ) {
        source.point_count = 10 + i;
        expect( recorder.encode( encoder, material, OPTION, DRAW, source ) ).toBe( true );
    }

    const offsets = encoder.log.filter( ( [ op, index ] ) => op === "setBindGroup" && index === 0 ).map( call => call[3] );
    expect( allocations.map( a => a.byte_offset ) ).toEqual( [ 0, 256 ] );
    expect( offsets ).toEqual( [ [ 0 ], [ 256 ] ] );
} );


test( "record two owner-less draws on the same page in two passes and check the uniform group is created once", () => {
    const BLOCK = new UniformBufferFormat( [ new UniformFormat( "u_shared", UniformBufferFormat.UniformType.VEC4 ) ] );
    const shared_layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
        { name: "u_shared", binding: 1, format: BLOCK, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] );
    const device = createDevice();
    const created = [];
    device.createBindGroup = ( layout, resources ) => { const group = { layout, resources }; created.push( group ); return group; };
    StageUniforms.register( BLOCK, () => ( { u_shared: [ 1, 2, 3, 4 ] } ) );
    const { stage } = attachStageUniforms( {} );
    const recorder = new DrawRecorder( device, undefined, stage );
    const encoder  = createEncoder();
    const material = {
        samplerOf: () => null,
        beginRecording() {},
        endRecording: () => new Map(),
    };
    const plain  = material;
    const shared = material;
    const source = { bind_groups: null, record: () => true, emit: () => {} };

    for ( let pass = 0; pass < 2; ++pass ) {
        recorder.encode( encoder, plain, { bind_group_layouts: [ DRAW_LAYOUT ] }, DRAW, source );
        recorder.encode( encoder, shared, { bind_group_layouts: [ shared_layout ] }, DRAW, source );
        recorder.reset();
    }

    const groups = encoder.log.filter( ( [ op, index ] ) => op === "setBindGroup" && index === 0 ).map( call => call[2] );
    expect( groups[2] ).toBe( groups[0] );
    // ステージごとのブロックの領域を参照するグループはパスごとに再生成する (対照)
    expect( groups[3] ).not.toBe( groups[1] );
    expect( created.map( group => group.layout ) ).toEqual( [ DRAW_LAYOUT, shared_layout, shared_layout ] );
} );


test( "encode two draws without a material through encodeDirect and check draw_values land in the allocation, only the uniform group takes a dynamic offset and the source's resources are not filled in place", () => {
    const device   = createDevice();
    device.fillBindGroupResources = ( layout, resources ) => { resources.filled = true; };
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();
    const buffer   = { name: "storage" };
    const matrix   = Array.from( { length: 16 }, ( _, i ) => i + 1 );
    const storage = group => new BindGroupLayout( group, [
        { name: "u_points", binding: 0, kind: BindGroupLayout.Kind.STORAGE_BUFFER },
    ] );
    const with_uniforms = { draw_format: DRAW, draw_values: { u_obj_to_clip: matrix }, resources: { u_points: buffer },
                            emit: enc => enc.drawPoints( 3, 0 ) };
    const without       = { draw_format: null, draw_values: {}, resources: { u_points: buffer },
                            emit: enc => enc.drawPoints( 3, 0 ) };

    recorder.encodeDirect( encoder, { bind_group_layouts: [ DRAW_LAYOUT, storage( 1 ) ] }, with_uniforms );
    recorder.encodeDirect( encoder, { bind_group_layouts: [ storage( 0 ) ] }, without );

    const binds = encoder.log.filter( ( [ op ] ) => op === "setBindGroup" );
    expect( binds.map( ( [ , index, , offsets ] ) => [ index, offsets ] ) ).toEqual( [ [ 0, [ 0 ] ], [ 1, [] ], [ 0, [] ] ] );
    expect( Array.from( binds[0][2].resources.u_draw.f32.slice( 0, 16 ) ) ).toEqual( matrix );
    expect( binds[1][2].resources ).toEqual( { u_points: buffer, filled: true } );
    expect( binds[2][2].resources.u_points ).toBe( buffer );
    expect( with_uniforms.resources ).toEqual( { u_points: buffer } );
    expect( encoder.log.filter( ( [ op ] ) => op === "drawPoints" ) ).toHaveLength( 2 );
} );


test( "a renderable source has no instance records before useInstances, and two calls fill one reused record that emit passes to the mesh", () => {
    const source = new RenderableDrawSource();
    const passed = [];
    source.renderable = { mesh: { encode: ( encoder, option, instances ) => passed.push( instances && { ...instances } ) } };
    expect( source.instances ).toBeUndefined();

    const a = { name: "a" };
    const b = { name: "b" };
    source.useInstances( a, 16, 3 );
    const first = source.instances;
    source.emit( {} );
    source.useInstances( b, 32, 5 );
    source.emit( {} );

    expect( source.instances ).toBe( first );
    expect( passed ).toEqual( [ { buffer: a, byte_offset: 16, count: 3 }, { buffer: b, byte_offset: 32, count: 5 } ] );
} );


test( "encode a material draw whose description has no draw uniform block and check its texture group is group 0 with no dynamic offset and nothing is allocated", () => {
    const device   = createDevice();
    let allocated  = 0;
    const alloc    = device.dynamic_buffers.alloc;
    device.dynamic_buffers.alloc = byte_size => { ++allocated; return alloc( byte_size ); };
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();
    const texture  = { name: "source" };
    const received = [];
    const material = {
        draw_uniforms: null,
        samplerOf: () => null,
        beginRecording( uniforms ) { received.push( uniforms.size ); },
        endRecording: () => new Map( [ [ 0, texture ] ] ),
    };
    const source = { bind_groups: null, record: () => {}, emit: enc => enc.drawPoints( 4, 0 ) };
    const textures_only = new BindGroupLayout( 0, [
        ...BindGroupLayout.texturePair( "u_image", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
    ] );

    expect( recorder.encode( encoder, material, { bind_group_layouts: [ textures_only ] }, null, source ) ).toBe( true );

    const binds = encoder.log.filter( ( [ op ] ) => op === "setBindGroup" );
    expect( binds.map( ( [ , index, , offsets ] ) => [ index, offsets ] ) ).toEqual( [ [ 0, [] ] ] );
    expect( binds[0][2].resources.u_image ).toBe( texture );
    expect( allocated ).toBe( 0 );
    expect( received ).toEqual( [ 0 ] );
} );


test( "a mesh drawn twice with the same textures reuses its bind group, and a different texture gets a new one", () => {
    const device   = createDevice();
    const built    = [];
    device.getBindGroup = ( layout, resources ) => { const group = { layout, resources: snapshotResources( resources ) }; built.push( group ); return group; };
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();
    let texture    = { name: "tile" };
    const material = {
        samplerOf: () => null,
        beginRecording() {},
        endRecording: () => new Map( [ [ 0, texture ] ] ),
    };
    const source  = new MeshDrawSource();
    source.mesh   = { bind_groups: new BindGroupSlots(), encode: () => encoder.log.push( [ "draw" ] ) };
    source.option = OPTION;
    source.send   = () => {};

    for ( let i = 0; i < 2; ++i ) {
        expect( recorder.encode( encoder, material, OPTION, DRAW, source ) ).toBe( true );
    }
    texture = { name: "other" };
    expect( recorder.encode( encoder, material, OPTION, DRAW, source ) ).toBe( true );

    const images = encoder.log.filter( ( [ op, index ] ) => op === "setBindGroup" && index === 1 ).map( call => call[2] );
    expect( images[1] ).toBe( images[0] );
    expect( images[2] ).not.toBe( images[0] );
    expect( images[2].resources.u_image ).toBe( texture );
    expect( built.filter( group => group.layout === IMAGE_LAYOUT ) ).toEqual( [ images[0], images[2] ] );
} );


test( "a kept group whose texture was destroyed is not found again, as Device.getBindGroup refuses it", () => {
    const slots = new BindGroupSlots();
    const material = {};
    const texture = Object.create( GpuTexture.prototype );
    texture._destroyed = false;
    const group = {};
    slots.keep( material, IMAGE_LAYOUT, [ texture, null ], group );
    expect( slots.find( material, IMAGE_LAYOUT, [ texture, null ] ) ).toBe( group );
    texture._destroyed = true;
    expect( slots.find( material, IMAGE_LAYOUT, [ texture, null ] ) ).toBeNull();
} );


test( "a uniform buffer the material bound joins its texture in the material group, and the same buffer reuses the group", () => {
    const HOOK = new UniformBufferFormat( [ new UniformFormat( "u_tint", UniformBufferFormat.UniformType.VEC4 ) ] );
    const layout = new BindGroupLayout( 1, [
        ...BindGroupLayout.texturePair( "u_image", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
        { name: "u_hook", binding: 2, format: HOOK, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] );
    const option = { bind_group_layouts: [ DRAW_LAYOUT, layout ] };
    const device = createDevice();
    let created = 0;
    device.getBindGroup = ( l, resources ) => { ++created; return { layout: l, resources: { ...resources } }; };
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();

    const texture = { name: "tile" };
    const buffer  = { name: "a" };
    const other   = { name: "b" };
    let bound = buffer;
    const material = {
        samplerOf: () => null,
        beginRecording() {},
        endRecording: () => new Map( [ [ 0, texture ], [ "u_hook", bound ] ] ),
        setFlakeParameter: () => true,
        isWireframe: () => false,
    };
    const source = flakeSource( material, encoder.log );

    recorder.encode( encoder, material, option, DRAW, source );
    recorder.encode( encoder, material, option, DRAW, source );
    bound = other;
    recorder.encode( encoder, material, option, DRAW, source );

    const groups = encoder.log.filter( ( [ op, index ] ) => op === "setBindGroup" && index === 1 ).map( call => call[2] );
    expect( groups[0].resources.u_image ).toBe( texture );
    expect( groups[0].resources.u_hook ).toBe( buffer );
    expect( groups[1] ).toBe( groups[0] );
    expect( groups[2].resources.u_hook ).toBe( other );
    expect( created ).toBe( 2 );
} );


test( "a uniform buffer entry the material did not bind reaches fillBindGroupResources as missing", () => {
    const HOOK = new UniformBufferFormat( [ new UniformFormat( "u_tint", UniformBufferFormat.UniformType.VEC4 ) ] );
    const layout = new BindGroupLayout( 1, [
        { name: "u_hook", binding: 0, format: HOOK, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] );
    const device = createDevice();
    const seen = [];
    device.fillBindGroupResources = ( l, resources, name ) => seen.push( [ Object.keys( resources ), name ] );
    const recorder = new DrawRecorder( device );
    const encoder  = createEncoder();
    const material = createFlakeMaterial( true );
    const source = flakeSource( material, encoder.log );

    recorder.encode( encoder, material, { bind_group_layouts: [ DRAW_LAYOUT, layout ] }, DRAW, source );
    expect( seen ).toEqual( [ [ [], "Object" ] ] );
} );
