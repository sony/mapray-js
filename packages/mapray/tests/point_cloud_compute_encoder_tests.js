// 点群の compute ラスタの 1 フレーム。箱は深度パスで 1 回だけ記録し、深度と色の 2 本で同じ記録をバインドする。
import PointCloudComputeEncoder from "../dist/es/PointCloudComputeEncoder";
import PointCloudComputePipeline from "../dist/es/PointCloudComputePipeline";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import GeoMath from "../dist/es/GeoMath";
import FrameTextures from "../dist/es/FrameTextures";
import { attachStageUniforms } from "./helpers/stage_uniforms";


function createDevice( log )
{
    const page = {};
    let next_offset = 0;
    const encoder = name => ( {
        setPipeline: pipeline => log.push( [ name, "setPipeline", pipeline ] ),
        setBindGroup: ( index, group, offsets ) => log.push( [ name, "setBindGroup", index, group, offsets ? offsets.slice() : [] ] ),
        dispatchWorkgroups: count => log.push( [ name, "dispatch", count ] ),
        draw: count => log.push( [ name, "draw", count ] ),
        end: () => log.push( [ name, "end" ] ),
    } );
    return {
        dynamic_buffers: {
            alloc: byte_size => ( { page, byte_offset: ( next_offset += 256 ) - 256, byte_size,
                                    f32: new Float32Array( byte_size / 4 ), i32: new Int32Array( byte_size / 4 ) } ),
            flush: () => log.push( [ "device", "flush" ] ),
        },
        clearBuffer: () => {},
        beginComputePass: label => encoder( label ),
        beginRenderPass: () => encoder( "resolve" ),
        submit: () => log.push( [ "device", "submit" ] ),
        getComputePipeline: option => option,
        getPipeline: option => option,
        createBindGroup: ( layout, resources ) => ( { layout, resources } ),
        getBindGroup: ( layout, resources ) => ( { layout, resources: { ...resources } } ),
        fillBindGroupResources: () => {},
    };
}


/** 箱 1 つ分の積み。compute の箱の経路に要る分だけを持つ */
function createRaster( entry )
{
    const buffer = name => ( { name } );
    return {
        width: 8, height: 4, frame: 1, prev_origin: null, budget_points: 0,
        num_entries: 1,
        tile_size_buffer: buffer( "tile_size" ),
        slot_alive_buffer: buffer( "slot_alive" ),
        invDepthBuffer: () => buffer( "inv_depth" ),
        colorBuffer: () => buffer( "color" ),
        positionBuffer: () => buffer( "position" ),
        beginFrame() {},
        entryAt: () => entry,
        slotOf: () => 0,
        uploadSlotAlive() {},
        selectWithinBudget: () => entry.point_count,
        resolveOptionFor: () => ( { label: "resolve",
                                    bind_group_layouts: [ PointCloudComputePipeline.RESOLVE_BINDINGS,
                                                          PointCloudComputePipeline.RESOLVE_RASTER_BINDINGS ] } ),
        setOrigin() {},
        swap() {},
    };
}


test( "record one box, dispatch it in the depth and color passes, and check both dispatches bind the same draw group with the same dynamic offset", () => {
    const log = [];
    const device = createDevice( log );
    const viewer = {
        point_cloud_reprojection_enabled: false,
        point_cloud_compute_enabled: true,
        point_cloud_reprojection_counts: { enabled: false },
        point_cloud_compute_counts: { drawn_points: 0, point_stride: 1 },
        canvas_element: { width: 4, height: 4 },
    };
    const stage = {
        viewer,
        glenv: { backend: "webgpu", device, frame_textures: new FrameTextures() },
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        render_pass: {},
        render_targets: {},
    };
    // 大気と LDR 出力はステージごとのブロックで、持ち主の無い compute のパスへ記録の前に表を渡す
    attachStageUniforms( stage );
    const recorded = [];
    let uniforms = null;
    const material = {
        draw_uniforms: PointCloudPipeline.DRAW_UNIFORMS,
        updatePointCloudMaterial() {},
        computePipelineOptions: () => ( { depth: { label: "depth" }, color: { label: "color" } } ),
        beginRecording( map ) { uniforms = map; },
        endRecording: () => new Map(),
        sendUniforms( format ) { recorded.push( [ format, uniforms.get( format ) ] ); },
    };
    const entry = {
        material,
        box: { vertex_origin: [ 0, 0, 0 ], cell_ends: undefined },
        buffer: { name: "points" },
        first_point: 0, point_count: 100,
        // マテリアルがクアッドの経路の並びへ値を送る (PointCloudMaterial.setParameters の役)
        setParameters: () => material.sendUniforms( PointCloudPipeline.DRAW_UNIFORMS ),
        recorded: { allocation: null, groups: [], dynamic_offsets: [ 0 ] },
        raster_group: null, options: null, selected: true, stride: 1, phase: 0,
    };

    const encoder = new PointCloudComputeEncoder( stage, () => {}, () => {}, () => undefined );
    encoder.encode( createRaster( entry ) );

    const group0 = pass => log.filter( ( [ name, op, index ] ) => name === pass && op === "setBindGroup" && index === 0 )
                              .map( ( [ , , , group, offsets ] ) => ( { group, offsets } ) );
    const depth = group0( "point_cloud.depth" );
    const color = group0( "point_cloud.color" );
    expect( depth.length ).toBe( 1 );
    expect( color.length ).toBe( 1 );
    expect( color[0].group ).toBe( depth[0].group );
    expect( color[0].offsets ).toEqual( depth[0].offsets );

    // クアッドの経路の並びと compute の並びは同じ領域へ重ねて書く
    expect( recorded.map( ( [ format ] ) => format ) ).toEqual( [ PointCloudPipeline.DRAW_UNIFORMS, PointCloudComputePipeline.DRAW_UNIFORMS ] );
    expect( recorded[0][1] ).toBeDefined();
    expect( recorded[0][1] ).toBe( recorded[1][1] );
    expect( depth[0].offsets ).toEqual( [ recorded[1][1].byte_offset ] );

    // compute パスは end だけで、動的バッファの送り出しと submit は resolve のパスを閉じるときに 1 回
    expect( log.filter( ( [ name ] ) => name === "device" ).map( ( [ , op ] ) => op ) ).toEqual( [ "flush", "submit" ] );
    expect( log.findIndex( ( [ name, op ] ) => name === "point_cloud.color" && op === "end" ) )
        .toBeLessThan( log.findIndex( ( [ name, op ] ) => name === "device" && op === "flush" ) );
} );
