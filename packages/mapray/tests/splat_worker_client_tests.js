// jsdom に Worker は無いので、Worker と URL.createObjectURL を偽物に差し替え、要求の送り方・取り消し・失敗を確かめる

import SplatWorkerClient from "../dist/es/splat/SplatWorkerClient";
import { MaprayError } from "../dist/es/MaprayError";
import { flushMicrotasks } from "./helpers/async";


let workers;
let revoked;
let constructor_error;
let saved;

class FakeWorker {
    constructor( url ) {
        if ( constructor_error !== null ) throw constructor_error;
        this.url = url; this.posted = []; this.terminated = false; workers.push( this );
    }
    postMessage( message, transfer ) { this.posted.push( { message, transfer } ); }
    terminate() { this.terminated = true; }
    /** 最後に受けた要求に、成功の返事をする */
    reply( data ) { this.onmessage( { data: { id: this.lastId(), ok: true, data } } ); }
    /** 最後に受けた要求に、失敗の返事をする */
    replyError( error ) { this.onmessage( { data: { id: this.lastId(), ok: false, error } } ); }
    /** ワーカの異常終了を模す */
    crash( message ) { this.onerror( { message } ); }
    lastId() { return this.posted.at( -1 ).message.id; }
    /** 受けた要求の format の並び */
    formats() { return this.posted.map( p => p.message.format ); }
}

beforeEach( () => {
    workers = [];
    revoked = [];
    constructor_error = null;
    saved = { Worker: global.Worker, createObjectURL: global.URL.createObjectURL, revokeObjectURL: global.URL.revokeObjectURL };
    let num_urls = 0;
    global.Worker = FakeWorker;
    global.URL.createObjectURL = () => `blob:fake-${num_urls++}`;
    global.URL.revokeObjectURL = url => { revoked.push( url ); };
} );

afterEach( () => {
    global.Worker = saved.Worker;
    global.URL.createObjectURL = saved.createObjectURL;
    global.URL.revokeObjectURL = saved.revokeObjectURL;
} );


/** 要求を見分けるための、中身の無い読み込み */
function load( client, format, signal )
{
    const promise = client.load( format, new ArrayBuffer( 8 ), 3, signal );
    // 拒否を待たずに次の操作をしても、未処理の拒否にしない
    promise.catch( () => {} );
    return promise;
}

const DATA_A = { name: "a" };
const DATA_B = { name: "b" };
const DATA_C = { name: "c" };


describe( "SplatWorkerClient", () => {

    test( "sends one request at a time to one worker, in the order of the calls", async () => {
        const client = new SplatWorkerClient();
        const a = load( client, "ply" );
        const b = load( client, "spz" );
        const c = load( client, "glb" );
        expect( workers.length ).toBe( 1 );
        expect( workers[0].formats() ).toEqual( [ "ply" ] );

        workers[0].reply( DATA_A );
        await expect( a ).resolves.toBe( DATA_A );
        expect( workers[0].formats() ).toEqual( [ "ply", "spz" ] );
        workers[0].reply( DATA_B );
        await expect( b ).resolves.toBe( DATA_B );
        expect( workers[0].formats() ).toEqual( [ "ply", "spz", "glb" ] );
        workers[0].reply( DATA_C );
        await expect( c ).resolves.toBe( DATA_C );
        expect( workers.length ).toBe( 1 );
    } );

    test( "transfers the buffer to the worker", () => {
        const client = new SplatWorkerClient();
        const buffer = new ArrayBuffer( 8 );
        client.load( "ply", buffer, 3 );
        const { message, transfer } = workers[0].posted[0];
        expect( message.buffer ).toBe( buffer );
        expect( transfer ).toEqual( [ buffer ] );
    } );

    test( "rejects with the reason without starting a worker when the signal is already aborted", async () => {
        const client = new SplatWorkerClient();
        const controller = new AbortController();
        controller.abort( new Error( "gone" ) );
        await expect( load( client, "ply", controller.signal ) ).rejects.toThrow( "gone" );
        expect( workers.length ).toBe( 0 );
    } );

    test( "rejects a waiting request when it is aborted and never sends it", async () => {
        const client = new SplatWorkerClient();
        const controller = new AbortController();
        const a = load( client, "ply" );
        const b = load( client, "spz", controller.signal );
        const c = load( client, "glb" );

        controller.abort( new Error( "gone" ) );
        await expect( b ).rejects.toThrow( "gone" );
        workers[0].reply( DATA_A );
        await a;
        expect( workers[0].formats() ).toEqual( [ "ply", "glb" ] );
        workers[0].reply( DATA_B );
        await expect( c ).resolves.toBe( DATA_B );
    } );

    test( "rejects the running request at once when it is aborted, drops its reply, then sends the next", async () => {
        const client = new SplatWorkerClient();
        const controller = new AbortController();
        const a = load( client, "ply", controller.signal );
        const b = load( client, "spz" );

        controller.abort( new Error( "gone" ) );
        await expect( a ).rejects.toThrow( "gone" );
        // worker は読み続けているので、返事が来るまで次を送らない
        expect( workers[0].formats() ).toEqual( [ "ply" ] );

        workers[0].reply( DATA_A );
        expect( workers[0].formats() ).toEqual( [ "ply", "spz" ] );
        workers[0].reply( DATA_B );
        await expect( b ).resolves.toBe( DATA_B );
    } );

    test( "keeps the result when the signal is aborted after the reply", async () => {
        const client = new SplatWorkerClient();
        const controller = new AbortController();
        const a = load( client, "ply", controller.signal );
        workers[0].reply( DATA_A );
        controller.abort( new Error( "gone" ) );
        await expect( a ).resolves.toBe( DATA_A );
    } );

    test( "ignores a reply whose id is not the running request", async () => {
        const client = new SplatWorkerClient();
        const a = load( client, "ply" );
        workers[0].onmessage( { data: { id: workers[0].lastId() + 100, ok: true, data: DATA_B } } );
        workers[0].reply( DATA_A );
        await expect( a ).resolves.toBe( DATA_A );
    } );

    test( "rejects with a MaprayError from an error reply, then sends the next", async () => {
        const client = new SplatWorkerClient();
        const a = load( client, "spz" );
        const b = load( client, "ply" );
        workers[0].replyError( { code: "parse_error", message: "bad header", feature: "SPZ" } );
        await expect( a ).rejects.toThrow( MaprayError );
        await expect( a ).rejects.toThrow( expect.objectContaining( { code: "parse_error", message: "bad header", feature: "SPZ" } ) );
        workers[0].reply( DATA_B );
        await expect( b ).resolves.toBe( DATA_B );
    } );

    test( "fails the running and waiting requests when the worker errors, and starts a new worker for the next load", async () => {
        const client = new SplatWorkerClient();
        const a = load( client, "ply" );
        const b = load( client, "spz" );
        workers[0].crash( "SyntaxError" );

        for ( const promise of [ a, b ] ) {
            await expect( promise ).rejects.toThrow( expect.objectContaining( { code: "missing_capability", feature: "Worker" } ) );
        }
        await expect( a ).rejects.toThrow( /SyntaxError/ );
        expect( workers[0].terminated ).toBe( true );
        expect( revoked ).toEqual( [ workers[0].url ] );

        const c = load( client, "glb" );
        expect( workers.length ).toBe( 2 );
        expect( workers[1].formats() ).toEqual( [ "glb" ] );
        workers[1].reply( DATA_A );
        await expect( c ).resolves.toBe( DATA_A );
    } );

    test( "rejects instead of throwing when the worker cannot be created, and tries again on the next load", async () => {
        const client = new SplatWorkerClient();
        constructor_error = new Error( "blocked by CSP" );
        const a = load( client, "ply" );
        const b = load( client, "spz" );
        await expect( a ).rejects.toThrow( "blocked by CSP" );
        await expect( b ).rejects.toThrow( "blocked by CSP" );

        constructor_error = null;
        const c = load( client, "glb" );
        workers[0].reply( DATA_A );
        await expect( c ).resolves.toBe( DATA_A );
    } );

    test( "fails the running and waiting requests on terminate", async () => {
        const client = new SplatWorkerClient();
        const a = load( client, "ply" );
        const b = load( client, "spz" );
        client.terminate();
        for ( const promise of [ a, b ] ) {
            await expect( promise ).rejects.toThrow( expect.objectContaining( { code: "missing_capability", feature: "Worker" } ) );
        }
        expect( workers[0].terminated ).toBe( true );
        expect( revoked ).toEqual( [ workers[0].url ] );
    } );

    test( "stops listening to the signal once the request is settled", async () => {
        const client = new SplatWorkerClient();
        const controller = new AbortController();
        const remove = jest.spyOn( controller.signal, "removeEventListener" );
        const a = load( client, "ply", controller.signal );
        workers[0].reply( DATA_A );
        await a;
        await flushMicrotasks();
        expect( remove ).toHaveBeenCalledWith( "abort", expect.any( Function ) );
    } );

} );
