// uniform を束ねるグループを、ページ・レイアウト・パス共有の領域の持ち主の組ごとに分けることを固定する。
//
// 持ち主はステージごとの uniform ブロックの値の表 (ldr_output ごとに 1 つ)。レイアウトをキーから外すと `u_draw` の並びが
// 違うマテリアルが 1 つのグループを共有し、持ち主を外すと ldr_output が替わった後の描画が替わる前の大気ブロックを読む。
// どちらも両バックエンドに同じだけ出る。
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";
import UniformGroupCache from "../dist/es/gpu/UniformGroupCache";
import LinePipeline from "../dist/es/LinePipeline";
import TextPipeline from "../dist/es/TextPipeline";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import PointCloudDebugPipeline from "../dist/es/PointCloudDebugPipeline";


/** 1 枚のページから切り出す動的バッファと、受け取ったリソースをそのまま持つグループを作るデバイス */
function createDevice()
{
    const page = {};
    let next_offset = 0;
    const created = [];
    return {
        created,
        alloc: byte_size => ( { page, byte_offset: ( next_offset += 256 ) - 256, byte_size } ),
        createBindGroup( layout, resources ) {
            const group = { layout, resources };
            created.push( group );
            return group;
        },
    };
}


/** 値の表 1 つ分の、レイアウト (既定は点群) が読むステージごとのブロックの領域 */
function passBlocksOf( device, layout = PointCloudPipeline.DRAW_BINDINGS )
{
    const blocks = new Map();
    for ( const entry of layout.entries ) {
        if ( !entry.has_dynamic_offset ) blocks.set( entry.format, device.alloc( entry.format.byte_size ) );
    }
    return blocks;
}


test( "encode a line and a pin on the same dynamic page and check they get different uniform groups", () => {
    const device = createDevice();
    const cache  = new UniformGroupCache( device );
    // 線と文字はどちらも u_view を読む。同じ値の表の同じ領域を渡す
    const table = { name: "hdr", blocks: passBlocksOf( device, LinePipeline.DRAW_BINDINGS ) };

    const line = device.alloc( LinePipeline.DRAW_UNIFORMS.byte_size );
    const pin  = device.alloc( TextPipeline.DRAW_UNIFORMS.byte_size );
    expect( pin.page ).toBe( line.page );

    const line_group = cache.get( LinePipeline.DRAW_BINDINGS, line, table.blocks, table );
    const pin_group  = cache.get( TextPipeline.DRAW_BINDINGS, pin, table.blocks, table );

    expect( pin_group ).not.toBe( line_group );
    expect( line_group.layout ).toBe( LinePipeline.DRAW_BINDINGS );
    expect( pin_group.layout ).toBe( TextPipeline.DRAW_BINDINGS );
    expect( pin_group.resources.u_view ).toBe( line_group.resources.u_view );

    // 2 本目の線は 1 本目のグループを使う (位置は動的オフセットで渡す)
    const line2 = device.alloc( LinePipeline.DRAW_UNIFORMS.byte_size );
    expect( cache.get( LinePipeline.DRAW_BINDINGS, line2, table.blocks, table ) ).toBe( line_group );
    expect( device.created.length ).toBe( 2 );
} );


test( "encode point clouds before and after ldr_output turns on and check each value table's group binds its own atmosphere block", () => {
    const device = createDevice();
    const cache  = new UniformGroupCache( device );
    const layout = PointCloudPipeline.DRAW_BINDINGS;
    // ldr_output が偽と真の、ステージの値の表
    const a = { name: "hdr", blocks: passBlocksOf( device ) };
    const b = { name: "ldr", blocks: passBlocksOf( device ) };

    const groups = [ a, b, a, b ].map( cloud => {
        const allocation = device.alloc( PointCloudPipeline.DRAW_UNIFORMS.byte_size );
        return cache.get( layout, allocation, cloud.blocks, cloud );
    } );

    expect( groups[0] ).not.toBe( groups[1] );
    expect( groups[2] ).toBe( groups[0] );
    expect( groups[3] ).toBe( groups[1] );
    for ( const [ group, cloud ] of [ [ groups[0], a ], [ groups[1], b ] ] ) {
        for ( const entry of layout.entries ) {
            if ( entry.has_dynamic_offset ) continue;
            expect( group.resources[entry.name] ).toBe( cloud.blocks.get( entry.format ) );
        }
    }
} );


test( "a layout entry with no allocated block throws with the entry name", () => {
    const device = createDevice();
    const cache  = new UniformGroupCache( device );
    const allocation = device.alloc( PointCloudPipeline.DRAW_UNIFORMS.byte_size );
    expect( () => cache.get( PointCloudPipeline.DRAW_BINDINGS, allocation, new Map(), { name: "cloud" } ) )
        .toThrow( /no uniform block was allocated for 'u_atmosphere'/ );
} );


test( "ask for an owner-less group of a layout with a pass block and check it throws with the entry name even when the block is given", () => {
    const device = createDevice();
    const cache  = new UniformGroupCache( device );
    const allocation = device.alloc( PointCloudPipeline.DRAW_UNIFORMS.byte_size );
    expect( () => cache.get( PointCloudPipeline.DRAW_BINDINGS, allocation, passBlocksOf( device ), null ) )
        .toThrow( /'u_atmosphere' is not a dynamic offset block, so its group needs an owner/ );
    expect( device.created ).toHaveLength( 0 );
} );


test( "clearPassGroups drops the groups with an owner and keeps the owner-less ones for the next pass", () => {
    const device = createDevice();
    const cache  = new UniformGroupCache( device );
    const cloud  = { name: "cloud", blocks: passBlocksOf( device ) };
    const plain  = cache.get( PointCloudDebugPipeline.DRAW_BINDINGS, device.alloc( PointCloudDebugPipeline.DRAW_UNIFORMS.byte_size ), null, null );
    const owned  = cache.get( PointCloudPipeline.DRAW_BINDINGS, device.alloc( PointCloudPipeline.DRAW_UNIFORMS.byte_size ),
                              cloud.blocks, cloud );

    cache.clearPassGroups();

    expect( cache.get( PointCloudDebugPipeline.DRAW_BINDINGS, device.alloc( PointCloudDebugPipeline.DRAW_UNIFORMS.byte_size ), null, null ) ).toBe( plain );
    const next_blocks = passBlocksOf( device );
    const again = cache.get( PointCloudPipeline.DRAW_BINDINGS, device.alloc( PointCloudPipeline.DRAW_UNIFORMS.byte_size ),
                             next_blocks, cloud );
    expect( again ).not.toBe( owned );
    expect( again.resources.u_atmosphere ).toBe( next_blocks.get( PointCloudPipeline.DRAW_BINDINGS.entries.find( e => e.name === "u_atmosphere" ).format ) );
    expect( device.created ).toHaveLength( 3 );
} );


test.each( [
    [ "no uniform blocks at all", PointCloudPipeline.DRAW_BINDINGS, null, "u_atmosphere" ],
    [ "an entry without a format", new BindGroupLayout( 0, [ { name: "u_plain", binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER } ] ), new Map(), "u_plain" ],
] )( "an owned group with %s throws with the entry name", ( _what, layout, uniforms, name ) => {
    const device = createDevice();
    const cache  = new UniformGroupCache( device );
    const allocation = device.alloc( 256 );
    expect( () => cache.get( layout, allocation, uniforms, { name: "owner" } ) )
        .toThrow( `no uniform block was allocated for '${name}'` );
    expect( device.created ).toHaveLength( 0 );
} );
