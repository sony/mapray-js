/**
 * 点群の compute ラスタで、書く側 (compute) と読む側 (resolve・リプロジェクション) が共有する量子化とタイルの定数
 *
 * WGSL へは {@link wgsl} が出す宣言で渡す。シェーダごとに数値を書くと、片方だけ変えたときにエラーにならずに絵がずれる。
 * 何も import しないのは、`PointCloudMaterial` がモジュールの評価時にこの宣言を WGSL の文字列へ埋め込むため
 * (循環 import だと評価の順で値がまだ無いことがある)。
 *
 * @internal
 */
namespace PointCloudComputeConstants {


/** 深度の量子化。`depth24plus` と同じ 24 bit。0 を「空」に空けるため、書く側は反転して詰める */
export const DEPTH_SCALE = 16777215;

/**
 * 大きさの量子化 [1/px]
 *
 * 大きさは属性 16 bit のうち 7 bit しか無い。1/16 px 刻みでは 7.94 px で飽和して
 * FLEXIBLE の上限 10 px を持てないので 1/8 px 刻み (上限 15.875 px)。
 */
export const SIZE_STEP = 8;

/** 中心の小数部の量子化 [1/px] */
export const FRAC_STEP = 16;

/**
 * タイルの一辺 [px]
 *
 * resolve は隣接 8 タイルを含む最大サイズから走査半径を出すので、`PointCloudComputePipeline.MAX_SCAN_RADIUS`
 * より大きくないと覆いうる点の中心が 9 タイルの外へ出て取りこぼす。
 */
export const TILE_SIZE = 16;


/**
 * 上の定数と反転深度の量子化を WGSL で返す。遠クリップ面では f32 の丸めで 24 bit を超えるため上限を設ける (`MAPRAY_PC_DEPTH_SCALE`・`MAPRAY_PC_SIZE_STEP`・`MAPRAY_PC_FRAC_STEP`・`MAPRAY_PC_TILE`)
 */
export function wgsl(): string
{
    return `const MAPRAY_PC_DEPTH_SCALE : f32 = ${f32( DEPTH_SCALE )};\n`
         + `const MAPRAY_PC_SIZE_STEP : f32 = ${f32( SIZE_STEP )};\n`
         + `const MAPRAY_PC_FRAC_STEP : f32 = ${f32( FRAC_STEP )};\n`
         + `const MAPRAY_PC_TILE : i32 = ${TILE_SIZE};\n`
         + `fn mapray_pc_reverse_depth( depth : f32 ) -> u32 {\n`
         + `    let quantized = min( u32( depth * MAPRAY_PC_DEPTH_SCALE + 0.5 ), ${DEPTH_SCALE}u );\n`
         + `    return ${DEPTH_SCALE}u - quantized;\n`
         + `}\n`;
}


function f32( value: number ): string
{
    return Number.isInteger( value ) ? `${value}.0` : String( value );
}


} // namespace PointCloudComputeConstants


export default PointCloudComputeConstants;
