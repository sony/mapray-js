import WasmTool from "../WasmTool";
import draco_factory from "../wasm/draco_decoder.js";
import draco_base64 from "../wasm/draco_decoder.wasm";


// 同梱 wasm から生成する (CDN に行かない)。コンパイルはページで 1 回。
let draco_module_promise = undefined;


/**
 * Draco ローダー
 */
class DracoModuleLoader
{

    /**
     * Draco モジュール読み込み
     *
     * 生成に失敗したときは reject する。失敗した Promise はそのまま保持して
     * 以降の load() も同じ理由で即座に失敗させる (タイル毎に再生成を試みても
     * 同じ wasm なので必ず同じ結果になる)。
     */
    load()
    {
        if ( draco_module_promise === undefined ) {
            draco_module_promise = WasmTool.createEmObjectByBese64( draco_base64, draco_factory );
        }

        return draco_module_promise;
    }

}


export default DracoModuleLoader;
