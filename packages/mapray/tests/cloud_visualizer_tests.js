import CloudVisualizer from "../dist/es/CloudVisualizer";
import Resource from "../dist/es/Resource";

const mockMeshData = [];
const mockMeshGlenvs = [];
jest.mock( "../dist/es/Mesh", () => ( { __esModule: true, default: class Mesh {
    constructor( glenv, data ) { mockMeshData.push( data ); mockMeshGlenvs.push( glenv ); }
    dispose() {}
} } ) );
jest.mock( "../dist/es/CloudMaterial", () => ( { __esModule: true, default: class CloudMaterial { dispose() {} } } ) );

// 頂点は a_position (3) + a_cloud (2)。a_cloud の 1 つ目が from、2 つ目が to の雲量
const CLOUD_FROM_OFFSET = 3;
const CLOUD_TO_OFFSET = 4;
const CLOUD_AMOUNT = 200;

let original_get_context;

beforeEach( () => {
    mockMeshData.length = 0;
    mockMeshGlenvs.length = 0;
    // jsdom の canvas は 2d コンテキストを返さないので、雲量の画像を読めない
    original_get_context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function ( context_id, ...args ) {
        if ( context_id !== "2d" ) return original_get_context.call( this, context_id, ...args );
        let amount = CLOUD_AMOUNT;
        return {
            drawImage( image ) { amount = image.cloud_amount ?? CLOUD_AMOUNT; },
            getImageData: ( _x, _y, w, h ) => ( { data: new Uint8ClampedArray( w * h * 4 ).fill( amount ) } ),
        };
    };
} );

afterEach( () => {
    HTMLCanvasElement.prototype.getContext = original_get_context;
} );

// init() は loadData() を待たない
const settle = () => new Promise( resolve => setTimeout( resolve, 0 ) );

function lastCloudAmount( offset = CLOUD_FROM_OFFSET )
{
    return mockMeshData[mockMeshData.length - 1].vertices[offset];
}


test( "init loads the constructor image into the mesh", async () => {
    const visualizer = new CloudVisualizer( { from_image: document.createElement( "canvas" ) } );
    visualizer.init( { glenv: {} } );
    await settle();

    expect( lastCloudAmount() ).toBe( CLOUD_AMOUNT );
} );

test( "init after destroy() reloads the constructor image into the mesh of the new viewer", async () => {
    const visualizer = new CloudVisualizer( { from_image: document.createElement( "canvas" ) } );
    visualizer.init( { glenv: {} } );
    await settle();
    visualizer.destroy();

    visualizer.init( { glenv: {} } );
    await settle();

    expect( lastCloudAmount() ).toBe( CLOUD_AMOUNT );
} );

// loadAsImage() が、呼び出し側が resolve するまで画像を返さない Resource
class DeferredImageResource extends Resource
{
    constructor( cloud_amount )
    {
        super();
        this._cloud_amount = cloud_amount;
        this._promise = new Promise( resolve => { this._resolve = resolve; } );
    }

    loadAsImage() { return this._promise; }

    respond() { this._resolve( { cloud_amount: this._cloud_amount } ); }
}

test( "loadData that resolves after destroy() leaves the mesh of the next viewer", async () => {
    const visualizer = new CloudVisualizer( { from_image: document.createElement( "canvas" ) } );
    const glenv_a = {};
    visualizer.init( { glenv: glenv_a } );
    await settle();

    const old_image = new DeferredImageResource( 50 );
    visualizer.loadData( old_image );
    visualizer.destroy();

    const glenv_b = {};
    visualizer.init( { glenv: glenv_b } );
    await settle();
    const mesh_count = mockMeshData.length;

    old_image.respond();
    await settle();

    expect( mockMeshData.length ).toBe( mesh_count );
    expect( mockMeshGlenvs[mockMeshGlenvs.length - 1] ).toBe( glenv_b );
    expect( lastCloudAmount() ).toBe( CLOUD_AMOUNT );

    // 次の読込みでメッシュを作り直すと、old_image が書き込んだ雲量が to 側に出る
    await visualizer.loadFrom( document.createElement( "canvas" ) );
    expect( lastCloudAmount( CLOUD_TO_OFFSET ) ).toBe( CLOUD_AMOUNT );
} );

test( "loadData that resolves after destroy() creates no mesh on the destroyed viewer", async () => {
    const visualizer = new CloudVisualizer( { from_image: document.createElement( "canvas" ) } );
    visualizer.init( { glenv: {} } );
    await settle();

    const old_image = new DeferredImageResource( 50 );
    visualizer.loadData( old_image );
    visualizer.destroy();
    const mesh_count = mockMeshData.length;

    old_image.respond();
    await settle();

    expect( mockMeshData.length ).toBe( mesh_count );
} );
