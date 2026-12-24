import terser from '@rollup/plugin-terser'
import { LICENSE_BANNER } from '../../scripts/license-banner.mjs'
import babel from '@rollup/plugin-babel'
import { string } from 'rollup-plugin-string'
import resolve from '@rollup/plugin-node-resolve'
import commonjs from '@rollup/plugin-commonjs'
import strip from '@rollup/plugin-strip';
import { base64 } from 'rollup-plugin-base64';
import typescript from 'rollup-plugin-typescript2';
import fs from 'node:fs';
import replace from '@rollup/plugin-replace';


const {BUILD, MINIFY, TARGETS} = process.env;
const production = BUILD === 'production';
const minified = MINIFY === 'true';
const targets = ((TARGETS && TARGETS.length > 0) ? TARGETS : "es:umd").split(":");
const extensions = ['**/*.vert', '**/*.frag', '**/*.glsl', '**/*.wgsl', '**/*.svg', 'src/worker/dist/**'];
const outdir = "dist/";
const outputFileUMD= umdBuildType(production, minified);
const packageJson = JSON.parse( fs.readFileSync( "./package.json", "utf8" ) );

const MAPRAY_JS_VERSION = (
  // 環境変数で指定された値
  typeof process.env["MAPRAY_JS_VERSION"] === "string" &&　process.env["MAPRAY_JS_VERSION"].length > 0 ? process.env["MAPRAY_JS_VERSION"]:
  // package.json の値
  packageJson.version
);

const strip_option = (
    production ?
    {
        include: '**/*.(ts|js)',
        debugger: false,
        functions: [ 'console.assert', 'cfa_assert' ],
        labels: [ 'ASSERT', 'DEBUG' ],
        sourceMap: true,
    }:
    {
        include: '**/*.(ts|js)',
        debugger: false,
        functions: [],
        labels: [],
        sourceMap: false,
    }
);

function umdBuildType(isProd, minified) {
  if (isProd) {
    if (minified) {
      return outdir + 'umd/mapray.min.js';
    }
    return outdir + 'umd/mapray.js';
  }

  return outdir + 'umd/mapray-dev.js'
}

console.log("production:" + production);
console.log("minify:" + minified);
console.log("targets:" + targets.join(","));


// Emscripten のグルーは import.meta.url を読む。UMD では import.meta が使えず、Jest も dist/es を Babel で CommonJS にして読むので構文エラーになる。
const wasmGlueImportMeta = () => replace({
  include: 'src/wasm/*.js',
  values: { 'import.meta.url': 'self.location.href' },
  preventAssignment: true
});


// draco_decoder.js は最上位の this をグローバルとして読む。ES モジュール既定の undefined だと警告が出るので、このファイルだけ globalThis にする。
const moduleContext = id => id.endsWith('/wasm/draco_decoder.js') ? 'globalThis' : undefined;


const defs = {
  es: {
    // 単体テストと browser-test のフィクスチャが dist/es/gpu のモジュールを直接読み込む。
    input: ['src/mapray.ts', 'src/gpu/index.ts', 'src/gpu/webgl2/index.ts', 'src/gpu/webgpu/index.ts'],
    output: {
      dir: outdir + 'es/',
      format: 'es',
      indent: false,
      sourcemap: production ? true : 'inline',
      preserveModules: true,
      preserveModulesRoot: 'src'
    },
    external: [
        'mapbox-gl/dist/style-spec/index.es.js',
        'localforage/src/localforage.js',
        'tslib',
    ],
    moduleContext,
    plugins: [
      replace({
        'MAPRAY_JS_VERSION': `"${MAPRAY_JS_VERSION}"`,
        delimiters: ['"', '"'],
        preventAssignment: true
      }),
      wasmGlueImportMeta(),
      resolve(),
      base64({
        include: '**/*.wasm'
      }),
      string({
        include: extensions
      }),
      typescript({
        useTsconfigDeclarationDir: true,
        tsconfig: './tsconfig.json',
        include: ['**/*.ts', '**/*.tsx'],
        tsconfigOverride: {
          compilerOptions: {
            outDir: outdir + 'es/',
            declarationDir: outdir + 'es/@types',
          }
        }
      }),
      strip(strip_option),
      minified ? terser() : false
    ]
  },
  umd: {
    input: 'src/index.ts',
    output: {
      file: outputFileUMD,
      format: 'umd',
      name: 'mapray',
      banner: LICENSE_BANNER,
      exports: 'named',
      indent: false,
      sourcemap: production ? true : 'inline'
    },
    moduleContext,
    plugins: [
      replace({
        'MAPRAY_JS_VERSION': `"${MAPRAY_JS_VERSION}"`,
        delimiters: ['"', '"'],
        preventAssignment: true
      }),
      wasmGlueImportMeta(),
      resolve(),
      // worker バンドルは string プラグインの対象なので commonjs に通さない。通すと Draco グルーの global 参照が変換され、ビルドが落ちる。
      commonjs({
        exclude: 'src/worker/**'
      }),
      base64({
        include: '**/*.wasm'
      }),
      string({
        include: extensions
      }),
      typescript({
        tsconfig: './tsconfig.json',
        useTsconfigDeclarationDir: true,
        include: ['**/*.ts', '**/*.tsx'],
        tsconfigOverride: {
          compilerOptions: {
            outDir: outdir + 'umd/',
            declarationDir: outdir + 'umd/@types',
          }
        }
      }),
      strip(strip_option),
      babel( {
        // UMD targets WebGL-capable browsers; do not inject core-js (same as ES build).
        babelrc: false,
        configFile: false,
        exclude: 'node_modules/**',
        babelHelpers: 'bundled',
        presets: [
          [
            '@babel/preset-env',
            {
              targets: '> 0.25%, not dead',
            },
          ],
        ],
        extensions: ['.js', '.ts'],
      } ),
      minified ? terser() : false
    ]
  }
}


// Only items specified with targets will be exported
export default targets.map(target => defs[target]);
