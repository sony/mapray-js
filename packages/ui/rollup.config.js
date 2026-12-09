import terser from '@rollup/plugin-terser'
import { LICENSE_BANNER } from '../../scripts/license-banner.mjs'
import babel from '@rollup/plugin-babel'
import resolve from '@rollup/plugin-node-resolve'
import commonjs from '@rollup/plugin-commonjs'
import typescript from 'rollup-plugin-typescript2';


const {BUILD, MINIFY, TARGETS} = process.env;
const production = BUILD === 'production';
const minified = MINIFY === 'true';
const targets = ((TARGETS && TARGETS.length > 0) ? TARGETS : "es:umd").split(":");
var outdir = "dist/";
const outputFileUMD= umdBuildType(production, minified);

function umdBuildType(isProd, minified) {
  if (isProd) {
    if (minified) {
      return outdir + 'umd/maprayui.min.js';
    }
    return outdir + 'umd/maprayui.js';
  }

  return outdir + 'umd/maprayui-dev.js'
}


const defs = {
  es: {
    input: 'src/maprayui.ts',
    output: {
      dir: outdir + 'es/',
      format: 'es',
      indent: false,
      sourcemap: production ? true : 'inline',
      preserveModules: true,
      preserveModulesRoot: 'src'
    },
    external: [
      'tslib',
      '@mapray/mapray-js',
    ],
    plugins: [
      resolve(),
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
      minified ? terser() : false
    ]
  },
  umd: {
    input: 'src/index.ts',
    output: {
      file: outputFileUMD,
      format: 'umd',
      name: 'maprayui',
      banner: LICENSE_BANNER,
      exports: 'named',
      indent: false,
      sourcemap: production ? true : 'inline'
    },
    external: [
      '@mapray/mapray-js'
    ],
    plugins: [
      resolve(),
      commonjs(),
      typescript({
        useTsconfigDeclarationDir: true,
        tsconfig: './tsconfig.json',
        include: ['**/*.ts', '**/*.tsx'],
        tsconfigOverride: {
          compilerOptions: {
            outDir: outdir + 'umd/',
            declarationDir: outdir + 'umd/@types',
          }
        }
      }),
      babel( {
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
