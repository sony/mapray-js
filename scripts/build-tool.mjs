import { spawnSync } from "node:child_process";
import fs from "node:fs";
import Path from "node:path";


const IS_WINDOWS = process.platform === "win32";
const POWER_SHELL_PATH = "C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe";
const ROLLUP_PATH = "./node_modules/.bin/rollup";
const POST_CSS_PATH = "./node_modules/.bin/postcss";
const TYPESCRIPT2_CACHE_DIR = "./node_modules/.cache/rollup-plugin-typescript2";
const DEFAULT_TARGETS = ["es", "umd"];


/**
 * This is a helper class for building a Rollup project.
 */
export class RollupProject {

    constructor(name) {
        this.name = name;
        this.buildCount = 0;
        this.console = new DecoratedConsoleLogger(name);

        this.rollupPath = ROLLUP_PATH;
        this.postCssPath = POST_CSS_PATH;
        this.typescript2CacheDir = TYPESCRIPT2_CACHE_DIR;
        this.distDir = "./dist";
        this.srcDir = "./src";

        this._funcsMap = {};
    }


    on(type, func) {
        const funcs = this._funcsMap[type] ?? (this._funcsMap[type] = []);
        funcs.push(func);
    }

    off(type, func) {
        const funcs = this._funcsMap[type];
        if (!funcs) return;
        const index = funcs.indexOf(func);
        if (index === -1) return;
        funcs.splice(index, 1);
    }

    _getFuncs(type) {
        return this._funcsMap[type] ?? [];
    }


    clean(option={}) {
        const { typescript2CacheDir, distDir } = this;

        if (option.showLog ?? true) {
            this.console.log(`Clean`);
        }

        this._updateInfo({
            status: -2,
            stdout: "Not Started",
            stderr: "",
        });

        // Remove Cache
        if ( fs.existsSync( typescript2CacheDir ) ) {
            this.console.darkLog( "Removed Typescript2 Cache Dir" );
            fs.rmSync( this.typescript2CacheDir, { recursive: true, force: true } );
        }

        if ( fs.existsSync( distDir ) ) {
            this.console.darkLog( "Removed Dist Dir" );
            fs.rmSync( this.distDir, { recursive: true, force: true } );
        }
    }


    execPostCss(srcPath, outPath) {
        const cssResult = spawnSync( this.postCssPath,
            [
                "-o", outPath,
                srcPath,
            ],
            IS_WINDOWS ? { shell: POWER_SHELL_PATH } :
            /*        */ {}
        );
        if (cssResult.status !== 0) throw cssResult.error ?? new Error("Failed Post CSS");
    }


    build(options={}) {
        const {
            mode,    // "min" | "prod" | "devel" | undefined
            targets, // ("es" | "umd")[] | undefined
        } = options;
        let exitStatus = 0;
        try {
            this.console.log(`Building (${this.buildCount})...`);
            const start = new Date();

            if ( fs.existsSync( "build-info.json" ) ) {
                this._updateInfo({
                    status: -1,
                    stdout: "Building...",
                    stderr: "",
                });
            }

            this._getFuncs("before-build").forEach(func => func(this));

            const env = (
                mode === "min"    ? { BUILD: "production", MINIFY: true  }:
                mode === "prod"   ? { BUILD: "production", MINIFY: false }:
                /*   === "devel" */ { BUILD: "dev",        MINIFY: false }
            );
            // 1 つの rollup プロセスで続けて作ると、先に作った target のメモリが解放されずに残り、
            // 既定のヒープ (約 2GB) を超える
            const targetList = (targets && targets.length > 0) ? targets : DEFAULT_TARGETS;
            let status = 0;
            let stdout = "";
            let stderr = "";
            for ( const target of targetList ) {
                const result = spawnSync( this.rollupPath,
                    [
                        "-c",
                        "--environment", Object.entries( { ...env, TARGETS: target } ).map(([key, value]) => `${key}:${value}`).join(",")
                    ],
                    IS_WINDOWS ? { shell: POWER_SHELL_PATH } :
                    /*        */ {}
                );
                stdout += result.stdout.toString();
                stderr += result.stderr.toString();
                status = result.status ?? 1;
                if ( status !== 0 ) break;
            }

            this._getFuncs("after-build").forEach(func => func(this));

            const end = new Date();
            const duration = (end.getTime() - start.getTime());

            const info = this._updateInfo({
                status,
                start, end, duration,
                stdout,
                stderr,
            });

            console.log(
                info.stdout + "\n" +
                info.stderr + "\n"
            );
            this.console.log((status === 0 ? "Success" : "Error") + ` ${end.toLocaleString()} (${Math.floor(duration/1000)}s)`);
            exitStatus = status;
        }
        catch( exc ) {
            console.log( exc );
            this._updateInfo({ status: 1, stdout: "", stderr: String(exc) });
            exitStatus = 1;
        }
        this.buildCount++;
        return exitStatus;
    }


    watch(options={}) {
        const {
            Chokidar,     // object:   Chokidar instance
            dependencies, // string[]: list of dependency projects (relative path)
            mode,         // "min" | "prod" | "devel" | undefined
            targets,      // ("es" | "umd")[] | undefined
            silent,
        } = options;

        const buildInfoMap = {};
        for ( const dependency of dependencies ?? [] ) {
            const path = Path.join(dependency, "build-info.json");
            buildInfoMap[path] = this._readInfo(path);
        }
        const monitorPaths = [
            this.srcDir,
            ...Object.keys(buildInfoMap),
        ];
        const eventEmitter = new CoalescingEventEmitter({
                onEmit: events => {
                    this.build({ mode, targets });
                },
                time_window: 100,
        });
        (Chokidar.watch(monitorPaths, {
                ignored: new RegExp(".DS_Store"),
            })
            .on("all", (event, path) => {
                if (this.buildCount > 0) {
                    this.console.darkLog("file changed: " + path);
                }
                if (path in buildInfoMap) {
                    // this.clean({ showLog: false });
                    if (fs.existsSync(path)) {
                        for (let i=0; ; i++) {
                            try { buildInfoMap[path] = this._readInfo(path); break; } catch (err) {}
                            if ( i > 10 ) {
                                buildInfoMap[path] = { status: -1 };
                                break;
                            }
                        }
                    }
                    else {
                        buildInfoMap[path] = { status: -1 };
                    }
                }
                for (const [pkg, info] of Object.entries(buildInfoMap)) {
                    if (info.status === -2 || info.status === -1) {
                        // NotStarted or Building
                        return;
                    }
                    else if (info.status !== 0) {
                        if (!silent) {
                            console.log(info.stdout);
                            console.log(info.stderr);
                            console.log(`Error: ${info.name}`);
                        }
                        fs.writeFileSync("build-info.json", JSON.stringify(info, null, 4));
                        return;
                    }
                }
                eventEmitter.emit(path);
            })
        );
    }


    _readInfo(path) {
        return JSON.parse(fs.readFileSync(path));
    }


    _updateInfo(info) {
        if ( typeof info.status !== "number" ) throw new Error( "status field must be a number" );
        if ( typeof info.stdout !== "string" ) throw new Error( "stdout field must be a string" );
        if ( typeof info.stderr !== "string" ) throw new Error( "stderr field must be a string" );
        const actualInfo = {
            ...info,
            name: this.name,
        };
        fs.writeFileSync( "build-info.json", JSON.stringify( actualInfo, null, 4 ) );
        return actualInfo;
    }

}



class CoalescingEventEmitter {

    constructor(options={}) {
        const {
            onEmit,   // callback invoked for a single event or a sequence of events within a short time window.
            time_window, // the coalescing time window
        } = options;
        this.onEmit = onEmit;
        this.time_window = time_window ?? 1000;
        this.currentTimeoutID = undefined;
        this.events = [];
    }

    _onEmit() {
        this.onEmit(this.events);
        this.events = [];
    }

    emit(event) {
        this.events.push(event);
        if (this.currentTimeoutID) {
            clearTimeout(this.currentTimeoutID);
        }
        this.currentTimeoutID = setTimeout(() => {
            this.currentTimeoutID = undefined;
            this._onEmit();
        }, this.time_window);
    }

}



export class DecoratedConsoleLogger {

    constructor(name) {
        this.name = name;
    }

    /**
     * log to the console in a dark color
     */
    darkLog(text) {
        console.log(color(BLACK, GRAY, " " + this.name + " ") + color(GRAY, null, " >> " + text));
    }

    /**
     * log to the console prefixed with the name
     */
    log(text) {
        console.log(color(BLACK, MAPRAY_BLUE, " " + this.name + " ") + " >> " + text);
    }

}


const BLACK = "016";
const GRAY = "236";
const MAPRAY_BLUE = "039";
const RESET = "\u001b[0m";
const fg = color => `\u001b[38;5;${color}m`;
const bg = color => `\u001b[48;5;${color}m`;
const color = (fgc, bgc, text) => ((fgc ? fg(fgc) : "") + (bgc ? bg(bgc) : "") + text + RESET);
