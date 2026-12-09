import PointCloudProvider from "../dist/es/PointCloudProvider";


test( "getPointStride returns 24 bytes for the raw format", () => {
    expect( PointCloudProvider.getPointStride( "raw" ) ).toBe( 24 );
} );


test( "getPointStride returns 12 bytes for the quantized format", () => {
    expect( PointCloudProvider.getPointStride( "quantized" ) ).toBe( 12 );
} );


test( "quantized record offsets follow the position, color, intensity order", () => {
    expect( PointCloudProvider.QUANTIZED_OFFSET ).toEqual( {
        POSITION: 0,
        COLOR: 6,
        INTENSITY: 9,
    } );
} );


test( "createBody reads the raw format as a Float32Array of 6 components per point", () => {
    const buffer = new ArrayBuffer( 96 + 3 * 24 );
    new Float32Array( buffer, 96 ).set( [ 7, 8, 9, 0.1, 0.2, 0.3 ] );

    const body = PointCloudProvider.createBody( "raw", buffer, 96, 3 );

    expect( body ).toBeInstanceOf( Float32Array );
    expect( body.length ).toBe( 18 );
    expect( body[0] ).toBe( 7 );
} );


test( "createBody reads the quantized format as a Uint8Array of 12 bytes per point", () => {
    const buffer = new ArrayBuffer( 96 + 3 * 12 );
    new Uint8Array( buffer, 96 ).set( [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 ] );

    const body = PointCloudProvider.createBody( "quantized", buffer, 96, 3 );

    expect( body ).toBeInstanceOf( Uint8Array );
    expect( body.byteLength ).toBe( 36 );
    expect( body[0] ).toBe( 1 );
} );


test( "createBody starts at the given byte offset", () => {
    const buffer = new ArrayBuffer( 96 + 2 * 12 );
    new Uint8Array( buffer, 96 ).set( [ 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32 ] );

    const body = PointCloudProvider.createBody( "quantized", buffer, 96, 2 );

    expect( body.byteOffset ).toBe( 96 );
    expect( body[0] ).toBe( 21 );
} );


test( "quantized vertex buffer offsets keep position first and align color to 4 bytes", () => {
    expect( PointCloudProvider.QUANTIZED_GPU_OFFSET ).toEqual( {
        POSITION: 0,
        COLOR: 8,
    } );
} );


// 転送形式のレコードを組み立てる。position は uint16、それ以外は uint8。
function wireRecord( { position, color, intensity = 0, classification = 0, reserved = 0 } )
{
    const record = new Uint8Array( PointCloudProvider.QUANTIZED_STRIDE );
    const view = new DataView( record.buffer );
    for ( let axis = 0; axis < 3; ++axis ) {
        view.setUint16( PointCloudProvider.QUANTIZED_OFFSET.POSITION + axis * 2, position[axis], true );
        record[PointCloudProvider.QUANTIZED_OFFSET.COLOR + axis] = color[axis];
    }
    record[PointCloudProvider.QUANTIZED_OFFSET.INTENSITY] = intensity;
    record[10] = classification;
    record[11] = reserved;
    return record;
}


function wireBody( records, { byte_offset = 0 } = {} )
{
    const stride = PointCloudProvider.QUANTIZED_STRIDE;
    const buffer = new ArrayBuffer( byte_offset + records.length * stride );
    const body = new Uint8Array( buffer, byte_offset, records.length * stride );
    records.forEach( ( record, i ) => body.set( wireRecord( record ), i * stride ) );
    return body;
}


test( "packQuantizedForVertexBuffer keeps the stride at 12 bytes per point", () => {
    const body = wireBody( [
        { position: [ 1, 2, 3 ], color: [ 4, 5, 6 ] },
        { position: [ 7, 8, 9 ], color: [ 10, 11, 12 ] },
    ] );

    const packed = PointCloudProvider.packQuantizedForVertexBuffer( body, 2 );

    expect( packed ).toBeInstanceOf( Uint8Array );
    expect( packed.byteLength ).toBe( 2 * PointCloudProvider.QUANTIZED_STRIDE );
} );


test( "packQuantizedForVertexBuffer keeps the position at offset 0", () => {
    const body = wireBody( [ { position: [ 0x0102, 0x0304, 0x0506 ], color: [ 0, 0, 0 ] } ] );

    const packed = PointCloudProvider.packQuantizedForVertexBuffer( body, 1 );
    const view = new DataView( packed.buffer );
    const offset = PointCloudProvider.QUANTIZED_GPU_OFFSET.POSITION;

    expect( view.getUint16( offset, true ) ).toBe( 0x0102 );
    expect( view.getUint16( offset + 2, true ) ).toBe( 0x0304 );
    expect( view.getUint16( offset + 4, true ) ).toBe( 0x0506 );
} );


test( "packQuantizedForVertexBuffer moves the color and intensity to offset 8", () => {
    const body = wireBody( [ {
        position: [ 0, 0, 0 ],
        color: [ 11, 22, 33 ],
        intensity: 44,
    } ] );

    const packed = PointCloudProvider.packQuantizedForVertexBuffer( body, 1 );
    const offset = PointCloudProvider.QUANTIZED_GPU_OFFSET.COLOR;

    expect( Array.from( packed.slice( offset, offset + 4 ) ) ).toEqual( [ 11, 22, 33, 44 ] );
} );


test( "packQuantizedForVertexBuffer zeroes the padding that follows the position", () => {
    // a_position は 4 成分で束縛されるため、position の直後の 2 バイトが w に入る
    const body = wireBody( [ {
        position: [ 0xffff, 0xffff, 0xffff ],
        color: [ 0xff, 0xff, 0xff ],
        intensity: 0xff,
        classification: 0xff,
        reserved: 0xff,
    } ] );

    const packed = PointCloudProvider.packQuantizedForVertexBuffer( body, 1 );

    expect( Array.from( packed.slice( 6, 8 ) ) ).toEqual( [ 0, 0 ] );
} );


test( "packQuantizedForVertexBuffer drops the classification", () => {
    const with_class = wireBody( [ { position: [ 1, 2, 3 ], color: [ 4, 5, 6 ], classification: 9 } ] );
    const without = wireBody( [ { position: [ 1, 2, 3 ], color: [ 4, 5, 6 ], classification: 0 } ] );

    expect( Array.from( PointCloudProvider.packQuantizedForVertexBuffer( with_class, 1 ) ) )
        .toEqual( Array.from( PointCloudProvider.packQuantizedForVertexBuffer( without, 1 ) ) );
} );


test( "packQuantizedForVertexBuffer packs each point independently", () => {
    const body = wireBody( [
        { position: [ 1, 2, 3 ], color: [ 10, 20, 30 ], intensity: 40 },
        { position: [ 4, 5, 6 ], color: [ 50, 60, 70 ], intensity: 80 },
    ] );

    const packed = PointCloudProvider.packQuantizedForVertexBuffer( body, 2 );
    const view = new DataView( packed.buffer );

    expect( view.getUint16( 12, true ) ).toBe( 4 );
    expect( view.getUint16( 14, true ) ).toBe( 5 );
    expect( view.getUint16( 16, true ) ).toBe( 6 );
    expect( Array.from( packed.slice( 20, 24 ) ) ).toEqual( [ 50, 60, 70, 80 ] );
} );


test( "packQuantizedForVertexBuffer accepts a body that is not aligned to 4 bytes", () => {
    const records = [ { position: [ 1, 2, 3 ], color: [ 4, 5, 6 ], intensity: 7 } ];
    const aligned = wireBody( records, { byte_offset: 96 } );
    const unaligned = wireBody( records, { byte_offset: 2 } );

    expect( unaligned.byteOffset % 4 ).not.toBe( 0 );
    expect( Array.from( PointCloudProvider.packQuantizedForVertexBuffer( unaligned, 1 ) ) )
        .toEqual( Array.from( PointCloudProvider.packQuantizedForVertexBuffer( aligned, 1 ) ) );
} );


test( "packQuantizedForVertexBuffer leaves the source untouched", () => {
    const body = wireBody( [ { position: [ 1, 2, 3 ], color: [ 4, 5, 6 ], intensity: 7, classification: 8 } ] );
    const before = Array.from( body );

    PointCloudProvider.packQuantizedForVertexBuffer( body, 1 );

    expect( Array.from( body ) ).toEqual( before );
} );


test( "getCacheLayout separates the raw and quantized formats", () => {
    const raw = PointCloudProvider.getCacheLayout( { format: "raw", version: "0.0" } );
    const quantized = PointCloudProvider.getCacheLayout( { format: "quantized", version: "0.0" } );
    expect( raw ).not.toBe( quantized );
} );


test( "getCacheLayout separates different metadata schemas", () => {
    const one = PointCloudProvider.getCacheLayout( {
        format: "quantized",
        version: "0.0",
        metadata: { entries: [ { name: "label", type: "float32", size: 1 } ] },
    } );
    const two = PointCloudProvider.getCacheLayout( {
        format: "quantized",
        version: "0.0",
        metadata: { entries: [
            { name: "label", type: "float32", size: 1 },
            { name: "other", type: "float32", size: 1 },
        ] },
    } );
    expect( one ).not.toBe( two );
} );


test( "getCacheLayout is stable for the same info", () => {
    const info = {
        format: "quantized",
        version: "0.0",
        metadata: { entries: [ { name: "label", type: "float32", size: 1 } ] },
    };
    expect( PointCloudProvider.getCacheLayout( info ) ).toBe( PointCloudProvider.getCacheLayout( { ...info } ) );
} );


test( "getCacheLayout treats a missing metadata as an empty schema", () => {
    const absent = PointCloudProvider.getCacheLayout( { format: "raw", version: "0.0" } );
    const empty = PointCloudProvider.getCacheLayout( { format: "raw", version: "0.0", metadata: { entries: [] } } );
    expect( absent ).toBe( empty );
} );
