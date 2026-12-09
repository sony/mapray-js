export function createWebGPUQueueStub( writes, submitted )
{
    return {
        writeBuffer: ( buffer, offset, data, data_offset = 0, size = undefined ) => {
            const is_view = ArrayBuffer.isView( data );
            // TypedArray は要素単位、DataView と ArrayBuffer はバイト単位。
            const unit = is_view ? data.BYTES_PER_ELEMENT ?? 1 : 1;
            const source_offset = data_offset * unit;
            const source_size = size === undefined ? data.byteLength - source_offset : size * unit;
            if ( source_offset < 0 || source_size < 0 || source_offset + source_size > data.byteLength ) {
                throw new DOMException( "WebGPU stub writeBuffer source range is out of bounds", "OperationError" );
            }
            const backing = is_view ? data.buffer : data;
            const start = ( is_view ? data.byteOffset : 0 ) + source_offset;
            const bytes = new Uint8Array( backing, start, source_size );
            writes.set( buffer, { offset, bytes: bytes.slice() } );
        },
        submit: buffers => { submitted.push( ...buffers ); },
    };
}
