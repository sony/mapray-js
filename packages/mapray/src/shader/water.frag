/**
 * 水面のフラグメントシェーダー
 *
 * 大気ライティングと空気遠近の uniform / 関数は前文と atmosphere_ground.glsl が
 * 提供する。
 *
 * 水面色は線形値なので、空気遠近は sRGB 前提の `mapray_atmosphere_compose_AP`
 * ではなく `_linear` 版へ渡す。
 */


// 品質と水域の種類で持たない機能 (WaterFeatures.shaderVariant)。無ければ全機能を持つ。
#ifndef WATER_SSR
#define WATER_SSR 1
#endif
#ifndef WATER_REFRACTION
#define WATER_REFRACTION 1
#endif
#ifndef WATER_CAUSTICS
#define WATER_CAUSTICS 1
#endif
#ifndef WATER_FOAM_HISTORY
#define WATER_FOAM_HISTORY 1
#endif

// 空気→水 (屈折率 1.333) の垂直入射反射率 ((1-1.333)/(1+1.333))^2。
// フレネル、GGX 鏡面、水柱への入射透過率で共用する。
#define WATER_F0 0.02

// 水底の模様の基準周期 [m]。
#define SEABED_PERIOD 9.0

in vec4 v_position;                 // 位置 (モデル座標系)
in vec3 v_normal;                   // ポリゴン法線 (モデル座標系)
uniform vec3 u_light_dir;           // 太陽へ向かう方向ベクトル ViewCS (視点座標系)
uniform float u_sun_specular;       // 鏡面の鋭さ。GGX の粗さへ換算して使う
uniform float u_sun_angular_radius; // 太陽の角半径 [rad]
uniform float u_moon_angular_radius; // 月の角半径 [rad]
uniform float u_sun_specular_strength; // 鏡面反射の強度倍率 (1.0 が物理値)
uniform float u_reflection_scale;      // フレネル反射率の倍率 (1.0 が物理値)
uniform bool u_atmosphere_lut_ready;   // 大気 LUT が有効か
uniform bool u_filtered_fresnel;    // 解像しない波の傾きでフレネルを平均するか (実験中)

out vec4 FragColor;


// 汀線マップの可視化。0 で通常描画。1 = 岸までの距離、2 = 岸への向きと一貫性、
// 3 = 水深、4 = タイルの割り当て。デバッグ専用で、水面の陰影は一切描かない。
uniform int u_debug_view;

uniform bool u_use_ssr;             // 画面空間反射を探すか
uniform mat4 u_obj_to_view;         // モデル座標系から視点座標系への変換
uniform mat4 u_view_to_gocs;        // 視点座標系から GOCS への変換 (回転部だけ使う)
uniform mat4 u_view_to_align_gocs0; // 一番長い波のテクセル取得用行列
uniform vec3 u_wave_model;          // 波の方向 モデル座標系

uniform float u_water_diffuse_min;  // 水柱に入る太陽光の N·L の下限

// 水の固有光学特性 [1/m]。色はこの 2 つと位相からしか出ない (見た目ノブは持たない)。
uniform vec3  u_water_sigma_a;        // 吸収係数
uniform vec3  u_water_sigma_s;        // 散乱係数
uniform vec3  u_water_sigma_bb;       // 後方散乱係数
uniform float u_water_phase_g;        // Henyey-Greenstein の非対称パラメータ
// 緑が片道で 1/e² まで落ちる深さ [m] (= 2/σt の緑成分)。水柱の式には入らず、
// 水底の礫の混ざり具合の尺度としてだけ使う。
uniform float u_water_visibility_depth;
uniform vec3  u_seabed_sand;        // 水底の砂の反射率
uniform vec3  u_seabed_rock;        // 水底の礫の反射率
// 描き終えた不透明シーンのコピー (画面解像度)。地形・B3D・点群・エンティティが
// 入っている。水面はこのコピーを取った後に描かれるので、水面自身は入らない。
uniform bool  u_use_depth_absorption; // コピーの深度が使えるか (スナップショットが無ければ false)
uniform bool  u_seabed_real;          // コピーの深度を水深にするか (仮想・混合では false)
uniform sampler2D u_depth_texture;    // コピーの深度
uniform mat4  u_view_to_clip;         // 深度値から視点座標系 z を戻すのに使う

// 屈折 (水底の透け) とコースティクス。
uniform sampler2D u_scene_color_texture;   // コピーのカラー。HDR パスでは線形、LDR 直描画では表示色 (sampleSnapshotColor() が揃える)
uniform float u_water_refraction;          // 屈折の強さ [0,1]
uniform float u_water_caustics;            // コースティクスの強さ (0 で無効)

// --- 白波 ---
uniform float u_foam_strength;      // 白波の量 (0 で無効)
uniform float u_foam_break_ratio;   // 砕波とみなす 波高/水深 の比
uniform float u_foam_slope;         // 砕波とみなす傾き (傾き RMS に対する比)
uniform float u_foam_crest;         // 峰とみなす曲率 (曲率 RMS に対する比)
uniform float u_foam_shore;         // 汀線際に足す白波の量
uniform float u_foam_albedo;        // 泡の反射率
uniform float u_foam_group;         // 波の群れで白波の量を変調する強さ

// 泡が流される速さ (波の位相速度に対する比)。深水波の Stokes ドリフトは
// 位相速度の数 % なので、その程度に置く。
#define FOAM_DRIFT 0.06

// 泡の模様を峰の方向へ伸ばす倍率。等方的だと粒々に見えるが、伸ばしすぎると
// 細胞が細長くなり、板が並んだように見える。
#define FOAM_STRETCH 2.2

// 引き当て座標を波の勾配で歪める量 [セル]。
// Voronoi の細胞境界は直線なので、歪めないと縁がまっすぐな多角形になる。
// 泡は水面に乗っているので、水面の形に沿って歪むのが自然でもある。
#define FOAM_WARP 1.8

// 泡の履歴マップ (更新パスで書き込んだもの)。R に泡の量 [0,1]。
// これが無い (時定数 0 / 生成前) ときは、その場の砕波条件だけで泡を出す。
uniform bool  u_use_foam_map;
uniform sampler2D u_foam_texture;
uniform vec2  u_foam_patch_origin;  // パッチ原点 (波平面座標 [m])
uniform float u_foam_patch_size;    // パッチの一辺 [m]
uniform vec3  u_foam_align_delta;   // align 原点のずれ (更新側との差, GOCS)

in vec3  v_sky_ambient;             // 水面へ降る半球散乱光 (太陽。E_sun = 1 あたり)
in vec3  v_moon_ambient;            // 同、月 (E_moon = 1 あたり)

// 月。main が太陽と同じ手順で求め、以下の照明関数が太陽と同じ形で読む。
// (u_moon_dir_gocs / u_moon_illuminance は atmosphere_ground.glsl の宣言)
vec3 g_moon_light_v = vec3( 0.0, 0.0, 1.0 );   // 月へ向かう方向 (視点座標系)
vec3 g_T_moon       = vec3( 0.0 );             // 水面から月方向の透過率 (月が無ければ 0)
in vec3  v_gocs_position;           // GOCS 座標 (AP / 物理ライティング用)

uniform float u_wave_normal_rotation_angle;
uniform float u_wave_partial_delta_angle;


/**
 * Schlick のフレネル近似。
 *
 * pow(x,5) ではなく乗算で組む。水面は 1 画素で 4 回以上ここを通るので、
 * 超越関数のままだと本数ぶんそのまま効く。
 */
float schlick( float f0, float c )
{
    float c2 = c * c;
    return f0 + ( 1.0 - f0 ) * ( c2 * c2 * c );
}


/**
 * 水柱に降る下向き照度 E_down。
 *
 * 単位と形は地表 (mapray_atmosphere_physical_light) と同じ
 * (N·L × T_sun + ambient) × E_sun。水面は自己発光しないので、水体色は
 * この照度を水柱の散乱率で返したものとして組む。半球散乱光を足さないと
 * 影側と夜の水面が黒く沈み、地表と明るさが乖離する。
 *
 * 入射角にはポリゴン法線を使う。波法線で N·L を取ると水体色が波のかたちに
 * 沿って明暗し、水面がゴムシートのように見える。水柱の散乱は波長より深い所で
 * 起きるので、実際の水は局所の傾きでは色が変わらない。
 *
 * 太陽ぶんには水面での屈折透過率 (1 - F) を掛ける。かすめる入射で水中に入る
 * 光が減り、その分が鏡面反射へ回るので、反射との合計でエネルギーが保存する。
 *
 * flat_norm : ポリゴン法線 (視点座標系)
 * light     : 太陽へ向かう方向 (視点座標系)
 * sun_color : 水面から太陽方向の透過率 T_sun
 */
// 平行光ぶんだけ。単散乱は向きを持つので、拡散の天空光と混ぜて渡せない。
vec3 downwellingDirect( vec3 flat_norm, vec3 light, vec3 T_light )
{
    // ノブは影側の水が沈み込みすぎないようにする N·L の下限として使う。
    float ndl = max( dot( flat_norm, light ), u_water_diffuse_min );
    float f   = schlick( WATER_F0, 1.0 - ndl );
    return ( 1.0 - f ) * ndl * T_light;
}

vec3 downwellingFrom( vec3 flat_norm, vec3 light, vec3 T_light, vec3 ambient )
{
    return downwellingDirect( flat_norm, light, T_light ) + ambient;
}

// 太陽と月の合計。月は地表 (mapray_atmosphere_physical_light) と同じ tint で足す。
vec3 waterDownwelling( vec3 flat_norm, vec3 light, vec3 sun_color )
{
    vec3 E = downwellingFrom( flat_norm, light, sun_color, v_sky_ambient ) * u_sun_illuminance;
    if ( u_moon_illuminance > 0.0 ) {
        E += downwellingFrom( flat_norm, g_moon_light_v, g_T_moon, v_moon_ambient )
           * u_moon_illuminance * MAPRAY_MOONLIGHT_TINT;
    }
    return E;
}


/**
 * 深度バッファ値から視点座標系の z を復元する。
 *
 * clip.z = P[2][2]·z + P[3][2] 、 clip.w = P[2][3]·z なので
 *   z = P[3][2] / ( ndc_z·P[2][3] − P[2][2] )
 * 射影行列から解くため near/far を個別に渡す必要がない。
 */
float viewZFromDepth( float depth )
{
    float ndc_z = depth * 2.0 - 1.0;
    float denom = ndc_z * u_view_to_clip[2][3] - u_view_to_clip[2][2];
    return u_view_to_clip[3][2] / ( abs( denom ) < 1e-9 ? 1e-9 : denom );
}


/**
 * シーンのコピーのカラーを線形のシーン単位で引く。
 *
 * コピーは表示色 (トーンマップ後・sRGB) なので、水面の線形な合成へ混ぜる前に
 * 戻す。戻し方は水面自身の出力エンコードの逆で、鏡のように写すだけの画素は
 * 元の表示色に戻る。
 */
vec3 sampleSnapshotColor( vec2 uv )
{
    vec3 c = texture( u_scene_color_texture, uv ).rgb;
    // HDR パスではコピーも線形 (RGBA16F) なのでそのまま。LDR 直描画ではキャンバスの
    // 表示色なので、空と同じ tonemap の逆写像で線形へ戻す。
    return u_ldr_output ? mapray_ldr_tonemap_inverse( c ) : c;
}


/**
 * シーンのコピーの深度から、水面の裏にある不透明物までの視線に沿った距離 [m]。
 *
 * 当たったものが海底とは限らない (対岸・橋脚・船)。コピーが無いか背後に何も
 * 無ければ -1 を返す。
 */
float snapshotPathLength( vec4 p_v )
{
    if ( !u_use_depth_absorption ) {
        return -1.0;
    }
    float scene_depth = texelFetch( u_depth_texture, ivec2( gl_FragCoord.xy ), 0 ).r;
    if ( scene_depth >= 1.0 ) {
        return -1.0;
    }
    float z_water = min( p_v.z, -1e-4 );
    float z_scene = viewZFromDepth( scene_depth );
    // 同じ視線上の 2 点なので、視線長の比から光路長が出る。
    return length( p_v.xyz ) * max( z_scene / z_water - 1.0, 0.0 );
}


// 峰を透ける光の前方散乱の鋭さ。水中の単散乱は強い前方散乱で、Henyey-Greenstein
// の g は 0.7-0.95 と報告される。上げるほど逆光のときだけ光る。
#define SSS_G 0.72


/**
 * Henyey-Greenstein 位相関数。
 *
 * 峰の透過光は前方散乱が支配的で等方ではない。向き依存が無いと、順光でも峰が
 * 緑に光り続ける。
 */
float hgPhase( float mu, float g )
{
    float g2 = g * g;
    float d  = 1.0 + g2 - 2.0 * g * mu;
    return ( 1.0 - g2 ) / ( 4.0 * MAPRAY_PI * d * sqrt( max( d, 1e-4 ) ) );
}


// 拡散光が水中で進む平均光路の、鉛直厚みに対する比 (Mobley 1994 の分布関数)。
// 平行光と違って向きが揃っていないぶん、同じ深さへ届くのに長く進む。
#define WATER_DIFFUSE_PATH 1.25

// 照度反射率 R = f·b_b/(a+b_b) の f (Morel & Prieur 1977、Gordon 1988)。
#define WATER_DIFFUSE_REFLECTANCE_F 0.33


/** 消光係数 σt = σa + σs [1/m]。 */
vec3 waterSigmaT()
{
    return u_water_sigma_a + u_water_sigma_s;
}


/**
 * 水面の外の方向 dir に対する、屈折した方向の傾き (鉛直に対する 1/cos)。
 *
 * Snell で sinθ' = sinθ / n なので、かすめる入射でも θ' は全反射角 48.8° を
 * 超えない。戻り値は [1, 1.51] に収まり、0 割りの番犬が要らない。
 */
float waterSlant( vec3 flat_norm, vec3 dir )
{
    float c  = max( dot( flat_norm, dir ), 0.0 );
    float s2 = ( 1.0 - c * c ) / ( WATER_IOR * WATER_IOR );
    return inversesqrt( max( 1.0 - s2, 1e-4 ) );
}


/** 水面の外の方向 dir を、水中で光源へ向かう方向へ屈折させる (単位ベクトル)。 */
vec3 waterRefractedToward( vec3 flat_norm, vec3 dir )
{
    vec3 t = ( dir - dot( flat_norm, dir ) * flat_norm ) / WATER_IOR;
    return t + sqrt( max( 1.0 - dot( t, t ), 0.0 ) ) * flat_norm;
}


/**
 * 水柱の単散乱 (UE5 Single Layer Water の解析積分)。
 *
 * 視線に沿った距離 t の点へ届く光は exp(-σt·t·s_l/s_v) まで減り、そこから
 * 視線方向へ散乱した分がさらに exp(-σt·t) 減る。t で積むと閉じた形になる。
 *
 * sigma_t : 消光係数
 * path_v  : 視線が水中を通る長さ [m]
 * path_l  : 光源が水面から水底まで通る長さ [m] (鉛直の厚み × s_l)
 * E       : 水平面あたりの下向き照度
 * s_l     : 光源の傾き (水平面あたりの照度を面直へ直す)
 * mu      : 散乱角の cos
 */
vec3 columnSingleScatter( vec3 sigma_t, float path_v, float path_l, vec3 E,
                          float s_l, float mu )
{
    float ratio = path_l / max( path_v, 1e-4 );
    vec3 build = vec3( 1.0 ) - exp( -sigma_t * ( path_v + path_l ) );
    return u_water_sigma_s * ( hgPhase( mu, u_water_phase_g ) * s_l )
         * E * build / max( sigma_t * ( 1.0 + ratio ), vec3( 1e-6 ) );
}


/**
 * 水柱の多重散乱。
 *
 * 海が明るいのは多重散乱による。単散乱だけを真の位相 (g ≈ 0.9) で積むと、
 * 見下ろす幾何が後方散乱になって 30 倍以上暗くなる。半無限水柱の照度反射率
 * R∞ = f·b_b/(a+b_b) を足す。戻る光を決めるのは後方散乱係数 b_b で、拡散近似の
 * σs(1-g) は吸収が支配する水では 5 倍以上明るく出る。
 *
 * h : 鉛直の水の厚み [m]
 */
vec3 columnMultiScatter( vec3 sigma_t, float path_v, float h, vec3 E )
{
    vec3 R_inf = WATER_DIFFUSE_REFLECTANCE_F * u_water_sigma_bb
               / max( u_water_sigma_a + u_water_sigma_bb, vec3( 1e-6 ) );
    vec3 build = vec3( 1.0 ) - exp( -sigma_t * ( path_v + h * WATER_DIFFUSE_PATH ) );
    return R_inf * ( 1.0 / MAPRAY_PI ) * E * build;
}


/** 単散乱アルベド σs/σt。峰の透過光の色。 */
vec3 waterSingleScatterAlbedo()
{
    return u_water_sigma_s / max( waterSigmaT(), vec3( 1e-6 ) );
}




/**
 * 峰の透過光 (pseudo subsurface scattering)。
 *
 * 波の峰は水の層が薄いので、逆光では太陽光が向こう側から透けて見える。厚みが
 * 薄いぶん赤だけが吸われるため、透過光は必ず緑〜シアンに寄る。色は吸光係数が
 * 決めるので、専用のノブは持たない。
 *
 * 峰の判定は「平均水面より高い」かつ「急峻」の積で、どちらも波の場の RMS で
 * 割った sigma 単位で見る。絶対値で置くと wave_height / wave_length を変える
 * たびに閾値の意味が変わる。
 * 急峻さを掛けないと、うねりの広い山の上が一様に光って板が発光して見える。
 *
 * 前方散乱のピークは視線と太陽が同じ向き (逆光) のとき。dot(-eye, light) は
 * 符号が逆で順光のときに光るので、dot(eye, light) を使う。
 *
 * albedo    : 水柱の単散乱アルベド σs/σt (ここが 0 なら透過光も出ない)
 * eye       : 視点から水面へ向かう方向 (視点座標系)
 * light     : 水面から太陽へ向かう方向 (視点座標系)
 * sun_color : 水面から光源方向の透過率 (T_sun または T_moon)
 * E_light   : 光源の照度 (E_sun = 1 単位。月なら tint 込み)
 * hg        : x = 高さ [m], yz = 勾配
 * 返値      : 空気遠近と同じ単位の線形輝度
 */
vec3 crestTransmission( vec3 albedo, vec3 eye, vec3 light, vec3 sun_color, vec3 E_light,
                        vec3 hg )
{
    float mu = dot( eye, light );
    if ( mu <= 0.0 ) {
        return vec3( 0.0 );                  // 順光では透過光は目に来ない
    }

    // 峰の頂き付近で、かつ急峻な所だけ。0.25 sigma から 1.2 sigma で立ち上げる。
    // 波の場が作る h_sigma と s_sigma は 2 sigma 程度までしか届かないので、
    // 立ち上げをそれ以上に置くと 2 つの積がほぼ全画素でゼロになる。
    float kb      = MAPRAY_TWO_PI / max( u_align_size0, 0.01 );
    float h_sigma = hg.x / max( u_wave_height * WAVE_HEIGHT_RMS, 1e-3 );
    float s_sigma = length( hg.yz )
                  / max( u_wave_height * kb * WAVE_SLOPE_RMS, 1e-4 );
    float crest = smoothstep( 0.25, 1.2, h_sigma ) * smoothstep( 0.25, 1.2, s_sigma );
    if ( crest <= 0.0 ) {
        return vec3( 0.0 );
    }

    // 光が抜ける厚み。峰の高さぶんを片道で通る。峰が高いほど赤が落ちて緑が残る。
    vec3 T_c = exp( -waterSigmaT() * hg.x );

    // 水面での屈折透過率。かすめる入射では入る光が減る。
    float f = schlick( WATER_F0, 1.0 - mu );

    return albedo * hgPhase( mu, SSS_G ) * T_c * sun_color * E_light
         * ( 1.0 - f ) * crest;
}


/**
 * 水底の反射率。
 *
 * 水深データを持たない水域では、シーンのコピーに映っているのは海面を撮った航空写真で、
 * それを水底として透かすと沈んだ街に見える。絵は位置から作る。
 *
 * 深いほど礫が増える。尺度は見通しの深さで、水が濁るほど浅い所から礫になる。
 *
 * b_ag    : 水底の位置 (align GOCS)
 * depth_m : 水深 [m]
 */
vec3 seabedAlbedo( vec3 b_ag, float depth_m )
{
    vec3 g;
    // 周期を倍々にすると格子が揃って同じ模様の拡大に見えるので、比は無理数寄りに取る。
    // z をずらすのは、同じ断面を拡大しただけに見せないため。
    float n = sampleNoiseSigned( b_ag, SEABED_PERIOD, g )
            + 0.50 * sampleNoiseSigned( b_ag + vec3( 0.0, 0.0, 37.0 ), SEABED_PERIOD * 0.41, g )
            + 0.25 * sampleNoiseSigned( b_ag + vec3( 0.0, 0.0, 91.0 ), SEABED_PERIOD * 0.17, g );
    n *= 1.0 / 1.75;

    // 浅い所は砂、深い所ほど礫が増える。
    float rock = clamp( 0.5 + 0.5 * n + 0.35 * depth_m / u_water_visibility_depth, 0.0, 1.0 );
    return mix( u_seabed_sand, u_seabed_rock, rock );
}



/**
 * コースティクスの照度倍率。
 *
 * 平行光が波面で屈折して深さ d の底に達するとき、光線写像
 *   x -> x - c*d*grad(h)      c = 1 - 1/n  (n = 1.33)
 * のヤコビアン行列式 1 - x + O(x²) (x = c·d·∇²h) の逆数が照度の倍率になる。
 * 行列式と同じ一次で 1 + x とし、0 で切る。∇²h の平均は 0 なので画素平均は 1 に戻る
 * (切った x < -1 の尾のぶんだけ上回る)。発散側だけ 1/(1-x) にすると平均が 1 を超える。
 *
 * hess    : ヘッシアン (xx, xy, yy)。波平面上
 * depth_m : 水深 [m]
 */
float causticGain( vec3 hess, float depth_m )
{
    float x = WATER_RAY_C * depth_m * ( hess.x + hess.z );
    return max( 1.0 + x, 0.0 );
}


/**
 * GGX (Trowbridge-Reitz) 鏡面反射。D · V · F · n·l を返す。
 *
 * n     : 法線、l : 面から光源、v : 面から視点 (いずれも視点座標系・正規化済み)
 * alpha : GGX の粗さ
 * f0    : 垂直入射反射率
 *
 * 正規化 Phong との違いはローブの裾。GGX は裾が長く、太陽から離れた角度にも
 * 弱い輝きが残るため、波の稜線に沿って海面特有の縦長の光条になる。
 *
 * [WMLT07] Walter, Marschner, Li, Torrance,
 *          "Microfacet Models for Refraction through Rough Surfaces", EGSR 2007
 */
float calcSpecularGGX( vec3 n, vec3 l, vec3 v, float alpha, float f0 )
{
    float nl = dot( n, l );
    if ( nl <= 0.0 ) return 0.0;

    vec3  h  = normalize( l + v );
    float nv = max( dot( n, v ), 1e-4 );
    float nh = max( dot( n, h ), 0.0 );
    float vh = max( dot( v, h ), 0.0 );

    float a2 = alpha * alpha;
    float dn = nh * nh * ( a2 - 1.0 ) + 1.0;
    float D  = a2 / ( MAPRAY_PI * dn * dn );

    // Smith 高さ相関マスキング。4·n·l·n·v の除算を含んだ形。
    float gv = nl * sqrt( nv * nv * ( 1.0 - a2 ) + a2 );
    float gl = nv * sqrt( nl * nl * ( 1.0 - a2 ) + a2 );
    float V  = 0.5 / max( gv + gl, 1e-6 );

    float F = schlick( f0, 1.0 - vh );

    return D * V * F * nl;
}


/**
 * 波の高さと、接線基底 (f_v, s_v) 方向の勾配。
 *
 * 波の場は水面上の 2 次元直交座標で定義する。align 座標の xy をそのまま使うと、
 * align の軸は GOCS の軸なので水面が GOCS の Z 軸に垂直でない限り (= ほぼ常に)
 * 波の場が異方的に潰れる。接線基底へ射影すれば等長写像になり、緯度や向きに
 * よらず同じ波長・同じ形になる。
 *
 * 場そのものの評価は common/water_wave.glsl と共有する (泡の更新側と同じ波で
 * なければ模様がずれる)。
 *
 * lod        : 画素フットプリントに対する倍率 (u_wave_partial_delta_angle 由来)
 * out hb     : 波の高さ (0〜1 正規化)。法線の回転量に使う
 * out sigma2 : 解像できなかった波の傾きの分散。GGX の roughness に加算する
 * out fp_out : 画素が覆う水面上の距離 [m]。白波のエイリアス対策に使う
 * out hess   : 高さのヘッシアン (xx, xy, yy)。コースティクスに使う
 * 返値       : x = 高さ [m], y = dh/df, z = dh/ds
 */
vec3 getWaterHeightAndGrad( vec4 p_v, vec3 f_v, vec3 s_v, float lod,
                            out float hb, out float sigma2, out vec3 hess,
                            out float fp_out, out float surf_out, out vec3 p_ag_out,
                            out float curv_out, out float group_out, out vec4 shore_out,
                            out float shore_depth_out, out bool shore_depth_known_out,
                            out vec3 f_ag_out, out vec3 s_ag_out )
{
    mat3 v_to_ag = mat3( u_view_to_align_gocs0 );

    vec3 p_ag = ( u_view_to_align_gocs0 * p_v ).xyz;
    vec3 f_ag = v_to_ag * f_v;
    vec3 s_ag = v_to_ag * s_v;

    // 水面上の直交座標。f_v は波の進行方向なので x 軸がそのまま主方向になる。
    vec2 p2 = vec2( dot( p_ag, f_ag ), dot( p_ag, s_ag ) );

    // 画素が覆う水面上の距離。斜めから見ると足跡は視線方向に極端に伸びる。
    // ここで水域の種類で分ける。
    //  - 波を残すかどうか (fp) は幾何平均。最悪値で切ると面が傾いた所で
    //    全ての波が一斉に消える。
    //  - 鏡面ローブを広げる量 (fp_aa) は最悪値。解像できていない方向が
    //    ひとつでもあればスペキュラはちらつくので、そちらに合わせる。
    vec2  fw    = fwidth( p2 );
    float fp    = sqrt( max( fw.x * fw.y, 1e-8 ) ) * lod;
    float fp_aa = max( max( fw.x, fw.y ), 1e-8 ) * lod;

    fp_out = fp;
    p_ag_out = p_ag;
    f_ag_out = f_ag;
    s_ag_out = s_ag;

    // 汀線マップは 1 画素で 1 回だけ引き、白波側へは結果を渡す。
    shore_out = sampleShore( v_gocs_position, shore_depth_out, shore_depth_known_out );
    vec3 hg = waterWaveAt( p2, p_ag, f_ag, s_ag, fp, fp_aa,
                           shore_out, shore_depth_out, shore_depth_known_out, hb, sigma2, hess,
                           surf_out, curv_out, group_out );

    // 画素内で傾きがどれだけ振れているか。LOD フェードは平均的な解像限界しか
    // 見ていないので、ここで足す (スペキュラのアンチエイリアス)。
    //
    // 画素内で傾きが線形に変わるとみなせば分散は (変化量)^2 / 12。変化量を
    // そのまま分散にすると GGX の粗さが一桁膨らみ、太陽の輝きが視直径より
    // ずっと広がる。fwidth は |ddx| + |ddy| なので軸ごとに取る。まとめて
    // 2 乗すると交差項が乗ってさらに過大になる。
    vec2 gx = dFdx( hg.yz );
    vec2 gy = dFdy( hg.yz );
    sigma2 += ( dot( gx, gx ) + dot( gy, gy ) ) / 12.0;

    return hg;
}


/**
 * 波の勾配から法線を作る。
 *
 * u_wave_normal_rotation_angle は波の稜線を進行方向へ傾ける非物理のノブ。
 * 傾けた結果を唯一の陰影法線として扱う (フレネル・反射・鏡面すべてで共用)。
 */
vec3 getWaveNormal( vec3 f_v, vec3 s_v, vec3 n_v, vec2 grad, float hb )
{
    vec3 t_x = normalize( vec3( 1.0, 0.0, grad.x ) );
    vec3 t_y = normalize( vec3( 0.0, 1.0, grad.y ) );
    vec3 n_w = normalize( cross( t_x, t_y ) );

    float theta = ( 0.25 * MAPRAY_PI ) * hb;
    theta *= ( u_wave_normal_rotation_angle / 90.0 );

    float c = cos( theta );
    float s = sin( theta );
    vec3 ret = - s * t_x + c * n_w;

    return normalize( ret.x * f_v + ret.y * s_v + ret.z * n_v );
}


/**
 * @summary 反射光の計算
 */

// --- 画面空間反射 (SSR) ---
//
// 反転カメラでシーンをもう一度描く代わりに、描き終えた不透明シーンのコピー
// (カラーと深度) を反射方向へ辿って引く。ドローコールが倍にならず、鏡像テクスチャと
// その全階層ミップマップの生成も要らない。コピーには地形・B3D・点群・エンティティが
// 揃って入っているので、レイが止まった面の色がその面の色になる。
//
// 引けるのは画面に写っているものだけなので、外れたぶんは空 (SkyView LUT) に
// フォールバックする。水面の反射は視線がかすめるほど画面の上へ抜けるので、外れる割合は
// 水平線に近いところほど大きい。

// 探索のステップ数。画面に出ているレイの全長をこれで割るので、ステップ幅は画面の
// 大きさに比例する。増やすほど細い地形を拾えるが、当たり判定の質は
// 厚みの仮定で頭打ちになる。描画品質で変わるので uniform で受ける。
uniform int u_ssr_steps;

// ループの上限。非定数の条件でも展開できるよう、コンパイル時の上限を与える。
#define SSR_STEPS_MAX 64

// 交点を挟んでからの二分探索の回数。残差 画面上のレイ長/(ステップ数·2^n) が述語の 1 テクセルを切るのが要件。
uniform int u_ssr_refine;

// u_ssr_refine の上限。理由は SSR_STEPS_MAX と同じ。
#define SSR_REFINE_MAX 10

// 面の厚みの仮定 (視点からの距離に対する比)。深度バッファは面の位置しか
// 持たないので、レイが面の裏へ回ったとき「その面の向こう側」なのか
// 「その面に当たった」のかをこれで分ける。
#define SSR_THICKNESS 0.05

// 探索に使う法線を平らな水面へどれだけ寄せるか [0,1]。
//
// 波法線そのままで辿ると、隣り合う画素のレイが数十度ずれて当たり外れが
// 画素ごとに切り替わり、反射が粒状のノイズになる (1 本のレイは広いローブの
// 1 標本でしかない)。平らな面へ寄せて辿ると隣の画素と同じものに当たり、
// 波によるゆらぎは当たった先の uv をずらして戻す。
#define SSR_TRACE_FLATTEN 0.82

// 当たり先の uv をずらす量 [uv/傾き]。波の傾きに比例させる。
#define SSR_WOBBLE 0.10

// 解像できずに落とした波のぶんの ぼかし半径の上限 [uv]。
#define SSR_BLUR_MAX 0.03


/**
 * 反射方向を画面空間で辿り、当たった不透明物の色を返す。
 *
 * p_v    : 水面の位置 (視点座標系)
 * dir_v  : 反射方向 (視点座標系、単位ベクトル)
 * wobble : 当たった先の uv をずらす量 (波によるゆらぎ)
 * sigma2 : 解像できず落とした波の傾きの分散 (ぼかし量に使う)
 * conf   : 見つかった確からしさ [0,1]。0 のとき返値に意味は無い
 */
vec3 traceScreenSpaceReflection( vec3 p_v, vec3 dir_v, vec2 wobble, float sigma2,
                                 out float conf )
{
    conf = 0.0;

    vec2 size = vec2( textureSize( u_depth_texture, 0 ) );

    // レイは深度バッファが表せるところ (far 平面) まで伸ばす。水面までの距離を
    // 基準にすると、足元の水面から数十 km 先の山を映せない。画面外へ出た所で
    // 打ち切るので、長く取ってもステップ幅は変わらない。
    float t_max = -2.0 * viewZFromDepth( 1.0 );
    // カメラ平面より手前へ抜けると射影が破綻するので、その手前で切る。
    if ( dir_v.z > 1e-6 ) {
        t_max = min( t_max, ( -1e-2 - p_v.z ) / dir_v.z );
    }
    if ( t_max <= 0.0 ) {
        return vec3( 0.0 );
    }

    vec4 c0 = u_view_to_clip * vec4( p_v, 1.0 );
    vec4 c1 = u_view_to_clip * vec4( p_v + dir_v * t_max, 1.0 );
    if ( c0.w <= 1e-6 || c1.w <= 1e-6 ) {
        return vec3( 0.0 );
    }

    vec2 uv0 = ( c0.xy / c0.w ) * 0.5 + 0.5;
    vec2 duv = ( c1.xy / c1.w ) * 0.5 + 0.5 - uv0;
    // 視点座標系の z は clip.w = -z で持てる。画面上を等間隔に進みながら
    // 正しい z を得るには、z ではなく 1/w を線形に補間する。
    float iw0 = 1.0 / c0.w;
    float iw1 = 1.0 / c1.w;

    // 画面から出ていくところで打ち切る。切らないとステップの大半を画面の外で使う。
    float s_end = 1.0;
    for ( int a = 0; a < 2; ++a ) {
        if ( abs( duv[a] ) < 1e-8 ) continue;
        float s_out = max( ( 0.0 - uv0[a] ) / duv[a], ( 1.0 - uv0[a] ) / duv[a] );
        if ( s_out > 0.0 ) s_end = min( s_end, s_out );
    }
    if ( s_end <= 0.0 ) {
        return vec3( 0.0 );
    }

    // 探索開始の位相を画素ごとにずらす。揃えると当たり位置がステップ幅に量子化され、
    // 反射像に等高線状の段が出る。
    //
    // sin を使ったハッシュは画面が広いと sin の引数が大きくなり、値が縞に
    // 退化する。画素座標は整数なので整数ハッシュで散らす。
    uvec2 fc  = uvec2( gl_FragCoord.xy );
    uint  h   = fc.x * 1973u + fc.y * 9277u;
    h ^= h >> 15; h *= 0x2c1b3c6du; h ^= h >> 12; h *= 0x297a2d39u; h ^= h >> 15;
    float jitter = float( h & 0xffffffu ) * ( 1.0 / 16777216.0 );
    int   steps = clamp( u_ssr_steps, 1, SSR_STEPS_MAX );
    float ds    = s_end / float( steps );

    float s        = ds * ( 0.25 + 0.5 * jitter );
    float s_in     = 0.0;               // 最後に面の手前だった位置
    float s_hit    = -1.0;

    // 奥行きの比較は 1/w のまま行う。1/w は深度に対して一次で、レイ側は補間
    // そのものなので、探索の中から除算が消える (ステップ数ぶん効く)。1/w は視錐台の
    // 中で正なので、大小は z の奥行きと逆順に 1 対 1 で対応する。
    float m32   = u_view_to_clip[3][2];
    float inv_m32 = 1.0 / ( abs( m32 ) < 1e-9 ? 1e-9 : m32 );
    float iw_a  = ( u_view_to_clip[2][2] + u_view_to_clip[2][3] ) * inv_m32;
    float iw_b  = -2.0 * u_view_to_clip[2][3] * inv_m32;

    for ( int i = 0; i < steps; ++i ) {
        vec2  uv     = uv0 + duv * s;
        float iw_ray = mix( iw0, iw1, s );
        float d      = texelFetch( u_depth_texture, ivec2( uv * size ), 0 ).r;
        if ( d < 1.0 ) {
            // レイが面の裏へ回った所。手前にある面ほど 1/w は大きい。
            if ( iw_a + iw_b * d > iw_ray ) {
                // 厚みの判定は二分探索の後。めり込み量はステップ幅ぶん過大に出る。
                s_hit = s;
                break;
            }
        }
        s_in   = s;
        s     += ds;
        if ( s > s_end ) break;
    }
    if ( s_hit < 0.0 ) {
        return vec3( 0.0 );
    }

    // 交点を挟んで詰める。ステップ幅のままだと当たり位置が最大 1 ステップずれ、反射像が
    // 水面の形とは無関係な段になる。
    float lo = s_in, hi = s_hit;
    int refine = clamp( u_ssr_refine, 1, SSR_REFINE_MAX );
    for ( int i = 0; i < refine; ++i ) {
        float mid   = 0.5 * ( lo + hi );
        vec2  uv    = uv0 + duv * mid;
        float d     = texelFetch( u_depth_texture, ivec2( uv * size ), 0 ).r;
        if ( d < 1.0 && iw_a + iw_b * d > mix( iw0, iw1, mid ) ) hi = mid;
        else                                                    lo = mid;
    }

    // 厚みは詰めた位置で判定する。behind をステップ幅から切り離すため。
    float z_hit  = -1.0 / mix( iw0, iw1, hi );
    float z_lo   = -1.0 / mix( iw0, iw1, lo );
    float z_s    = viewZFromDepth( texelFetch( u_depth_texture, ivec2( ( uv0 + duv * hi ) * size ), 0 ).r );
    float thick  = max( SSR_THICKNESS * ( -z_s ), abs( z_hit - z_lo ) );
    float behind = z_s - z_hit;
    if ( behind > thick ) return vec3( 0.0 );

    float hit_slop = behind / thick;

    // 波によるゆらぎは、辿った先を画面上でずらして戻す。近くの水面ほど
    // 大きくずらさないと、平らな鏡のままに見える。
    vec2 uv_hit = clamp( uv0 + duv * hi + wobble, vec2( 0.0 ), vec2( 1.0 ) );

    // 確からしさ。境目が輪郭として出ないよう、外れ方それぞれを滑らかに落とす。
    // 画面の縁。
    vec2 e = smoothstep( vec2( 0.0 ), vec2( MAPRAY_WATER_SSR_EDGE_FADE ), uv_hit )
           * ( vec2( 1.0 ) - smoothstep( vec2( 1.0 - MAPRAY_WATER_SSR_EDGE_FADE ), vec2( 1.0 ), uv_hit ) );
    conf = e.x * e.y;
    // 厚みぎりぎりで通した当たりは、面の向こう側を拾っている可能性が高い。
    conf *= 1.0 - hit_slop * hit_slop;

    // 解像できずに落とした波のぶんを均す。反射方向は傾きの分散に対して
    // 2*sigma 広がるので、それを画面 uv へ写した半径で 4 点取る。これが無いと、
    // 遠景で波が消えたところの反射が鏡のまま鋭く出る。
    float r = min( u_view_to_clip[1][1] * sqrt( max( sigma2, 0.0 ) ), SSR_BLUR_MAX );
    if ( r < 1.0 / size.y ) {
        return sampleSnapshotColor( uv_hit );
    }
    return 0.25 * ( sampleSnapshotColor( uv_hit + vec2(  r, 0.0 ) )
                  + sampleSnapshotColor( uv_hit + vec2( -r, 0.0 ) )
                  + sampleSnapshotColor( uv_hit + vec2( 0.0,  r ) )
                  + sampleSnapshotColor( uv_hit + vec2( 0.0, -r ) ) );
}


// SkyView LUT が無いとき (大気なし / LUT 未生成) のフォールバック。
// ビュー座標系の z で色を作る非物理のグラデーションで、表示輝度で決めた値なのでシーン単位へ写す。

vec3 getSkyColorFallback( vec3 e )
{
    e.z = max( e.z, 0.0 );
    float r = ( 1.0 - e.z ) * ( 1.0 - e.z );
    float g = 1.0 - e.z;
    float b = 0.6 + ( 1.0 - e.z ) * 0.4;
    return vec3( r, g, b ) * ( MAPRAY_WATER_SKY_FALLBACK_LEVEL * u_inv_ldr_exposure );
}


/**
 * 泡の履歴マップから泡の量を引く。x が沖の白波、y が岸の砕波。
 *
 * 引き当ては水面の位置。パッチの外や無効時は 0 を返し、呼び出し側は
 * その場の砕波条件だけになる。
 */
vec2 sampleFoamMap( vec3 p_ag, vec3 f_ag, vec3 s_ag )
{
#if !WATER_FOAM_HISTORY
    return vec2( 0.0 );
#endif
    if ( !u_use_foam_map ) {
        return vec2( 0.0 );
    }
    // align 原点が更新側と違うので差を足して座標系を合わせる。
    vec3 q  = p_ag + u_foam_align_delta;
    vec2 p2 = vec2( dot( q, f_ag ), dot( q, s_ag ) );
    vec2 uv = ( p2 - u_foam_patch_origin ) / u_foam_patch_size;
    if ( any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) {
        return vec2( 0.0 );
    }
    // パッチ端で不連続にならないよう内側へ向けて効かせる。
    vec2  e = smoothstep( vec2( 0.0 ), vec2( 0.06 ), uv )
            * ( vec2( 1.0 ) - smoothstep( vec2( 0.94 ), vec2( 1.0 ), uv ) );
    return texture( u_foam_texture, uv ).rg * ( e.x * e.y );
}


/**
 * 白波の量 [0,1]。
 *
 * 白波は峰の「前面」に出る細い帯で、面ではない。傾きの大きさで判定すると、
 * 和の傾き場は群のスケールで滑らかなので、浮氷のような広い白い塊が散る。
 * 峰の線を出すには曲率を見る。
 *
 * 曲率 (ラプラシアン) は峰で負に大きくなる。振幅 a・波数 k の波なら峰で
 * -a k^2 なので、u_wave_height * kb^2 で割れば O(1) に正規化できる。
 *
 * 条件は 3 つで、強い方を採る。
 *
 * 1. 浅水砕波。水深に対して波高が大きくなると砕ける。孤立波の砕波条件
 *    H > 0.78 h (McCowan) が目安。DEM から実水深が取れる湖・ダムでは
 *    そのまま効く。海は DEM が水深を持たないので固定水深として働く。
 * 2. 峰の急峻さ。外洋の白波はこちら。
 * 3. 汀線際。砕けた後の泡が岸に溜まるぶん。汀線波の峰で変調して、一様な帯に
 *    ならないようにする。
 *
 * hg          : 高さ [m] と勾配
 * shore       : sampleShore() の返値
 * shore_depth : 汀線マップに書き込んだ鉛直水深 [m]
 * fp          : 画素が覆う水面上の距離 [m] (エイリアス対策)
 */
float foamAmount( vec3 hg, vec4 shore, float shore_depth,
                  float fp, float surf, vec3 p_ag, float crest_curv, float group,
                  vec3 f_ag, vec3 s_ag )
{
    if ( u_foam_strength <= 0.0 && u_foam_shore <= 0.0 ) {
        return 0.0;
    }
    // 泡の模様は波の位相から切り離し、水と同じ速さ (Stokes ドリフト + 表層の流れ) で動かす。
    // 位相に張り付いた白い模様は泡ではなくハイライトに見える。
    vec3  p_drift = p_ag - ( u_wave_speed * FOAM_DRIFT * u_time ) * f_ag
                         - ( u_current.x * f_ag + u_current.y * s_ag ) * u_time;

    // 模様を砕波線の方向へ伸ばす。等方的なノイズだと粒々のカリフラワーに
    // 見えるが、実際の泡は砕波線に沿って連なる。
    //
    // 伸ばす向きは峰の方向 (s_ag) で、水面全体で一定にする。汀線に平行な向き
    // (shore.xy を 90 度回したもの) は方向場として使えない。最近傍の岸の向きは
    // 中線で反転し 8bit に量子化されているため、画素ごとに向きが飛んでノイズの
    // 引数が急変し、細かいディザリングに化ける。うねりの Direction を岸へ向け
    // れば峰が汀線に平行になるので、向きの制御はそちらに任せる。
    //
    // 模様はセルラーノイズで作る。3D パーリンノイズの等値線は滑らかな閉曲線
    // なので雲状の塊になり、海泡の「ちぎれた網目」にならない。sampler3D の
    // フェッチも 1 回減る。模様は下の被覆に掛けるだけなので、評価は被覆が
    // 立っているところまで遅らせる。

    // 峰の判定は書き込み側と同じ関数を通す。ここを書き写すと、履歴マップが
    // 光る場所とその場の判定が食い違う (判定の中身は water_wave.glsl)。
    float crest, steep_now;
    foamCrestSteep( hg, crest_curv, u_foam_crest, u_foam_slope, crest, steep_now );

    // 浅水砕波。水深は汀線マップに書き込んだ値を使う。打ち寄せ波の波長と同じ
    // 海底を見るので、両者が食い違わない。
    //
    // 画面空間の深度テクスチャは使わない。あちらは視線方向の光路長で、砕波に
    // 必要な鉛直水深ではない。画素ごとに地物の輪郭で大きく変わるので、砕波線が
    // ちらつく。
    //
    // 汀線マップが無いときは浅いかどうかを知る手段が無いので砕波帯は出さない。
    float shoal = 0.0;
    // 仮想・混合は帯の外の水深が外挿なので、そこで砕波させない。実 DEM は実測なので
    // 帯の外の浅瀬でも判定する。
    if ( u_use_shore_map && shore_depth > 0.0 && ( shore.z < 1.0 || u_seabed_real ) ) {
        float ratio = u_wave_height / max( shore_depth, 0.05 );
        shoal = smoothstep( 0.7 * u_foam_break_ratio, u_foam_break_ratio, ratio );
    }

    // 峰の急峻さ。傾きと曲率の両方が立っている所に限る。
    //
    // 履歴 (泡マップ) は足すだけで、その場の判定を置き換えない。マップは
    // 512^2 でパッチ 1280m を覆うので 2.5m/テクセルあり、峰の筋 (幅は基準波長の
    // 1/4 = 1.5m 前後) を保持できない。筋は画素解像度のその場の判定が出し、
    // マップは峰が過ぎた後に残る跡だけを担当する。
    //
    // 履歴に曲率 (crest) を掛け直してはいけない。履歴は生成の時点で同じ条件を
    // 通してあるので、掛けると峰が過ぎた瞬間に跡が消えて持つ意味が無くなる。
    vec2  hist  = sampleFoamMap( p_ag, f_ag, s_ag );
    float steep = max( steep_now * crest, hist.x );

    // 砕波帯。汀線波の位相から作った鋸歯 (砕波線の直後が最も白く、岸へ向かって
    // 薄れる) を、砕波条件で開く。写真の「砕波線 + 後ろに続く白い乱流」の構造。
    // 曲率の峰判定は掛けない。峰でだけ白くすると帯が切れて斑になる。
    //
    // 汀線波が効かない場所 (汀線マップが飽和している、うねりに背を向けている等)
    // では鋸歯が 0 になるので、岸までの距離だけで出す形へ落ちるようにする。
    float near = 1.0 - clamp( shore.z, 0.0, 1.0 );
    float wash = max( surf, near * near * shore.w ) * shoal;

    // 泡は一様な膜ではなく乱流なので、ノイズで濃淡をつける。汀線際の泡を出さ
    // ない設定では引かない。
    //
    // スケールは画素が覆う距離で下限を切る。細かくするとノイズを画素より細かく
    // 引くことになり、規則的な網目のモアレが出る。
    if ( wash > 0.0 && u_foam_shore > 0.0 ) {
        float wcell = max( 0.8 * u_align_size0, 8.0 * fp );
        vec2  wq    = vec2( dot( p_drift, f_ag ), dot( p_drift, s_ag ) ) / wcell;
        wash *= clamp( 0.30 + 0.95 * foamCells( wq, fp / wcell ), 0.0, 1.0 );
    }

    // 二値化して点々になる前に消す。帯の幅が項ごとに違うので別々に判定する。
    // 峰の帯は波長の 1/10 程度しかないので早く消え、砕波帯は数十 m 幅なので
    // ずっと残る。ひとつの判定にまとめると、細い方に合わせれば砕波帯が斜めから
    // 見たときに消え、太い方に合わせれば峰が点々になる。
    // 稜線は長波の曲率で出すので、帯は基準波長の 1/4 程度。
    float band_crest = 0.25 * u_align_size0;
    float band_wash  = 0.4 * u_align_size0;
    float aa_crest = 1.0 - smoothstep( 0.5 * band_crest, 1.5 * band_crest, fp );
    float aa_wash  = 1.0 - smoothstep( 0.5 * band_wash,  1.5 * band_wash,  fp );

    // 砕波帯と外洋の白波を分けて、強い方を採る。
    //
    // 砕波帯 (shoal) にも峰の条件を掛ける。浅いというだけで泡が立つわけでは
    // なく、砕けるのは 1 波ごとに峰だけ。掛けないと水深条件を満たす帯の全域が
    // 被覆 1.0 で飽和し、下で掛ける模様の細胞境界がそのまま輪郭として出る。
    // 汀線ぎわの wash には掛けない。打ち上がった泡は峰と関係なく溜まるので、
    // ここは面で白いのが正しい。
    //
    // 汀線マップに依存する項 (砕波帯と汀線際の泡) は Shore wash の下に置く。
    // マップの読みには未解決の不安定さがあり、既定で出すと場所によって水面が
    // 全面白波になる。Amount は自己完結した外洋の白波だけを制御する。
    //
    // 砕波帯側は aa_wash で切る。汀線マップのセルは 8m 前後あり、高高度では
    // 画素より粗くなって細かい斑に化ける。
    float shore_side = max( max( shoal * crest, wash ) * aa_wash, hist.y * aa_crest ) * u_foam_shore;
    // steep には履歴・その場ともに crest を織り込んであるので二重に掛けない。
    // 白波の量は沖の砕波だけに掛ける。水深で砕ける岸の波は風の白波と別の現象。
    float crest_side = u_foam_strength * steep * aa_crest;

    float cover = max( shore_side, crest_side );
    if ( cover <= 0.0 ) {
        return 0.0;    // 遠景では aa が 0 になり、ここで大半の画素が抜ける
    }

    float cell = max( 0.30 * u_align_size0, 5.0 * fp );
    vec2  q    = vec2( dot( p_drift, f_ag ),
                       dot( p_drift, s_ag ) / FOAM_STRETCH ) / cell
               + FOAM_WARP * hg.yz;
    // 漂流する模様を掛ける。判定だけだと波と同じ速さで明滅して光沢に見える。
    float f = cover * foamCells( q, fp / cell );

    // 波の群れで変調する。無変調だと線の長さと間隔がどこも同じになり、白波が
    // 集まる帯と穏やかな帯ができない。
    f *= mix( 1.0 - u_foam_group, 1.0, group * group );

    return clamp( f, 0.0, 1.0 );
}


/**
 * 水面の反射色。
 *
 * 画面空間で探して当たればシーンの色を、外れたら反射方向の空の輝度を
 * SkyView LUT から引く。空の反射は太陽方向とは独立なので N·L は掛けない。
 *
 * SSR は画面に写っているものしか返せず、外れ方 (画面の縁、遮蔽、後ろ向き) も
 * 画素ごとに違う。確からしさで空へ混ぜて、境目が輪郭として出ないようにする。
 *
 * p_v       : 水面の位置 (視点座標系。SSR の始点)
 * norm      : 波法線 / flat_norm : ポリゴン法線 / eye : 視線 (視点座標系)
 * ref_view  : 波法線での反射方向 (空を引く向き)
 * ref_gocs  : 同じ方向を GOCS へ写したもの (SkyView LUT の引き当てに使う)
 * sigma2    : 解像できず落とした波の傾きの分散
 */
vec3 calcReflected( vec3 p_v, vec3 norm, vec3 flat_norm, vec3 eye,
                    vec3 ref_view, vec3 ref_gocs, float sigma2 )
{
    vec3 sky = u_sky_view_active ? mapray_atmosphere_sky_radiance( ref_gocs )
                                 : getSkyColorFallback( ref_view );
#if !WATER_SSR
    return sky;
#endif
    if ( !u_use_ssr ) {
        return sky;
    }
    // 辿るのは平らな面へ寄せた法線。波のぶんは当たった先の uv をずらして返す。
    vec3 n_trace = normalize( mix( norm, flat_norm, SSR_TRACE_FLATTEN ) );
    vec2 wobble  = SSR_WOBBLE * ( norm - flat_norm ).xy;

    float conf;
    vec3  hit = traceScreenSpaceReflection( p_v, reflect( eye, n_trace ),
                                            wobble, sigma2, conf );
    return mix( sky, hit, conf );
}


/**
 * 水色を物理ライティングで計算する。
 *
 * p_v       : 水面の位置 (視点座標系。SSR の始点)
 * norm      : 波法線 (視点座標系)
 * flat_norm : ポリゴン法線 (視点座標系。水柱への入射角に使う)
 * light/eye : 太陽方向 / 視線 (視点座標系)
 * sun_color   : 水面から太陽方向の透過率
 * sigma2      : 解像できず落とした波の傾きの分散 (GGX の粗さに加える)
 * column      : 水柱が返す輝度 (単散乱 + 多重散乱)
 * transmitted : 水底の像 (屈折・コースティクス・吸光を織り込んだもの)
 * 返値        : 空気遠近と同じ単位の線形輝度
 *
 * 太陽直達光に透過率・太陽照度を乗算し、
 * 地表 (mapray_atmosphere_physical_light) と同じ単位に揃える。
 * 地表の u_ground_exposure はテクスチャに焼き込まれた照明の二重計上補正なので
 * 水面には掛けない。
 * 反射 (写しを線形へ戻した色と空の輝度) は同じ単位なのでスケールしない。
 */
vec3 integrateWaterColor( vec3 p_v, vec3 norm, vec3 flat_norm, vec3 light, vec3 eye,
                          vec3 sun_color, float sigma2, vec3 column,
                          vec3 transmitted )
{
    // フレネル・反射・鏡面はすべて同じ法線で評価する。項ごとに違う法線を使うと
    // 面が 2 枚あるのと同じになる。
    // 内積が 1 を 1ulp でも超えると pow() の底が負になり、NaN の画素が点々と出る。
    float one_minus_cos = 1.0 - clamp( dot( norm, -eye ), 0.0, 1.0 );
    float fresnel = schlick( WATER_F0, one_minus_cos );
    if ( u_filtered_fresnel ) {
        // 画素に収まらず落とした波の傾きで平均した反射率 (Bruneton, Neyret, Holzschuch
        // 2010 の近似式)。平らな面のままだと、かすめる視線で F → 1 になり荒れた海の
        // 水平線際が空を鏡のように映す。sigma → 0 で Schlick に戻るので近景は変わらない。
        float sigma_v = sqrt( max( sigma2, 0.0 ) );
        fresnel = WATER_F0 + ( 1.0 - WATER_F0 )
                * pow( one_minus_cos, 5.0 * exp( -2.69 * sigma_v ) )
                / ( 1.0 + 22.7 * sigma_v * sqrt( sigma_v ) );
    }
    // 合成比だけを変えるので、1 で切れば水中から戻る光と反射の和は増えない。
    fresnel = min( fresnel * u_reflection_scale, 1.0 );

    vec3 ref_view = reflect( eye, norm );
    vec3 reflected = calcReflected( p_v, norm, flat_norm, eye, ref_view,
                                    normalize( mat3( u_view_to_gocs ) * ref_view ),
                                    sigma2 );
    // 水中から戻ってくる光。水柱と、屈折が有効なら水底の像 (呼び出し側で組んである)。
    vec3 refracted = column + transmitted;

    // 鏡面: GGX。粗さは Phong 指数で指定するノブを標準換算した値に、解像できなかった
    // 波の傾きの分散を足す。遠景で波が消えても鏡にならず、光条が広がって残る。
    float alpha_base = sqrt( 2.0 / max( u_sun_specular + 2.0, 2.0 ) );
    // 太陽は点ではなく円盤なので、その角半径を粗さの下限にする。これが無いと
    // 粗さ 0 でローブがデルタ関数に潰れ、画素単位でちらつく。
    // ハーフベクトルの広がりは光源の広がりの半分なので、下限は角半径の半分。
    float alpha = max( sqrt( alpha_base * alpha_base + 2.0 * sigma2 ),
                       0.5 * u_sun_angular_radius );
    // 反射に使うシーンカラーと SkyView LUT はどちらも太陽ディスクを持たないので、
    // ここで足す太陽は二重計上にならない。
    // 強度倍率の既定は 0.1 (理由は WaterPainter の既定値と setSunSpecularStrength)。
    vec3 specular = vec3( calcSpecularGGX( norm, light, -eye, alpha, WATER_F0 ) )
                  * sun_color * u_sun_illuminance * u_sun_specular_strength;
    // 月のギラつき。同じ式で、ローブの下限だけ月の角半径。
    if ( u_moon_illuminance > 0.0 ) {
        float alpha_moon = max( sqrt( alpha_base * alpha_base + 2.0 * sigma2 ),
                                0.5 * u_moon_angular_radius );
        specular += vec3( calcSpecularGGX( norm, g_moon_light_v, -eye, alpha_moon, WATER_F0 ) )
                  * g_T_moon * u_moon_illuminance * MAPRAY_MOONLIGHT_TINT * u_sun_specular_strength;
    }

    // 反射と透過はエネルギーを分け合う。refracted に (1-F) が掛からないと、
    // かすめる角度で「ほぼ全反射」と「水の色フル」が同時に出る。
    vec3 color = mix( refracted, reflected, fresnel );
    color += specular;
    return color;
}


/**
 * 水の色の計算
 */
vec4 getWaterColor( vec3 sun_color ) {
    vec4 p_v = u_obj_to_view * v_position;

    mat3 m_to_v3 = mat3( u_obj_to_view );
    vec3 n_v = normalize( m_to_v3 * v_normal );
    vec3 w_v = m_to_v3 * u_wave_model;
    vec3 f_v = normalize( w_v );
    vec3 s_v = cross( n_v, f_v );

    // 既定の 4° を等倍とし、ノブは画素フットプリントに対する倍率として使う。
    // 勾配は解析的に求めるので、名前に反して差分のステップ幅ではない。
    float lod = max( u_wave_partial_delta_angle, 0.0 ) / 4.0;

    float hb, sigma2;
    vec3 hess;
    vec4 shore;
    float foam_fp;
    float foam_surf, foam_curv, foam_group;
    vec3 p_ag_foam;
    vec3 f_v_ag, s_v_ag;
    float shore_depth;
    bool  shore_depth_known;
    vec3 hg = getWaterHeightAndGrad( p_v, f_v, s_v, lod, hb, sigma2, hess, foam_fp,
                                     foam_surf, p_ag_foam, foam_curv, foam_group, shore,
                                     shore_depth, shore_depth_known, f_v_ag, s_v_ag );

    vec3 norm_v = getWaveNormal( f_v, s_v, n_v, hg.yz, hb );
    vec3 eye_v = normalize( p_v.xyz );

    // 屈折は波の面で起きるので、向きは波の法線から作る。
    vec3 rdir = refract( eye_v, norm_v, 1.0 / WATER_IOR );

    // 水の厚みの出どころは、波と同じ海底の設定で決める。実 DEM の設定ならシーンのコピーの
    // 深度が実測なのでそれを使う。仮想と混合は汀線マップに書き込んだ値を読む。混合の
    // セル単位の判定はその値に入っている。
    //
    // コピーが返すのは視線に沿った長さ。鉛直の厚みへ直す基準は水面の平面なので、
    // ここは波の法線ではなくポリゴン法線を使う。波の法線で割ると、厚みがさざ波
    // ごとに波打ち、かすめて見るほど誤差が開く。
    float snap  = snapshotPathLength( p_v );
    float h     = ( u_seabed_real && snap >= 0.0 )
                  ? snap * max( dot( n_v, -eye_v ), 1e-3 )
                  : ( shore_depth_known ? shore_depth : u_water_visibility_depth );

    // 鉛直の厚みを、屈折した光が実際に通る長さへ直す。
    //
    // 0.658 は全反射角 (48.8°、cos = 0.6594) のすぐ下だが、その角度は屈折した
    // 面 (波法線) に対するもので、ここで内積を取る n_v は平らな面の法線である。
    // 波が傾いていれば実際の傾斜はこれを超えるので、この下限は物理的な上限では
    // なく 0 割りの番犬として働く。超えた分は 1.52 倍に切られる。
    float slant   = 1.0 / max( dot( -rdir, n_v ), 0.658 );
    float path_v  = h * slant;
    vec3  sigma_t = waterSigmaT();

    // 水底を描かない設定では、水柱を深水まで飽和させる (薄い水が暗くならない)。
    float column_h      = ( u_water_refraction > 0.0 ) ? h : 1.0e5;
    float column_path_v = column_h * slant;

    // 太陽。屈折した太陽方向の傾きで光路を伸ばし、散乱角は水中の 2 方向で取る。
    float s_l_sun    = waterSlant( n_v, u_light_dir );
    float path_l_sun = h * s_l_sun;
    vec3  column = columnSingleScatter(
                       sigma_t, column_path_v, column_h * s_l_sun,
                       downwellingDirect( n_v, u_light_dir, sun_color ) * u_sun_illuminance,
                       s_l_sun, dot( rdir, waterRefractedToward( n_v, u_light_dir ) ) );
    if ( u_moon_illuminance > 0.0 ) {
        float s_l_moon = waterSlant( n_v, g_moon_light_v );
        column += columnSingleScatter(
                      sigma_t, column_path_v, column_h * s_l_moon,
                      downwellingDirect( n_v, g_moon_light_v, g_T_moon )
                      * ( u_moon_illuminance * MAPRAY_MOONLIGHT_TINT ),
                      s_l_moon, dot( rdir, waterRefractedToward( n_v, g_moon_light_v ) ) );
    }
    // 多重散乱は向きを持たないので、天空光を含む下向き照度の全部で照らす。
    column += columnMultiScatter( sigma_t, column_path_v, column_h,
                                  waterDownwelling( n_v, u_light_dir, sun_color ) );

    vec3 transmitted = vec3( 0.0 );

#if WATER_REFRACTION
    if ( u_water_refraction > 0.0 ) {
        // 水底の見た目を作る深さ。これより深い水底は透過率がほぼ 0 で見えないので、
        // 模様の尺度が発散しないよう見通しの 4 倍で止める。
        float bed_depth = min( h, 4.0 * u_water_visibility_depth );

        // 水底は、屈折した視線を水深ぶん下ろした点。コピーの深度で伸ばすと、視線の
        // 先に来るのが海底とは限らず、対岸を水底として扱ってしまう。
        vec3 b_v  = p_v.xyz + rdir * ( bed_depth * slant );
        vec3 b_ag = ( u_view_to_align_gocs0 * vec4( b_v, 1.0 ) ).xyz;

        vec3 bottom = seabedAlbedo( b_ag, bed_depth );

        // 水底へ届く照度。直進した光 (T_beam) と、前方散乱されて向きを変えながらも
        // 吸われずに届いた光の合計 (T_irr、4.3 節の Kd と同じ σa + b_b)。
        vec3 T_beam = exp( -sigma_t * path_l_sun );
        vec3 T_irr  = exp( -( u_water_sigma_a + u_water_sigma_bb ) * path_l_sun );
        vec3 E_all    = waterDownwelling( n_v, u_light_dir, sun_color );
        vec3 E_direct = downwellingDirect( n_v, u_light_dir, sun_color ) * u_sun_illuminance;
        vec3 E_bed    = E_all * T_irr;

        // 波面で集光した光が水底を照らす。焦点を結ぶのは直進した直達光だけで、
        // 天空光と散乱光は向きが揃っていないので縞を作らない。倍率 1 のまわりの
        // コントラストなので、ノブは 1 からの振れ幅として掛ける (0 で完全に無効)。
        // 波の場をもう 1 回評価する前に、縞が見えない画素を落とす。
        //  - 底の像 (往復の透過率 × 屈折 × 反射率 0.5) が水自身の色 R∞ の 2% 未満
        //  - 画素の足跡が基準波長の半分を超え、LOD で全ての波が消えている (曲率 0)
        vec3  T_v    = exp( -sigma_t * path_v );
        vec3  bed_vs = 0.5 * u_water_refraction * T_beam * T_v;
        vec3  R_inf  = WATER_DIFFUSE_REFLECTANCE_F * u_water_sigma_bb
                     / max( u_water_sigma_a + u_water_sigma_bb, vec3( 1e-6 ) );
        bool  bed_visible = any( greaterThan( bed_vs, 0.02 * R_inf ) );
        bool  wave_resolved = foam_fp * ( 2.0 / u_align_size0 ) < 1.15;
#if WATER_CAUSTICS
        if ( u_water_caustics > 0.0 && bed_visible && wave_resolved ) {
            // 焦点を作る波面は水底の真上。この画素の水面点とは屈折のぶんずれている。
            vec2 p2_bed  = vec2( dot( b_ag, f_v_ag ), dot( b_ag, s_v_ag ) );
            vec2 p2_here = vec2( dot( p_ag_foam, f_v_ag ), dot( p_ag_foam, s_v_ag ) );
            vec3 p_ag_bed = p_ag_foam + ( p2_bed.x - p2_here.x ) * f_v_ag
                                      + ( p2_bed.y - p2_here.y ) * s_v_ag;
            vec3  hess_bed = waterWaveHessAt( p2_bed, p_ag_bed, f_v_ag, s_v_ag, foam_fp );
            float gain = causticGain( hess_bed, bed_depth );
            E_bed += E_direct * T_beam * ( u_water_caustics * ( gain - 1.0 ) );
        }
#endif

        // 水底はランバート面。
        bottom *= max( E_bed, vec3( 0.0 ) ) / MAPRAY_PI;

        // 帰り (視線) は直進した像だけを引く。実水深で引くので、深い水域では
        // 底が完全に消える。
        transmitted = u_water_refraction * T_v * bottom;
    }
#endif

    vec3 color = integrateWaterColor( p_v.xyz, norm_v, n_v, u_light_dir, eye_v,
                                      sun_color, sigma2, column, transmitted );

    // 峰の透過光。水柱と同じ単散乱アルベドを使うので、専用のノブは持たない。
    vec3 crest_albedo = waterSingleScatterAlbedo();
    color += crestTransmission( crest_albedo, eye_v, u_light_dir, sun_color,
                                vec3( u_sun_illuminance ), hg );
    if ( u_moon_illuminance > 0.0 ) {
        color += crestTransmission( crest_albedo, eye_v, g_moon_light_v, g_T_moon,
                                    u_moon_illuminance * MAPRAY_MOONLIGHT_TINT, hg );
    }

    // 泡は水面の上に乗せるのではなく、水面と置き換える。加算で光らせると、
    // 太陽の鏡面と同じで必ず白飛びする。泡は光を散乱させる粗い拡散面なので、
    // 反射も屈折も奪って Lambert に置き換えるのが物理的にも正しい。
#if WATER_FOAM
    float foam = foamAmount( hg, shore, shore_depth,
                             foam_fp, foam_surf, p_ag_foam,
                             foam_curv, foam_group, f_v_ag, s_v_ag );
    if ( foam > 0.0 ) {
        // 泡は粗さ 1 の完全拡散面。半球散乱光にも E_sun を掛けないと、
        // 影側の泡が地表より暗く沈む。
        float ndl = max( dot( norm_v, u_light_dir ), 0.0 );
        vec3  E   = ( ndl * sun_color + v_sky_ambient ) * u_sun_illuminance;
        if ( u_moon_illuminance > 0.0 ) {
            float ndm = max( dot( norm_v, g_moon_light_v ), 0.0 );
            E += ( ndm * g_T_moon + v_moon_ambient ) * u_moon_illuminance * MAPRAY_MOONLIGHT_TINT;
        }
        color = mix( color, ( u_foam_albedo / MAPRAY_PI ) * E, foam );
    }
#endif

    return vec4( color, 1.0 );
}


/**
 * 汀線マップをそのまま色にする (u_debug_view != 0)。
 *
 * マップの外は灰、タイルが無い所は濃い青。タイルの境界は 1 セル幅の線。
 * 値の等高線を重ねて、セルの粗さと補間の折れが見えるようにしている。
 */
vec3 debugShoreView()
{
    vec2 uv;
    if ( !shoreMapUV( v_gocs_position, uv ) ) {
        return vec3( 0.15 );
    }
    uint layer = shoreTileLayer( uv );
    if ( layer == 0u ) {
        return vec3( 0.05, 0.08, 0.20 );
    }
    vec4 t = shoreMapFetch( uv );
    vec3 c;
    if ( u_debug_view == 1 ) {
        // 岸までの距離。陸は赤、岸で黄、飽和で青。16 m ごとに等高線。
        float d = t.b;
        c = ( d <= 0.0 ) ? vec3( 0.6, 0.1, 0.1 )
                         : mix( vec3( 1.0, 0.9, 0.2 ), vec3( 0.1, 0.3, 0.8 ), d );
        if ( fract( d * u_shore_max_dist / 16.0 ) < 0.08 ) c *= 0.5;
    }
    else if ( u_debug_view == 2 ) {
        // 岸への向き (RG) と一貫性 (長さ)。一貫性が落ちる中線は青くなる。
        vec2  n = t.rg * 2.0 - 1.0;
        float l = min( length( n ), 1.0 );
        c = vec3( n * 0.5 + 0.5, 1.0 - l );
    }
    else if ( u_debug_view == 3 ) {
        // 水深。不明 (0) は紫、浅い所は緑、深い所は濃い青。等高線は最大水深の 1/20 ごと。
        // 色は平方根目盛り。線形だと実 DEM の 1000m 級の水底で数百 m の起伏が緑に潰れる。
        c = ( t.a <= 0.0 ) ? vec3( 0.5, 0.0, 0.5 )
                           : mix( vec3( 0.3, 0.9, 0.3 ), vec3( 0.0, 0.1, 0.4 ), sqrt( t.a ) );
        if ( t.a > 0.0 && fract( t.a * 20.0 ) < 0.08 ) c *= 0.5;
    }
    else {
        // タイルごとの色 (層番号のハッシュ)。
        float k = float( layer ) * 0.61803398875;
        c = vec3( fract( k ), fract( k * 7.0 ), fract( k * 13.0 ) ) * 0.6 + 0.3;
    }
    // タイルの境界 (1 セル幅)。
    vec2  g    = uv * u_shore_tiles_per_side;
    vec2  cell = fract( g ) * u_shore_tile_cells;
    if ( any( lessThan( cell, vec2( 1.0 ) ) ) ) c = mix( c, vec3( 1.0 ), 0.7 );
    return c;
}


void
main()
{
    if ( u_debug_view != 0 ) {
        // 表示色で決めた色なので、HDR FBO へ描くフレームだけシーン単位へ戻す。
        vec3 c = debugShoreView();
        FragColor = vec4( u_ldr_output ? c : pow( c, vec3( 2.2 ) ) * u_inv_ldr_exposure, 1.0 );
        return;
    }

    // 環境シェーダー OFF / 大気なしでは減光しない。
    // LDR 直描画でも LUT が有効なら、
    // 太陽ディスクの夕日減光と水面の照明を一致させる。
    vec3 T_sun = vec3( 1.0 );
    if ( u_atmosphere_lut_ready ) {
        vec3  zenith;
        float cos_sun_zenith;
        float view_height_km  = mapray_atmosphere_local( v_gocs_position, zenith, cos_sun_zenith );
        T_sun = mapray_atmosphere_T_to_top( view_height_km, cos_sun_zenith );

        // 月。方向は GOCS から視点座標系へ (回転部の転置 = 逆)。
        if ( u_moon_illuminance > 0.0 ) {
            g_moon_light_v = normalize( u_moon_dir_gocs * mat3( u_view_to_gocs ) );
            float cos_moon_zenith = clamp( dot( zenith, u_moon_dir_gocs ), -1.0, 1.0 );
            g_T_moon = mapray_atmosphere_moon_T_to_top( view_height_km, cos_moon_zenith );
        }
    }

    vec4 color = getWaterColor( T_sun );

    vec3 ap_color = mapray_atmosphere_compose_AP_linear( color.rgb, v_gocs_position );

    // HDR パスでは線形のまま書き、tonemap が空・地表と一緒に 1 回だけ掛ける。
    // LDR 直描画では後段が無いので、空・太陽・雲と同じ tonemap × 露出をここで掛ける。
    if ( u_ldr_output ) {
        ap_color = mapray_ldr_tonemap( ap_color );
    }
    else {
        // 粗さの小さい GGX の照り返しは照度と倍率しだいで fp16 を超えるので、太陽ディスクと同じ上限で止める。
        ap_color = min( ap_color, vec3( MAPRAY_HDR_FP16_SAFE_MAX ) );
    }

    FragColor = vec4( ap_color, 1.0 );
}
