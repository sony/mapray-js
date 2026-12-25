// splat の読み込み worker とやり取りするメッセージの型。
// 先頭の doc コメントで内部扱いにすると、直後の import ごと型定義から消え、MaprayError が解決できなくなる

import type { MaprayError } from "../MaprayError";
import type { SplatData } from "./SplatData";


/** 読めるファイル形式 */
export type SplatFileFormat = "ply" | "spz" | "glb";


/** worker への要求 */
export interface SplatLoadRequest {

    /** 応答と対応づける番号 */
    id: number;

    format: SplatFileFormat;

    /** ファイル全体。worker へ移す */
    buffer: ArrayBuffer;

    /** 読む SH の次数の上限 */
    max_sh_degree: number;

}


/** worker からの応答 */
export type SplatLoadResponse =
    { id: number, ok: true,  data: SplatData } |
    { id: number, ok: false, error: MaprayError.Plain };
