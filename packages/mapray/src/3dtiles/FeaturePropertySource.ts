import { styleVector } from "./style/Tiles3DStyleExpression";


/** feature 1 つ分のプロパティ (プロパティ名 → 値) */
export type FeatureProperties = Record<string, unknown>;


/**
 * feature ID からプロパティの行を引く属性の出どころ
 * (EXT_structural_metadata の propertyTable、b3dm の Batch Table)。
 *
 * @internal
 */
export interface FeaturePropertySource {

    /** 行数 (feature 数) */
    readonly row_count: number;

    /**
     * feature ID の行を取得する。
     *
     * 0 以上 {@link row_count} 未満の整数でない ID は undefined。
     * 行の中のベクトル値は呼び出しごとに新しい配列 (呼び出し側の書き換えが出どころへ届かない)。
     */
    getFeatureProperties( feature_id: number ): FeatureProperties | undefined;

}


/** `feature_id` が 0 以上 `row_count` 未満の整数か */
export function isFeatureRow( feature_id: number, row_count: number ): boolean
{
    return Number.isInteger( feature_id ) && feature_id >= 0 && feature_id < row_count;
}


/** 配列なら複製してスタイル式のベクトルの印を付ける。noData で undefined になった値はそのまま */
export function toStyleVector( value: unknown ): unknown
{
    return Array.isArray( value ) ? styleVector( ( value as number[] ).slice() ) : value;
}


/** 行にプロパティを置く。"__proto__" も own property として置き、プロトタイプは差し替えない */
export function setFeatureProperty( row: FeatureProperties, name: string, value: unknown ): void
{
    if ( name === "__proto__" ) {
        Object.defineProperty( row, name, { value, enumerable: true, writable: true, configurable: true } );
    }
    else {
        row[name] = value;
    }
}
