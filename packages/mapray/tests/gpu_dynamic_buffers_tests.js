import { DynamicBuffers } from "../dist/es/gpu/index";


// アップロード履歴を記録するだけのページ。
class FakePage extends DynamicBuffers.Page {
    constructor( byte_size, log ) {
        super( byte_size );
        this.uploads = [];
        this.destroyed = false;
        this._log = log;
        this.id = log.next_id++;
    }
    upload( byte_size ) {
        this.uploads.push( byte_size );
        this._log.uploads.push( { id: this.id, byte_size } );
    }
    destroy() { this.destroyed = true; }
}


class FakeDynamicBuffers extends DynamicBuffers {
    constructor( page_bytes, byte_alignment ) {
        super( { page_bytes, byte_alignment } );
        this.log = { uploads: [], next_id: 0, created: 0 };
    }
    _createPage( page_bytes ) {
        ++this.log.created;
        return new FakePage( page_bytes, this.log );
    }
}


test.each( [
    [ 0, 256 ], [ 4096, 0 ], [ 4096, 3 ],
] )( "an option with a page size of %i and an alignment of %i is rejected", ( page_bytes, byte_alignment ) => {
    expect( () => new FakeDynamicBuffers( page_bytes, byte_alignment ) ).toThrow( "invalid DynamicBuffers option" );
} );


test( "the allocations of one frame do not overlap", () => {
    const buffers = new FakeDynamicBuffers( 4096, 256 );
    const allocs = [];

    for ( let i = 0; i < 8; ++i ) {
        const a = buffers.alloc( 64 );
        a.f32[0] = i + 100;
        allocs.push( a );
    }

    allocs.forEach( ( a, i ) => {
        expect( a.f32[0] ) .toBe( i + 100 );
    } );

    const keys = allocs.map( a => `${a.page.id}:${a.byte_offset}` );
    expect( new Set( keys ).size ).toBe( allocs.length );
} );


test( "the allocation offsets are aligned", () => {
    const buffers = new FakeDynamicBuffers( 4096, 256 );

    expect( buffers.alloc( 4 ).byte_offset ).toBe( 0 );
    expect( buffers.alloc( 4 ).byte_offset ).toBe( 256 );
    expect( buffers.alloc( 300 ).byte_offset ).toBe( 512 );
    expect( buffers.alloc( 4 ).byte_offset ).toBe( 1024 );
} );


test( "an allocation that does not fit moves to the next page", () => {
    const buffers = new FakeDynamicBuffers( 512, 256 );

    const a = buffers.alloc( 256 );
    const b = buffers.alloc( 256 );
    const c = buffers.alloc( 256 );

    expect( a.page ).toBe( b.page );
    expect( c.page ).not.toBe( b.page );
    expect( buffers.num_pages ).toBe( 2 );
} );


test( "a request larger than the page size throws", () => {
    const buffers = new FakeDynamicBuffers( 512, 256 );
    expect( () => buffers.alloc( 513 ) ).toThrow( new RegExp( "exceeds the page size" ) );
} );


test( "a request of 0 or less throws", () => {
    const buffers = new FakeDynamicBuffers( 512, 256 );
    expect( () => buffers.alloc( 0 ) ).toThrow( new RegExp( "invalid allocation size" ) );
} );


test( "a request that is not a multiple of 4 throws", () => {
    // サイズが 4 バイトの倍数でないと、32 ビットのビューで末尾まで書き込めない。
    const buffers = new FakeDynamicBuffers( 512, 256 );
    expect( () => buffers.alloc( 6 ) ).toThrow( new RegExp( "multiple of 4" ) );
    expect( () => buffers.alloc( 8 ) ).not.toThrow();
} );


test( "flush uploads only the used bytes", () => {
    const buffers = new FakeDynamicBuffers( 4096, 256 );

    buffers.alloc( 64 );
    buffers.alloc( 64 );      // 256 境界へ揃うので使用量は 256 + 64
    buffers.flush();

    expect( buffers.log.uploads ).toEqual( [ { id: 0, byte_size: 320 } ] );
} );


test( "pages are reused after flush and do not grow over repeated frames", () => {
    const buffers = new FakeDynamicBuffers( 1024, 256 );

    for ( let frame = 0; frame < 10; ++frame ) {
        for ( let i = 0; i < 4; ++i ) buffers.alloc( 256 );
        buffers.flush();
    }

    expect( buffers.log.created ).toBe( 1 );
    expect( buffers.num_pages ).toBe( 1 );
} );


test( "flush of a frame without allocations uploads nothing", () => {
    const buffers = new FakeDynamicBuffers( 1024, 256 );
    buffers.flush();
    expect( buffers.log.uploads ).toEqual( [] );
    expect( buffers.log.created ).toBe( 0 );
} );


test( "flush resets num_allocations", () => {
    const buffers = new FakeDynamicBuffers( 4096, 256 );
    buffers.alloc( 16 );
    buffers.alloc( 16 );
    expect( buffers.num_allocations ).toBe( 2 );
    buffers.flush();
    expect( buffers.num_allocations ).toBe( 0 );
} );


test( "a page that _recyclePages did not return is not reused", () => {
    // 転送が遅れる場合を再現する。WebGPU の `queue.writeBuffer` は呼び出し時にデータをコピーする。
    class Deferred extends FakeDynamicBuffers {
        constructor() { super( 256, 256 ); }
        _recyclePages( _pages ) { return []; }
    }

    const buffers = new Deferred();
    buffers.alloc( 256 );
    buffers.flush();
    buffers.alloc( 256 );          // 再利用できないので新しいページになる
    buffers.flush();
    expect( buffers.log.created ).toBe( 2 );
} );


test( "dispose destroys every page", () => {
    const buffers = new FakeDynamicBuffers( 256, 256 );
    const a = buffers.alloc( 256 );
    buffers.flush();
    buffers.dispose();
    expect( a.page.destroyed ).toBe( true );
    expect( buffers.num_pages ).toBe( 0 );
} );


test( "an allocation from a reused page starts zeroed", () => {
    // ページを再利用しても、未設定の uniform はリンク直後の WebGL2 プログラムと同じく 0 にする。
    const buffers = new FakeDynamicBuffers( 256, 256 );

    const first = buffers.alloc( 256 );
    first.f32.fill( 7 );
    buffers.flush();

    const second = buffers.alloc( 256 );
    expect( second.page ).toBe( first.page );   // 使い回していることが前提
    expect( Array.from( second.f32 ).every( v => v === 0 ) ).toBe( true );
} );


// 返らなかったページは捨てずに持ち続け、転送が済んで返ってきたら使い回す
test( "a page that _recyclePages returns on a later flush is reused", () => {
    class Delayed extends FakeDynamicBuffers {
        constructor() { super( 256, 256 ); this.ready = false; }
        _recyclePages( pages ) { return this.ready ? pages : []; }
    }
    const buffers = new Delayed();
    buffers.alloc( 256 );
    buffers.flush();
    buffers.ready = true;
    buffers.flush();
    buffers.alloc( 256 );
    expect( buffers.log.created ).toBe( 1 );
} );


test( "dispose destroys a page that _recyclePages has not returned", () => {
    class Deferred extends FakeDynamicBuffers {
        constructor() { super( 256, 256 ); }
        _recyclePages( _pages ) { return []; }
    }
    const buffers = new Deferred();
    const a = buffers.alloc( 256 );
    buffers.flush();
    buffers.dispose();
    expect( a.page.destroyed ).toBe( true );
    expect( buffers.num_pages ).toBe( 0 );
} );
