// toBeCloseTo の digits はここを参照する。桁数を変えるときはテスト側ではなくこのファイルを変更する。

/** 度から求めた三角関数値、正規化済みベクトルの成分 */
export const DIGITS_TRIG = 7;

/** クォータニオンの成分、行列の回転部 */
export const DIGITS_QUATERNION = 5;

/** 単位行列に近い行列の合成結果 */
export const DIGITS_MATRIX = 10;

/**
 * ラジアンから度へ戻した経度[度]
 *
 * 値は数百度以下なので倍精度の刻みは約 6e-14 度。度とラジアンの換算と加減算を数回通しても 1e-10 度より十分細かい。
 */
export const DIGITS_DEGREES_FROM_RADIANS = 9;

/**
 * 距離を積算して全長で割った比率
 *
 * 値は [0, 1] で、数回の積和と 1 回の除算の丸め誤差（約 1e-15）しか入らない。
 */
export const DIGITS_ACCUMULATED_RATIO = 12;

/**
 * キーフレームの間を線形補間した値
 *
 * 値は数百以下で、比率の 1 回の除算と積和の丸め誤差（約 1e-13）しか入らない。
 */
export const DIGITS_LINEAR_INTERPOLATION = 9;

/**
 * 地球半径に角度[rad]を掛けて求めた地表の長さ[m]
 *
 * 値は地球半径 (約 6.4e6 m) 程度なので倍精度の刻みは約 1e-9 m。数十回の積算で積み上がっても µm より十分細かい。
 */
export const DIGITS_GLOBE_SCALE_LENGTH = 6;

/**
 * 量子化された uint16 から復元した長さ[m]
 *
 * 最小単位は Box の一辺を 65535 で割った値。除数を 65536 と取り違えた場合の
 * ずれは上端で最小単位 1 つ分になるため、それより十分細かい桁を取る。
 */
export const DIGITS_QUANTIZED_LENGTH = 9;

/** uint8 を [0, 1] に正規化した値 */
export const DIGITS_UNORM8 = 9;

/**
 * float16 に丸めた 2 未満の値
 *
 * 仮数は 10 bit なので相対誤差は 2^-11 以下、2 未満の値の絶対誤差は 1e-3 未満。2 桁 (差 5e-3 未満) で一致とみなす。
 */
export const DIGITS_FLOAT16 = 2;

/** [-1, 1) を u8 に量子化した SH の係数 (刻み 1/128、丸めの誤差は 1/256 ≈ 3.9e-3 以下) */
export const DIGITS_SH_UNORM8 = 2;

/**
 * GOCS の 2 点の距離の差[m]
 *
 * 座標は地球半径 (約 6.4e6 m) の大きさなので倍精度の刻みは約 1e-9 m。数回の演算で積み上がっても µm より十分細かい。
 */
export const DIGITS_GOCS_DISTANCE_DIFFERENCE = 6;

/** 差が 5 mm 未満なら一致とみなす長さ[m] (地心方向と楕円体の法線の違いのように、近似で mm 程度ずれるもの) */
export const DIGITS_SUB_CENTIMETER = 2;

/**
 * 角度へ分解してから再構成した回転行列の成分
 *
 * 成分は絶対値 1 以下で、倍精度の丸め誤差（約 1e-16）が数十回の演算で積み上がる程度に収まる。
 * 特異点付近で角度の誤差が向きへ残る実装（誤差 1e-3 程度）とは明確に区別できる。
 */
export const DIGITS_RECONSTRUCTED_ROTATION = 12;

/**
 * canvas の画素座標・画素オフセット[px]
 *
 * 数千 px 以下の値を、加減算と texcoord への正規化の往復で得るので、誤差は 1e-12 未満 (幅 4096 で実測 5e-13)。
 * 区別したい差は 1 px 単位なので、9 桁で十分に区別できる。
 */
export const DIGITS_CANVAS_PIXEL = 9;


/** 箱の中心からの距離[m]。GOCS と正規化座標の往復を含む比較で、0.5 mm 未満の差を許容する。 */
export const DIGITS_TILE_BOX_POSITION = 3;

/** 平らな箱の距離・座標[m]。ITRF から GOCS に変換した軸のわずかなずれを含むため、5 cm 未満の差を許容する。 */
export const DIGITS_FLAT_TILE_BOX_LENGTH = 1;


/** 100 lm 程度の全光束を光度に変換して戻すときの倍精度の丸め誤差を許容する。 */
export const DIGITS_LUMINOUS_FLUX = 10;

/**
 * 数十程度の値をキーフレーム間で線形補間した値
 *
 * 補間は数回の乗算と加算なので、丸め誤差は 1e-14 程度。補間の比率を取り違えたずれ (値の 1 割程度) と明確に区別できる。
 */
export const DIGITS_INTERPOLATED_VALUE = 9;

/**
 * 三角関数と逆三角関数を数回通して求めた経度・緯度[度]
 *
 * 値は 360 以下なので倍精度の刻みは約 6e-14 度。数十回の演算で積み上がっても 1e-10 度より十分細かい。
 */
export const DIGITS_COMPUTED_DEGREES = 9;

/**
 * 単位ベクトルどうしの内積と、そこから求めた角度[rad]
 *
 * 成分は絶対値 1 以下で、数回の三角関数と積和の丸め誤差（約 1e-15）しか入らない。
 */
export const DIGITS_UNIT_VECTOR = 12;

/**
 * splat のソートの鍵 (0〜2^24 − 1) を倍精度で求めた値
 *
 * 射影の行列から near/far を戻す丸めで鍵は 1e-8 程度ずれる。鍵を 1 つ取り違えたずれと明確に区別できる。
 */
export const DIGITS_SPLAT_SORT_KEY = 3;

/**
 * float32 の頂点属性に入れた [0, 1] の割合
 *
 * float32 の仮数は 23 bit なので、1 以下の値の丸め誤差は 6e-8 以下。6 桁 (差 5e-7 未満) で一致とみなす。
 */
export const DIGITS_FLOAT32_RATIO = 6;
