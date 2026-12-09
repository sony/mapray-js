import { SamplerState, RenderState } from "../dist/es/gpu/index";
import { WebGPUSamplerCache } from "../dist/es/gpu/webgpu/index";
import { WebGL2SamplerCache } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createDeviceStub } from "./mocks/glenv-stub.js";


// サンプラ関連の呼び出しだけを記録する WebGL2 コンテキスト
function fakeGL()
{
    const names = [
        "NEAREST", "LINEAR",
        "NEAREST_MIPMAP_NEAREST", "NEAREST_MIPMAP_LINEAR",
        "LINEAR_MIPMAP_NEAREST", "LINEAR_MIPMAP_LINEAR",
        "CLAMP_TO_EDGE", "REPEAT", "MIRRORED_REPEAT",
        "TEXTURE_MAG_FILTER", "TEXTURE_MIN_FILTER", "TEXTURE_WRAP_S", "TEXTURE_WRAP_T",
        "TEXTURE_MAX_LOD", "TEXTURE_COMPARE_MODE", "TEXTURE_COMPARE_FUNC", "COMPARE_REF_TO_TEXTURE",
        "NEVER", "LESS", "EQUAL", "LEQUAL", "GREATER", "NOTEQUAL", "GEQUAL", "ALWAYS",
    ];
    const gl = { calls: [], created: 0, deleted: 0 };
    names.forEach( ( name, i ) => { gl[name] = 2000 + i; } );
    gl.createSampler = () => ( { id: gl.created++ } );
    gl.deleteSampler = () => { gl.deleted++; };
    gl.samplerParameteri = ( s, pname, value ) => gl.calls.push( [ gl.name( pname ), gl.name( value ) ] );
    gl.samplerParameterf = ( s, pname, value ) => gl.calls.push( [ gl.name( pname ), value ] );
    gl.name = value => names.find( n => gl[n] === value ) ?? value;
    return gl;
}


function paramOf( gl, pname )
{
    const call = gl.calls.find( c => c[0] === pname );
    return call ? call[1] : undefined;
}


test( "the defaults match text and icons (LINEAR / CLAMP_TO_EDGE / no mipmaps)", () => {
    const s = new SamplerState();
    expect( s.mag_filter ).toBe( SamplerState.Filter.LINEAR );
    expect( s.min_filter ).toBe( SamplerState.Filter.LINEAR );
    expect( s.mip_filter ).toBe( SamplerState.MipFilter.NONE );
    expect( s.address_u ).toBe( SamplerState.AddressMode.CLAMP_TO_EDGE );
    expect( s.address_v ).toBe( SamplerState.AddressMode.CLAMP_TO_EDGE );
    expect( s.max_anisotropy ).toBe( 1 );
    expect( s.compare ).toBeNull();
} );


test( "the same option gives the same key and a different one gives a different key", () => {
    expect( new SamplerState().key ).toBe( new SamplerState().key );

    for ( const option of [
        { mag_filter: SamplerState.Filter.NEAREST },
        { min_filter: SamplerState.Filter.NEAREST },
        { mip_filter: SamplerState.MipFilter.LINEAR },
        { address_u: SamplerState.AddressMode.REPEAT },
        { address_v: SamplerState.AddressMode.REPEAT },
        { compare: RenderState.CompareFunc.LESS },
    ] ) {
        expect( new SamplerState( option ).key ).not.toBe( new SamplerState().key );
    }
} );


test( "the existing per-Usage defaults can be built unchanged", () => {
    // Texture._getParameters の Usage 別の設定に対応する
    expect( SamplerState.TRILINEAR_REPEAT.mip_filter ).toBe( SamplerState.MipFilter.LINEAR );
    expect( SamplerState.TRILINEAR_REPEAT.address_u ).toBe( SamplerState.AddressMode.REPEAT );
    expect( SamplerState.NEAREST_CLAMP.mag_filter ).toBe( SamplerState.Filter.NEAREST );
    expect( SamplerState.NEAREST_REPEAT.address_v ).toBe( SamplerState.AddressMode.REPEAT );

    // 4 つは互いに違う状態
    const keys = [ SamplerState.TRILINEAR_REPEAT, SamplerState.LINEAR_CLAMP,
                   SamplerState.NEAREST_REPEAT, SamplerState.NEAREST_CLAMP ].map( s => s.key );
    expect( new Set( keys ).size ).toBe( 4 );
} );


test( "anisotropic filtering requires linear mag/min filters and a mip filter other than nearest", () => {
    // ミップを持たないテクスチャでも異方性フィルタは有効になる。
    // WebGPU は mipmapFilter = linear を要求するが、ミップが 1 枚でも結果は
    // 変わらないため、NONE のときはバックエンドが linear を指定する。
    const no_mip = new SamplerState( { max_anisotropy: 16 } );
    expect( no_mip.max_anisotropy ).toBe( 16 );
    expect( no_mip.mip_filter ).toBe( SamplerState.MipFilter.NONE );

    const ok = new SamplerState( { max_anisotropy: 16, mip_filter: SamplerState.MipFilter.LINEAR } );
    expect( ok.max_anisotropy ).toBe( 16 );

    // 拡大・縮小が最近傍なら異方性は意味を持たない
    expect( () => new SamplerState( {
        max_anisotropy: 16, mag_filter: SamplerState.Filter.NEAREST,
    } ) ).toThrow( new RegExp( "requires linear" ) );
    expect( () => new SamplerState( {
        max_anisotropy: 16, min_filter: SamplerState.Filter.NEAREST,
    } ) ).toThrow( new RegExp( "requires linear" ) );
    expect( () => new SamplerState( {
        max_anisotropy: 16, mip_filter: SamplerState.MipFilter.NEAREST,
    } ) ).toThrow( new RegExp( "requires linear" ) );
} );


test( "with replaces only the given fields", () => {
    const base = SamplerState.TRILINEAR_REPEAT;
    const derived = base.with( { mag_filter: SamplerState.Filter.NEAREST } );
    expect( derived.mag_filter ).toBe( SamplerState.Filter.NEAREST );
    expect( derived.address_u ).toBe( SamplerState.AddressMode.REPEAT );
    expect( base.mag_filter ).toBe( SamplerState.Filter.LINEAR );
} );


test.each( [
    [ "address_w",      SamplerState.AddressMode.REPEAT ],
    [ "max_anisotropy", 8 ],
] )( "with replaces %s and keeps the other items", ( field, value ) => {
    const base = SamplerState.TRILINEAR_REPEAT;
    const derived = base.with( { [field]: value } );
    expect( derived[field] ).toBe( value );
    expect( derived[field] ).not.toBe( base[field] );
    expect( derived.address_u ).toBe( SamplerState.AddressMode.REPEAT );
} );


test( "WebGPU: the descriptor follows the state", () => {
    expect( WebGPUSamplerCache.toDescriptor( SamplerState.TRILINEAR_REPEAT ) ).toEqual( {
        magFilter: "linear", minFilter: "linear", mipmapFilter: "linear",
        addressModeU: "repeat", addressModeV: "repeat", addressModeW: "clamp-to-edge",
    } );

    // 3D ノイズは 3 軸とも REPEAT。w を送らないと WebGL2 (既定 REPEAT) とずれる
    expect( WebGPUSamplerCache.toDescriptor( SamplerState.LINEAR_REPEAT_3D ) ).toEqual( {
        magFilter: "linear", minFilter: "linear", mipmapFilter: "nearest",
        addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat",
    } );

    // ミップ無しでも lodMaxClamp は付けない (付けると縮小時に mag フィルタになる)
    expect( WebGPUSamplerCache.toDescriptor( SamplerState.NEAREST_CLAMP ) ).toEqual( {
        magFilter: "nearest", minFilter: "nearest", mipmapFilter: "nearest",
        addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge",
    } );
} );


test( "WebGPU: the comparison and the anisotropy reach the descriptor", () => {
    const shadow = new SamplerState( { compare: RenderState.CompareFunc.LESS_EQUAL } );
    expect( WebGPUSamplerCache.toDescriptor( shadow ).compare ).toBe( "less-equal" );

    const aniso = new SamplerState( { max_anisotropy: 16, mip_filter: SamplerState.MipFilter.LINEAR } );
    expect( WebGPUSamplerCache.toDescriptor( aniso ).maxAnisotropy ).toBe( 16 );
} );


test( "WebGPU: every enum value has an entry in the table", () => {
    for ( const f of Object.values( SamplerState.Filter ) ) {
        expect( WebGPUSamplerCache.toDescriptor( new SamplerState( { mag_filter: f, min_filter: f } ) ).magFilter ).toBeTruthy();
    }
    for ( const m of Object.values( SamplerState.MipFilter ) ) {
        expect( WebGPUSamplerCache.toDescriptor( new SamplerState( { mip_filter: m } ) ).mipmapFilter ).toBeTruthy();
    }
    for ( const a of Object.values( SamplerState.AddressMode ) ) {
        expect( WebGPUSamplerCache.toDescriptor( new SamplerState( { address_u: a, address_v: a, address_w: a } ) ).addressModeU ).toBeTruthy();
        expect( WebGPUSamplerCache.toDescriptor( new SamplerState( { address_u: a, address_v: a, address_w: a } ) ).addressModeW ).toBeTruthy();
    }
    for ( const c of Object.values( RenderState.CompareFunc ) ) {
        expect( WebGPUSamplerCache.toDescriptor( new SamplerState( { compare: c } ) ).compare ).toBeTruthy();
    }
} );


test( "WebGL2: the min filter and the mip filter combine into one enum value", () => {
    // GL は minFilter に両方を畳み込んでいる。WebGPU 側の分けた表現から復元する。
    const cases = [
        [ SamplerState.Filter.LINEAR,  SamplerState.MipFilter.LINEAR,  "LINEAR_MIPMAP_LINEAR" ],
        [ SamplerState.Filter.LINEAR,  SamplerState.MipFilter.NEAREST, "LINEAR_MIPMAP_NEAREST" ],
        [ SamplerState.Filter.LINEAR,  SamplerState.MipFilter.NONE,    "LINEAR" ],
        [ SamplerState.Filter.NEAREST, SamplerState.MipFilter.LINEAR,  "NEAREST_MIPMAP_LINEAR" ],
        [ SamplerState.Filter.NEAREST, SamplerState.MipFilter.NEAREST, "NEAREST_MIPMAP_NEAREST" ],
        [ SamplerState.Filter.NEAREST, SamplerState.MipFilter.NONE,    "NEAREST" ],
    ];

    for ( const [ min_filter, mip_filter, expected ] of cases ) {
        const gl = fakeGL();
        new WebGL2SamplerCache( gl ).get( new SamplerState( { min_filter, mip_filter } ) );
        expect( paramOf( gl, "TEXTURE_MIN_FILTER" ) ).toBe( expected );
    }
} );


test( "neither backend clamps the LOD", () => {
    // lodMaxClamp / TEXTURE_MAX_LOD を 0 にすると拡大/縮小の判定が変わり、
    // 縮小時に mag フィルタが使われてしまう (実機で両バックエンドが食い違った)。
    const gl = fakeGL();
    new WebGL2SamplerCache( gl ).get( SamplerState.NEAREST_CLAMP );
    expect( paramOf( gl, "TEXTURE_MAX_LOD" ) ).toBeUndefined();

    expect( WebGPUSamplerCache.toDescriptor( SamplerState.NEAREST_CLAMP ).lodMaxClamp ).toBeUndefined();
} );


test( "WebGL2: a comparison sampler sets COMPARE_REF_TO_TEXTURE", () => {
    const gl = fakeGL();
    new WebGL2SamplerCache( gl ).get( new SamplerState( { compare: RenderState.CompareFunc.LESS_EQUAL } ) );
    expect( paramOf( gl, "TEXTURE_COMPARE_MODE" ) ).toBe( "COMPARE_REF_TO_TEXTURE" );
    expect( paramOf( gl, "TEXTURE_COMPARE_FUNC" ) ).toBe( "LEQUAL" );
} );


test( "WebGL2: anisotropy is set only when the extension is available", () => {
    const state = new SamplerState( { max_anisotropy: 16, mip_filter: SamplerState.MipFilter.LINEAR } );

    const gl = fakeGL();
    new WebGL2SamplerCache( gl ).get( state );
    expect( gl.calls.some( c => typeof c[0] === "number" ) ).toBe( false );   // 拡張が無ければ触らない

    const gl2 = fakeGL();
    new WebGL2SamplerCache( gl2 ).get( state, { TEXTURE_MAX_ANISOTROPY_EXT: 9999 } );
    expect( gl2.calls ).toContainEqual( [ 9999, 16 ] );
} );


test( "the same state returns the same sampler and a different state creates a new one", () => {
    // ここが共有の本体。PBR の 14 テクスチャが 16 本の上限に収まる根拠になる。
    const gl = fakeGL();
    const cache = new WebGL2SamplerCache( gl );

    const a = cache.get( SamplerState.TRILINEAR_REPEAT );
    const b = cache.get( new SamplerState( {
        mip_filter: SamplerState.MipFilter.LINEAR,
        address_u: SamplerState.AddressMode.REPEAT,
        address_v: SamplerState.AddressMode.REPEAT,
    } ) );
    expect( b ).toBe( a );
    expect( gl.created ).toBe( 1 );

    cache.get( SamplerState.NEAREST_CLAMP );
    expect( gl.created ).toBe( 2 );
    expect( cache.size ).toBe( 2 );

    cache.dispose();
    expect( gl.deleted ).toBe( 2 );
    expect( cache.size ).toBe( 0 );
} );


test( "14 textures share a few samplers", () => {
    // model.frag (glTF PBR) は 14 枚のテクスチャをサンプリングする。実際の glTF は
    // フィルタ・繰り返し方の組み合わせが限られるので、状態で束ねれば上限 16 に収まる。
    const per_texture = [
        SamplerState.TRILINEAR_REPEAT, SamplerState.TRILINEAR_REPEAT, SamplerState.TRILINEAR_REPEAT,
        SamplerState.TRILINEAR_REPEAT, SamplerState.TRILINEAR_REPEAT, SamplerState.LINEAR_CLAMP,
        SamplerState.LINEAR_CLAMP, SamplerState.TRILINEAR_REPEAT, SamplerState.TRILINEAR_REPEAT,
        SamplerState.TRILINEAR_REPEAT, SamplerState.TRILINEAR_REPEAT, SamplerState.TRILINEAR_REPEAT,
        SamplerState.TRILINEAR_REPEAT, SamplerState.NEAREST_CLAMP,
    ];
    expect( per_texture.length ).toBe( 14 );

    const gl = fakeGL();
    const cache = new WebGL2SamplerCache( gl );
    for ( const state of per_texture ) cache.get( state );

    expect( cache.size ).toBe( 3 );
    expect( gl.created ).toBe( 3 );
} );


// --- ユニットへのバインドの追跡 ------------------------------------------

test( "binding the same sampler to the same unit again makes no GL call", () => {
    const gl = fakeGL();
    gl.bound = [];
    gl.bindSampler = ( unit, sampler ) => gl.bound.push( [ unit, sampler && sampler.id ] );
    const cache = new WebGL2SamplerCache( gl );
    const a = cache.get( SamplerState.TRILINEAR_REPEAT );
    const b = cache.get( SamplerState.NEAREST_CLAMP );

    cache.bindToUnit( 0, a );
    cache.bindToUnit( 0, a );
    cache.bindToUnit( 0, a );
    expect( gl.bound ).toEqual( [ [ 0, a.id ] ] );

    // 別のサンプラへ変えたら出る
    cache.bindToUnit( 0, b );
    expect( gl.bound ).toHaveLength( 2 );

    // ユニットごとに独立
    cache.bindToUnit( 1, b );
    expect( gl.bound[2] ).toEqual( [ 1, b.id ] );
    cache.bindToUnit( 1, b );
    expect( gl.bound ).toHaveLength( 3 );
} );


test( "unbindAll unbinds only the units that were bound", () => {
    // パスの終わりに呼ぶ。外し忘れると、テクスチャ側のパラメータでサンプリングする
    // GL を直接呼ぶ経路が前のマテリアルのフィルタでサンプリングする
    const gl = fakeGL();
    gl.bound = [];
    gl.bindSampler = ( unit, sampler ) => gl.bound.push( [ unit, sampler && sampler.id ] );
    const cache = new WebGL2SamplerCache( gl );
    const a = cache.get( SamplerState.TRILINEAR_REPEAT );
    const b = cache.get( SamplerState.NEAREST_CLAMP );

    cache.bindToUnit( 0, a );
    cache.bindToUnit( 1, null );   // バインドしていないユニットは外す必要が無い
    cache.bindToUnit( 3, b );

    gl.bound.length = 0;
    cache.unbindAll();
    expect( gl.bound ).toEqual( [ [ 0, null ], [ 3, null ] ] );

    // 2 回目は 1 本も出ない
    cache.unbindAll();
    expect( gl.bound ).toHaveLength( 2 );
} );


test( "WebGL2: get throws when gl.createSampler returns null, as it does on a lost context", () => {
    const stub = createGLStub();
    stub.gl.createSampler = () => null;
    expect( () => new WebGL2SamplerCache( stub.gl ).get( SamplerState.NEAREST_CLAMP ) )
        .toThrow( "failed to create a sampler" );
} );


test( "forgetBindings makes every unit unknown, and the texture binder clears an unknown unit once", () => {
    // アプリが生の gl.bindSampler を呼んだかもしれない区間の後に呼ぶ。不明なユニットを unbindAll で
    // 全部外すと呼び出しのたびにユニット数ぶん出るので、テクスチャをバインドするときに 1 回だけ外す
    const stub = createGLStub();
    const device = createDeviceStub( stub.gl );
    const cache = device.sampler_cache;
    const a = cache.get( SamplerState.TRILINEAR_REPEAT );
    cache.bindToUnit( 0, a );
    stub.clear();

    cache.forgetBindings();
    expect( stub.names() ).toEqual( [] );
    expect( cache.boundToUnit( 0 ) ).toBeUndefined();

    // (a) 不明なユニットは unbindAll が外さない
    cache.unbindAll();
    expect( stub.of( "bindSampler" ) ).toEqual( [] );

    // (b) テクスチャをバインドするときに 1 回だけ外し、2 回目は出さない
    const texture = stub.gl.createTexture();
    device.texture_binder.bindUnit( 3, stub.gl.TEXTURE_2D, texture );
    expect( stub.of( "bindSampler" ).map( c => c.args ) ).toEqual( [ [ 3, null ] ] );
    expect( cache.boundToUnit( 3 ) ).toBeNull();
    stub.clear();
    device.texture_binder.bindUnit( 3, stub.gl.TEXTURE_2D, texture );
    expect( stub.of( "bindSampler" ) ).toEqual( [] );

    // 同じサンプラでも送り直す
    cache.bindToUnit( 0, a );
    expect( stub.of( "bindSampler" ).map( c => c.args ) ).toEqual( [ [ 0, a ] ] );
} );


test( "every forgetBindings makes the next bind of each unit reach GL, without querying GL itself", () => {
    // 点群の箱ごとに呼ばれる。世代を進めるだけで、前の世代の記録はどれも使わない
    const gl = fakeGL();
    gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS = 0x8B4D;
    gl.queries = 0;
    gl.getParameter = () => { ++gl.queries; return 4; };
    gl.bound = [];
    gl.bindSampler = ( unit, sampler ) => gl.bound.push( [ unit, sampler && sampler.id ] );
    const cache = new WebGL2SamplerCache( gl );
    const a = cache.get( SamplerState.TRILINEAR_REPEAT );

    for ( let cycle = 0; cycle < 3; ++cycle ) {
        cache.forgetBindings();
        expect( cache.boundToUnit( 1 ) ).toBeUndefined();
        gl.bound.length = 0;
        cache.bindToUnit( 1, a );
        cache.bindToUnit( 2, a );
        cache.bindToUnit( 1, a );
        expect( gl.bound ).toEqual( [ [ 1, a.id ], [ 2, a.id ] ] );
    }
    expect( gl.queries ).toBe( 0 );
} );


test( "a unit that was never bound gets one GL call even for null", () => {
    // 構築より前に何がバインドされていたかは分からない。GL の既定が null だと
    // 決めて省くと、他経路が入れたサンプラでサンプリングしてしまう
    const gl = fakeGL();
    gl.bound = [];
    gl.bindSampler = ( unit, sampler ) => gl.bound.push( [ unit, sampler && sampler.id ] );
    const cache = new WebGL2SamplerCache( gl );

    cache.bindToUnit( 2, null );
    expect( gl.bound ).toEqual( [ [ 2, null ] ] );
    cache.bindToUnit( 2, null );
    expect( gl.bound ).toHaveLength( 1 );

    const a = cache.get( SamplerState.TRILINEAR_REPEAT );
    cache.bindToUnit( 2, a );
    cache.bindToUnit( 2, null );
    expect( gl.bound ).toEqual( [ [ 2, null ], [ 2, a.id ], [ 2, null ] ] );
} );


test( "WebGPU: the sampler cache returns the same GPUSampler for a state of the same content and makes another for another state", () => {
    const made = [];
    const cache = new WebGPUSamplerCache( { createSampler: descriptor => { made.push( descriptor ); return { descriptor }; } } );
    const linear = cache.get( SamplerState.LINEAR_CLAMP );
    expect( cache.get( SamplerState.LINEAR_CLAMP.with( {} ) ) ).toBe( linear );
    expect( cache.get( SamplerState.NEAREST_CLAMP ) ).not.toBe( linear );
    expect( made ).toEqual( [ WebGPUSamplerCache.toDescriptor( SamplerState.LINEAR_CLAMP ),
                              WebGPUSamplerCache.toDescriptor( SamplerState.NEAREST_CLAMP ) ] );
    expect( cache.size ).toBe( 2 );
} );

