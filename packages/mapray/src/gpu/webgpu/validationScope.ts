/**
 * `body` を WebGPU の検証のエラースコープの中で呼び、`body` が投げても必ずスコープを閉じる
 *
 * 例外でスコープが閉じられずに残ると、以後の検証エラーがすべてそこに吸われて報告されなくなる。
 *
 * @param device - スコープを開くデバイス
 * @param body   - スコープの中で呼ぶ処理。戻り値をそのまま返す
 * @param done   - スコープの結果を受け取る。検証エラーの文 (無ければ `null`) に解決する。`body` が投げても呼ぶ。
 *                 スコープが既に閉じられていた (呼び手より内側で `popErrorScope` が多く呼ばれた) ときも `null`
 *
 * @internal
 */
export function captureValidation<T>( device: GPUDevice, body: () => T, done: ( validation: Promise<string | null> ) => void ): T
{
    device.pushErrorScope( "validation" );
    try {
        return body();
    }
    finally {
        done( device.popErrorScope().then( error => error?.message ?? null, () => null ) );
    }
}
