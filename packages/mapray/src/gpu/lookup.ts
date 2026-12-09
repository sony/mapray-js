/**
 * 対応表のルックアップ
 *
 * @internal
 */


/**
 * 表から `key` の値を取得する
 *
 * @param table - 対応表
 * @param key   - キー
 * @param what  - エラーメッセージに含めるキーの種類
 *
 * @throws Error
 * 表に `key` が無いとき
 */
export function lookup<T>( table: { readonly [key: string]: T }, key: string, what: string ): T
{
    const value = table[key];
    if ( value === undefined ) {
        throw new Error( `mapray: unmapped ${what}: ${key}` );
    }
    return value;
}
