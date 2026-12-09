import ImageProvider from "../dist/es/ImageProvider";


function deferred()
{
    let resolve, reject;
    const promise = new Promise( ( res, rej ) => { resolve = res; reject = rej; } );
    return { promise, resolve, reject };
}


test( "ImageProvider reports initializing only while its hook init is pending", async () => {
    const d = deferred();
    const provider = new ImageProvider( { init: () => d.promise, requestTile: jest.fn() } );
    expect( provider.isInitializing() ).toBe( false );
    const done = provider.init();
    expect( provider.isInitializing() ).toBe( true );
    d.resolve( { zoom_level_range: new ImageProvider.Range( 0, 1 ) } );
    await done;
    expect( provider.isInitializing() ).toBe( false );
} );


test( "ImageProvider stops reporting initializing when its hook init fails", async () => {
    const d = deferred();
    const provider = new ImageProvider( { init: () => d.promise, requestTile: jest.fn() } );
    const first = provider.init();
    // 2 回目の init は 1 回目の結果を待つ。これが無いと 1 回目の結果を誰も受け取らず、未処理の reject になる
    const second = provider.init();
    d.reject( new Error( "init failed" ) );
    await expect( first ).rejects.toThrow( "init failed" );
    await expect( second ).rejects.toThrow( "init failed" );
    expect( provider.isInitializing() ).toBe( false );
} );
