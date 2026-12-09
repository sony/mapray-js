import Fs from "node:fs";
import Path from "node:path";


// npm のパッケージに LICENSE と第三者のライセンスを同梱する。
//
// packages/mapray と packages/ui の prepack・postpack から呼ばれる (カレントディレクトリはパッケージ):
//
//   node ../../scripts/copy-license-files.mjs           ルートの LICENSE と third_party/LICENSES.md をコピーする
//   node ../../scripts/copy-license-files.mjs --clean   コピーを消す
//
// ソースのコメントが third_party/LICENSES.md を指すので、パッケージの中でも同じ相対パスに置く。

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const FILES = ["LICENSE", "third_party/LICENSES.md"];
const clean = process.argv.includes("--clean");

// リポジトリのルートで --clean すると元のファイルを消してしまう
if (Path.resolve(process.cwd()) === REPO_ROOT) {
    console.error("Run this script from a package directory, not the repository root.");
    process.exit(2);
}

for (const file of FILES) {
    const dst = Path.join(process.cwd(), file);
    if (clean) {
        Fs.rmSync(dst, { force: true });
    }
    else {
        Fs.mkdirSync(Path.dirname(dst), { recursive: true });
        Fs.copyFileSync(Path.join(REPO_ROOT, file), dst);
    }
}
if (clean) Fs.rmSync(Path.join(process.cwd(), "third_party"), { recursive: true, force: true });
