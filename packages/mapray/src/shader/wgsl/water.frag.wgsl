// 画面空間反射は左上原点の UV 座標を使う。ハッシュと空気遠近には mapray_gl_frag_coord で左下原点に変換したピクセル座標を渡す。

#define MAPRAY_USE_SKY_VIEW

#include "common/frag_coord.wgsl"
#include "common/ldr_output.wgsl"
#include "common/atmosphere_ground.wgsl"
#include "common/water_wave.wgsl"

// 品質と水域に応じて設定するマクロ。指定がなければ全機能を有効にする。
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

// 空気→水 (屈折率 1.333) の垂直入射反射率。フレネル、GGX 鏡面、水柱への入射透過率で共用する。
const WATER_F0 = 0.02;

// 水底の模様の基準周期 [m]。
const SEABED_PERIOD = 9.0;

// 泡が流される速さ (波の位相速度に対する比)。
const FOAM_DRIFT = 0.06;

// 泡の模様を峰の方向へ伸ばす倍率。
const FOAM_STRETCH = 2.2;

// サンプリング座標を波の勾配で歪める量 [セル]。
const FOAM_WARP = 1.8;


#include "water_vertex.wgsl"


var<private> v_position      : vec4<f32>;   // 位置 (モデル座標系)
var<private> v_normal        : vec3<f32>;   // ポリゴン法線 (モデル座標系)
var<private> v_gocs_position : vec3<f32>;   // GOCS 座標 (AP / 物理ライティング用)
var<private> v_sky_ambient   : vec3<f32>;   // 水面へ降る半球散乱光 (太陽。E_sun = 1 あたり)
var<private> v_moon_ambient  : vec3<f32>;   // 同、月 (E_moon = 1 あたり)

// 月。main が太陽と同じ手順で求め、以下の照明関数が太陽と同じ形で読む。
var<private> g_moon_light_v : vec3<f32> = vec3<f32>( 0.0, 0.0, 1.0 );   // 月へ向かう方向 (視点座標系)
var<private> g_T_moon       : vec3<f32> = vec3<f32>( 0.0 );             // 水面から月方向の透過率


// Schlick のフレネル近似。pow(x,5) ではなく乗算で組む。
fn schlick( f0 : f32, c : f32 ) -> f32
{
    let c2 = c * c;
    return f0 + ( 1.0 - f0 ) * ( c2 * c2 * c );
}


// 水柱に降る下向き照度 E_down のうち平行光ぶん。入射角にはポリゴン法線を使う。
fn downwellingDirect( flat_norm : vec3<f32>, light : vec3<f32>, T_light : vec3<f32> ) -> vec3<f32>
{
    // 影の水面が暗くなりすぎないよう、設定値を N·L の下限に使う。
    let ndl = max( dot( flat_norm, light ), u_draw.u_water_diffuse_min );
    let f   = schlick( WATER_F0, 1.0 - ndl );
    return ( 1.0 - f ) * ndl * T_light;
}

fn downwellingFrom( flat_norm : vec3<f32>, light : vec3<f32>, T_light : vec3<f32>, ambient : vec3<f32> ) -> vec3<f32>
{
    return downwellingDirect( flat_norm, light, T_light ) + ambient;
}

// 太陽と月の合計。月は地表 (mapray_atmosphere_physical_light) と同じ tint で足す。
fn waterDownwelling( flat_norm : vec3<f32>, light : vec3<f32>, sun_color : vec3<f32> ) -> vec3<f32>
{
    var E = downwellingFrom( flat_norm, light, sun_color, v_sky_ambient ) * u_atmosphere.u_sun_illuminance;
    if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
        E += downwellingFrom( flat_norm, g_moon_light_v, g_T_moon, v_moon_ambient )
           * u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT;
    }
    return E;
}


// 深度バッファ値から視点座標系の z を復元する。
// z = P[3][2] / ( ndc_z·P[2][3] − P[2][2] )
fn viewZFromDepth( depth : f32 ) -> f32
{
    let ndc_z = depth * 2.0 - 1.0;
    let denom = ndc_z * u_view.u_view_to_clip[2][3] - u_view.u_view_to_clip[2][2];
    return u_view.u_view_to_clip[3][2] / select( denom, 1e-9, abs( denom ) < 1e-9 );
}


// コピーのカラーを線形のシーン単位でサンプリングする。
fn sampleSnapshotColor( uv : vec2<f32> ) -> vec3<f32>
{
    let c = textureSampleLevel( u_scene_color_texture, u_scene_color_texture_sampler, uv, 0.0 ).rgb;
    // HDR パスではコピーも線形 (RGBA16F) なのでそのまま。LDR 直描画ではキャンバスの
    // 表示色なので、空と同じ tonemap の逆変換で線形へ戻す。
    if ( u_ldr.u_ldr_output != 0u ) {
        return mapray_ldr_tonemap_inverse( c );
    }
    return c;
}


// コピーの深度から、水面の裏にある不透明物までの視線に沿った距離 [m]。
// コピーが無いか背後に何も無ければ -1 を返す。
fn snapshotPathLength( frag_coord : vec2<f32>, p_v : vec4<f32> ) -> f32
{
    if ( u_draw.u_use_depth_absorption == 0u ) {
        return -1.0;
    }
    let scene_depth = textureLoad( u_depth_texture, vec2<i32>( frag_coord ), 0 );
    if ( scene_depth >= 1.0 ) {
        return -1.0;
    }
    let z_water = min( p_v.z, -1e-4 );
    let z_scene = viewZFromDepth( scene_depth );
    // 同じ視線上の 2 点なので、視線長の比から光路長が出る。
    return length( p_v.xyz ) * max( z_scene / z_water - 1.0, 0.0 );
}


// 峰を透ける光の前方散乱の鋭さ (Henyey-Greenstein の g)。
const SSS_G = 0.72;


// Henyey-Greenstein 位相関数。
fn hgPhase( mu : f32, g : f32 ) -> f32
{
    let g2 = g * g;
    let d  = 1.0 + g2 - 2.0 * g * mu;
    return ( 1.0 - g2 ) / ( 4.0 * MAPRAY_PI * d * sqrt( max( d, 1e-4 ) ) );
}


// 拡散光が水中で進む平均光路の、鉛直厚みに対する比 (Mobley 1994)。
const WATER_DIFFUSE_PATH = 1.25;

// 照度反射率 R = f·b_b/(a+b_b) の f (Morel & Prieur 1977、Gordon 1988)。
const WATER_DIFFUSE_REFLECTANCE_F = 0.33;


// 消光係数 σt = σa + σs [1/m]。
fn waterSigmaT() -> vec3<f32>
{
    return u_draw.u_water_sigma_a + u_draw.u_water_sigma_s;
}


// 水面の外の方向 dir に対する、屈折した方向の傾き (鉛直に対する 1/cos)。
fn waterSlant( flat_norm : vec3<f32>, dir : vec3<f32> ) -> f32
{
    let c  = max( dot( flat_norm, dir ), 0.0 );
    let s2 = ( 1.0 - c * c ) / ( WATER_IOR * WATER_IOR );
    return inverseSqrt( max( 1.0 - s2, 1e-4 ) );
}


// 水面の外の方向 dir を、水中で光源へ向かう方向へ屈折させる (単位ベクトル)。
fn waterRefractedToward( flat_norm : vec3<f32>, dir : vec3<f32> ) -> vec3<f32>
{
    let t = ( dir - dot( flat_norm, dir ) * flat_norm ) / WATER_IOR;
    return t + sqrt( max( 1.0 - dot( t, t ), 0.0 ) ) * flat_norm;
}


// 水柱の単散乱 (UE5 Single Layer Water の解析積分)。
fn columnSingleScatter( sigma_t : vec3<f32>, path_v : f32, path_l : f32, E : vec3<f32>,
                        s_l : f32, mu : f32 ) -> vec3<f32>
{
    let ratio = path_l / max( path_v, 1e-4 );
    let build = vec3<f32>( 1.0 ) - exp( -sigma_t * ( path_v + path_l ) );
    return u_draw.u_water_sigma_s * ( hgPhase( mu, u_draw.u_water_phase_g ) * s_l )
         * E * build / max( sigma_t * ( 1.0 + ratio ), vec3<f32>( 1e-6 ) );
}


// 水柱の多重散乱 (半無限水柱の照度反射率 R∞ = f·b_b/(a+b_b))。h : 鉛直の水の厚み [m]
fn columnMultiScatter( sigma_t : vec3<f32>, path_v : f32, h : f32, E : vec3<f32> ) -> vec3<f32>
{
    let R_inf = WATER_DIFFUSE_REFLECTANCE_F * u_draw.u_water_sigma_bb
              / max( u_draw.u_water_sigma_a + u_draw.u_water_sigma_bb, vec3<f32>( 1e-6 ) );
    let build = vec3<f32>( 1.0 ) - exp( -sigma_t * ( path_v + h * WATER_DIFFUSE_PATH ) );
    return R_inf * ( 1.0 / MAPRAY_PI ) * E * build;
}


// 単散乱アルベド σs/σt。峰の透過光の色。
fn waterSingleScatterAlbedo() -> vec3<f32>
{
    return u_draw.u_water_sigma_s / max( waterSigmaT(), vec3<f32>( 1e-6 ) );
}


// 峰の透過光 (pseudo subsurface scattering)。hg は x = 高さ [m], yz = 勾配
fn crestTransmission( albedo : vec3<f32>, eye : vec3<f32>, light : vec3<f32>, sun_color : vec3<f32>,
                      E_light : vec3<f32>, hg : vec3<f32> ) -> vec3<f32>
{
    let mu = dot( eye, light );
    if ( mu <= 0.0 ) {
        return vec3<f32>( 0.0 );                // 順光では透過光は目に来ない
    }

    // 峰の頂き付近で、かつ急峻な所だけ。0.25 sigma から 1.2 sigma で立ち上げる。
    let kb      = MAPRAY_TWO_PI / max( u_draw.u_align_size0, 0.01 );
    let h_sigma = hg.x / max( u_draw.u_wave_height * WAVE_HEIGHT_RMS, 1e-3 );
    let s_sigma = length( hg.yz )
                / max( u_draw.u_wave_height * kb * WAVE_SLOPE_RMS, 1e-4 );
    let crest = smoothstep( 0.25, 1.2, h_sigma ) * smoothstep( 0.25, 1.2, s_sigma );
    if ( crest <= 0.0 ) {
        return vec3<f32>( 0.0 );
    }

    // 光が抜ける厚み。峰の高さぶんを片道で通る。
    let T_c = exp( -waterSigmaT() * hg.x );

    // 水面での屈折透過率。
    let f = schlick( WATER_F0, 1.0 - mu );

    return albedo * hgPhase( mu, SSS_G ) * T_c * sun_color * E_light
         * ( 1.0 - f ) * crest;
}


// 水底の反射率。深いほど礫が増える。b_ag は水底の位置 (align GOCS)
fn seabedAlbedo( b_ag : vec3<f32>, depth_m : f32 ) -> vec3<f32>
{
    var g : vec3<f32>;
    // 周期の比は無理数寄りに取り、z をずらして同じ断面の拡大に見せない。
    var n = sampleNoiseSigned( b_ag, SEABED_PERIOD, &g )
          + 0.50 * sampleNoiseSigned( b_ag + vec3<f32>( 0.0, 0.0, 37.0 ), SEABED_PERIOD * 0.41, &g )
          + 0.25 * sampleNoiseSigned( b_ag + vec3<f32>( 0.0, 0.0, 91.0 ), SEABED_PERIOD * 0.17, &g );
    n *= 1.0 / 1.75;

    // 浅い所は砂、深い所ほど礫が増える。
    let rock = clamp( 0.5 + 0.5 * n + 0.35 * depth_m / u_draw.u_water_visibility_depth, 0.0, 1.0 );
    return mix( u_draw.u_seabed_sand, u_draw.u_seabed_rock, rock );
}


// コースティクスの照度倍率 max( 1 + c·d·∇²h, 0 )。hess は波平面上の (xx, xy, yy)
fn causticGain( hess : vec3<f32>, depth_m : f32 ) -> f32
{
    let x = WATER_RAY_C * depth_m * ( hess.x + hess.z );
    return max( 1.0 + x, 0.0 );
}


// GGX (Trowbridge-Reitz) 鏡面反射。D · V · F · n·l を返す。
// [WMLT07] Walter, Marschner, Li, Torrance, "Microfacet Models for Refraction through Rough Surfaces", EGSR 2007
fn calcSpecularGGX( n : vec3<f32>, l : vec3<f32>, v : vec3<f32>, alpha : f32, f0 : f32 ) -> f32
{
    let nl = dot( n, l );
    if ( nl <= 0.0 ) { return 0.0; }

    let h  = normalize( l + v );
    let nv = max( dot( n, v ), 1e-4 );
    let nh = max( dot( n, h ), 0.0 );
    let vh = max( dot( v, h ), 0.0 );

    let a2 = alpha * alpha;
    let dn = nh * nh * ( a2 - 1.0 ) + 1.0;
    let D  = a2 / ( MAPRAY_PI * dn * dn );

    // Smith 高さ相関マスキング。4·n·l·n·v の除算を含んだ形。
    let gv = nl * sqrt( nv * nv * ( 1.0 - a2 ) + a2 );
    let gl = nv * sqrt( nl * nl * ( 1.0 - a2 ) + a2 );
    let V  = 0.5 / max( gv + gl, 1e-6 );

    let F = schlick( f0, 1.0 - vh );

    return D * V * F * nl;
}


// 波の高さと、接線基底 (f_v, s_v) 方向の勾配。返値は x = 高さ [m], y = dh/df, z = dh/ds
fn getWaterHeightAndGrad( p_v : vec4<f32>, f_v : vec3<f32>, s_v : vec3<f32>, lod : f32,
                          hb : ptr<function, f32>, sigma2 : ptr<function, f32>, hess : ptr<function, vec3<f32>>,
                          fp_out : ptr<function, f32>, surf_out : ptr<function, f32>,
                          p_ag_out : ptr<function, vec3<f32>>,
                          curv_out : ptr<function, f32>, group_out : ptr<function, f32>,
                          shore_out : ptr<function, vec4<f32>>,
                          shore_depth_out : ptr<function, f32>, shore_depth_known_out : ptr<function, bool>,
                          f_ag_out : ptr<function, vec3<f32>>, s_ag_out : ptr<function, vec3<f32>> ) -> vec3<f32>
{
    let m       = u_draw.u_view_to_align_gocs0;
    let v_to_ag = mat3x3<f32>( m[0].xyz, m[1].xyz, m[2].xyz );

    let p_ag = ( m * p_v ).xyz;
    let f_ag = v_to_ag * f_v;
    let s_ag = v_to_ag * s_v;

    // 水面上の直交座標。f_v は波の進行方向なので x 軸がそのまま主方向になる。
    let p2 = vec2<f32>( dot( p_ag, f_ag ), dot( p_ag, s_ag ) );

    // ピクセルが覆う水面上の距離。波を残すかは幾何平均、鏡面ローブを広げる量は最悪値。
    let fw    = fwidth( p2 );
    let fp    = sqrt( max( fw.x * fw.y, 1e-8 ) ) * lod;
    let fp_aa = max( max( fw.x, fw.y ), 1e-8 ) * lod;

    *fp_out   = fp;
    *p_ag_out = p_ag;
    *f_ag_out = f_ag;
    *s_ag_out = s_ag;

    // 汀線マップは 1 ピクセルで 1 回だけサンプリングし、白波側へは結果を渡す。
    *shore_out = sampleShore( v_gocs_position, shore_depth_out, shore_depth_known_out );
    let hg = waterWaveAt( p2, p_ag, f_ag, s_ag, fp, fp_aa,
                          *shore_out, *shore_depth_out, *shore_depth_known_out, hb, sigma2, hess,
                          surf_out, curv_out, group_out );

    // ピクセル内で傾きがどれだけ振れているか (スペキュラのアンチエイリアス)。
    // 分散は (変化量)^2 / 12。fwidth は |ddx| + |ddy| なので軸ごとに取る。
    let gx = dpdx( hg.yz );
    let gy = dpdy( hg.yz );
    *sigma2 += ( dot( gx, gx ) + dot( gy, gy ) ) / 12.0;

    return hg;
}


// 波の勾配から法線を作る。傾けた結果を唯一の陰影法線として扱う。
fn getWaveNormal( f_v : vec3<f32>, s_v : vec3<f32>, n_v : vec3<f32>, grad : vec2<f32>, hb : f32 ) -> vec3<f32>
{
    let t_x = normalize( vec3<f32>( 1.0, 0.0, grad.x ) );
    let t_y = normalize( vec3<f32>( 0.0, 1.0, grad.y ) );
    let n_w = normalize( cross( t_x, t_y ) );

    var theta = ( 0.25 * MAPRAY_PI ) * hb;
    theta *= ( u_draw.u_wave_normal_rotation_angle / 90.0 );

    let c = cos( theta );
    let s = sin( theta );
    let ret = - s * t_x + c * n_w;

    return normalize( ret.x * f_v + ret.y * s_v + ret.z * n_v );
}


// --- 画面空間反射 (SSR) --- コピーを反射方向へ辿ってサンプリングし、外れたぶんは空 (SkyView LUT) へ落とす

const SSR_STEPS_MAX = 64;

const SSR_REFINE_MAX = 10;

// 面の厚みの仮定 (視点からの距離に対する比)。
const SSR_THICKNESS = 0.05;

// 探索に使う法線を平らな水面へどれだけ寄せるか [0,1]。
const SSR_TRACE_FLATTEN = 0.82;

// 当たり先の uv をずらす量 [uv/傾き]。
const SSR_WOBBLE = 0.10;

// 解像できずに落とした波のぶんの ぼかし半径の上限 [uv]。
const SSR_BLUR_MAX = 0.03;


// 反射方向を画面空間で辿り、当たった不透明物の色を返す。conf が 0 のとき返値に意味は無い
// wobble は視点座標系の xy なので、上原点の uv へは v を反転して足す
fn traceScreenSpaceReflection( frag_coord : vec2<f32>, p_v : vec3<f32>, dir_v : vec3<f32>,
                               wobble : vec2<f32>, sigma2 : f32, conf : ptr<function, f32> ) -> vec3<f32>
{
    *conf = 0.0;

    let size = vec2<f32>( textureDimensions( u_depth_texture, 0 ) );

    // レイは深度バッファが表せるところ (far 平面) まで伸ばす。
    var t_max = -2.0 * viewZFromDepth( 1.0 );
    // カメラ平面より手前へ抜けると射影が破綻するので、その手前で切る。
    if ( dir_v.z > 1e-6 ) {
        t_max = min( t_max, ( -1e-2 - p_v.z ) / dir_v.z );
    }
    if ( t_max <= 0.0 ) {
        return vec3<f32>( 0.0 );
    }

    let c0 = u_view.u_view_to_clip * vec4<f32>( p_v, 1.0 );
    let c1 = u_view.u_view_to_clip * vec4<f32>( p_v + dir_v * t_max, 1.0 );
    if ( c0.w <= 1e-6 || c1.w <= 1e-6 ) {
        return vec3<f32>( 0.0 );
    }

    // 左下原点の座標で計算してから v を反転する (WebGPU のテクスチャは上原点)。
    var uv0 = ( c0.xy / c0.w ) * 0.5 + 0.5;
    var duv = ( c1.xy / c1.w ) * 0.5 + 0.5 - uv0;
    uv0.y = 1.0 - uv0.y;
    duv.y = -duv.y;
    // z ではなく 1/w を線形に補間する。
    let iw0 = 1.0 / c0.w;
    let iw1 = 1.0 / c1.w;

    // 画面から出ていくところで打ち切る。
    var s_end = 1.0;
    for ( var a = 0; a < 2; a++ ) {
        if ( abs( duv[a] ) < 1e-8 ) { continue; }
        let s_out = max( ( 0.0 - uv0[a] ) / duv[a], ( 1.0 - uv0[a] ) / duv[a] );
        if ( s_out > 0.0 ) { s_end = min( s_end, s_out ); }
    }
    if ( s_end <= 0.0 ) {
        return vec3<f32>( 0.0 );
    }

    // 探索の開始位置をピクセルごとにずらす。整数のピクセル座標をハッシュに使う。
    let fc = vec2<u32>( mapray_gl_frag_coord( vec4<f32>( frag_coord, 0.0, 1.0 ), size.y ) );
    var h  = fc.x * 1973u + fc.y * 9277u;
    h ^= h >> 15u; h *= 0x2c1b3c6du; h ^= h >> 12u; h *= 0x297a2d39u; h ^= h >> 15u;
    let jitter = f32( h & 0xffffffu ) * ( 1.0 / 16777216.0 );
    let steps  = clamp( u_draw.u_ssr_steps, 1, SSR_STEPS_MAX );
    let ds     = s_end / f32( steps );

    var s     = ds * ( 0.25 + 0.5 * jitter );
    var s_in  = 0.0;                    // 最後に面の手前だった位置
    var s_hit = -1.0;

    // 奥行きの比較は 1/w のまま行う。
    let m32     = u_view.u_view_to_clip[3][2];
    let inv_m32 = 1.0 / select( m32, 1e-9, abs( m32 ) < 1e-9 );
    let iw_a    = ( u_view.u_view_to_clip[2][2] + u_view.u_view_to_clip[2][3] ) * inv_m32;
    let iw_b    = -2.0 * u_view.u_view_to_clip[2][3] * inv_m32;

    for ( var i = 0; i < steps; i++ ) {
        let uv     = uv0 + duv * s;
        let iw_ray = mix( iw0, iw1, s );
        let d      = textureLoad( u_depth_texture, vec2<i32>( uv * size ), 0 );
        if ( d < 1.0 ) {
            // レイが面の裏へ回った所。手前にある面ほど 1/w は大きい。
            if ( iw_a + iw_b * d > iw_ray ) {
                s_hit = s;
                break;
            }
        }
        s_in = s;
        s   += ds;
        if ( s > s_end ) { break; }
    }
    if ( s_hit < 0.0 ) {
        return vec3<f32>( 0.0 );
    }

    // 交点を挟む区間を二分探索で絞る。
    var lo = s_in;
    var hi = s_hit;
    let refine = clamp( u_draw.u_ssr_refine, 1, SSR_REFINE_MAX );
    for ( var i = 0; i < refine; i++ ) {
        let mid = 0.5 * ( lo + hi );
        let uv  = uv0 + duv * mid;
        let d   = textureLoad( u_depth_texture, vec2<i32>( uv * size ), 0 );
        if ( d < 1.0 && iw_a + iw_b * d > mix( iw0, iw1, mid ) ) { hi = mid; }
        else                                                     { lo = mid; }
    }

    // 厚みは詰めた位置で判定する。
    let z_hit  = -1.0 / mix( iw0, iw1, hi );
    let z_lo   = -1.0 / mix( iw0, iw1, lo );
    let z_s    = viewZFromDepth( textureLoad( u_depth_texture, vec2<i32>( ( uv0 + duv * hi ) * size ), 0 ) );
    let thick  = max( SSR_THICKNESS * ( -z_s ), abs( z_hit - z_lo ) );
    let behind = z_s - z_hit;
    if ( behind > thick ) { return vec3<f32>( 0.0 ); }

    let hit_slop = behind / thick;

    // 波によるゆらぎは、辿った先を画面上でずらして戻す。
    let uv_hit = clamp( uv0 + duv * hi + vec2<f32>( wobble.x, -wobble.y ), vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) );

    // 画面の端や交差判定の厚みの上限に近い場合は、画面空間反射の寄与を徐々に弱める。
    let e = smoothstep( vec2<f32>( 0.0 ), vec2<f32>( MAPRAY_WATER_SSR_EDGE_FADE ), uv_hit )
          * ( vec2<f32>( 1.0 ) - smoothstep( vec2<f32>( 1.0 - MAPRAY_WATER_SSR_EDGE_FADE ), vec2<f32>( 1.0 ), uv_hit ) );
    *conf = e.x * e.y;
    *conf *= 1.0 - hit_slop * hit_slop;

    // 解像できずに落とした波のぶんを均す。
    let r = min( u_view.u_view_to_clip[1][1] * sqrt( max( sigma2, 0.0 ) ), SSR_BLUR_MAX );
    if ( r < 1.0 / size.y ) {
        return sampleSnapshotColor( uv_hit );
    }
    return 0.25 * ( sampleSnapshotColor( uv_hit + vec2<f32>(  r, 0.0 ) )
                  + sampleSnapshotColor( uv_hit + vec2<f32>( -r, 0.0 ) )
                  + sampleSnapshotColor( uv_hit + vec2<f32>( 0.0,  r ) )
                  + sampleSnapshotColor( uv_hit + vec2<f32>( 0.0, -r ) ) );
}


// SkyView LUT が無いとき (大気なし / LUT 未生成) のフォールバック。
// ビュー座標系の z で色を作る非物理のグラデーション。表示輝度で決めた値なのでシーン単位へ変換する。

fn getSkyColorFallback( e_in : vec3<f32> ) -> vec3<f32>
{
    var e = e_in;
    e.z = max( e.z, 0.0 );
    let r = ( 1.0 - e.z ) * ( 1.0 - e.z );
    let g = 1.0 - e.z;
    let b = 0.6 + ( 1.0 - e.z ) * 0.4;
    return vec3<f32>( r, g, b ) * ( MAPRAY_WATER_SKY_FALLBACK_LEVEL * u_ldr.u_inv_ldr_exposure );
}


// 泡の履歴マップから泡の量をサンプリングする。x が沖の白波、y が岸の砕波。
fn sampleFoamMap( p_ag : vec3<f32>, f_ag : vec3<f32>, s_ag : vec3<f32> ) -> vec2<f32>
{
#if !WATER_FOAM_HISTORY
    return vec2<f32>( 0.0 );
#else
    if ( u_draw.u_use_foam_map == 0u ) {
        return vec2<f32>( 0.0 );
    }
    // align 原点が更新側と違うので差を足して座標系を合わせる。
    let q  = p_ag + u_draw.u_foam_align_delta;
    let p2 = vec2<f32>( dot( q, f_ag ), dot( q, s_ag ) );
    let uv = ( p2 - u_draw.u_foam_patch_origin ) / u_draw.u_foam_patch_size;
    if ( any( uv < vec2<f32>( 0.0 ) ) || any( uv > vec2<f32>( 1.0 ) ) ) {
        return vec2<f32>( 0.0 );
    }
    // パッチ端で不連続にならないよう内側へ向けて効かせる。
    let e = smoothstep( vec2<f32>( 0.0 ), vec2<f32>( 0.06 ), uv )
          * ( vec2<f32>( 1.0 ) - smoothstep( vec2<f32>( 0.94 ), vec2<f32>( 1.0 ), uv ) );
    return textureSampleLevel( u_foam_texture, u_foam_texture_sampler, uv, 0.0 ).rg * ( e.x * e.y );
#endif
}


// 白波の量 [0,1]。条件は浅水砕波・峰の急峻さ・汀線際の 3 つで、強い方を採る。
fn foamAmount( hg : vec3<f32>, shore : vec4<f32>, shore_depth : f32,
               fp : f32, surf : f32, p_ag : vec3<f32>, crest_curv : f32, group : f32,
               f_ag : vec3<f32>, s_ag : vec3<f32> ) -> f32
{
    if ( u_draw.u_foam_strength <= 0.0 && u_draw.u_foam_shore <= 0.0 ) {
        return 0.0;
    }
    // 泡の模様は波の位相から切り離し、水と同じ速さ (Stokes ドリフト + 表層の流れ) で動かす。
    let p_drift = p_ag - ( u_draw.u_wave_speed * FOAM_DRIFT * u_draw.u_time ) * f_ag
                       - ( u_draw.u_current.x * f_ag + u_draw.u_current.y * s_ag ) * u_draw.u_time;

    // 峰の判定はベイク側と同じ関数を通す。
    var crest     : f32;
    var steep_now : f32;
    foamCrestSteep( hg, crest_curv, u_draw.u_foam_crest, u_draw.u_foam_slope, &crest, &steep_now );

    // 浅水砕波。水深は汀線マップにベイクした値を使う。
    var shoal = 0.0;
    // 仮想・混合は帯の外の水深が外挿なので、そこで砕波させない。
    if ( u_draw.u_use_shore_map != 0u && shore_depth > 0.0 && ( shore.z < 1.0 || u_draw.u_seabed_real != 0u ) ) {
        let ratio = u_draw.u_wave_height / max( shore_depth, 0.05 );
        shoal = smoothstep( 0.7 * u_draw.u_foam_break_ratio, u_draw.u_foam_break_ratio, ratio );
    }

    // 峰の急峻さ。履歴 (泡マップ) は足すだけで、その場の判定を置き換えない。
    let hist  = sampleFoamMap( p_ag, f_ag, s_ag );
    let steep = max( steep_now * crest, hist.x );

    // 砕波帯。汀線波の位相から作った鋸歯を、砕波条件で開く。
    let near = 1.0 - clamp( shore.z, 0.0, 1.0 );
    var wash = max( surf, near * near * shore.w ) * shoal;

    // 泡は乱流なので、ノイズで濃淡をつける。スケールはピクセルが覆う距離で下限を切る。
    if ( wash > 0.0 && u_draw.u_foam_shore > 0.0 ) {
        let wcell = max( 0.8 * u_draw.u_align_size0, 8.0 * fp );
        let wq    = vec2<f32>( dot( p_drift, f_ag ), dot( p_drift, s_ag ) ) / wcell;
        wash *= clamp( 0.30 + 0.95 * foamCells( wq, fp / wcell ), 0.0, 1.0 );
    }

    // 二値化して点々になる前に消す。帯の幅が項ごとに違うので別々に判定する。
    let band_crest = 0.25 * u_draw.u_align_size0;
    let band_wash  = 0.4 * u_draw.u_align_size0;
    let aa_crest = 1.0 - smoothstep( 0.5 * band_crest, 1.5 * band_crest, fp );
    let aa_wash  = 1.0 - smoothstep( 0.5 * band_wash,  1.5 * band_wash,  fp );

    // 砕波帯と外洋の白波を分けて、強い方を採る。
    let shore_side = max( max( shoal * crest, wash ) * aa_wash, hist.y * aa_crest ) * u_draw.u_foam_shore;
    // steep には履歴・その場ともに crest を織り込んであるので二重に掛けない。
    let crest_side = u_draw.u_foam_strength * steep * aa_crest;

    let cover = max( shore_side, crest_side );
    if ( cover <= 0.0 ) {
        return 0.0;    // 遠景では aa が 0 になり、ここで大半のピクセルが抜ける
    }

    let cell = max( 0.30 * u_draw.u_align_size0, 5.0 * fp );
    let q    = vec2<f32>( dot( p_drift, f_ag ),
                          dot( p_drift, s_ag ) / FOAM_STRETCH ) / cell
             + FOAM_WARP * hg.yz;
    var f = cover * foamCells( q, fp / cell );

    f *= mix( 1.0 - u_draw.u_foam_group, 1.0, group * group );

    return clamp( f, 0.0, 1.0 );
}


// 水面の反射色。画面空間で探して当たればシーンの色を、外れたら反射方向の空の輝度をサンプリングする。
fn calcReflected( frag_coord : vec2<f32>, p_v : vec3<f32>, norm : vec3<f32>, flat_norm : vec3<f32>,
                  eye : vec3<f32>, ref_view : vec3<f32>, ref_gocs : vec3<f32>, sigma2 : f32 ) -> vec3<f32>
{
    var sky : vec3<f32>;
    if ( u_sky_view.u_sky_view_active != 0u ) {
        sky = mapray_atmosphere_sky_radiance( ref_gocs );
    }
    else {
        sky = getSkyColorFallback( ref_view );
    }
#if !WATER_SSR
    return sky;
#else
    if ( u_draw.u_use_ssr == 0u ) {
        return sky;
    }
    // 辿るのは平らな面へ寄せた法線。波のぶんは当たった先の uv をずらして返す。
    let n_trace = normalize( mix( norm, flat_norm, SSR_TRACE_FLATTEN ) );
    let wobble  = SSR_WOBBLE * ( norm - flat_norm ).xy;

    var conf : f32;
    let hit = traceScreenSpaceReflection( frag_coord, p_v, reflect( eye, n_trace ),
                                          wobble, sigma2, &conf );
    return mix( sky, hit, conf );
#endif
}


// 水色を物理ライティングで計算する。返値は空気遠近と同じ単位の線形輝度
fn integrateWaterColor( frag_coord : vec2<f32>, p_v : vec3<f32>, norm : vec3<f32>, flat_norm : vec3<f32>,
                        light : vec3<f32>, eye : vec3<f32>,
                        sun_color : vec3<f32>, sigma2 : f32, column : vec3<f32>,
                        transmitted : vec3<f32> ) -> vec3<f32>
{
    // フレネル・反射・鏡面はすべて同じ法線で評価する。
    // 内積が 1 を 1ulp でも超えると pow() の底が負になり、NaN のピクセルが点々と出る。
    let one_minus_cos = 1.0 - clamp( dot( norm, -eye ), 0.0, 1.0 );
    var fresnel = schlick( WATER_F0, one_minus_cos );
    if ( u_draw.u_filtered_fresnel != 0u ) {
        // ピクセルに収まらず落とした波の傾きで平均した反射率 (Bruneton, Neyret, Holzschuch 2010)。
        let sigma_v = sqrt( max( sigma2, 0.0 ) );
        fresnel = WATER_F0 + ( 1.0 - WATER_F0 )
                * pow( one_minus_cos, 5.0 * exp( -2.69 * sigma_v ) )
                / ( 1.0 + 22.7 * sigma_v * sqrt( sigma_v ) );
    }
    // 合成比だけを変えるので、1 で切れば水中から戻る光と反射の和は増えない。
    fresnel = min( fresnel * u_draw.u_reflection_scale, 1.0 );

    let vg = u_draw.u_view_to_gocs;
    let ref_view  = reflect( eye, norm );
    let reflected = calcReflected( frag_coord, p_v, norm, flat_norm, eye, ref_view,
                                   normalize( mat3x3<f32>( vg[0].xyz, vg[1].xyz, vg[2].xyz ) * ref_view ),
                                   sigma2 );
    let refracted = column + transmitted;

    // 鏡面: GGX。粗さは Phong 指数ノブの換算値に、解像できなかった波の傾きの分散を足す。
    let alpha_base = sqrt( 2.0 / max( u_draw.u_sun_specular + 2.0, 2.0 ) );
    // 太陽の角半径の半分を粗さの下限にする。
    let alpha = max( sqrt( alpha_base * alpha_base + 2.0 * sigma2 ),
                     0.5 * u_draw.u_sun_angular_radius );
    var specular = vec3<f32>( calcSpecularGGX( norm, light, -eye, alpha, WATER_F0 ) )
                 * sun_color * u_atmosphere.u_sun_illuminance * u_draw.u_sun_specular_strength;
    // 月の鏡面反射には、月の角半径に応じた粗さの下限を使う。
    if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
        let alpha_moon = max( sqrt( alpha_base * alpha_base + 2.0 * sigma2 ),
                              0.5 * u_draw.u_moon_angular_radius );
        specular += vec3<f32>( calcSpecularGGX( norm, g_moon_light_v, -eye, alpha_moon, WATER_F0 ) )
                  * g_T_moon * u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT * u_draw.u_sun_specular_strength;
    }

    // 反射と透過はエネルギーを分け合う。
    var color = mix( refracted, reflected, fresnel );
    color += specular;
    return color;
}


fn getWaterColor( frag_coord : vec2<f32>, sun_color : vec3<f32> ) -> vec4<f32>
{
    let ov = u_draw.u_obj_to_view;
    let p_v = ov * v_position;

    let m_to_v3 = mat3x3<f32>( ov[0].xyz, ov[1].xyz, ov[2].xyz );
    let n_v = normalize( m_to_v3 * v_normal );
    let w_v = m_to_v3 * u_draw.u_wave_model;
    let f_v = normalize( w_v );
    let s_v = cross( n_v, f_v );

    // 既定の 4° を等倍とし、ノブはピクセルフットプリントに対する倍率として残す。
    let lod = max( u_draw.u_wave_partial_delta_angle, 0.0 ) / 4.0;

    var hb                : f32;
    var sigma2            : f32;
    var hess              : vec3<f32>;
    var shore             : vec4<f32>;
    var foam_fp           : f32;
    var foam_surf         : f32;
    var foam_curv         : f32;
    var foam_group        : f32;
    var p_ag_foam         : vec3<f32>;
    var f_v_ag            : vec3<f32>;
    var s_v_ag            : vec3<f32>;
    var shore_depth       : f32;
    var shore_depth_known : bool;
    let hg = getWaterHeightAndGrad( p_v, f_v, s_v, lod, &hb, &sigma2, &hess, &foam_fp,
                                    &foam_surf, &p_ag_foam, &foam_curv, &foam_group, &shore,
                                    &shore_depth, &shore_depth_known, &f_v_ag, &s_v_ag );

    let norm_v = getWaveNormal( f_v, s_v, n_v, hg.yz, hb );
    let eye_v  = normalize( p_v.xyz );

    // 屈折は波の面で起きるので、向きは波の法線から作る。
    let rdir = refract( eye_v, norm_v, 1.0 / WATER_IOR );

    // 水の厚みは波の計算と同じ海底設定に従って求める。
    // コピーの視線長を鉛直の厚みへ直す基準はポリゴン法線。
    let snap = snapshotPathLength( frag_coord, p_v );
    var h : f32;
    if ( u_draw.u_seabed_real != 0u && snap >= 0.0 ) {
        h = snap * max( dot( n_v, -eye_v ), 1e-3 );
    }
    else {
        h = select( u_draw.u_water_visibility_depth, shore_depth, shore_depth_known );
    }

    // 鉛直方向の厚みを屈折光の光路長に換算する。分母に下限を設けてゼロ除算を防ぐ。
    let slant   = 1.0 / max( dot( -rdir, n_v ), 0.658 );
    let path_v  = h * slant;
    let sigma_t = waterSigmaT();

    // 水底を描かない設定では、水柱を深水まで飽和させる (薄い水が暗くならない)。
    let column_h      = select( 1.0e5, h, u_draw.u_water_refraction > 0.0 );
    let column_path_v = column_h * slant;

    // 太陽。屈折した太陽方向の傾きで光路を伸ばし、散乱角は水中の 2 方向で取る。
    let s_l_sun    = waterSlant( n_v, u_draw.u_light_dir );
    let path_l_sun = h * s_l_sun;
    var column = columnSingleScatter(
                     sigma_t, column_path_v, column_h * s_l_sun,
                     downwellingDirect( n_v, u_draw.u_light_dir, sun_color ) * u_atmosphere.u_sun_illuminance,
                     s_l_sun, dot( rdir, waterRefractedToward( n_v, u_draw.u_light_dir ) ) );
    if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
        let s_l_moon = waterSlant( n_v, g_moon_light_v );
        column += columnSingleScatter(
                      sigma_t, column_path_v, column_h * s_l_moon,
                      downwellingDirect( n_v, g_moon_light_v, g_T_moon )
                      * ( u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT ),
                      s_l_moon, dot( rdir, waterRefractedToward( n_v, g_moon_light_v ) ) );
    }
    // 多重散乱は向きを持たないので、天空光を含む下向き照度の全部で照らす。
    column += columnMultiScatter( sigma_t, column_path_v, column_h,
                                  waterDownwelling( n_v, u_draw.u_light_dir, sun_color ) );

    var transmitted = vec3<f32>( 0.0 );

#if WATER_REFRACTION
    if ( u_draw.u_water_refraction > 0.0 ) {
        // 水底の見た目を作る深さ。見通しの 4 倍で止める。
        let bed_depth = min( h, 4.0 * u_draw.u_water_visibility_depth );

        // 水底は、屈折した視線を水深ぶん下ろした点。
        let b_v  = p_v.xyz + rdir * ( bed_depth * slant );
        let b_ag = ( u_draw.u_view_to_align_gocs0 * vec4<f32>( b_v, 1.0 ) ).xyz;

        var bottom = seabedAlbedo( b_ag, bed_depth );

        // 水底へ届く照度。直進した光 (T_beam) と、前方散乱されて届いた光 (T_irr)。
        let T_beam   = exp( -sigma_t * path_l_sun );
        let T_irr    = exp( -( u_draw.u_water_sigma_a + u_draw.u_water_sigma_bb ) * path_l_sun );
        let E_all    = waterDownwelling( n_v, u_draw.u_light_dir, sun_color );
        let E_direct = downwellingDirect( n_v, u_draw.u_light_dir, sun_color ) * u_atmosphere.u_sun_illuminance;
        var E_bed    = E_all * T_irr;

        // 波面で集光した光が水底を照らす。縞が見えないピクセルは波の場を評価する前に落とす。
        let T_v    = exp( -sigma_t * path_v );
        let bed_vs = 0.5 * u_draw.u_water_refraction * T_beam * T_v;
        let R_inf  = WATER_DIFFUSE_REFLECTANCE_F * u_draw.u_water_sigma_bb
                   / max( u_draw.u_water_sigma_a + u_draw.u_water_sigma_bb, vec3<f32>( 1e-6 ) );
        let bed_visible   = any( bed_vs > 0.02 * R_inf );
        let wave_resolved = foam_fp * ( 2.0 / u_draw.u_align_size0 ) < 1.15;
#if WATER_CAUSTICS
        if ( u_draw.u_water_caustics > 0.0 && bed_visible && wave_resolved ) {
            // 焦点を作る波面は水底の真上。このピクセルの水面点とは屈折のぶんずれている。
            let p2_bed   = vec2<f32>( dot( b_ag, f_v_ag ), dot( b_ag, s_v_ag ) );
            let p2_here  = vec2<f32>( dot( p_ag_foam, f_v_ag ), dot( p_ag_foam, s_v_ag ) );
            let p_ag_bed = p_ag_foam + ( p2_bed.x - p2_here.x ) * f_v_ag
                                     + ( p2_bed.y - p2_here.y ) * s_v_ag;
            let hess_bed = waterWaveHessAt( p2_bed, p_ag_bed, f_v_ag, s_v_ag, foam_fp );
            let gain = causticGain( hess_bed, bed_depth );
            E_bed += E_direct * T_beam * ( u_draw.u_water_caustics * ( gain - 1.0 ) );
        }
#endif

        // 水底はランバート面。
        bottom *= max( E_bed, vec3<f32>( 0.0 ) ) / MAPRAY_PI;

        // 帰り (視線) は直進した像だけをサンプリングする。
        transmitted = u_draw.u_water_refraction * T_v * bottom;
    }
#endif

    var color = integrateWaterColor( frag_coord, p_v.xyz, norm_v, n_v, u_draw.u_light_dir, eye_v,
                                     sun_color, sigma2, column, transmitted );

    // 峰の透過光。水柱と同じ単散乱アルベドを使う。
    let crest_albedo = waterSingleScatterAlbedo();
    color += crestTransmission( crest_albedo, eye_v, u_draw.u_light_dir, sun_color,
                                vec3<f32>( u_atmosphere.u_sun_illuminance ), hg );
    if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
        color += crestTransmission( crest_albedo, eye_v, g_moon_light_v, g_T_moon,
                                    u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT, hg );
    }

    // 泡が水面を覆う部分には、反射や屈折の代わりにランバート反射を適用する。
#if WATER_FOAM
    let foam = foamAmount( hg, shore, shore_depth,
                           foam_fp, foam_surf, p_ag_foam,
                           foam_curv, foam_group, f_v_ag, s_v_ag );
    if ( foam > 0.0 ) {
        // 泡は粗さ 1 の完全拡散面。
        let ndl = max( dot( norm_v, u_draw.u_light_dir ), 0.0 );
        var E   = ( ndl * sun_color + v_sky_ambient ) * u_atmosphere.u_sun_illuminance;
        if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
            let ndm = max( dot( norm_v, g_moon_light_v ), 0.0 );
            E += ( ndm * g_T_moon + v_moon_ambient ) * u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT;
        }
        color = mix( color, ( u_draw.u_foam_albedo / MAPRAY_PI ) * E, foam );
    }
#endif

    return vec4<f32>( color, 1.0 );
}


// 汀線マップをそのまま色にする (u_debug_view != 0)。
// マップの外は灰、タイルが無い所は濃い青。タイルの境界は 1 セル幅の線。
fn debugShoreView() -> vec3<f32>
{
    var uv : vec2<f32>;
    if ( !shoreMapUV( v_gocs_position, &uv ) ) {
        return vec3<f32>( 0.15 );
    }
    let layer = shoreTileLayer( uv );
    if ( layer == 0u ) {
        return vec3<f32>( 0.05, 0.08, 0.20 );
    }
    let t = shoreMapFetch( uv );
    var c : vec3<f32>;
    if ( u_draw.u_debug_view == 1 ) {
        // 岸までの距離。陸は赤、岸で黄、飽和で青。16 m ごとに等高線。
        let d = t.b;
        c = select( mix( vec3<f32>( 1.0, 0.9, 0.2 ), vec3<f32>( 0.1, 0.3, 0.8 ), d ),
                    vec3<f32>( 0.6, 0.1, 0.1 ), d <= 0.0 );
        if ( fract( d * u_draw.u_shore_max_dist / 16.0 ) < 0.08 ) { c *= 0.5; }
    }
    else if ( u_draw.u_debug_view == 2 ) {
        // 岸への向き (RG) と一貫性 (長さ)。一貫性が落ちる中線は青くなる。
        let n = t.rg * 2.0 - 1.0;
        let l = min( length( n ), 1.0 );
        c = vec3<f32>( n * 0.5 + 0.5, 1.0 - l );
    }
    else if ( u_draw.u_debug_view == 3 ) {
        // 水深。不明 (0) は紫、浅い所は緑、深い所は濃い青。色は平方根目盛り。
        c = select( mix( vec3<f32>( 0.3, 0.9, 0.3 ), vec3<f32>( 0.0, 0.1, 0.4 ), sqrt( t.a ) ),
                    vec3<f32>( 0.5, 0.0, 0.5 ), t.a <= 0.0 );
        if ( t.a > 0.0 && fract( t.a * 20.0 ) < 0.08 ) { c *= 0.5; }
    }
    else {
        // タイルごとの色 (層番号のハッシュ)。
        let k = f32( layer ) * 0.61803398875;
        c = vec3<f32>( fract( k ), fract( k * 7.0 ), fract( k * 13.0 ) ) * 0.6 + 0.3;
    }
    // タイルの境界 (1 セル幅)。
    let g    = uv * u_draw.u_shore_tiles_per_side;
    let cell = fract( g ) * u_draw.u_shore_tile_cells;
    if ( any( cell < vec2<f32>( 1.0 ) ) ) { c = mix( c, vec3<f32>( 1.0 ), 0.7 ); }
    return c;
}


@fragment
fn main( in : WaterVertex ) -> @location(0) vec4<f32>
{
    v_position      = in.v_position;
    v_normal        = in.v_normal;
    v_gocs_position = in.v_gocs_position;
    v_sky_ambient   = in.v_sky_ambient;
    v_moon_ambient  = in.v_moon_ambient;

    if ( u_draw.u_debug_view != 0 ) {
        // 表示色で決めた色なので、HDR FBO へ描くフレームだけシーン単位へ戻す。
        let c = debugShoreView();
        if ( u_ldr.u_ldr_output != 0u ) {
            return vec4<f32>( c, 1.0 );
        }
        return vec4<f32>( pow( c, vec3<f32>( 2.2 ) ) * u_ldr.u_inv_ldr_exposure, 1.0 );
    }

    // 環境シェーダー OFF / 大気なしでは減光しない。
    var T_sun = vec3<f32>( 1.0 );
    if ( u_atmosphere.u_atmosphere_lut_ready != 0u ) {
        let pos_km         = v_gocs_position * 0.001;
        let view_height_km = max( length( pos_km ), u_atmosphere.u_bottom_radius_km );
        let zenith         = pos_km / view_height_km;
        let cos_sun_zenith = clamp( dot( zenith, u_atmosphere.u_sun_dir_gocs ), -1.0, 1.0 );
        T_sun = mapray_atmosphere_T_to_top( view_height_km, cos_sun_zenith );

        // 月。方向は GOCS から視点座標系へ (回転部の転置 = 逆)。
        if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
            let vg = u_draw.u_view_to_gocs;
            g_moon_light_v = normalize( u_atmosphere.u_moon_dir_gocs * mat3x3<f32>( vg[0].xyz, vg[1].xyz, vg[2].xyz ) );
            let cos_moon_zenith = clamp( dot( zenith, u_atmosphere.u_moon_dir_gocs ), -1.0, 1.0 );
            g_T_moon = mapray_atmosphere_moon_T_to_top( view_height_km, cos_moon_zenith );
        }
    }

    let color = getWaterColor( in.position.xy, T_sun );

    var ap_color = mapray_atmosphere_compose_AP_linear( mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y ),
                                                        color.rgb, v_gocs_position );

    // HDR パスでは線形のまま書き、tonemap が 1 回だけ掛ける。LDR 直描画ではここで掛ける。
    if ( u_ldr.u_ldr_output != 0u ) {
        ap_color = mapray_ldr_tonemap( ap_color );
    }
    else {
        // 粗さの小さい GGX の照り返しは照度と倍率しだいで fp16 を超えるので、太陽ディスクと同じ上限で止める。
        ap_color = min( ap_color, vec3<f32>( MAPRAY_HDR_FP16_SAFE_MAX ) );
    }

    return vec4<f32>( ap_color, 1.0 );
}
