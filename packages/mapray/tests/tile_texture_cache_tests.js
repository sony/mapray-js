import TileTextureCache from "../dist/es/TileTextureCache";
import ImageProvider from "../dist/es/ImageProvider";
import { SamplerState } from "../dist/es/gpu/index";
import { flushMicrotasks } from "./helpers/async";
import { createGLStub, ANISOTROPY_EXT } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createDeviceStub } from "./mocks/glenv-stub.js";


function createProvider()
{
    const requests = [];
    const provider = new ImageProvider( {
        init: async () => ( { zoom_level_range: new ImageProvider.Range( 2, 2 ) } ),
        requestTile: jest.fn( ( z, x, y, { signal } ) => {
            const onAbort = jest.fn();
            signal.addEventListener( "abort", onAbort );
            let resolve;
            let reject;
            const promise = new Promise( ( res, rej ) => {
                resolve = res;
                reject = rej;
            } );
            requests.push( { resolve, reject, signal, onAbort } );
            return promise;
        } ),
    } );
    return { provider, requests };
}


async function createCache()
{
    const stub = createGLStub();
    const gl = stub.gl;
    jest.spyOn( gl, "createTexture" );
    jest.spyOn( gl, "deleteTexture" );
    const source = createProvider();
    const cache = new TileTextureCache( createGLEnvStub( stub ), source.provider );
    await cache.init();
    return { cache, gl, stub, source };
}


function findTile( cache )
{
    return cache.findNearestAncestors( 3, 3, 5, 2 )[0];
}


function requestTile( cache )
{
    findTile( cache );
    cache.endFrame();
}


function complete( request, outcome )
{
    if ( outcome === "success" ) {
        request.resolve( document.createElement( "canvas" ) );
    }
    else {
        request.reject( new Error( "Tile request failed" ) );
    }
}


test.each( ["success", "failure"] )(
    "TileTextureCache counts a completed %s request only once",
    async outcome => {
        const { cache, source, gl } = await createCache();
        requestTile( cache );
        expect( cache.getNumRequested() ).toBe( 1 );
        complete( source.requests[0], outcome );
        await flushMicrotasks();
        expect( cache.getNumRequested() ).toBe( 0 );
        expect( gl.createTexture ).toHaveBeenCalledTimes( outcome === "success" ? 1 : 0 );
        cache.dispose();
        cache.dispose();
        expect( cache.getNumRequested() ).toBe( 0 );
        expect( gl.deleteTexture ).toHaveBeenCalledTimes( outcome === "success" ? 1 : 0 );
    }
);


test.each( ["success", "failure"] )(
    "TileTextureCache ignores a late %s after disposal",
    async outcome => {
        const { cache, source, gl } = await createCache();
        requestTile( cache );
        expect( cache.getNumRequested() ).toBe( 1 );
        cache.dispose();
        cache.dispose();
        expect( source.requests[0].signal.aborted ).toBe( true );
        expect( source.requests[0].onAbort ).toHaveBeenCalledTimes( 1 );
        expect( cache.getNumRequested() ).toBe( 0 );
        complete( source.requests[0], outcome );
        await flushMicrotasks();
        expect( cache.getNumRequested() ).toBe( 0 );
        expect( gl.createTexture ).not.toHaveBeenCalled();
    }
);


test.each( ["success", "failure"] )(
    "TileTextureCache can issue a replacement after the cancelled request reports %s",
    async outcome => {
        const { cache, source, gl } = await createCache();
        requestTile( cache );
        const replacement = createProvider();
        await cache.setProvider( replacement.provider );
        expect( cache.getNumRequested() ).toBe( 0 );
        complete( source.requests[0], outcome );
        await flushMicrotasks();
        expect( cache.getNumRequested() ).toBe( 0 );
        requestTile( cache );
        expect( cache.getNumRequested() ).toBe( 1 );
        expect( replacement.requests ).toHaveLength( 1 );
        expect( gl.createTexture ).not.toHaveBeenCalled();
        cache.dispose();
    }
);


test.each( ["success", "failure"] )(
    "TileTextureCache preserves a replacement request after the old request reports %s",
    async outcome => {
        const { cache, source, gl } = await createCache();
        requestTile( cache );
        const replacement = createProvider();
        await cache.setProvider( replacement.provider );
        expect( source.requests[0].signal.aborted ).toBe( true );
        expect( cache.getNumRequested() ).toBe( 0 );
        requestTile( cache );
        expect( cache.getNumRequested() ).toBe( 1 );
        complete( source.requests[0], outcome );
        await flushMicrotasks();
        expect( cache.getNumRequested() ).toBe( 1 );
        expect( gl.createTexture ).not.toHaveBeenCalled();
        requestTile( cache );
        expect( replacement.requests ).toHaveLength( 1 );
        complete( replacement.requests[0], "success" );
        await flushMicrotasks();
        expect( findTile( cache ) ).not.toBeNull();
        expect( cache.getNumRequested() ).toBe( 0 );
        expect( gl.createTexture ).toHaveBeenCalledTimes( 1 );
        cache.dispose();
    }
);


test.each( [
    ["success", "success"], ["success", "failure"],
    ["failure", "success"], ["failure", "failure"],
] )(
    "TileTextureCache preserves a completed %s replacement after a late old %s",
    async ( replacementOutcome, oldOutcome ) => {
        const { cache, source, gl } = await createCache();
        requestTile( cache );
        const replacement = createProvider();
        await cache.setProvider( replacement.provider );
        requestTile( cache );
        complete( replacement.requests[0], replacementOutcome );
        await flushMicrotasks();
        const tile = findTile( cache );
        expect( tile === null ).toBe( replacementOutcome === "failure" );
        expect( cache.getNumRequested() ).toBe( 0 );
        complete( source.requests[0], oldOutcome );
        await flushMicrotasks();
        expect( findTile( cache ) ).toBe( tile );
        expect( cache.getNumRequested() ).toBe( 0 );
        requestTile( cache );
        expect( replacement.requests ).toHaveLength( 1 );
        expect( gl.createTexture ).toHaveBeenCalledTimes( replacementOutcome === "success" ? 1 : 0 );
        cache.dispose();
    }
);


test( "TileTextureCache discards unissued requests when disposed", async () => {
    const { cache, source } = await createCache();
    findTile( cache );
    expect( cache.getNumRequested() ).toBe( 0 );
    cache.dispose();
    cache.endFrame();
    expect( cache.getNumRequested() ).toBe( 0 );
    expect( source.requests ).toHaveLength( 0 );
} );


test( "TileTextureCache discards unissued requests when replacing the provider", async () => {
    const { cache, source } = await createCache();
    findTile( cache );
    expect( cache.getNumRequested() ).toBe( 0 );
    const replacement = createProvider();
    await cache.setProvider( replacement.provider );
    requestTile( cache );
    expect( cache.getNumRequested() ).toBe( 1 );
    expect( source.requests ).toHaveLength( 0 );
    expect( replacement.requests ).toHaveLength( 1 );
    cache.dispose();
    expect( cache.getNumRequested() ).toBe( 0 );
} );


test( "TileTextureCache.findNearestAncestors returns for a NaN zlimit and requests only the lowest level", async () => {
    const { cache } = await createCache();

    // zlimit が NaN のまま下りると、1 段ごとに新しいノードを作ってリクエストに積み、ループが終わらない。
    // 同期の無限ループは Jest のタイムアウトで止まらないので、積む回数が上限を超えたら例外で止める。
    // 積み先は private の Belt._new_requested で、公開 API からは差し替えられない。
    const pending = cache._belt( 0 )._new_requested;
    const push = pending.push.bind( pending );
    pending.push = ( ...items ) => {
        if ( pending.length >= 64 ) throw new Error( "findNearestAncestors kept descending" );
        return push( ...items );
    };

    cache.findNearestAncestors( 3, 3, 5, NaN );
    cache.endFrame();

    expect( cache.getNumRequested() ).toBe( 1 );
    cache.dispose();
} );


// 値は地表の画像タイルと標高タイルが元から使っているサンプリング (画像は線形・端は CLAMP、標高は最近傍)
test( "an image tile is sampled linearly with clamped edges and the given anisotropy", () => {
    const state = TileTextureCache.samplerStateFor( { heightmap: false, mipmap: false, max_anisotropy: 16 } );

    expect( [ state.mag_filter, state.min_filter, state.mip_filter ] ).toEqual( [
        SamplerState.Filter.LINEAR, SamplerState.Filter.LINEAR, SamplerState.MipFilter.NONE ] );
    expect( [ state.address_u, state.address_v ] ).toEqual( [
        SamplerState.AddressMode.CLAMP_TO_EDGE, SamplerState.AddressMode.CLAMP_TO_EDGE ] );
    expect( state.max_anisotropy ).toBe( 16 );
} );


test( "a heightmap tile is sampled with the nearest texel and no anisotropy", () => {
    const state = TileTextureCache.samplerStateFor( { heightmap: true, mipmap: false, max_anisotropy: 16 } );

    expect( [ state.mag_filter, state.min_filter ] ).toEqual( [ SamplerState.Filter.NEAREST, SamplerState.Filter.NEAREST ] );
    expect( state.max_anisotropy ).toBe( 1 );
} );


test( "a loaded tile texture carries the linear clamped sampling for the immediate GL path", async () => {
    const { cache, source, gl, stub } = await createCache();
    requestTile( cache );
    complete( source.requests[0], "success" );
    await flushMicrotasks();

    const params = new Map( stub.of( "texParameteri" ).map( c => [ c.args[1], c.args[2] ] ) );
    expect( params.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.LINEAR );
    expect( params.get( gl.TEXTURE_MIN_FILTER ) ).toBe( gl.LINEAR );
    expect( params.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params.get( gl.TEXTURE_WRAP_T ) ).toBe( gl.CLAMP_TO_EDGE );
    // 画像タイルは上下を反転してアップロードする
    expect( stub.of( "pixelStorei" ).map( c => c.args ) ).toContainEqual( [ gl.UNPACK_FLIP_Y_WEBGL, true ] );
    cache.dispose();
} );


test( "an image sampler asks for at least 1 anisotropy", () => {
    expect( TileTextureCache.samplerStateFor( { heightmap: false, mipmap: false, max_anisotropy: 0 } ).max_anisotropy ).toBe( 1 );
    expect( TileTextureCache.samplerStateFor( { heightmap: false, mipmap: false, max_anisotropy: 8 } ).max_anisotropy ).toBe( 8 );
} );


// WebGPU のデバイスは Viewer の構築より後に付く。上限は、構築したときのデバイスではなく、テクスチャを作るときのデバイスから読む
test( "a loaded image tile is sampled with the anisotropy limit of the device it is created on", async () => {
    const { cache, source, stub } = await createCache();
    const glenv = cache.glenv;
    const sampler_options = [];
    const samplerStateFor = TileTextureCache.samplerStateFor;
    jest.spyOn( TileTextureCache, "samplerStateFor" ).mockImplementation( option => {
        sampler_options.push( option );
        return samplerStateFor( option );
    } );

    // 構築したデバイスには拡張が無い (上限 1)。タイルが届く前に、上限 8 のデバイスへ替える
    expect( glenv.device.limits.max_anisotropy ).toBe( 1 );
    glenv._device = createDeviceStub( createGLStub( { extensions: { EXT_texture_filter_anisotropic: ANISOTROPY_EXT }, max_anisotropy: 8 } ).gl );
    requestTile( cache );
    complete( source.requests[0], "success" );
    await flushMicrotasks();

    expect( sampler_options.map( o => o.max_anisotropy ) ).toEqual( [ 8 ] );
    expect( stub.of( "createTexture" ) ).toHaveLength( 0 );
    cache.dispose();
    jest.restoreAllMocks();
} );
