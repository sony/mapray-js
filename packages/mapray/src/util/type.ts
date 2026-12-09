// 注意: この型は EnumType の定義本体で参照されるため、内部専用タグを付けてはならない。
// 付けると stripInternal により d.ts から宣言だけが消え、EnumType が未定義の型を
// 参照する壊れた d.ts になる。

/**
 * Get a union type of object values
 */
type ValueOf<T extends object> = T[keyof T];


/**
 * Enum を定義します。
 * @see {@link EnumType}
 * @internal
 */
export function Enum<const T extends object>( defs: T ): T
{
    // 変更不可
    return Object.freeze( defs );
}


/**
 * Enum のユニオン型を定義します
 * @see {@link Enum}
 */
export type EnumType<T extends object> = ValueOf<T>;
