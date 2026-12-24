// implicit tiling の subtree の読み込みと利用可能性 (Subtree)

import Subtree from "../dist/es/3dtiles/Subtree";
import { encodeJson } from "./helpers/tiles3d_bytes";
import { ROOT_TILESET_URL, resolveWithUrl } from "./helpers/tiles3d_url";


function createSubtreeBinary( json, binary_bytes )
{
    const encoder = new TextEncoder();
    const json_bytes = encoder.encode( JSON.stringify( json ) );
    const binary = binary_bytes ?? new Uint8Array( 0 );

    const buffer = new ArrayBuffer( 24 + json_bytes.length + binary.length );
    const view = new DataView( buffer );
    const bytes = new Uint8Array( buffer );

    view.setUint32( 0, 0x74627573, true );                       // "subt"
    view.setUint32( 4, 1, true );                                // version
    view.setBigUint64( 8, BigInt( json_bytes.length ), true );   // JSON byte length
    view.setBigUint64( 16, BigInt( binary.length ), true );      // binary byte length

    bytes.set( json_bytes, 24 );
    bytes.set( binary, 24 + json_bytes.length );

    return buffer;
}


function createSubtreeProviderMock( buffer )
{
    const requested_uris = [];
    return {
        requested_uris,
        requestContent: ( uri ) => {
            requested_uris.push( uri );
            return Promise.resolve( buffer );
        },
    };
}


const QUADTREE_TILING = {
    subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
    subtreeLevels: 2,
    availableLevels: 4,
    subdivisionScheme: "QUADTREE",
};


test.each( [ -1, 1, 0.5 ] )( "Subtree reports parse_error for the invalid buffer index %s", async ( buffer_index ) => {
    const binary = createSubtreeBinary( {
        buffers: [ { byteLength: 1 } ],
        bufferViews: [ { buffer: buffer_index, byteLength: 1 } ],
        tileAvailability: { bitstream: 0 },
        contentAvailability: [ { constant: 0 } ],
        childSubtreeAvailability: { constant: 0 },
    }, new Uint8Array( [ 1 ] ) );
    const subtree = new Subtree( createSubtreeProviderMock( binary ), QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( false );
    expect( subtree.getLastError().code ).toBe( "parse_error" );
} );


test.each( [ 0, 2 ] )( "Subtree reports parse_error for the binary header version %s", async ( version ) => {
    const binary = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 0 },
    } );
    new DataView( binary ).setUint32( 4, version, true );
    const subtree = new Subtree( createSubtreeProviderMock( binary ), QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( false );
    expect( subtree.getLastError().code ).toBe( "parse_error" );
} );


const OCTREE_TILING = {
    subtrees: { uri: "subtrees/{level}.{x}.{y}.{z}.subtree" },
    subtreeLevels: 2,
    availableLevels: 4,
    subdivisionScheme: "OCTREE",
};


test( "Subtree morton index round-trips for QUADTREE", () => {
    const subtree = new Subtree( createSubtreeProviderMock( null ), QUADTREE_TILING, 0, { x: 0, y: 0 } );

    expect( subtree.getChildNodeMaxCount() ).toBe( 4 );
    expect( subtree.getMortonIndexBitShiftNum() ).toBe( 2 );

    const cases = [ { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 5, y: 3 }, { x: 1023, y: 511 } ];
    for ( const coords of cases ) {
        const morton = subtree.getMortonIndex( coords );
        expect( subtree.getTileCoords( morton ) ).toEqual( coords );
    }

    // (x, y) = (1, 1) は morton 3
    expect( subtree.getMortonIndex( { x: 1, y: 1 } ) ).toBe( 3 );
} );


test( "Subtree morton index round-trips for OCTREE", () => {
    const subtree = new Subtree( createSubtreeProviderMock( null ), OCTREE_TILING, 0, { x: 0, y: 0, z: 0 } );

    expect( subtree.getChildNodeMaxCount() ).toBe( 8 );
    expect( subtree.getMortonIndexBitShiftNum() ).toBe( 3 );

    const cases = [ { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 5, y: 3, z: 7 }, { x: 100, y: 200, z: 300 } ];
    for ( const coords of cases ) {
        const morton = subtree.getMortonIndex( coords );
        expect( subtree.getTileCoords( morton ) ).toEqual( coords );
    }

    // z 座標なしは不正
    expect( subtree.getMortonIndex( { x: 1, y: 1 } ) ).toBe( -1 );
} );


// round-trip では順序の誤りを見逃すので、手計算した値と比べる。
test( "Subtree morton index matches the standard bit-interleave definition", () => {
    const quad = new Subtree( createSubtreeProviderMock( null ), QUADTREE_TILING, 0, { x: 0, y: 0 } );
    // interleave = ... y1 x1 y0 x0
    expect( quad.getMortonIndex( { x: 0, y: 0 } ) ).toBe( 0 );
    expect( quad.getMortonIndex( { x: 1, y: 0 } ) ).toBe( 1 );  // 0b01
    expect( quad.getMortonIndex( { x: 0, y: 1 } ) ).toBe( 2 );  // 0b10
    expect( quad.getMortonIndex( { x: 2, y: 1 } ) ).toBe( 6 );  // 0b0110
    expect( quad.getMortonIndex( { x: 5, y: 3 } ) ).toBe( 27 ); // 0b011011
    expect( quad.getTileCoords( 27 ) ).toEqual( { x: 5, y: 3 } );

    const oct = new Subtree( createSubtreeProviderMock( null ), OCTREE_TILING, 0, { x: 0, y: 0, z: 0 } );
    // interleave = ... z0 y0 x0 (下位から x, y, z)
    expect( oct.getMortonIndex( { x: 1, y: 0, z: 0 } ) ).toBe( 1 );
    expect( oct.getMortonIndex( { x: 0, y: 1, z: 0 } ) ).toBe( 2 );
    expect( oct.getMortonIndex( { x: 0, y: 0, z: 1 } ) ).toBe( 4 );
    expect( oct.getMortonIndex( { x: 1, y: 1, z: 1 } ) ).toBe( 7 );
    expect( oct.getMortonIndex( { x: 2, y: 0, z: 0 } ) ).toBe( 8 ); // x の bit1 -> pos3
    expect( oct.getTileCoords( 8 ) ).toEqual( { x: 2, y: 0, z: 0 } );
} );


test( "Subtree getLevelOffset accumulates node counts of upper levels", () => {
    const subtree = new Subtree( createSubtreeProviderMock( null ), QUADTREE_TILING, 0, { x: 0, y: 0 } );

    // QUADTREE: level0 = 1, level1 = 4, level2 = 16, ...
    expect( subtree.getLevelOffset( 0, 4 ) ).toBe( 0 );
    expect( subtree.getLevelOffset( 1, 4 ) ).toBe( 1 );
    expect( subtree.getLevelOffset( 2, 4 ) ).toBe( 5 );

    // OCTREE: level0 = 1, level1 = 8, ...
    expect( subtree.getLevelOffset( 2, 8 ) ).toBe( 9 );
} );


// ImplicitTiling「Template URIs」: 変数は出現するたびに置換する (最初の 1 つだけではない)
test( "Subtree substitutes every occurrence of each template variable", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );

    const quad_provider = createSubtreeProviderMock( subtree_bin );
    const quad = new Subtree( quad_provider, {
        ...QUADTREE_TILING,
        subtrees: { uri: "subtrees/{level}/{x}/{y}/{level}.{x}.{y}-{x}{x}.subtree" },
    }, 0, { x: 0, y: 0 } );
    await quad.requestSubtree( 12, { x: 4095, y: 7 } );
    expect( quad_provider.requested_uris ).toEqual( ["subtrees/12/4095/7/12.4095.7-40954095.subtree"] );

    const oct_provider = createSubtreeProviderMock( subtree_bin );
    const oct = new Subtree( oct_provider, {
        ...OCTREE_TILING,
        subtrees: { uri: "{z}/{level}/{x}/{y}/{z}_{level}_{x}_{y}_{z}.subtree" },
    }, 0, { x: 0, y: 0, z: 0 } );
    await oct.requestSubtree( 2, { x: 1, y: 2, z: 3 } );
    expect( oct_provider.requested_uris ).toEqual( ["3/2/1/2/3_2_1_2_3.subtree"] );

    // 変数名は大小を区別し、未定義の変数や欠けた括弧はそのまま残す
    const odd_provider = createSubtreeProviderMock( subtree_bin );
    const odd = new Subtree( odd_provider, {
        ...QUADTREE_TILING,
        subtrees: { uri: "s/{LEVEL}/{w}/{level/level}/{{x}}/🌏{y}🌏.subtree?q={x}&r={x}#{y}" },
    }, 0, { x: 0, y: 0 } );
    await odd.requestSubtree( 0, { x: 0, y: 0 } );
    expect( odd_provider.requested_uris ).toEqual( ["s/{LEVEL}/{w}/{level/level}/{0}/🌏0🌏.subtree?q=0&r=0#0"] );
} );


// subtree バイナリ取得も中断できる (シーン破棄で TileTree が abort する)
test( "Subtree forwards the abort signal to the provider", async () => {
    const controller = new AbortController();
    const signals = [];
    const provider = {
        requestContent: ( uri, type, options ) => {
            signals.push( options?.signal );
            return Promise.resolve( createSubtreeBinary( {
                tileAvailability: { constant: 1 },
                contentAvailability: [ { constant: 1 } ],
                childSubtreeAvailability: { constant: 1 },
            } ) );
        },
    };
    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 }, 0, controller.signal );

    await subtree.requestSubtree( 0, { x: 0, y: 0 } );
    // 子 subtree も同じ信号で止まる
    await subtree.addChildSubtree( 2, { x: 0, y: 0 } );

    expect( signals ).toHaveLength( 2 );
    expect( signals[0] ).toBe( controller.signal );
    expect( signals[1] ).toBe( controller.signal );
} );


// bufferView.buffer と json.buffers を無視すると、外部 uri バッファや
// 複数 buffer の subtree で別のバイト列を availability として読んでしまう。
test( "Subtree reads a bitstream from an external uri buffer", async () => {
    // availability は level 昇順で並ぶ。index 0 が level 0、index 1..4 が level 1 の morton 0..3。
    // tile: level 0 + level 1 の morton 0..2 が available
    const tile_bits = new Uint8Array( [ 0b00001111 ] );
    // content: level 1 の morton 0 と 2 のみ (tile 側とわざと違うパターン)
    const content_bits = new Uint8Array( [ 0b00001010 ] );

    const subtree_bin = createSubtreeBinary( {
        // buffer 0 は内部チャンク無しの外部 uri、buffer 1 も外部
        buffers: [
            { uri: "tiles.bin", byteLength: 1 },
            { uri: "content.bin", byteLength: 1 },
        ],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: 1 },
            { buffer: 1, byteOffset: 0, byteLength: 1 },
        ],
        tileAvailability: { bitstream: 0, availableCount: 4 },
        contentAvailability: [ { bitstream: 1, availableCount: 2 } ],
        childSubtreeAvailability: { constant: 0 },
    } );

    const requested = [];
    const provider = {
        requestContent: ( uri ) => {
            requested.push( uri );
            if ( uri === "subtrees/tiles.bin" ) {
                return Promise.resolve( tile_bits.buffer );
            }
            if ( uri === "subtrees/content.bin" ) {
                return Promise.resolve( content_bits.buffer );
            }
            return Promise.resolve( subtree_bin );
        },
    };

    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( true );

    // 外部バッファは subtree ファイルと同じディレクトリからの相対で取る
    expect( requested ).toEqual( [
        "subtrees/0.0.0.subtree", "subtrees/tiles.bin", "subtrees/content.bin",
    ] );

    // buffer 0 由来: morton 0..2 available、3 は不可
    expect( subtree.getTileAvailability( 1, 0 ) ).toBe( true );
    expect( subtree.getTileAvailability( 1, 2 ) ).toBe( true );
    expect( subtree.getTileAvailability( 1, 3 ) ).toBe( false );

    // buffer 1 由来。tile 側 (morton 0..2 すべて true) と違う答えになる
    expect( subtree.getContentAvailability( 1, 0 ) ).toBe( true );
    expect( subtree.getContentAvailability( 1, 1 ) ).toBe( false );
    expect( subtree.getContentAvailability( 1, 2 ) ).toBe( true );
    expect( subtree.getContentAvailability( 0, 0 ) ).toBe( false );
} );


// 3D Tiles 1.1 は subtree を素の JSON でも置ける
test( "Subtree parses a JSON-form subtree file", async () => {
    const json = JSON.stringify( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( new TextEncoder().encode( json ).buffer );

    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( true );
    expect( subtree.getTileAvailability( 0, { x: 0, y: 0 } ) ).toBe( true );
    expect( subtree.getChildSubtreeAvailability( { x: 0, y: 0 } ) ).toBe( false );
} );


// 読めない buffer を黙って通すと、未初期化の availability を持つ
// subtree が木に入って原因と無関係な TypeError になる
test( "Subtree fails when a referenced buffer cannot be read", async () => {
    const subtree_bin = createSubtreeBinary( {
        buffers: [ { uri: "missing.bin", byteLength: 1 } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 1 } ],
        tileAvailability: { bitstream: 0, availableCount: 1 },
        childSubtreeAvailability: { constant: 0 },
    } );

    const provider = {
        requestContent: ( uri ) => Promise.resolve( uri.endsWith( ".bin" ) ? null : subtree_bin ),
    };

    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( false );
} );


// _child_subtrees は push しか無く、eviction でも縮まない。
// 解放経路が無いと availability のバイト列がシーンの寿命を越えて残る。
test( "Subtree dispose releases the child subtree cache", async () => {
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 1 },
    } ) );
    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    await subtree.requestSubtree( 0, { x: 0, y: 0 } );

    const child = ( await subtree.addChildSubtree( 2, { x: 1, y: 2 } ) ).subtree;
    await child.addChildSubtree( 4, { x: 1, y: 2 } );

    expect( subtree.getChildTrees() ).toHaveLength( 1 );
    expect( child.getChildTrees() ).toHaveLength( 1 );

    subtree.dispose();

    // 孫まで再帰的に落ちる
    expect( subtree.getChildTrees() ).toHaveLength( 0 );
    expect( child.getChildTrees() ).toHaveLength( 0 );
} );


test( "Subtree parses bitstream availability", async () => {
    // subtreeLevels = 2 の QUADTREE: level0 は index 0, level1 は index 1..4
    // root, (0,0), (1,1) を available にする → bit 0, 1, 4
    const bitstream = new Uint8Array( [ ( 1 << 0 ) | ( 1 << 1 ) | ( 1 << 4 ) ] );

    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        buffers: [ { byteLength: bitstream.length } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: bitstream.length } ],
        tileAvailability: { bitstream: 0, availableCount: 3 },
        contentAvailability: [ { bitstream: 0, availableCount: 3 } ],
        childSubtreeAvailability: { constant: 0 },
    }, bitstream ) );
    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );

    await subtree.requestSubtree( 0, { x: 0, y: 0 } );

    expect( subtree.getTileAvailability( 0, { x: 0, y: 0 } ) ).toBe( true );
    expect( subtree.getTileAvailability( 1, { x: 0, y: 0 } ) ).toBe( true );
    expect( subtree.getTileAvailability( 1, { x: 1, y: 0 } ) ).toBe( false );
    expect( subtree.getTileAvailability( 1, { x: 0, y: 1 } ) ).toBe( false );
    expect( subtree.getTileAvailability( 1, { x: 1, y: 1 } ) ).toBe( true );

    // morton index (number) でも同じ結果になる
    expect( subtree.getTileAvailability( 1, 0 ) ).toBe( true );
    expect( subtree.getTileAvailability( 1, 3 ) ).toBe( true );

    expect( subtree.getContentAvailability( 1, { x: 1, y: 1 } ) ).toBe( true );
} );


test( "Subtree addChildSubtree loads a child and rejects duplicates", async () => {
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 1 },
    } ) );
    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    await subtree.requestSubtree( 0, { x: 0, y: 0 } );

    const result = await subtree.addChildSubtree( 2, { x: 1, y: 2 } );
    expect( result.status ).toBe( "LOADED" );
    const child = result.subtree;
    expect( child.getRootLevel() ).toBe( 2 );
    expect( child.getRootCoords() ).toEqual( { x: 1, y: 2 } );
    expect( child.getSubtreeLevelOffset() ).toBe( QUADTREE_TILING.subtreeLevels );
    expect( subtree.getChildTrees() ).toEqual( [child] );

    // 同じ位置へ読み込み済みなら再フェッチせず、その subtree を返す
    const duplicated = await subtree.addChildSubtree( 2, { x: 1, y: 2 } );
    expect( duplicated.status ).toBe( "DUPLICATED" );
    expect( duplicated.subtree ).toBe( child );
    expect( subtree.getChildTrees() ).toHaveLength( 1 );
} );


// 失敗をキャッシュすると、その領域はシーンを作り直すまで二度と詳細化されない。
// 失敗した子は availability が未初期化なので、木に入れない。
test.each( [
    [ "returned no data", () => Promise.resolve( null ), "EMPTY" ],
    [ "failed",           () => Promise.reject( new Error( "HTTP 500" ) ), "FAILED" ],
] )( "Subtree does not cache a child whose fetch %s, so it can be retried", async ( _label, first_result, first_status ) => {
    const good = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 1 },
    } );
    // 1 回目は first_result、2 回目は成功する provider
    let fail_next = true;
    const provider = {
        requested_uris: [],
        requestContent: ( uri ) => {
            provider.requested_uris.push( uri );
            if ( fail_next && uri.indexOf( "2.1.2" ) >= 0 ) {
                return first_result();
            }
            return Promise.resolve( good );
        },
    };

    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( true );

    // 取れなかった子は返さないし、キャッシュにも残さない
    const failed = await subtree.addChildSubtree( 2, { x: 1, y: 2 } );
    expect( failed.status ).toBe( first_status );
    expect( subtree.getChildTrees() ).toEqual( [] );

    // 同じ位置を再要求できる (恒久拒否されない)
    fail_next = false;
    const retried = await subtree.addChildSubtree( 2, { x: 1, y: 2 } );
    expect( retried.status ).toBe( "LOADED" );
    expect( retried.subtree.getRootLevel() ).toBe( 2 );
    // 取得できた子は availability が初期化済み = 木に組み込んでも TypeError にならない
    expect( () => retried.subtree.getTileAvailability( 2, { x: 1, y: 2 } ) ).not.toThrow();
    expect( subtree.getChildTrees() ).toEqual( [retried.subtree] );
} );


test( "Subtree.requestSubtree reports whether the subtree was loaded", async () => {
    const empty = new Subtree( createSubtreeProviderMock( null ), QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await empty.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( false );
    // 読めていないので availability は未初期化のまま (呼び出し側が木に入れてはいけない状態)
    expect( empty._tile_availability ).toBeUndefined();

    const ok = new Subtree( createSubtreeProviderMock( createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 0 },
    } ) ), QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await ok.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( true );
} );


// bitstream を Array<boolean> に展開しない (DoS / OOM 防止)
test( "Subtree keeps availability as a compact Uint8Array bitstream", async () => {
    const bitstream = new Uint8Array( [0b00010011] );
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        buffers: [ { byteLength: bitstream.length } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: bitstream.length } ],
        tileAvailability: { bitstream: 0, availableCount: 3 },
        childSubtreeAvailability: { constant: 0 },
    }, bitstream ) );
    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );

    await subtree.requestSubtree( 0, { x: 0, y: 0 } );

    // 内部を見る: boolean[] に展開せず生バイトを持つ
    expect( subtree._tile_availability.availability ).toBeInstanceOf( Uint8Array );
    expect( subtree._tile_availability.availability.length ).toBe( bitstream.length );
    expect( subtree._tile_availability.availability[0] ).toBe( bitstream[0] );
} );


// constant:0 は有効値。truthy 判定で拾うと undefined 扱いに落ちる
test( "Subtree treats availability constant 0 as unavailable", async () => {
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        tileAvailability: { constant: 0 },
        contentAvailability: [ { constant: 0 } ],
        childSubtreeAvailability: { constant: 0 },
    } ) );
    const subtree = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );

    await subtree.requestSubtree( 0, { x: 0, y: 0 } );

    expect( subtree.getTileAvailability( 0, { x: 0, y: 0 } ) ).toBe( false );
    expect( subtree.getContentAvailability( 0, { x: 0, y: 0 } ) ).toBe( false );
    expect( subtree.getChildSubtreeAvailability( 0 ) ).toBe( false );
} );


// 深さ 2 の子サブツリーは root level を offset に持つ
test( "Subtree addChildSubtree uses the child root level as availability offset", async () => {
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 1 },
    } ) );
    const root = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    await root.requestSubtree( 0, { x: 0, y: 0 } );

    const depth1 = await root.addChildSubtree( 2, { x: 0, y: 0 } );
    expect( depth1.subtree.getSubtreeLevelOffset() ).toBe( 2 );

    // availableLevels=4, subtreeLevels=2 → level 4 が深さ 2 の subtree root
    const depth2 = await root.addChildSubtree( 4, { x: 0, y: 0 } );
    expect( depth2.status ).toBe( "LOADED" );
    expect( depth2.subtree.getSubtreeLevelOffset() ).toBe( 4 );
} );


// childSubtreeAvailability はグローバル座標を subtree 局所へ写す
test( "Subtree getChildSubtreeAvailability localizes global coordinates", async () => {
    // local morton 0 だけ available
    const bitstream = new Uint8Array( [0b00000001] );
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        buffers: [ { byteLength: bitstream.length } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: bitstream.length } ],
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { bitstream: 0, availableCount: 1 },
    }, bitstream ) );

    const child = new Subtree( provider, QUADTREE_TILING, 2, { x: 1, y: 0 }, 2 );
    await child.requestSubtree( 2, { x: 1, y: 0 } );

    expect( child.getChildSubtreeAvailability( { x: 0, y: 0 } ) ).toBe( true );
    // グローバル (4,0) は局所 (0,0) に畳まれる → available
    expect( child.getChildSubtreeAvailability( { x: 4, y: 0 } ) ).toBe( true );
    expect( child.getChildSubtreeAvailability( { x: 1, y: 0 } ) ).toBe( false );
} );


test( "Subtree.getTileCoords terminates for morton indices with the top bits set", () => {
    // morton >>> 32 は morton そのものに戻るため、ループ条件に i * dim < 32 が
    // 無いと ここで無限ループになる
    const quad = new Subtree( createSubtreeProviderMock( null ), QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( quad.getTileCoords( 0xFFFFFFFF ) ).toEqual( { x: 0xFFFF, y: 0xFFFF } );

    const oct = new Subtree( createSubtreeProviderMock( null ), OCTREE_TILING, 0, { x: 0, y: 0, z: 0 } );
    // x は bit 0, 3, …, 30 の 11 本、y は 1, 4, …, 31 の 11 本、z は 2, 5, …, 29 の 10 本
    expect( oct.getTileCoords( 0xFFFFFFFF ) ).toEqual( { x: 0x7FF, y: 0x7FF, z: 0x3FF } );
} );


const SUBTREE_ALL_AVAILABLE = {
    tileAvailability: { constant: 1 },
    contentAvailability: [ { constant: 1 } ],
    childSubtreeAvailability: { constant: 0 },
};


// subtree の取得 URL は、テンプレートを展開してから root tileset を基準に解いたもの (RFC 3986 5.2)
const SUBTREE_URLS = [
    [ "s{level}.subtree",                          "s0.subtree" ],
    [ "./s{level}.subtree",                        "s0.subtree" ],
    [ "../s{level}.subtree",                       "../s0.subtree" ],
    [ "/x/s{level}.subtree",                       "/x/s0.subtree" ],
    [ "//host.example/s{level}.subtree",           "//host.example/s0.subtree" ],
    [ "https://host.example/s{level}.subtree",     "https://host.example/s0.subtree" ],
    [ "HTTPS://Host.Example/S{level}.subtree",     "https://host.example/S0.subtree" ],
    [ "data:application/octet-stream;base64,AAAA", "data:application/octet-stream;base64,AAAA" ],
    [ "s{level}.subtree?v={x}#{y}",                "s0.subtree?v=0#0" ],
    [ "dir\\s{level}.subtree",                     "dir/s0.subtree" ],
    [ "d/../s{level}.subtree?q=../x",              "s0.subtree?q=../x" ],
];


test( "Subtree resolves the expanded subtree template against the root tileset", async () => {
    const actual = [];
    for ( const [ template ] of SUBTREE_URLS ) {
        const provider = createSubtreeProviderMock( encodeJson( SUBTREE_ALL_AVAILABLE ) );
        const subtree = new Subtree( provider, { ...QUADTREE_TILING, subtrees: { uri: template } }, 0, { x: 0, y: 0 } );
        expect( [ template, await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ] ).toEqual( [ template, true ] );
        actual.push( [ template, ...provider.requested_uris ] );
    }
    expect( actual ).toEqual( SUBTREE_URLS );
    expect( SUBTREE_URLS.map( ( [ template, url ] ) => [ template, new URL( url, ROOT_TILESET_URL ).href ] ) )
        .toEqual( SUBTREE_URLS.map( ( [ template ] ) => [ template, resolveWithUrl( [], template.replace( /\{(level|x|y)\}/g, "0" ) ) ] ) );
} );


// subtree の buffers[].uri は subtree ファイルの場所が基準。列は [buffer uri, subtree が相対パスのとき, subtree が絶対 URL のとき]
const SUBTREE_BUFFER_URLS = [
    [ "a.bin",                                "subtrees/a.bin",                         "https://host.example/s/a.bin" ],
    [ "./a.bin",                              "subtrees/a.bin",                         "https://host.example/s/a.bin" ],
    [ "../a.bin",                             "a.bin",                                  "https://host.example/a.bin" ],
    [ "/x/a.bin",                             "/x/a.bin",                               "https://host.example/x/a.bin" ],
    [ "//host.example/a.bin",                 "//host.example/a.bin",                   "https://host.example/a.bin" ],
    [ "https://host.example/a.bin",           "https://host.example/a.bin",             "https://host.example/a.bin" ],
    [ "HTTPS://Host.Example/A.bin",           "https://host.example/A.bin",             "https://host.example/A.bin" ],
    [ "data:application/octet-stream;base64,AA==", "data:application/octet-stream;base64,AA==", "data:application/octet-stream;base64,AA==" ],
    [ "a.bin?v=1#f",                          "subtrees/a.bin?v=1#f",                   "https://host.example/s/a.bin?v=1#f" ],
    [ "dir\\a.bin",                           "subtrees/dir/a.bin",                     "https://host.example/s/dir/a.bin" ],
    [ "d/../a.bin?q=../x",                    "subtrees/a.bin?q=../x",                  "https://host.example/s/a.bin?q=../x" ],
];


test( "Subtree resolves an external buffer uri against the subtree file", async () => {
    const resolveBuffers = async ( template ) => {
        const requested = [];
        const provider = {
            requestContent: ( uri ) => {
                requested.push( uri );
                return Promise.resolve( requested.length === 1
                    ? encodeJson( { ...SUBTREE_ALL_AVAILABLE, buffers: SUBTREE_BUFFER_URLS.map( ( [ uri ] ) => ( { uri, byteLength: 1 } ) ) } )
                    : new ArrayBuffer( 1 ) );
            },
        };
        const subtree = new Subtree( provider, { ...QUADTREE_TILING, subtrees: { uri: template } }, 0, { x: 0, y: 0 } );
        expect( await subtree.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( true );
        return requested.slice( 1 );
    };

    const relative = await resolveBuffers( "subtrees/{level}.{x}.{y}.subtree" );
    const absolute = await resolveBuffers( "https://host.example/s/{level}.{x}.{y}.subtree" );
    expect( SUBTREE_BUFFER_URLS.map( ( [ uri ], i ) => [ uri, relative[i], absolute[i] ] ) ).toEqual( SUBTREE_BUFFER_URLS );

    // 表の値は、URL が uri を subtree ファイルの URL に対して解いた結果と同じ資源を指す
    expect( SUBTREE_BUFFER_URLS.map( ( [ uri, rel, abs ] ) => [ uri, new URL( rel, ROOT_TILESET_URL ).href, abs ] ) ).toEqual(
        SUBTREE_BUFFER_URLS.map( ( [ uri ] ) => [ uri, resolveWithUrl( [ "subtrees/0.0.0.subtree" ], uri ), resolveWithUrl( [ "https://host.example/s/0.0.0.subtree" ], uri ) ] ) );
} );


// 局所座標に畳むときに呼び出し元の座標を書き換えると、保存しておいた座標が別のタイルを指すようになる
test( "Subtree.getTileAvailability does not modify the coordinates passed in", async () => {
    const json = JSON.stringify( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const subtree = new Subtree( createSubtreeProviderMock( new TextEncoder().encode( json ).buffer ), OCTREE_TILING, 0, { x: 0, y: 0, z: 0 } );
    expect( await subtree.requestSubtree( 0, { x: 0, y: 0, z: 0 } ) ).toBe( true );

    const coords = { x: 3, y: 2, z: 1 };
    subtree.getTileAvailability( 1, coords );
    subtree.getContentAvailability( 1, coords );
    expect( coords ).toEqual( { x: 3, y: 2, z: 1 } );
} );
