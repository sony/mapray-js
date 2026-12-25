import { LodSelection, SegmentTable, buildTable, selectChunks, splitSegments } from "../dist/es/splat/SplatLod";


describe( "splitSegments", () => {

    const starts = new Uint32Array( [ 0, 10, 20, 30, 40 ] );

    test( "keeps all chunks in one segment when they fit", () => {
        expect( splitSegments( starts, 32, 32 * 40 ) ).toEqual( [ 0, 4 ] );
    } );

    test.each( [
        // 収まる splat の数 → 区切り
        [ 20, [ 0, 2, 4 ] ],
        [ 25, [ 0, 2, 4 ] ],
        [ 10, [ 0, 1, 2, 3, 4 ] ],
    ] )( "starts a new segment before the chunk that would overflow %s splats", ( fit, want ) => {
        expect( splitSegments( starts, 32, 32 * fit ) ).toEqual( want );
    } );

    test( "throws when a single chunk does not fit", () => {
        expect( () => splitSegments( starts, 32, 32 * 9 ) ).toThrow();
    } );

    test( "makes one empty segment for data without chunks", () => {
        expect( splitSegments( new Uint32Array( [ 0 ] ), 32, 1024 ) ).toEqual( [ 0, 0 ] );
    } );

} );


describe( "buildTable", () => {

    const starts = new Uint32Array( [ 0, 10, 20, 30, 40 ] );
    const counts = new Float64Array( [ 10, 4, 5, 0 ] );

    test( "numbers the splats from the start of the segment", () => {
        const table = new SegmentTable( 2, 4 );
        buildTable( starts, 19, 19, counts, table, 14 );
        expect( table.visible_chunks ).toBe( 1 );
        expect( table.total ).toBe( 5 );
        expect( Array.from( table.table.subarray( 0, 2 ) ) ).toEqual( [ 0, 0 ] );
    } );

    test( "accumulates the counts of the chunks drawn before", () => {
        const table = new SegmentTable( 0, 2 );
        buildTable( starts, 14, 14, counts, table );
        expect( table.visible_chunks ).toBe( 2 );
        expect( table.total ).toBe( 14 );
        expect( Array.from( table.table ) ).toEqual( [ 0, 0, 10, 10 ] );
    } );

    test( "reduces the counts in proportion", () => {
        const table = new SegmentTable( 0, 2 );
        buildTable( starts, 7, 14, counts, table );
        expect( Array.from( table.table ) ).toEqual( [ 0, 0, 5, 10 ] );
        expect( table.total ).toBe( 5 + 2 );
    } );

    test( "draws nothing when no chunk is visible", () => {
        const table = new SegmentTable( 0, 4 );
        buildTable( starts, 0, 0, new Float64Array( 4 ), table );
        expect( table.visible_chunks ).toBe( 0 );
        expect( table.total ).toBe( 0 );
    } );

    test( "does not round up in each chunk", () => {
        // 各 10 個の 4 チャンクを合計 1 個に減らす。チャンクごとに切り上げると 4 個になる
        const table = new SegmentTable( 0, 4 );
        buildTable( starts, 1, 40, new Float64Array( [ 10, 10, 10, 10 ] ), table );
        expect( table.total ).toBe( 1 );
    } );

    test.each( [ 100_000, 113_112 ] )( "draws exactly the limit of %s over the segments", limit => {
        // 割合を先に求めて掛けると、丸めの誤差で合計が 1 少なくなる数
        const CHUNKS = 32, WANTED = 452_451;
        const many = Uint32Array.from( { length: CHUNKS + 1 }, ( _, c ) => Math.floor( WANTED * c / CHUNKS ) );
        const all  = Float64Array.from( { length: CHUNKS }, ( _, c ) => many[c + 1] - many[c] );
        const first  = new SegmentTable( 0, 10 );
        const second = new SegmentTable( 10, CHUNKS );
        const before = buildTable( many, limit, WANTED, all, first );
        buildTable( many, limit, WANTED, all, second, before );
        expect( first.total + second.total ).toBe( limit );
    } );

} );


describe( "selectChunks", () => {

    // カメラは原点で −z を向く。縦の画角 90° (f = 1)、縦横比 1、near 1・far 1000 の GL 流の透視投影
    const NEAR = 1, FAR = 1000;
    const OBJECT_TO_CLIP = [
        1, 0, 0,                                   0,
        0, 1, 0,                                   0,
        0, 0, ( FAR + NEAR ) / ( NEAR - FAR ),     -1,
        0, 0, 2 * FAR * NEAR / ( NEAR - FAR ),     0,
    ];
    const WIDTH = 100, HEIGHT = 100;

    /** 一辺 1 の立方体のチャンクを中心の列から作る。外接球の半径は √3 / 2 */
    function chunks( centers, size )
    {
        const starts = new Uint32Array( centers.length + 1 );
        const bounds = new Float32Array( centers.length * 6 );
        centers.forEach( ( [ x, y, z ], c ) => {
            starts[c + 1] = starts[c] + size;
            bounds.set( [ x - 0.5, y - 0.5, z - 0.5, x + 0.5, y + 0.5, z + 0.5 ], c * 6 );
        } );
        return { starts, bounds };
    }

    function select( centers, density, size = 1000, object_to_clip = OBJECT_TO_CLIP )
    {
        const { starts, bounds } = chunks( centers, size );
        const out = new LodSelection( centers.length );
        selectChunks( object_to_clip, starts, bounds, { density, width: WIDTH, height: HEIGHT }, out );
        return Array.from( out.counts );
    }

    test( "draws nothing of chunks outside the frustum", () => {
        // 後ろ、左の外 (画角 90° なので x < z の向こう)、far の向こう
        expect( select( [ [ 0, 0, 10 ], [ -30, 0, -10 ], [ 0, 0, -1100 ] ], 2 ) ).toEqual( [ 0, 0, 0 ] );
    } );

    test( "draws fewer splats of a chunk further away", () => {
        // 画面上の半径 r = (√3 / 2) × (HEIGHT / 2) / 距離。描く数 = ⌈density × π × r²⌉
        // 距離 10: r² = 18.75 → ⌈117.8⌉、距離 100: r² = 0.1875 → ⌈1.18⌉
        expect( select( [ [ 0, 0, -10 ], [ 0, 0, -100 ] ], 2 ) ).toEqual( [ 118, 2 ] );
    } );

    test( "sizes a chunk stretched sideways like one stretched upward", () => {
        // 距離 100 で x か y を 10 倍すると、画面上の半径は距離 10 のチャンクと同じ
        const stretch = axis => OBJECT_TO_CLIP.map( ( v, i ) => Math.floor( i / 4 ) === axis ? v * 10 : v );
        expect( select( [ [ 0, 0, -100 ] ], 2, 1000, stretch( 0 ) ) ).toEqual( [ 118 ] );
        expect( select( [ [ 0, 0, -100 ] ], 2, 1000, stretch( 1 ) ) ).toEqual( [ 118 ] );
    } );

    test( "draws no more than the chunk holds", () => {
        expect( select( [ [ 0, 0, -10 ] ], 2, 50 ) ).toEqual( [ 50 ] );
    } );

    test( "draws all of a chunk whose bounding sphere holds the camera", () => {
        expect( select( [ [ 0, 0, -0.3 ] ], 2 ) ).toEqual( [ 1000 ] );
    } );

    test( "draws nothing at a density of 0 even of a chunk around the camera", () => {
        expect( select( [ [ 0, 0, -0.3 ], [ 0, 0, -10 ] ], 0 ) ).toEqual( [ 0, 0 ] );
    } );

    test( "draws all of every visible chunk at an infinite density", () => {
        expect( select( [ [ 0, 0, -100 ], [ 0, 0, 10 ] ], Infinity ) ).toEqual( [ 1000, 0 ] );
    } );

    test( "draws nothing of a chunk whose range is empty", () => {
        // 有限な splat を持たないチャンクの範囲は、最小が +∞、最大が −∞ のまま
        const { starts, bounds } = chunks( [ [ 0, 0, -10 ], [ 0, 0, -10 ] ], 1000 );
        bounds.set( [ Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity ], 6 );
        const out = new LodSelection( 2 );
        selectChunks( OBJECT_TO_CLIP, starts, bounds, { density: 2, width: WIDTH, height: HEIGHT }, out );
        expect( Array.from( out.counts ) ).toEqual( [ 118, 0 ] );
    } );

} );
