// 3D Tiles の単体テストが使う、glb / b3dm などのバイト列の生成と、buffer の取り出し
//
// Tiles3DScene にもワーカのバンドルにも依存しない


export const encodeText = ( text ) => new TextEncoder().encode( text ).buffer;


export const encodeJson = ( json ) => encodeText( JSON.stringify( json ) );


export const GLB_JSON = 0x4E4F534A, GLB_BIN = 0x004E4942;


export const pad4 = ( bytes, fill ) => {
    const out = new Uint8Array( Math.ceil( bytes.length / 4 ) * 4 ).fill( fill );
    out.set( bytes );
    return out;
};


export function createGlbBytes( chunks, { version = 2, length, magic = 0x46546C67 } = {} )
{
    const parts = chunks.map( c => ( { type: c.type, data: c.data, length: c.length ?? c.data.length } ) );
    const total = 12 + parts.reduce( ( n, c ) => n + 8 + c.data.length, 0 );
    const glb = new Uint8Array( total );
    const view = new DataView( glb.buffer );
    view.setUint32( 0, magic, true );
    view.setUint32( 4, version, true );
    view.setUint32( 8, length ?? total, true );
    let offset = 12;
    for ( const c of parts ) {
        view.setUint32( offset, c.length, true );
        view.setUint32( offset + 4, c.type, true );
        glb.set( c.data, offset + 8 );
        offset += 8 + c.data.length;
    }
    return glb.buffer;
}


/** 最小の有効な glb (JSON chunk だけ、または BIN 付き) */
export function createMinimalGlb( json = { asset: { version: "2.0" } }, bin )
{
    const chunks = [ { type: GLB_JSON, data: pad4( new TextEncoder().encode( JSON.stringify( json ) ), 0x20 ) } ];
    if ( bin ) {
        chunks.push( { type: GLB_BIN, data: pad4( new Uint8Array( bin ), 0 ) } );
    }
    return createGlbBytes( chunks );
}


export function createB3dmBytes( glb, { feature_json = new Uint8Array( 0 ), feature_binary = new Uint8Array( 0 ),
                                 batch_json = new Uint8Array( 0 ), batch_binary = new Uint8Array( 0 ),
                                 trailing = 0, header = {} } = {} )
{
    const glb_bytes = new Uint8Array( glb );
    const total = 28 + feature_json.length + feature_binary.length + batch_json.length + batch_binary.length + glb_bytes.length + trailing;
    const out = new Uint8Array( total );
    const view = new DataView( out.buffer );
    out.set( new TextEncoder().encode( "b3dm" ), 0 );
    view.setUint32( 4, header.version ?? 1, true );
    view.setUint32( 8, header.byteLength ?? total, true );
    view.setUint32( 12, header.featureTableJSONByteLength ?? feature_json.length, true );
    view.setUint32( 16, header.featureTableBinaryByteLength ?? feature_binary.length, true );
    view.setUint32( 20, header.batchTableJSONByteLength ?? batch_json.length, true );
    view.setUint32( 24, header.batchTableBinaryByteLength ?? batch_binary.length, true );
    let offset = 28;
    for ( const section of [ feature_json, feature_binary, batch_json, batch_binary, glb_bytes ] ) {
        out.set( section, offset );
        offset += section.length;
    }
    return out.buffer;
}


export const feature_table_json = ( json ) => {
    const bytes = new TextEncoder().encode( JSON.stringify( json ) );
    const out = new Uint8Array( Math.ceil( bytes.length / 8 ) * 8 ).fill( 0x20 );
    out.set( bytes );
    return out;
};


/** buffer 索引で引く get_binary (索引を無視すると 0 番固定の誤りを見逃す) */
export function makeGetBinary( ...buffers )
{
    return index => ( Number.isInteger( index ) && index >= 0 && index < buffers.length
                      ? buffers[index] : null );
}
