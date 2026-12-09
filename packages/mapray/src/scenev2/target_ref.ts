/**
 * Scene ファイル v2 のターゲット参照
 * @module
 */
export interface TargetRef {
    target: string;
    pointer: string[];
}

/** `"<id>#/<パス>"` を解析する。エスケープは扱わない。不正な書式は例外にする。 */
export function parseTargetRef(ref: unknown): TargetRef {
    if (typeof ref !== "string") {
        throw new Error("target reference must be a string");
    }
    const fail = (reason: string): never => {
        throw new Error("invalid target reference (" + reason + "): " + ref);
    };
    const index = ref.indexOf("#");
    if (index < 0) return fail("missing '#'");
    const target = ref.slice(0, index);
    if (target.length === 0) return fail("empty id");
    if (target.includes("/")) return fail("dataset entity ids are not supported");
    const text = ref.slice(index + 1);
    if (!text.startsWith("/")) return fail("pointer must start with '/'");
    if (text.includes("#")) return fail("multiple '#' separators");
    const pointer = text.slice(1).split("/");
    if (pointer.some(segment => segment.length === 0)) return fail("empty pointer segment");
    return { target, pointer };
}
