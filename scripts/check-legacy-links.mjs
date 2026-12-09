import { spawnSync } from "node:child_process";
import Path from "node:path";


// TypeDoc は [[...]] をリンクとして扱わず警告も出さないため、TypeDoc とは別に検査する。

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const PATTERN = "\\[\\[[A-Za-z_$][A-Za-z0-9_$.#]*(\\]\\]|[ |])";
const PATHSPECS = [
    "meta-info.ts",
    "packages/*/src/**",
    ":!packages/mapray/src/wasm/**",
];


const result = spawnSync("git", ["grep", "-nE", PATTERN, "--", ...PATHSPECS], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: Infinity,
    stdio: ["ignore", "pipe", "inherit"],
});

// process.exit() はパイプへの未送出の出力を捨てるため、終了コードは process.exitCode で返す。
if (result.error) {
    console.error(`Failed to run git grep: ${result.error.message}`);
    process.exitCode = 2;
}
else if (result.status === null) {
    console.error(`git grep was terminated by ${result.signal}`);
    process.exitCode = 2;
}
// git grep は一致がないと 1 を返すので、2 以上 (git 自体のエラー) だけを失敗とする。
else if (result.status >= 2) {
    console.error(`git grep failed with exit code ${result.status}`);
    process.exitCode = result.status;
}
else {
    const lines = result.stdout.split("\n").filter(line => line !== "");

    if (lines.length > 0) {
        console.log(lines.join("\n"));
        console.error(`Found ${lines.length} line(s) with legacy [[...]] links in TSDoc comments. Use {@link ...} instead.`);
        process.exitCode = 1;
    }
}
