import { cfa_assert } from "./util/assertion";

/**
 * Mapray JS バージョン
 */
export const MAPRAY_JS_VERSION = "MAPRAY_JS_VERSION";

// rollup の replace で "MAPRAY_JS_VERSION" が実バージョンへ置換されるため、
// ビルド時は両辺のリテラル型が重ならず TS2367 になる
// @ts-ignore
cfa_assert( MAPRAY_JS_VERSION !== 'MAPRAY_JS_VERSION', "MAPRAY_JS_VERSION wasn't replaced.\nPlease check rollup config." );
