import WasmTool from "../../WasmTool";
import basis_factory from "../../wasm/basis_transcoder.js";
import basis_base64 from "../../wasm/basis_transcoder.wasm";
import { transcodeKtx2 } from "../../gltf/Ktx2Transcode";
import type TextureCompression from "../../gpu/TextureCompression";


interface BasisModule {
    initializeBasis(): void;
}

/** メインスレッドの Ktx2Transcoder (Ktx2WorkerPool.transcode) が送る要求 */
interface Request {
    id: number;
    bytes: Uint8Array;
    compression: TextureCompression | null;
}


let module_promise: Promise<BasisModule> | undefined;


function getModule(): Promise<BasisModule>
{
    if ( !module_promise ) {
        module_promise = WasmTool.createEmObjectByBese64( basis_base64, basis_factory )
            .then( basis => { ( basis as unknown as BasisModule ).initializeBasis(); return basis as unknown as BasisModule; } );
    }
    return module_promise;
}


// 失敗は message だけ返す (Error は構造化複製できるが、受け手は理由の文字列しか使わない)
self.addEventListener( "message", ( event: MessageEvent<Request> ) => { void handleRequest( event ); } );


async function handleRequest( event: MessageEvent<Request> ): Promise<void>
{
    const { id, bytes, compression } = event.data;
    try {
        const image = transcodeKtx2( await getModule(), bytes, compression );
        const buffer = image.data instanceof Uint8Array ? image.data.buffer : image.data;
        ( self as unknown as Worker ).postMessage( { id, image }, [ buffer as ArrayBuffer ] );
    }
    catch ( error ) {
        ( self as unknown as Worker ).postMessage( { id, error: error instanceof Error ? error.message : String( error ) } );
    }
}
