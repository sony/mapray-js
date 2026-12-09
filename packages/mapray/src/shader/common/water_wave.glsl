/**
 * 水面の波の場。
 *
 * 可視の水面 (water.frag) と泡の更新側 (water_foam.frag) が同じ場を評価する
 * 必要があるため共有する。片方だけ変えると泡の模様と見えている波がずれるので、
 * 波の形に関わる定数と関数はすべてここに置く。
 *
 * 前提:
 * - `precision highp float` が先に宣言されていること (惑星スケールの dot で
 *   mediump は overflow する)
 * - 頂点シェーダーからも使う。`fwidth` は使えないので LOD は引数で受け取る。
 */


// 品質と水域の種類で持たない機能をコンパイル時に落とす (WaterFeatures.shaderVariant)。
// 可視の水面だけが定義する。無ければ全機能を持つ (泡の書き込みはこちら)。
#ifndef WATER_SHORE_WAVES
#define WATER_SHORE_WAVES 1
#endif
#ifndef WATER_FOAM
#define WATER_FOAM 1
#endif
#ifndef WATER_SELF_DISP
#define WATER_SELF_DISP 1
#endif

precision mediump sampler3D;

uniform float u_time;               // 経過時間 [sec]
uniform sampler3D u_texture3D;      // ノイズ (R=値, GBA=勾配)。位相ゆらぎに使う
uniform float u_noise_grad_scale;   // ノイズ勾配チャンネルの復元係数
uniform float u_align_size0;        // 基準波長 [m]
uniform float u_wave_speed;         // 基準波長での位相速度 [m/s]
uniform float u_wave_cycle_sec;     // 波群 (うねりの粗密) が入れ替わる周期 [sec]

// 表層の流れ [m/s] (波平面座標)。川や潮流のように水そのものが動く場合に使う。
// 水面の模様ごと流れるので、波は「水に乗ったまま」自分の位相速度で進む。
// 結果として流れと同じ向きの波は速く、逆向きの波は遅く見える (ドップラー)。
uniform vec2  u_current;
uniform float u_wave_sharpness;     // 稜線の尖鋭度
uniform float u_wave_height;        // 波高 [m]
uniform float u_wave_steepness;     // Gerstner の急峻度 Q。0 で正弦波、1 で峰が尖りきる

// 描画品質が絞る 2 つのノブ。水域の性格 (wave_steepness など) とは別軸で、
// 見た目を保ったまま評価コストだけ落とす。
uniform int  u_wave_count;          // 評価する波の本数 [1, WAVE_COUNT]。表は長波から並ぶので、
                                     // 削るのは短い風波から (うねりは残る)
uniform bool u_wave_self_disp;      // false なら wave_steepness > 0 でも自己変位を解かず、
                                     // warp 近似 (WAVE_WARP) にフォールバックする。評価コストが約 1/3 になる

// 汀線マップ。RG = 岸への向き (正規化していないので長さが向きの一貫性)、
// B = 岸までの距離、A = 水深。
// 沿岸の海が海らしく見える手掛かり (屈折・浅水変形・打ち寄せ・砕波) は
// 岸からの距離と水深の関数なので、事前に計算したこのマップから引く。
uniform bool  u_use_shore_map;
uniform float u_shore_waves;         // 打ち寄せる波の強さ (0 で無効)
// マップはタイルに分けて、岸の帯に掛かるタイルだけを持つ。索引がタイル番号 + 1
// (0 = タイルなし = 岸から遠い) を返し、タイルは層に並んでいる。層は周囲 1 セルの
// 縁を持つので、タイルの境界でも線形補間が繋がる。
uniform highp usampler2D u_shore_index;
uniform mediump sampler2DArray u_shore_tiles;
uniform float u_shore_tiles_per_side;
uniform float u_shore_tile_cells;    // タイル 1 枚のセル数 (縁を除く)
uniform vec3  u_shore_origin_gocs;   // uv=(0,0) の GOCS 位置
uniform vec3  u_shore_east_gocs;     // u 軸 (単位)
uniform vec3  u_shore_north_gocs;    // v 軸 (単位)
uniform float u_shore_inv_extent;    // 1 / マップの一辺 [1/m]
uniform float u_shore_max_dist;      // 距離の正規化に使った最大距離 [m]
uniform sampler2D u_shore_depth_map; // 地図全体の粗い水深 (R8)。タイルの外で引く
uniform float u_shore_depth_scale;   // 水深を 8bit に詰めるときの上限 [m]
uniform float u_shore_deff_scale;    // 水深不明のときの実効距離スケール [m]
uniform vec2  u_shore_wave_dir;      // うねりの進行方向 (マップの east/north 基底)


// 仮想海底の勾配の下限。DEM 誤差で水深が 0 に近づいたとき、実効距離
// d_eff = d^2/h が発散するのを止める。
#define SHORE_SLOPE_MIN   0.002


/**
 * 汀線マップ原点からの相対位置 [m] を uv [0,1] にする。点がマップの外なら false。
 *
 * 相対で受けるのは、GOCS が 6.4e6 m あって float32 の刻みが 0.5m になり、
 * 6m 前後のマップセルを引くには粗すぎるため。書き込みパスは align 原点からの
 * 相対を渡し、大きな値を作らずに引く。
 */
bool shoreUVFromRel( vec3 rel, out vec2 uv )
{
    uv = vec2( dot( rel, u_shore_east_gocs ),
               dot( rel, u_shore_north_gocs ) ) * u_shore_inv_extent;
    return all( greaterThanEqual( uv, vec2( 0.0 ) ) ) && all( lessThanEqual( uv, vec2( 1.0 ) ) );
}


/**
 * 汀線マップ上の uv [0,1]。マップが無いか、点がマップの外なら false。
 */
bool shoreMapUV( vec3 p_gocs, out vec2 uv )
{
    uv = vec2( 0.0 );
    if ( !u_use_shore_map ) {
        return false;
    }
    return shoreUVFromRel( p_gocs - u_shore_origin_gocs, uv );
}


/**
 * uv が入るタイルの層番号 + 1。0 はタイルなし (岸から遠い)。
 */
uint shoreTileLayer( vec2 uv )
{
    ivec2 tile = ivec2( floor( uv * u_shore_tiles_per_side ) );
    return texelFetch( u_shore_index, tile, 0 ).r;
}


/**
 * 汀線マップのテクセルを、マップ全体の uv [0,1] で引く。
 *
 * タイルが無い所は「十分沖」(向き 0、距離 1、水深 0) を返す。
 */
vec4 shoreMapFetch( vec2 uv )
{
    uint layer = shoreTileLayer( uv );
    if ( layer == 0u ) {
        return vec4( 0.5, 0.5, 1.0, 0.0 );
    }
    // タイル内のセル座標。層は縁 1 セルぶん外側から始まる。
    vec2 g     = uv * u_shore_tiles_per_side;
    vec2 local = ( g - floor( g ) ) * u_shore_tile_cells + 1.0;
    vec2 tuv   = local / ( u_shore_tile_cells + 2.0 );
    return texture( u_shore_tiles, vec3( tuv, float( layer - 1u ) ) );
}


/**
 * 8bit に詰めた水深を [m] へ戻す。詰めるときは平方根なので、戻すときは 2 乗。
 */
float shoreDepthOf( float encoded )
{
    return encoded * encoded * u_shore_depth_scale;
}


/**
 * 汀線マップを引く。
 *
 * 返値 : xy = 岸へ向かう単位ベクトル (波平面の x,y)
 *        z  = 岸までの距離 [0,1] (1 = 十分沖)
 *        w  = 向きの一貫性 [0,1] (中線の上で 0 に落ちる)
 *
 * マップの外や未設定のときは「十分沖」を返し、岸の効果が出ないようにする。
 * known はそのとき false になる。水深が 0 でも、汀線の上なら known は true。
 */
vec4 sampleShore( vec3 p_gocs, out float depth_m, out bool known )
{
    depth_m = 0.0;
    known   = false;
    vec2 uv;
    if ( !shoreMapUV( p_gocs, uv ) ) {
        return vec4( 0.0, 0.0, 1.0, 0.0 );
    }
    known = true;
    // タイルは汀線帯に掛かるところにしか無い。水深は色が飽和するまで要るので、
    // タイルの外は地図全体の粗い水深から引く。どちらも同じ式から計算してある。
    vec4 t = shoreMapFetch( uv );
    depth_m = shoreTileLayer( uv ) == 0u
              ? shoreDepthOf( texture( u_shore_depth_map, uv ).r )
              : shoreDepthOf( t.a );
    // RG は正規化していないので、長さがそのまま一貫性になる。
    vec2  n = t.rg * 2.0 - 1.0;
    float l = min( length( n ), 1.0 );
    return vec4( l > 1e-4 ? n / l : vec2( 0.0 ), t.b, l );
}


/**
 * 水深から浅水変形の実効距離を出す。
 *
 * 位相は「岸からの距離の関数」でないと峰が汀線に平行にならないが、局所波長は
 * 水深で決まる。一定勾配 h = s*d なら位相距離が 2*sqrt(d/s) と閉じた形になるので、
 * d_eff = d^2/h を距離の代わりに使えば、任意の海底形状でも同じ式が通る。
 * (勾配が波長の範囲で大きく変わらないという仮定。緩勾配方程式と同じ近似。)
 *
 * h = s*d の仮想海底では d_eff = d/s となり、勾配一定の場合に一致する。
 */
float shoreEffectiveDist( float dist_norm, float dist_m, float depth_m, bool known )
{
    // マップの外は水深が無いので、仮想の関係 d_eff = d/s へ退避する。
    // ここで位相が途切れると沖の波との継ぎ目が見える。
    if ( !known ) {
        return dist_norm * u_shore_deff_scale;
    }
    // DEM 誤差で depth が 0 に近づくと発散するので、勾配に下限を置く。
    float h = max( depth_m, SHORE_SLOPE_MIN * dist_m );
    return ( h > 1e-4 ) ? ( dist_m * dist_m / h ) : 0.0;
}


// 波は「方向を持つ正弦波の重ね合わせ ＋ 位相のゆらぎ」で作る。
//
// 峰の鋭い波形 W = exp(k(sin-1)) は、次のどちらの組み方でも使えない。
// - スカラーノイズ N を位相に入れる (h = W(2*pi*N))。W は sin = +-1 で最大なので
//   稜線は N の等高線そのものになり、スカラー場の等高線は閉曲線なので稜線が小さな
//   リングの集合になる。位相に共通の omega*t を足せばリングは動くが、今度は全点が
//   同一周期で脈打つ規則性が出る。どちらも同じ構造的欠陥の裏表。
// - 波ごとに W を作って足す。常に 0 以上で谷が無く、さらに尖った稜線を 16 方向ぶん
//   重ねると細い筋が交差した網目になって、閉じた区画の集まりに見える。
// 実際の海面は、線形な正弦波の重ね合わせ (ガウス過程) に非線形性が後から効いて
// 峰が尖る。尖鋭化は成分ごとではなく「和」に掛ける (stokesProfile)。
//
// 波数ベクトルを持たせると稜線はそれに直交する波front (開いた線) になる。ただし
// 固定した 16 本の和は干渉が空間的に固定され、菱形の格子が見えてしまう。そこで
// 位相に低周波ノイズ 2 枚の混合を加え、波frontを蛇行させて格子を崩す。
// 混合比は波ごとに変えて脱相関させる。テクスチャ参照は 2 回だけ。
//
// [Finch 2004, GPU Gems 1 Ch.1] の sum-of-waves モデル。
//
// 定数表は生成スクリプトで作った値。シェーダ内で三角関数から組むと、ループが
// 展開されないとき毎フラグメント計算されてしまう。
const int WAVE_COUNT = 16;

// ループの上限。品質の本数で切ると、それより後ろの波の評価がコンパイル時に消える。
#ifndef WATER_WAVE_LOOP
#define WATER_WAVE_LOOP WAVE_COUNT
#endif

// 波のスペクトルを 2 極化して並べる。
//
// 等比の 1 本道に全成分を並べると、(1) 波数比が有理数になって倍音が揃い、
// (2) 方向がほぼ揃うので、海面が「方向の揃った縞」になる。
//
// そこで役割を分ける。
//   うねり (i = 0..2)  : 大振幅・低周波・長峰。方向は +-8 度以内で揃える。
//   風波   (i = 3..15) : 小振幅・高周波。方向を +-40 度に散らして峰を短くする。
// 交差する向きの成分が重なると稜線が菱形に切れて、縞に見えなくなる。
//
// 数値の出し方:
//   振幅  a ∝ lambda·exp(-lambda²/2)。Phillips スペクトル (k^-3) に風波の
//         カットオフ exp(-(k_p/k)²) を掛け、対数等比サンプリングの帯幅を
//         織り込んだもの。lambda = 1 (基準波長) でちょうど最大になるので、
//         波長ノブが「いちばん目立つ波の波長」の意味を保つ。
//         [Tessendorf, Simulating Ocean Water]
//   方向  cos^2s(theta/2) の RMS 広がり sqrt(2/(s+1))、s = 10·lambda^1.25
//         (深水分散 f ∝ sqrt(k) から s ∝ (f/f_p)^-2.5)。相対的な広がりを
//         保ったまま上限 40 度へ写している。クランプにすると成分が境界に
//         積み上がって、新しい 2 本の縞になる。
//         [Mitsuyasu et al. 1975 / Hasselmann et al. 1980]
//   波数  帯の中で層化サンプリング (黄金比の加算列)。等比格子に置くと
//         成分 0/3/6/9 の波数がちょうど 2/4/8 倍になって模様が閉じる。
//
// xy = 進行方向 (単位ベクトル)、z = 波長比、w = 振幅
const vec4 WAVE_A[16] = vec4[16](
vec4( +0.992546, -0.121869, +1.720000, +0.391850 ),
    vec4( +0.998135, +0.061049, +1.190000, +0.586199 ),
    vec4( +0.999657, -0.026177, +0.880000, +0.597481 ),
    vec4( +1.000000, +0.000000, +0.520000, +0.454241 ),
    vec4( +0.978684, -0.205371, +0.364592, +0.341147 ),
    vec4( +0.904835, -0.425763, +0.318353, +0.302623 ),
    vec4( +0.962525, +0.271193, +0.223210, +0.217718 ),
    vec4( +0.999774, +0.021275, +0.194901, +0.191235 ),
    vec4( +0.966996, -0.254792, +0.170183, +0.167737 ),
    vec4( +0.827456, -0.561531, +0.119322, +0.118476 ),
    vec4( +0.931583, +0.363530, +0.104189, +0.103625 ),
    vec4( +0.998516, +0.054457, +0.073051, +0.072856 ),
    vec4( +0.958879, -0.283816, +0.063786, +0.063657 ),
    vec4( +0.808012, -0.589166, +0.055697, +0.055611 ),
    vec4( +0.911458, +0.411393, +0.039051, +0.039021 ),
    vec4( +0.996662, +0.081635, +0.034099, +0.034079 )
);

// x = 初期位相 (黄金角で 2pi を巡回。どの 2 本も揃わない)
// y = 1/sqrt(波長比)。k*c = k_base*speed/sqrt(lambda) の係数
// zw = 位相ゆらぎ 2 枚の混合比 (波ごとに向きを変えて脱相関)
const vec4 WAVE_B[16] = vec4[16](
vec4( +0.000000, +0.762493, +1.000000, +0.000000 ),
    vec4( +2.399963, +0.916698, -0.737369, +0.675490 ),
    vec4( +4.799926, +1.066004, +0.087426, -0.996171 ),
    vec4( +0.916704, +1.386750, +0.608439, +0.793601 ),
    vec4( +3.316667, +1.656138, -0.984714, -0.174182 ),
    vec4( +5.716630, +1.772333, +0.843755, -0.536728 ),
    vec4( +1.833407, +2.116624, -0.259604, +0.965715 ),
    vec4( +4.233370, +2.265127, -0.460907, -0.887448 ),
    vec4( +0.350148, +2.424049, +0.939321, +0.343038 ),
    vec4( +2.750111, +2.894940, -0.924345, +0.381557 ),
    vec4( +5.150074, +3.098051, +0.423845, -0.905735 ),
    vec4( +1.266852, +3.699872, +0.299285, +0.954164 ),
    vec4( +3.666815, +3.959457, -0.865212, -0.501407 ),
    vec4( +6.066778, +4.237254, +0.976676, -0.214720 ),
    vec4( +2.183555, +5.060375, -0.575129, +0.818063 ),
    vec4( +4.583518, +5.415413, -0.128512, -0.991708 )
);

// 線形和を [-1,1] へ写す係数。
//
// 高さではなく「傾きの RMS」を基準に決めている。見た目 (法線・鏡面・白波の
// 判定) を決めるのは傾きであり、スペクトルの形を変えると高さと傾きの比が
// 変わる。高さで揃えるとスペクトル次第で傾きが数倍立ち、水面全体が鏡面で
// 白飛びする。
//
// この値で RMS 傾き = 0.4563·kb·wave_height。sea プリセットでは発達した風波の
// 観測範囲に入る。
//
// 注意: 振幅の山が Phillips のカットオフで基準波長そのものにあるため、
// wave_height は峰から谷までの高さではなく「この急峻さを作る高さ」として読む。
#define WAVE_LINEAR_NORM 5.6176

// 波の場そのものの散らばり。テーブルと正規化係数から出した定数で、
//   高さの RMS = WAVE_HEIGHT_RMS · wave_height       [m]
//   傾きの RMS = WAVE_SLOPE_RMS  · wave_height · kb  [-]
// 「峰らしさ」の判定はこれで割って sigma 単位にする。絶対値で閾値を置くと
// wave_height と wave_length を変えるたびに意味が変わり、判定が一度も
// 成立しないことがある。
#define WAVE_HEIGHT_RMS 0.1500
#define WAVE_SLOPE_RMS  0.4563

// 非対称さが頭打ちの半分に達する尖鋭度。ノブ 1..100 が緩やかに効くようにする。
#define SHARPNESS_HALF   8.0

// 位相ゆらぎ。振幅 [rad] と、ノイズ 2 枚の周期 (基準波長に対する比)。
// ノイズ値の標準偏差 0.316 を織り込んだ値。
#define PHASE_EPS     6.30
#define PHASE_PERIOD_A 7.5
#define PHASE_PERIOD_B 4.5

// 波間変位の強さ (短い波を長い波の斜面へ乗せる量)。Gerstner の急峻度 Q = A k に相当し、1 で峰が尖りきる
// (それ以上は自己交差する)。振幅は正規化前なので kb を掛けて無次元にする。
#define WAVE_WARP 0.12

// 自己変位の逆写像を解く反復回数。急峻度 Q < 1 なら写像は縮小なので、
// 2 回で十分収束する (1 回だと峰の位置が半波長の数 % ずれる)。
#define GERSTNER_ITER 2

// 汀線での波高の残り具合。0 にすると汀線で完全に平らになる。
#define SHORE_HEIGHT_MIN 0.35
// 沖の波を最低限どれだけ残すか。0 だと岸際で沖の細波が完全に消えて不自然。
#define SHORE_BLEND_MIN  0.15
// 打ち寄せる波の局所波長の下限 (基準波長に対する比)。
//
// 岸へ寄るほど局所波長は sqrt(距離) で縮む (浅水変形)。下限を置かないと
// 汀線際でセンチ単位まで潰れてエイリアスする。
//
// 量子化に対する余裕は max_shore_dist が決めるので、ここは縮み具合の
// 見た目で選ぶ。
#define SHORE_LAM_MIN    0.4
// うねりに正面を向いた岸とみなす内積のしきい値。硬く切ると岬の付け根で
// 波の有無が急に切り替わるので、なだらかに立ち上げる。
#define SHORE_FACING_SOFT 0.4
// 向きの一貫性がこれを下回ったら打ち寄せる波を消す。
#define SHORE_COH_MIN     0.75
// 砕波の帯の形。峰の手前は鋭く切り上がり、通過後は緩く残る。
// べき乗は高調波を持つので、大きくしすぎると距離の量子化でエイリアスする。
#define SURF_FRONT        4.0
#define SURF_BACK         1.2
// 白波の稜線判定に使う波長の下限 (基準波長に対する比)。これ未満の短い波は
// 曲率を支配してディザリングの原因になるので入れない。
#define FOAM_CURV_LAM_MIN 0.8

// 白波の判定に使う傾きと曲率の RMS を、尖鋭度 1 のときの値で表したもの。
// どちらも u_wave_height·kb (曲率は kb²) で割ったあとの無次元量で、
// テーブルのモンテカルロ評価による。
//
// tanh の飽和ぶん、傾きは WAVE_SLOPE_RMS よりわずかに小さい。
#define FOAM_SLOPE_RMS_BASE 0.4467
#define FOAM_CURV_RMS_BASE  0.1080

// 峰の判定を立ち上げる幅 [sigma]。硬く切ると帯の縁が階段になる。
#define FOAM_CREST_SOFT 1.13

// 波群 (うねりの粗密) の強さと、包絡の大きさ (基準波長に対する比)。
//
// 直交する 2 本の正弦の積は sin(x)*sin(y) すなわち格子で、しかも波平面の軸に
// 揃うため、鏡面ハイライトに規則的な網目として出る。低周波ノイズで変調すれば
// 規則性は原理的に出ない。
#define GROUP_STRENGTH 0.45
#define GROUP_SCALE    5.5


/**
 * ノイズ値 [-1,1] と、その位置 [m] に対する勾配。
 *
 * テクスチャは R にノイズ値、GBA にテクスチャ座標に対する勾配を書き込んである。
 * period は align 座標系での 1 周期の長さ [m]。
 */
float sampleNoiseSigned( vec3 p_ag, float period, out vec3 grad_ag )
{
    float inv = 1.0 / period;
    vec4  t   = texture( u_texture3D, p_ag * inv );
    // 値を [0,1] から [-1,1] へ写すので勾配も 2 倍。テクスチャ座標に対する
    // 微分なので位置 [m] に対しては 1/period を掛ける。
    grad_ag = ( t.gba * 2.0 - 1.0 ) * ( 2.0 * u_noise_grad_scale * inv );
    return t.r * 2.0 - 1.0;
}


/**
 * 格子点ごとの疑似乱数 (2 次元)。
 *
 * sin ベースのハッシュは大きな座標で精度が落ちて模様が縞に化けるので、
 * 小数部の混ぜ込みで作る。align 座標は原点が格子に丸められていて
 * 絶対値が大きくならないため、これで足りる。
 */
vec2 cellHash( vec2 p )
{
    vec3 q = fract( p.xyx * vec3( 0.1031, 0.1030, 0.0973 ) );
    q += dot( q, q.yzx + 33.33 );
    return fract( ( q.xx + q.yz ) * q.zy );
}


/**
 * 細胞の中心からの距離 F1 と、その細胞の識別子。
 *
 * 3x3 近傍で足りる (特徴点が単位セルに 1 個なので、それより遠いセルが
 * 最近傍になることはない)。
 */
float cellNearest( vec2 q, out vec2 id )
{
    vec2  ip = floor( q );
    vec2  fq = q - ip;
    // 比較は 2 乗のままで行い、平方根は最後に 1 回だけ取る。
    float f1 = 64.0;
    id = ip;
    for ( int j = -1; j <= 1; ++j ) {
        for ( int i = -1; i <= 1; ++i ) {
            vec2  g = vec2( float( i ), float( j ) );
            vec2  r = g + cellHash( ip + g ) - fq;
            float d = dot( r, r );
            if ( d < f1 ) {
                f1 = d;
                id = ip + g;
            }
        }
    }
    return sqrt( f1 );
}


/**
 * 細胞ごとに大きさを振った塊 [0,1]。
 *
 * 細胞の壁 (F2 - F1) を塗ると、特徴点が単位セルに 1 個ずつなので大きさの
 * 揃った蜂の巣になり、規則的な網目に見える。塊の半径を細胞ごとの乱数で振り、
 * 小さい乱数の細胞は塗らないことで、大きさも間隔も不揃いにする。
 *
 * aa : 画素が覆う距離をセル単位に直したもの。縁の幅をこれで広げないと、
 *      遠景でセルが画素より細かくなり細かいディザリングになる。
 */
float foamPatch( vec2 q, float aa )
{
    vec2  id;
    float f1  = cellNearest( q, id );
    // 半径の上限。隣の特徴点とは 1 セル離れているので、0.5 を超えると必ず
    // くっついて細胞分割になり、Voronoi の直線の境界がそのまま輪郭に出る。
    // 塊として散らすには 0.5 未満に抑える。
    float rad = 0.46 * smoothstep( 0.22, 0.90, cellHash( id + 7.7 ).x );
    return 1.0 - smoothstep( rad, rad + 0.18 + aa, f1 );
}


/**
 * 泡の模様 [0,1]。大きい塊に細かい塊で穴を開けて「ちぎれた海泡」にする。
 *
 * パーリン系のノイズは等値線が滑らかな閉曲線なので雲状の塊になり、実際の
 * 海泡の縁のちぎれ方にならない。
 */
float foamCells( vec2 q, float aa )
{
    float a = foamPatch( q, aa );
    if ( a <= 0.0 ) {
        return 0.0;
    }
    float h = foamPatch( q * 2.9 + 11.7, aa * 2.9 );
    return clamp( a * ( 1.0 - 0.65 * h ), 0.0, 1.0 );
}


/**
 * 峰を尖らせて谷を平らにする。返値が高さ、d が 1 階、dd が 2 階の微分。
 *
 * 2 次の Stokes 波 (eta = a cos + (a^2 k/2) cos 2) を、線形な波形 x に対する
 * 二次式として書き直したもの。x^2 の項がちょうど 2 倍振動数の項にあたる。
 *
 * exp( s*(x-1) ) のような指数で尖らせてはいけない。線形和はガウス分布なので、
 * 指数を掛けると峰のごく一部を除いて全部が谷底に張り付き、水面が平らになる。
 * 尖鋭化は「穏やかな非対称化」であって峰の切り出しではない。
 *
 * q は峰と谷の非対称さ。0 で正弦波、0.5 付近が Stokes 展開の限界 (実際の波は
 * その手前で砕ける) なので、ノブがいくら大きくてもそこで頭打ちにする。
 */
float stokesProfile( float x, out float d, out float dd )
{
    float q  = 0.5 * ( u_wave_sharpness - 1.0 )
             / max( u_wave_sharpness - 1.0 + SHARPNESS_HALF, 1e-3 );
    q = clamp( q, 0.0, 0.5 );
    float sc = 1.0 / ( 1.0 + q );
    d  = sc * ( 1.0 + 2.0 * q * x );
    dd = sc * 2.0 * q;
    return sc * ( x + q * ( x * x - 0.5 ) );
}


/**
 * 白波の判定に使う傾きと曲率の RMS。u_wave_height·kb (曲率は kb²) で
 * 割ったあとの値を返す (x = 傾き, y = 曲率)。
 *
 * どちらも線形和に Stokes プロファイルの微分 (df) と tanh の微分 (dS) を
 * 掛けたものなので、尖鋭度を上げると小さくなる。定数で持つと foam_slope と
 * foam_crest の閾値が尖鋭度に引きずられ、波の形だけ変えたつもりで白波の量が
 * 変わる。
 *
 * df と dS はどちらも 1/(1+q) に比例するので、比例係数だけで書ける
 * (テーブルの実測に対して誤差 1% 以内)。
 */
vec2 foamFieldRms()
{
    float q = 0.5 * ( u_wave_sharpness - 1.0 )
            / max( u_wave_sharpness - 1.0 + SHARPNESS_HALF, 1e-3 );
    return vec2( FOAM_SLOPE_RMS_BASE, FOAM_CURV_RMS_BASE )
         / ( 1.0 + clamp( q, 0.0, 0.5 ) );
}


/**
 * 砕けかけている峰かどうかを、傾きと曲率の両方から測る。
 *
 * 見える水面と泡の書き込みが同じ判定を通らないと、履歴マップが光る場所と
 * その場の判定が食い違う。閾値は各パスの uniform なので引数で受ける。
 *
 * どちらも場の RMS で割って sigma 単位にする。生の値に閾値を置くと、
 * wave_height / wave_length / wave_sharpness を変えるたびに白波の量が変わる。
 *
 * hg         : waterWaveAt の返値 (x = 高さ, yz = 勾配)
 * crest_curv : 長波だけの曲率
 * crest_th   : 峰とみなす曲率 (sigma 単位) / slope_th : 砕波とみなす傾き (sigma 単位)
 */
void foamCrestSteep( vec3 hg, float crest_curv, float crest_th, float slope_th,
                     out float crest, out float steep )
{
    float kb   = MAPRAY_TWO_PI / max( u_align_size0, 0.01 );
    vec2  rms  = foamFieldRms();
    // kb^2/波長 が波長に反比例していちばん短い成分が支配し、閾値で切ると
    // 画素単位の点々になる。高さで判定すると滑らかだが帯が太く、洗剤の泡の
    // ような塊になる。長波だけの曲率なら、細い線を出しつつ画素で解像できる。
    float norm = max( u_wave_height * kb * kb * rms.y, 1e-4 );
    float curv = max( crest_curv / norm, 0.0 );
    crest = smoothstep( crest_th, crest_th + FOAM_CREST_SOFT, curv );

    float s_sigma = length( hg.yz ) / max( u_wave_height * kb * rms.x, 1e-4 );
    steep = smoothstep( slope_th, 1.6 * slope_th, s_sigma );
}


/**
 * Gerstner 波の水平変位 D(p)。
 *
 * 標準形は h = A cos(theta)、x = p - Q A d sin(theta)。こちらは高さを
 * sin(theta) で作っているので位相が pi/2 ずれ、変位は +Q A d cos(theta) になる。
 * 峰 (theta = pi/2) では 0、その直前で進行方向へ、直後で逆へ動くので、物質が
 * 峰に集まって尖る。これが Gerstner の自己変位。
 *
 * 位相ゆらぎ (na, nb) は呼び出し側で 1 回だけ引いたものを渡す。反復のたびに
 * 引き直すとテクスチャフェッチが反復数だけ増える。ゆらぎは緩やかなので、
 * 変位前後で同じ値を使っても誤差は小さい。
 *
 * want_jac : true なら ∂D/∂p だけ、false なら変位 D だけを積む。反復の途中は
 *            変位しか読まず、収束後は ∂D/∂p しか読まないので、両方積むと
 *            波の本数ぶん sin と cos を捨てることになる。
 *
 * out D   : 水平変位
 * out jac : ∂D/∂p (対称なので xx, xy, yy の 3 成分)。法線の補正に使う。
 */
void gerstnerDisp( vec2 p, float kb, float kbs, float na, float nb,
                   float dscale, float fp, float inv_half_lam_base, bool want_jac,
                   out vec2 D, out vec3 jac )
{
    D = vec2( 0.0 );
    jac = vec3( 0.0 );
    for ( int i = 0; i < WAVE_COUNT; ++i ) {
        if ( i >= u_wave_count ) break;
        vec4  wa = WAVE_A[i];
        vec4  wb = WAVE_B[i];
        // 逆数を 1 度だけ取る。波数も足跡の比も同じ lam で割るので、
        // 除算のままだと 1 画素あたりの本数ぶん積み上がる。
        float inv_lam = 1.0 / wa.z;
        float k   = kb * inv_lam;
        // 解像できない波は変位にも入れない。高さ側の fade と揃える。
        float inv_half_len = inv_lam * inv_half_lam_base;
        float fade = 1.0 - smoothstep( MAPRAY_WATER_WAVE_RESOLVE_FADE_BEGIN, MAPRAY_WATER_WAVE_RESOLVE_FADE_END, fp * inv_half_len );
        if ( fade <= 0.0 ) {
            continue;
        }
        vec2  d  = vec2( wa.x, wa.y );
        float ph = PHASE_EPS * ( wb.z * na + wb.w * nb );
        float th = k * dot( d, p ) + wb.x - kbs * wb.y + ph;
        float a  = dscale * fade * wa.w;
        if ( want_jac ) {
            // ∂/∂p ( a cos(th) d ) = -a k sin(th) (d ⊗ d)
            float c = -a * k * sin( th );
            jac += c * vec3( d.x * d.x, d.x * d.y, d.y * d.y );
        }
        else {
            D += ( a * cos( th ) ) * d;
        }
    }
}


/**
 * 波を合成する。
 *
 * p2           : 波平面上の位置 [m] (x が主進行方向)
 * p_ag         : 同じ点の align 座標 (位相ゆらぎのノイズ参照に使う)
 * f_ag/s_ag    : 波平面の基底を align 座標へ写したもの (ノイズ勾配の射影に使う)
 * lam_base     : 基準波長 [m]
 * speed        : 基準波長での位相速度 [m/s]
 * fp           : 画素が覆う水面上の距離 [m] (幾何平均。波を残すかの判定に使う)
 * fp_aa        : 同じ足跡の最悪方向 [m] (鏡面ローブを広げる量の判定に使う)
 * out hess     : 高さのヘッシアン (xx, xy, yy)。コースティクスに使う
 * out curv_out : 長波だけのラプラシアン。白波の稜線判定に使う
 * 返値         : xyz = 高さ(正規化)と波平面上の勾配, w = 解像できず落とした傾きの分散
 */
vec4 waveField( vec2 p2, vec3 p_ag, vec3 f_ag, vec3 s_ag,
                float lam_base, float speed, float fp, float fp_aa, bool self_disp_on,
                out vec3 hess, out float curv_out )
{
    // まず正弦波を線形に重ね、尖鋭化は和に掛ける (理由は WAVE_COUNT の前の説明を参照)。
    float acc_h = 0.0;              // 線形な高さ
    vec2  acc_g = vec2( 0.0 );      // その勾配
    vec3  acc_H = vec3( 0.0 );      // そのヘッシアン (xx, xy, yy)
    float lost2 = 0.0;              // 解像できていない傾きの分散
    float curv_lp = 0.0;            // 長波だけのラプラシアン (白波の稜線判定用)
    vec2  acc_D = vec2( 0.0 );      // ここまでの波が作る水平変位 (Gerstner)

    vec2  pw  = p2;                             // 長波に歪められた位置
    float kb  = MAPRAY_TWO_PI / max( lam_base, 0.01 );
    // 半波長のほうはクランプしない。kb と違い、ここは生の基準波長で割る。
    float inv_half_lam_base = 2.0 / lam_base;
    float kbs = kb * speed * u_time;
    // 自己変位を解くなら場当たりの warp は要らない (二重になる)。品質で自己変位を
    // 止めたとき (u_wave_self_disp = false) も、この安価な warp で代用する。
    bool  self_disp = WATER_SELF_DISP != 0 && ( u_wave_steepness > 0.0 ) && u_wave_self_disp && self_disp_on;
    float warp_k = self_disp ? 0.0 : ( WAVE_WARP * kb );

    // 位相ゆらぎ場。2 枚だけ引いて波ごとに混合比を変える。
    vec3  ga, gb;
    float na = sampleNoiseSigned( p_ag, lam_base * PHASE_PERIOD_A, ga );
    float nb = sampleNoiseSigned( p_ag, lam_base * PHASE_PERIOD_B, gb );
    // 勾配を波平面の基底へ射影する。
    vec2 ga2 = vec2( dot( ga, f_ag ), dot( ga, s_ag ) );
    vec2 gb2 = vec2( dot( gb, f_ag ), dot( gb, s_ag ) );

    // --- Gerstner の自己変位。変位前の位置を逆算する ---
    //
    // 描いているのは変位後の点なので、そこから変位前の p を求めないと高さを
    // 評価できない。q = p + D(p) を p <- q - D(p) で反復する。急峻度 Q < 1 なら
    // 写像は縮小なので数回で収束する。
    //
    // 頂点を動かせるなら (テッセレーションした水面なら) 頂点が変位前の位置を
    // 持っているので反復は要らない。今は平らなメッシュに法線を乗せる構成なので
    // ここで解く。
    vec2  q      = p2;
    vec3  jac    = vec3( 0.0 );        // ∂D/∂p (xx, xy, yy)
    float dscale = u_wave_steepness * u_wave_height / WAVE_LINEAR_NORM;
#if WATER_SELF_DISP
    if ( self_disp ) {
        vec2 D;
        for ( int it = 0; it < GERSTNER_ITER; ++it ) {
            gerstnerDisp( p2, kb, kbs, na, nb, dscale, fp, inv_half_lam_base, false, D, jac );
            p2 = q - D;
        }
        // 収束した p での ∂D/∂p を取り直す。
        gerstnerDisp( p2, kb, kbs, na, nb, dscale, fp, inv_half_lam_base, true, D, jac );
        pw = p2;
    }
#endif

    for ( int i = 0; i < WATER_WAVE_LOOP; ++i ) {
        if ( i >= u_wave_count ) break;
        vec4  wa  = WAVE_A[i];
        vec4  wb  = WAVE_B[i];
        float inv_lam = 1.0 / wa.z;
        float k   = kb * inv_lam;

        // 画素が半波長より広い範囲を覆う波は解像できない。線形に切ると距離に対して
        // 変化が急で「ぱっと消える」ように見えるので、半波長の手前から
        // smoothstep でなだらかに落とす。
        float inv_half_len = inv_lam * inv_half_lam_base;
        float fade  = 1.0 - smoothstep( MAPRAY_WATER_WAVE_RESOLVE_FADE_BEGIN, MAPRAY_WATER_WAVE_RESOLVE_FADE_END, fp * inv_half_len );

        // 解像できていない割合は最悪方向で測る。高さは残しても、その波が作る
        // 傾きのうち画素内で潰れているぶんは分散として roughness へ渡す
        // (Toksvig / LEAN 相当)。1 本あたりの傾きの振幅は
        // amp*k = (fade*lam)*(kb/lam) = fade*kb で波長に依らず、落とした割合ぶんが
        // 失われる傾きになる。正弦波なので分散は振幅の 2 乗の半分。
        float unres = smoothstep( 0.35, 1.15, fp_aa * inv_half_len );
        if ( unres > 0.0 ) {
            float lost = unres * wa.w * k;
            lost2 += 0.5 * lost * lost;
        }
        if ( fade <= 0.0 ) {
            continue;                            // 遠景ではほぼ全波がここで抜ける
        }

        vec2 d = vec2( wa.x, wa.y );             // 主方向は p2 の x 軸

        // 位相ゆらぎ。波frontを保ったまま稜線を蛇行させる。
        float ph  = PHASE_EPS * ( wb.z * na + wb.w * nb );
        vec2  phg = PHASE_EPS * ( wb.z * ga2 + wb.w * gb2 );

        // 深水波の分散なので k*c = kb*speed/sqrt(lambda)。速度が波長ごとに違うため
        // 干渉パターンが固定されず、格子にも見えない。
        float theta = k * dot( d, pw ) + wb.x - kbs * wb.y + ph;

        float sn = sin( theta );
        float cs = cos( theta );

        // 振幅はテーブルから引く (Phillips スペクトル + 風波カットオフ)。
        float amp = fade * wa.w;
        vec2  gt  = k * d + phg;                 // grad(theta)

        acc_h += amp * sn;
        acc_g += ( amp * cs ) * gt;
        acc_H -= ( amp * sn ) * vec3( gt.x * gt.x, gt.x * gt.y, gt.y * gt.y );

        // 白波の稜線判定に使うラプラシアンは長波だけから積む。全成分だと
        // amp*k^2 = kb^2/lam が波長に反比例して最短の成分が支配し、閾値で
        // 切ったときに画素単位の点々になる。
#if WATER_FOAM
        if ( wa.z >= FOAM_CURV_LAM_MIN ) {
            curv_lp -= ( amp * sn ) * ( gt.x * gt.x + gt.y * gt.y );
        }
#endif

        // 長い波が短い波を運ぶ (Gerstner の波間変位)。
        //
        // Gerstner 波の水平変位は進行方向 d に -A sin(theta)。表は長波から並ぶので、
        // ここまでの波が作る変位で以降の短い波の評価位置をずらすと、短い波が
        // うねりの前面に密集し背面で伸びる。水が流れているように見えるのは
        // 主にこの効果で、自分の峰を尖らせる自己変位は Stokes の 2 次項が
        // 受け持っている。
        //
        // 勾配 (acc_g) でずらしてはいけない。交点の規則性は崩れるが、勾配は
        // 峰と谷で符号が反転するだけなので、波が「運ばれる」向きにならない。
        //
        // 自己変位は不動点反復で波の場を 2-3 回評価するので重い。急峻度 0 のときは
        // この warp で代用し、解いているときは二重になるので切る。
        acc_D += ( amp * sn ) * d;
        pw = p2 - warp_k * acc_D;
    }

    // 重ね合わせを [-1,1] に収める。線形和は理屈の上ではいくらでも大きくなれるが、
    // 実際の海面はそこまで積み上がらない (積み上がる前に砕ける)。tanh なら
    // 滑らかで微分も閉じた形で書ける。
    const float INV_NORM = 1.0 / WAVE_LINEAR_NORM;
    float S   = tanh( acc_h * INV_NORM );
    float dS  = ( 1.0 - S * S ) * INV_NORM;      // dS/d(acc_h)
    float ddS = -2.0 * S * dS * dS;              // d2S/d(acc_h)2
    vec2  gS  = dS * acc_g;
    vec3  HS  = dS * acc_H
              + ddS * vec3( acc_g.x * acc_g.x, acc_g.x * acc_g.y, acc_g.y * acc_g.y );

    float df, d2f;
    float f = stokesProfile( S, df, d2f );

    hess = d2f * vec3( gS.x * gS.x, gS.x * gS.y, gS.y * gS.y ) + df * HS;

    // 落とした傾きも、残した傾きと同じ係数を通す。線形和から高さまでの
    // 倍率は df * dS なので、分散はその 2 乗を掛ける。
    float slope_scale = df * dS;
    curv_out = curv_lp * slope_scale;

    vec2 grad = df * gS;

    // 勾配は変位前の座標に対するものなので、変位後の座標へ写し直す。
    // ∂h/∂x_world = J^-1 ∂h/∂p、J = I + ∂D/∂p。J は対称なので 2x2 の逆行列。
    // これを飛ばすと峰の法線が実際より緩くなり、尖りが見えない。
#if WATER_SELF_DISP
    if ( self_disp ) {
        float jxx = 1.0 + jac.x, jxy = jac.y, jyy = 1.0 + jac.z;
        float det = jxx * jyy - jxy * jxy;
        // 峰が尖りきると det が 0 に近づく (自己交差の直前)。下限で切る。
        det = ( abs( det ) < 0.15 ) ? ( det < 0.0 ? -0.15 : 0.15 ) : det;
        float inv = 1.0 / det;
        grad = inv * vec2( jyy * grad.x - jxy * grad.y,
                          -jxy * grad.x + jxx * grad.y );
    }
#endif

    return vec4( f, grad, lost2 * slope_scale * slope_scale );
}


/**
 * 波群 (うねりの粗密) の包絡。
 *
 * 返値 : x = 振幅倍率, yz = その勾配 (波平面上)
 */
vec3 waveGroup( vec3 p_ag, vec3 f_ag, vec3 s_ag, float lam_base, float speed )
{
    // 面内は群速度 (深水波では位相速度の半分) で流し、面外は u_wave_cycle_sec の
    // 周期でノイズを横切る。面外成分が無いと同じ模様が流れるだけで、粗密が
    // 入れ替わらない。進行波だけだと基準波の周期に縛られる。
    vec3 drift = ( 0.5 * speed * u_time ) * f_ag
               + ( lam_base * GROUP_SCALE * u_time / max( u_wave_cycle_sec, 0.01 ) )
                 * cross( f_ag, s_ag );

    vec3 g_ag;
    float e = sampleNoiseSigned( p_ag - drift, lam_base * GROUP_SCALE, g_ag );
    // [-1,1] を [0,1] へ。勾配も半分になる。
    vec2 de = 0.5 * vec2( dot( g_ag, f_ag ), dot( g_ag, s_ag ) );

    return vec3( 1.0 - GROUP_STRENGTH + GROUP_STRENGTH * ( 0.5 * e + 0.5 ),
                 GROUP_STRENGTH * de );
}

/**
 * 波の高さのヘッシアンだけを返す (集光用)。
 *
 * ヘッシアンは変位前の座標で取っているので、自己変位の反復は解かない。
 * 岸の波は入らない。
 */
vec3 waterWaveHessAt( vec2 p2, vec3 p_ag, vec3 f_ag, vec3 s_ag, float fp )
{
    vec2 adv2 = u_current * u_time;
    p2   -= adv2;
    p_ag -= adv2.x * f_ag + adv2.y * s_ag;

    vec3  hess_fld;
    float curv_fld;
    waveField( p2, p_ag, f_ag, s_ag, u_align_size0, u_wave_speed, fp, fp, false,
               hess_fld, curv_fld );
    vec3 grp = waveGroup( p_ag, f_ag, s_ag, u_align_size0, u_wave_speed );
    return u_wave_height * grp.x * hess_fld;
}


/**
 * 岸に打ち寄せる波。
 *
 * 位相を「岸までの距離」の関数にするのが要。こうすると峰が自動的に汀線と
 * 平行になり、時間とともに岸へ寄る。沖の波の向きを場所ごとに回転させる必要が
 * なく、回転による場の非保存性 (勾配が本当の勾配でなくなる) も避けられる。
 *
 * 位相に sqrt(距離) を使うと、岸に近いほど波長が縮む (浅水変形) 効果も同時に出る。
 *
 * shore        : sampleShore() の返値
 * out grad_out : 波平面上の勾配
 * 返値         : 高さ [0,1]
 */
float shoreWave( vec4 shore, float depth_m, bool depth_known, float fp_aa,
                 out vec2 grad_out, out float phase_out )
{
    float dist_m = shore.z * u_shore_max_dist;

    // 位相は水深から決まる実効距離で作る。局所波長は浅水の関係
    // lambda = lambda_base * sqrt( 2h / lambda_base ) に従い、深水条件
    // h = lambda_base/2 でちょうど基準波長になる。
    //
    // 係数に max_shore_dist を使ってはいけない。マップ端で基準波長になるよう
    // 決めると、暗黙に海底勾配 lambda_base/(2*max_shore_dist) を仮定したことに
    // なり、風速で波長が変わるたびに海底の勾配が変わってしまう。
    float lam = max( u_align_size0, 0.01 );
    float k = 2.0 * MAPRAY_TWO_PI / sqrt( 2.0 * lam );
    float d_eff = shoreEffectiveDist( shore.z, dist_m, depth_m, depth_known );

    // d -> 0 で局所波数 k/(2 sqrt(d)) が発散し、汀線際で波長がセンチ単位まで
    // 潰れてエイリアスする。局所波長が基準波長の SHORE_LAM_MIN 倍を下回らない
    // ところから内側は、その波数を保ったまま距離に線形で位相を伸ばす。
    //
    // sqrt(d) 自体を打ち切ってはいけない。打ち切ると k*sd が定数になり、位相が
    // -om*t だけになる。すると汀線から d_min (既定 50m) までの帯で空間的な波が
    // 消え、帯全体が同位相で脈打って明滅する。
    float sd_min = k * lam * SHORE_LAM_MIN / ( 2.0 * MAPRAY_TWO_PI );
    float d_min  = sd_min * sd_min;
    float d      = max( d_eff, 0.0 );
    float sd     = max( sqrt( d ), sd_min );
    // d >= d_min では k*sqrt(d)、内側では d_min での接線。値と勾配が連続する。
    float sp     = ( d >= d_min ) ? k * sqrt( d )
                                  : k * sd_min + ( k / ( 2.0 * sd_min ) ) * ( d - d_min );
    float om = MAPRAY_TWO_PI * u_wave_speed / max( u_align_size0, 0.01 );

    // 位相は沖ほど大きい。峰は sin(phase) = 1 の点なので、時間項を正にすると
    // 峰の位置が時間で減る = 岸へ進む。負にすると沖へ進んでしまう。
    float phase = sp + om * u_time;
    float sn = sin( phase );
    float cs = cos( phase );

    // 沖と同じ稜線関数を使い、見た目の性格を揃える。
    float dp, ddp;
    float w  = stokesProfile( sn, dp, ddp );
    float dw = dp * cs;

    // 局所波長が画素の覆う幅を下回ると解像できず、遠景で縞に化ける。沖の波は
    // waveField が同じ判定でオクターブを落としているが、こちらは位相の作り方が
    // 違うので独立に判定する。
    float lam_local = 2.0 * MAPRAY_TWO_PI * sd / k;
    float lod = smoothstep( 2.0, 5.0, lam_local / max( fp_aa, 1e-3 ) );

    // grad(phase) = k/(2 sd) * grad(d_eff)。d_eff = d^2/h で、勾配が緩やかに
    // 変わる前提なら grad(d_eff) = (d_eff/d) * grad(d)。岸へ向かうほど距離は
    // 減るので符号は負。
    float dedd = ( dist_m > 1e-3 ) ? ( d_eff / dist_m ) : 0.0;
    grad_out = ( lod * dw * ( -k * dedd / ( 2.0 * sd ) ) ) * shore.xy;
    phase_out = phase;
    return lod * w;
}


/**
 * 波の高さ・勾配・ヘッシアンを一度に返す (包絡込み)。
 *
 * 岸に近いほど波長と波高が縮み (浅水変形)、峰が汀線に平行になる (屈折)。
 * 沖 (shore.z = 1) では岸の影響が消える。
 *
 * p2         : 水面上の直交座標 [m] (x が主進行方向)
 * p_ag       : 同じ点の align 座標 (位相ゆらぎのノイズ参照に使う)
 * f_ag/s_ag  : 波平面の基底を align 座標へ写したもの
 * fp         : 波を残すかの判定に使う画素/格子の幅 [m]
 * fp_aa      : 同じ足跡の最悪方向 [m] (鏡面ローブを広げる量の判定に使う)
 * shore      : sampleShore() の返値 (xy = 岸への向き, z = 距離 [0,1], w = 向きの一貫性)
 * out hb     : 波の高さ (0〜1 正規化)。法線の回転量に使う
 * out sigma2 : 解像できなかった波の傾きの分散
 * out hess   : 高さのヘッシアン (xx, xy, yy) [1/m]
 * 返値       : x = 高さ [m], yz = 波平面上の勾配
 */
vec3 waterWaveAt( vec2 p2, vec3 p_ag, vec3 f_ag, vec3 s_ag,
                  float fp, float fp_aa, vec4 shore, float shore_depth_m,
                  bool shore_depth_known,
                  out float hb, out float sigma2, out vec3 hess,
                  out float surf, out float crest_curv, out float group )
{
    surf = 0.0;

    // 流れは場そのものを運ぶ。評価する位置を上流側へ戻せば、波も包絡も泡も
    // まとめて流れに乗る。波平面と align 座標の両方をずらさないと、位相の
    // ゆらぎに使うノイズだけ取り残されて模様が破綻する。
    vec2 adv2 = u_current * u_time;
    p2   -= adv2;
    p_ag -= adv2.x * f_ag + adv2.y * s_ag;

    vec3 hess_fld;
    float curv_fld;
    vec4 fld = waveField( p2, p_ag, f_ag, s_ag, u_align_size0, u_wave_speed,
                          fp, fp_aa, true, hess_fld, curv_fld );
    vec3 grp = waveGroup( p_ag, f_ag, s_ag, u_align_size0, u_wave_speed );

    // 包絡は積なので勾配は積の微分。E*grad(S) + S*grad(E)。
    vec3 env = vec3( grp.x * fld.x, grp.x * fld.yz + fld.x * grp.yz );

    // 法線の回転量は 0..1 を前提にしているが、波形は 0 中心なので写し直す。
    hb = 0.5 * env.x + 0.5;

    float height = u_wave_height;
    float ge     = height * grp.x;
    sigma2 = ge * ge * fld.w;

    // 包絡の 2 階微分は無視する (緩やかなので集光の判定には影響しない)。
    hess = ge * hess_fld;
    crest_curv = ge * curv_fld;

    // 群の包絡を [0,1] に正規化して出す。波高への効き方 (振れ幅 22%) では
    // 白波の分布が均一に見えるので、白波側では別に強く効かせる。実際の
    // 白波の被覆率は波のエネルギーに対して強く非線形なので、そのほうが近い。
    group = clamp( ( grp.x - ( 1.0 - GROUP_STRENGTH ) ) / GROUP_STRENGTH, 0.0, 1.0 );

    vec3 open = vec3( height * env.x, height * env.yz );

#if !WATER_SHORE_WAVES
    return open;
#endif
    if ( !u_use_shore_map || u_shore_waves <= 0.0 ) {
        return open;
    }

    // 岸へ寄るほど打ち寄せる波が支配的になる。sqrt を噛ませるのは、岸の近くで
    // 急に切り替わらないようにするため。
    float w = clamp( sqrt( clamp( shore.z, 0.0, 1.0 ) ), 0.0, 1.0 );

    vec2  sg;
    float sphase;
    float sw = shoreWave( shore, shore_depth_m, shore_depth_known, fp_aa, sg, sphase );

    // 砕波の帯。「細い砕波線 + 通り過ぎた後ろに残る白い乱流」の非対称さを出す。
    //
    // 鋸歯 (fract) は使えない。距離が 8bit で量子化されているので、段差が
    // そのまま網目のディザリングになる。帯域制限された正弦のべき乗を使い、
    // 指数を峰の前後で変えて非対称にする。前は鋭く、後ろは緩い。
    //
    // 峰は phase = pi/2。時間項が正なので、峰が通り過ぎた点は phase が
    // pi/2 より大きくなる。cos は峰で 0、通過後に負なので、これで前後が分かる。
    float su   = max( 0.5 + 0.5 * sin( sphase ), 0.0 );
    float past = 0.5 - 0.5 * cos( sphase );          // 峰の手前 0、通過後 1
    surf = pow( su, mix( SURF_FRONT, SURF_BACK, past ) );

    // 岸に近いほど波高も落とす。汀線で波が地形を突き抜けるのを防ぐ。
    float amp = height * mix( SHORE_HEIGHT_MIN, 1.0, w );

    // 沖の波と同じ群の包絡を掛ける。これが無いと等間隔の稜線が延々と並び、
    // うねりではなく畝のように見える。実際の波は数本ごとに大きいものが来る。
    // 包絡は積なので勾配は積の微分。
    float sh_h = amp * sw;
    vec2  sh_g = amp * sg;
    vec3 shore_wave = vec3( grp.x * sh_h, grp.x * sh_g + sh_h * grp.yz );

    // 閉じたポリゴンでは全方位に岸があるので、距離だけで判定すると水面の中央から
    // 四方の岸へ同時に波が広がってしまう。実際の海はうねりが一方向から来て、
    // それに面した岸だけが波立ち、風下側の岸は陰になる。
    // shore.xy は「最も近い岸への向き」なので、うねりの向きとの内積で
    // 正面を向いた岸だけを残す。砕波も同じ判定で遮る。
    surf *= smoothstep( 0.0, SHORE_FACING_SOFT, dot( shore.xy, u_shore_wave_dir ) )
          * smoothstep( SHORE_COH_MIN, 1.0, shore.w )
          * u_shore_waves;

    float facing  = dot( shore.xy, u_shore_wave_dir );
    float shelter = smoothstep( 0.0, SHORE_FACING_SOFT, facing );

    // 中線 (最も近い岸が切り替わる稜線) では向きが反転し、法線が折れて細い筋に
    // 見える。事前に計算した一貫性で落とす。
    shelter *= smoothstep( SHORE_COH_MIN, 1.0, shore.w );

    float t = max( w, SHORE_BLEND_MIN );
    vec3  blended = mix( shore_wave, open, t );
    return mix( open, blended, u_shore_waves * shelter );
}


// 水の屈折率。水中へ入る光路長と、集光の光線変位に使う。
#define WATER_IOR 1.33

// 空気→水の光線変位係数 1 - 1/n。深さ t での水平変位は
// -WATER_RAY_C * t * grad(h)。屈折率から導く (直接書くと屈折と食い違う)。
#define WATER_RAY_C ( 1.0 - 1.0 / WATER_IOR )


