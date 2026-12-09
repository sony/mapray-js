/**
 * 固定シードの線形合同法（glibc の定数）で [0, 1) の値を返す生成器を作る。
 * 落ちたときに同じ入力を再現できるよう、Math.random() の代わりに使う。
 */
export function createSeededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return state / 4294967296;
    };
}
