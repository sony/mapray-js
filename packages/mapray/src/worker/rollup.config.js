import typescript from "rollup-plugin-typescript2";
import terser from "@rollup/plugin-terser";
import resolve from "@rollup/plugin-node-resolve";

const mapray_3dtiles_out_dir = "./dist/3dtiles/";
const mapray_ktx2_out_dir = "./dist/ktx2/";

/**
 * wasm を worker バンドルに入れず、ホスト (メインスレッド) が Blob の先頭で
 * 与えたグローバルから読む。
 *
 * この worker バンドルは文字列として main バンドルに埋め込まれるので、
 * ここで base64 を取り込むと同じ 372KB が main バンドル内に 2 本入る。
 * バイト列の出所は main バンドル側の 1 本 (src/3dtiles/MeshWorkerPool.ts と
 * src/gltf/Ktx2Transcoder.js が import している src/wasm/*.wasm) だけにする。
 *
 * グローバル名は src/3dtiles/MeshWorkerPool.ts と src/gltf/Ktx2Transcoder.js が Blob の先頭に
 * 書き込む名前と対。片方だけ変えると worker 側の初期化が失敗する。
 */
const WASM_HOST_GLOBALS = {
    "draco_decoder.wasm": "__mapray_draco_wasm_base64",
    "bc1.wasm":           "__mapray_bc1_wasm_base64",
    "etc2.wasm":          "__mapray_etc2_wasm_base64",
    "basis_transcoder.wasm": "__mapray_basis_wasm_base64",
};

const wasmFromHost = () => {
    const prefix = "\0mapray:wasm-from-host:";
    return {
        name: "wasm-from-host",
        resolveId( source ) {
            if ( !source.endsWith( ".wasm" ) ) return null;
            const name = source.split( "/" ).pop();
            if ( !( name in WASM_HOST_GLOBALS ) ) {
                throw new Error( `wasm-from-host: ${name} has no host global (add it to WASM_HOST_GLOBALS)` );
            }
            return prefix + name;
        },
        load( id ) {
            if ( !id.startsWith( prefix ) ) return null;
            return `export default self.${WASM_HOST_GLOBALS[id.slice( prefix.length )]};`;
        },
    };
};

const tiles3D = () => {
    return {
        input: "./3dtiles/MeshLoader.ts",
        output: {
            dir: mapray_3dtiles_out_dir,
            format: "es",
        },
        external: [
            "@mapray/mapray-js",
            "@mapray/ui",
        ],
        // Draco グルーは最上位の `this` をグローバルとして読む素のスクリプト。
        // ES モジュール既定の undefined に書き換えさせない
        moduleContext: id => id.endsWith( "/wasm/draco_decoder.js" ) ? "globalThis" : undefined,
        plugins: [
            resolve(),
            wasmFromHost(),
            typescript( {
                tsconfig: "./tsconfig.json",
                include: [ "**/*.ts", "**/*.tsx" ],
                tsconfigOverride: {
                    compilerOptions: {
                        outDir: mapray_3dtiles_out_dir,
                    }
                }
            } ),
            terser( {
                compress: {
                    unused: false,
                    collapse_vars: false,
                },
                output: {
                    comments: false,
                },
            } ),
        ],
    };
};

/** KHR_texture_basisu の変換 (src/gltf/Ktx2Transcoder.js が Blob にして起動する) */
const ktx2 = () => {
    return {
        input: "./ktx2/Ktx2Worker.ts",
        output: {
            dir: mapray_ktx2_out_dir,
            format: "es",
        },
        plugins: [
            resolve(),
            wasmFromHost(),
            typescript( {
                tsconfig: "./tsconfig.json",
                include: [ "**/*.ts", "**/*.tsx" ],
                tsconfigOverride: {
                    compilerOptions: {
                        outDir: mapray_ktx2_out_dir,
                    }
                }
            } ),
            terser( {
                compress: {
                    unused: false,
                    collapse_vars: false,
                },
                output: {
                    comments: false,
                },
            } ),
        ],
    };
};

export default [tiles3D(), ktx2()];
