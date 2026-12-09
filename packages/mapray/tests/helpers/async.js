/**
 * マイクロタスクキューを数ティック回し、解決済みの Promise に連なる then / catch を実行させる。
 *
 * 1 ティックで足りるとは限らない。async 関数の中で await を挟むと、その段数ぶん
 * then / catch のハンドラに届くまでのティックが増える。
 */
export async function flushMicrotasks( ticks = 10 )
{
    for ( let i = 0; i < ticks; ++i ) {
        await Promise.resolve();
    }
}

/** Promise の解決・拒否のタイミングをテストから制御する。 */
export function createDeferred()
{
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
