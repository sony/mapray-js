// jest は babel で型を落とすので型の不整合を検知できない。生成済みの型定義 (dist/es/@types) に tsc を実際に走らせる
import { execFileSync } from "child_process";
import { existsSync } from "fs";
import path from "path";

const ROOT = path.resolve( __dirname, ".." );
const TSCONFIG = path.join( ROOT, "tests", "typing", "tsconfig.json" );

/** `.bin/tsc` は Windows では直接起動できないシェル用の shim なので、TypeScript 本体の JS を Node で実行する */
const TSC = require.resolve( "typescript/bin/tsc" );


test( "the documented public API usage compiles against the generated type definitions", () => {
    // dist/es/@types が無いと型ではなく解決エラーになるので、前提を先に確かめる
    expect( existsSync( path.join( ROOT, "dist", "es", "@types", "mapray.d.ts" ) ) ).toBe( true );

    let output = "";
    let failed = false;
    try {
        execFileSync( process.execPath, [ TSC, "-p", TSCONFIG ], { encoding: "utf8", stdio: "pipe" } );
    }
    catch ( error ) {
        failed = true;
        output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    }
    // 起動に失敗した・強制終了された tsc は何も出力しないので、出力だけでなく失敗したかも見る
    expect( { failed, output } ).toEqual( { failed: false, output: "" } );
}, 120000 );
