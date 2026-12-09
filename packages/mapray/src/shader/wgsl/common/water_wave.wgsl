// 波の合成式と係数は common/water_wave.glsl と揃える。
// 非一様な分岐から呼ぶため、テクスチャを参照するときは唯一のミップレベル 0 を明示する。


// DEM の誤差で水深 h が 0 に近づいても実効距離 d_eff = d²/h が発散しないよう、海底勾配に下限を設ける。
const SHORE_SLOPE_MIN = 0.002;


// rel は汀線マップの原点を基準とする相対位置 [m]。マップの範囲外では false を返す。
fn shoreUVFromRel( rel : vec3<f32>, uv : ptr<function, vec2<f32>> ) -> bool
{
    *uv = vec2<f32>( dot( rel, u_draw.u_shore_east_gocs ),
                     dot( rel, u_draw.u_shore_north_gocs ) ) * u_draw.u_shore_inv_extent;
    return all( *uv >= vec2<f32>( 0.0 ) ) && all( *uv <= vec2<f32>( 1.0 ) );
}


// 汀線マップが無効か、点が範囲外にある場合は false を返す。
fn shoreMapUV( p_gocs : vec3<f32>, uv : ptr<function, vec2<f32>> ) -> bool
{
    *uv = vec2<f32>( 0.0 );
    if ( u_draw.u_use_shore_map == 0u ) {
        return false;
    }
    return shoreUVFromRel( p_gocs - u_draw.u_shore_origin_gocs, uv );
}


// タイルの配列レイヤを 1 始まりで返す。0 はタイルがないことを表す。
fn shoreTileLayer( uv : vec2<f32> ) -> u32
{
    let tile = vec2<i32>( floor( uv * u_draw.u_shore_tiles_per_side ) );
    return textureLoad( u_shore_index, tile, 0 ).r;
}


// タイルがないときは、岸への向き 0、正規化した距離 1、水深 0 に対応する値を返す。
fn shoreMapFetch( uv : vec2<f32> ) -> vec4<f32>
{
    let layer = shoreTileLayer( uv );
    if ( layer == 0u ) {
        return vec4<f32>( 0.5, 0.5, 1.0, 0.0 );
    }
    // タイルの周囲に 1 セルの余白がある。
    let g     = uv * u_draw.u_shore_tiles_per_side;
    let local = ( g - floor( g ) ) * u_draw.u_shore_tile_cells + 1.0;
    let tuv   = local / ( u_draw.u_shore_tile_cells + 2.0 );
    return textureSampleLevel( u_shore_tiles, u_shore_tiles_sampler, tuv, i32( layer - 1u ), 0.0 );
}


// 水深は平方根を取ってから 8 ビット値に格納している。復元した水深の単位は m。
fn shoreDepthOf( encoded : f32 ) -> f32
{
    return encoded * encoded * u_draw.u_shore_depth_scale;
}


// 戻り値の XY は岸への単位ベクトル、Z は岸までの正規化距離、W は周囲で岸への向きが揃う度合い。
// マップが無効か範囲外の場合は、岸への向きと水深を 0、正規化距離を 1、known を false にする。
fn sampleShore( p_gocs : vec3<f32>, depth_m : ptr<function, f32>, known : ptr<function, bool> ) -> vec4<f32>
{
    *depth_m = 0.0;
    *known   = false;
    var uv : vec2<f32>;
    if ( !shoreMapUV( p_gocs, &uv ) ) {
        return vec4<f32>( 0.0, 0.0, 1.0, 0.0 );
    }
    *known = true;
    // タイルがない領域の水深には、マップ全体を覆う低解像度のテクスチャを使う。
    let t = shoreMapFetch( uv );
    if ( shoreTileLayer( uv ) == 0u ) {
        *depth_m = shoreDepthOf( textureSampleLevel( u_shore_depth_map, u_shore_depth_map_sampler, uv, 0.0 ).r );
    }
    else {
        *depth_m = shoreDepthOf( t.a );
    }
    // 補間で向きの異なるベクトルが相殺されるため、RG から復元したベクトルの長さで方向のばらつきが分かる。
    let n = t.rg * 2.0 - 1.0;
    let l = min( length( n ), 1.0 );
    return vec4<f32>( select( vec2<f32>( 0.0 ), n / l, l > 1e-4 ), t.b, l );
}


fn shoreEffectiveDist( dist_norm : f32, dist_m : f32, depth_m : f32, known : bool ) -> f32
{
    // 水深が分からない場合は、一定の海底勾配 s を仮定した実効距離 d_eff = d/s を使う。
    if ( !known ) {
        return dist_norm * u_draw.u_shore_deff_scale;
    }
    let h = max( depth_m, SHORE_SLOPE_MIN * dist_m );
    return select( 0.0, dist_m * dist_m / h, h > 1e-4 );
}


// WaterFeatures.shaderVariant は、品質と水域に応じて可視の水面で使う機能を選ぶ。
// マクロを指定しない泡の描画パスなどでは、すべての機能を有効にする。
#ifndef WATER_SHORE_WAVES
#define WATER_SHORE_WAVES 1
#endif
#ifndef WATER_FOAM
#define WATER_FOAM 1
#endif
#ifndef WATER_SELF_DISP
#define WATER_SELF_DISP 1
#endif

const WAVE_COUNT = 16;

// 品質に応じてループの上限を指定すると、上限を超える波の評価をコンパイル時に省ける。
#ifndef WATER_WAVE_LOOP
#define WATER_WAVE_LOOP WAVE_COUNT
#endif

// XY は進行方向の単位ベクトル、Z は基準波長に対する比、W は振幅。
var<private> WAVE_A : array<vec4<f32>, 16> = array<vec4<f32>, 16>(
    vec4<f32>( 0.992546, -0.121869, 1.720000, 0.391850 ),
    vec4<f32>( 0.998135,  0.061049, 1.190000, 0.586199 ),
    vec4<f32>( 0.999657, -0.026177, 0.880000, 0.597481 ),
    vec4<f32>( 1.000000,  0.000000, 0.520000, 0.454241 ),
    vec4<f32>( 0.978684, -0.205371, 0.364592, 0.341147 ),
    vec4<f32>( 0.904835, -0.425763, 0.318353, 0.302623 ),
    vec4<f32>( 0.962525,  0.271193, 0.223210, 0.217718 ),
    vec4<f32>( 0.999774,  0.021275, 0.194901, 0.191235 ),
    vec4<f32>( 0.966996, -0.254792, 0.170183, 0.167737 ),
    vec4<f32>( 0.827456, -0.561531, 0.119322, 0.118476 ),
    vec4<f32>( 0.931583,  0.363530, 0.104189, 0.103625 ),
    vec4<f32>( 0.998516,  0.054457, 0.073051, 0.072856 ),
    vec4<f32>( 0.958879, -0.283816, 0.063786, 0.063657 ),
    vec4<f32>( 0.808012, -0.589166, 0.055697, 0.055611 ),
    vec4<f32>( 0.911458,  0.411393, 0.039051, 0.039021 ),
    vec4<f32>( 0.996662,  0.081635, 0.034099, 0.034079 )
);

// X は初期位相、Y は波長比の平方根の逆数、ZW は位相を揺らす 2 つのノイズの重み。
var<private> WAVE_B : array<vec4<f32>, 16> = array<vec4<f32>, 16>(
    vec4<f32>( 0.000000, 0.762493,  1.000000,  0.000000 ),
    vec4<f32>( 2.399963, 0.916698, -0.737369,  0.675490 ),
    vec4<f32>( 4.799926, 1.066004,  0.087426, -0.996171 ),
    vec4<f32>( 0.916704, 1.386750,  0.608439,  0.793601 ),
    vec4<f32>( 3.316667, 1.656138, -0.984714, -0.174182 ),
    vec4<f32>( 5.716630, 1.772333,  0.843755, -0.536728 ),
    vec4<f32>( 1.833407, 2.116624, -0.259604,  0.965715 ),
    vec4<f32>( 4.233370, 2.265127, -0.460907, -0.887448 ),
    vec4<f32>( 0.350148, 2.424049,  0.939321,  0.343038 ),
    vec4<f32>( 2.750111, 2.894940, -0.924345,  0.381557 ),
    vec4<f32>( 5.150074, 3.098051,  0.423845, -0.905735 ),
    vec4<f32>( 1.266852, 3.699872,  0.299285,  0.954164 ),
    vec4<f32>( 3.666815, 3.959457, -0.865212, -0.501407 ),
    vec4<f32>( 6.066778, 4.237254,  0.976676, -0.214720 ),
    vec4<f32>( 2.183555, 5.060375, -0.575129,  0.818063 ),
    vec4<f32>( 4.583518, 5.415413, -0.128512, -0.991708 )
);

// 重ね合わせた波の傾きの RMS に基づく正規化係数。
const WAVE_LINEAR_NORM = 5.6176;

// 高さと傾きの RMS の基準値。
const WAVE_HEIGHT_RMS = 0.1500;
const WAVE_SLOPE_RMS  = 0.4563;

// 波形の非対称性が上限の半分になる尖鋭度。
const SHARPNESS_HALF = 8.0;

// 位相の揺らぎの振幅 [rad] と、そのノイズの周期 (基準波長に対する比)。
const PHASE_EPS      = 6.30;
const PHASE_PERIOD_A = 7.5;
const PHASE_PERIOD_B = 4.5;

const WAVE_WARP = 0.12;

const GERSTNER_ITER = 2;

const SHORE_HEIGHT_MIN  = 0.35;
const SHORE_BLEND_MIN   = 0.15;
const SHORE_LAM_MIN     = 0.4;
const SHORE_FACING_SOFT = 0.4;
const SHORE_COH_MIN     = 0.75;
const SURF_FRONT        = 4.0;
const SURF_BACK         = 1.2;
const FOAM_CURV_LAM_MIN = 0.8;

const FOAM_SLOPE_RMS_BASE = 0.4467;
const FOAM_CURV_RMS_BASE  = 0.1080;

const FOAM_CREST_SOFT = 1.13;

const GROUP_STRENGTH = 0.45;
const GROUP_SCALE    = 5.5;


// ノイズ値は [-1, 1]。grad_ag はメートル単位の位置に対する勾配。
fn sampleNoiseSigned( p_ag : vec3<f32>, period : f32, grad_ag : ptr<function, vec3<f32>> ) -> f32
{
    let inv = 1.0 / period;
    let t   = textureSampleLevel( u_texture3D, u_texture3D_sampler, p_ag * inv, 0.0 );
    // 値域を [0, 1] から [-1, 1] に移すために 2 倍し、メートル単位の勾配にするため周期で割る。
    *grad_ag = ( t.gba * 2.0 - 1.0 ) * ( 2.0 * u_draw.u_noise_grad_scale * inv );
    return t.r * 2.0 - 1.0;
}


fn cellHash( p : vec2<f32> ) -> vec2<f32>
{
    var q = fract( p.xyx * vec3<f32>( 0.1031, 0.1030, 0.0973 ) );
    q += dot( q, q.yzx + 33.33 );
    return fract( ( q.xx + q.yz ) * q.zy );
}


// 最も近いセルの中心までの距離 F1 を返し、そのセルの識別子を id に格納する。
fn cellNearest( q : vec2<f32>, id : ptr<function, vec2<f32>> ) -> f32
{
    let ip = floor( q );
    let fq = q - ip;
    // 比較には距離の二乗を使い、平方根の計算を最後の 1 回に抑える。
    var f1 = 64.0;
    *id = ip;
    for ( var j = -1; j <= 1; j++ ) {
        for ( var i = -1; i <= 1; i++ ) {
            let g = vec2<f32>( f32( i ), f32( j ) );
            let r = g + cellHash( ip + g ) - fq;
            let d = dot( r, r );
            if ( d < f1 ) {
                f1  = d;
                *id = ip + g;
            }
        }
    }
    return sqrt( f1 );
}


// セルごとに大きさを変えた泡の斑点 ([0, 1])。
fn foamPatch( q : vec2<f32>, aa : f32 ) -> f32
{
    var id : vec2<f32>;
    let f1  = cellNearest( q, &id );
    let rad = 0.46 * smoothstep( 0.22, 0.90, cellHash( id + 7.7 ).x );
    return 1.0 - smoothstep( rad, rad + 0.18 + aa, f1 );
}


// 大きな泡の斑点に小さな斑点を重ね、穴のある模様を作る。
fn foamCells( q : vec2<f32>, aa : f32 ) -> f32
{
    let a = foamPatch( q, aa );
    if ( a <= 0.0 ) {
        return 0.0;
    }
    let h = foamPatch( q * 2.9 + 11.7, aa * 2.9 );
    return clamp( a * ( 1.0 - 0.65 * h ), 0.0, 1.0 );
}


// 波の峰を尖らせ、谷を平らにする。戻り値は高さで、d と dd はそれぞれ 1 階微分と 2 階微分。
fn stokesProfile( x : f32, d : ptr<function, f32>, dd : ptr<function, f32> ) -> f32
{
    var q = 0.5 * ( u_draw.u_wave_sharpness - 1.0 )
          / max( u_draw.u_wave_sharpness - 1.0 + SHARPNESS_HALF, 1e-3 );
    q = clamp( q, 0.0, 0.5 );
    let sc = 1.0 / ( 1.0 + q );
    *d  = sc * ( 1.0 + 2.0 * q * x );
    *dd = sc * 2.0 * q;
    return sc * ( x + q * ( x * x - 0.5 ) );
}


// 白波の判定に使う RMS を返す。X は傾き、Y は曲率。
fn foamFieldRms() -> vec2<f32>
{
    let q = 0.5 * ( u_draw.u_wave_sharpness - 1.0 )
          / max( u_draw.u_wave_sharpness - 1.0 + SHARPNESS_HALF, 1e-3 );
    return vec2<f32>( FOAM_SLOPE_RMS_BASE, FOAM_CURV_RMS_BASE )
         / ( 1.0 + clamp( q, 0.0, 0.5 ) );
}


fn foamCrestSteep( hg : vec3<f32>, crest_curv : f32, crest_th : f32, slope_th : f32,
                   crest : ptr<function, f32>, steep : ptr<function, f32> )
{
    let kb   = MAPRAY_TWO_PI / max( u_draw.u_align_size0, 0.01 );
    let rms  = foamFieldRms();
    let norm = max( u_draw.u_wave_height * kb * kb * rms.y, 1e-4 );
    let curv = max( crest_curv / norm, 0.0 );
    *crest = smoothstep( crest_th, crest_th + FOAM_CREST_SOFT, curv );

    let s_sigma = length( hg.yz ) / max( u_draw.u_wave_height * kb * rms.x, 1e-4 );
    *steep = smoothstep( slope_th, 1.6 * slope_th, s_sigma );
}


// want_jac に応じて、Gerstner 波の水平変位 D(p) またはそのヤコビアン ∂D/∂p を計算する。
fn gerstnerDisp( p : vec2<f32>, kb : f32, kbs : f32, na : f32, nb : f32,
                 dscale : f32, fp : f32, inv_half_lam_base : f32, want_jac : bool,
                 D : ptr<function, vec2<f32>>, jac : ptr<function, vec3<f32>> )
{
    *D   = vec2<f32>( 0.0 );
    *jac = vec3<f32>( 0.0 );
    for ( var i = 0; i < WAVE_COUNT; i++ ) {
        if ( i >= u_draw.u_wave_count ) { break; }
        let wa = WAVE_A[i];
        let wb = WAVE_B[i];
        let inv_lam = 1.0 / wa.z;
        let k       = kb * inv_lam;
        // 解像できない波を水平変位にも反映しないよう、高さの計算と同じ条件で減衰させる。
        let inv_half_len = inv_lam * inv_half_lam_base;
        let fade = 1.0 - smoothstep( 0.35, 1.15, fp * inv_half_len );
        if ( fade <= 0.0 ) {
            continue;
        }
        let d  = vec2<f32>( wa.x, wa.y );
        let ph = PHASE_EPS * ( wb.z * na + wb.w * nb );
        let th = k * dot( d, p ) + wb.x - kbs * wb.y + ph;
        let a  = dscale * fade * wa.w;
        if ( want_jac ) {
            // ∂/∂p ( a cos(th) d ) = -a k sin(th) (d ⊗ d)
            let c = -a * k * sin( th );
            *jac += c * vec3<f32>( d.x * d.x, d.x * d.y, d.y * d.y );
        }
        else {
            *D += ( a * cos( th ) ) * d;
        }
    }
}


// 戻り値の X は正規化した波の高さ、YZ はその勾配、W は解像できなかった傾きの分散。
fn waveField( p2_in : vec2<f32>, p_ag : vec3<f32>, f_ag : vec3<f32>, s_ag : vec3<f32>,
              lam_base : f32, speed : f32, fp : f32, fp_aa : f32, self_disp_on : bool,
              hess : ptr<function, vec3<f32>>, curv_out : ptr<function, f32> ) -> vec4<f32>
{
    var p2 = p2_in;

    var acc_h   = 0.0;
    var acc_g   = vec2<f32>( 0.0 );
    var acc_H   = vec3<f32>( 0.0 );     // ヘッシアンの成分順は XX、XY、YY。
    var lost2   = 0.0;
    var curv_lp = 0.0;                  // 長波だけのラプラシアン (白波の稜線判定用)
    var acc_D   = vec2<f32>( 0.0 );     // 評価済みの波が生む水平変位。

    var pw  = p2;                                // 長い波による変位を反映した座標。
    let kb  = MAPRAY_TWO_PI / max( lam_base, 0.01 );
    // 解像度の判定には、下限を適用する前の基準波長を使う。
    let inv_half_lam_base = 2.0 / lam_base;
    let kbs = kb * speed * u_draw.u_time;
#if WATER_SELF_DISP
    let self_disp = ( u_draw.u_wave_steepness > 0.0 ) && ( u_draw.u_wave_self_disp != 0u ) && self_disp_on;
#else
    let self_disp = false;
#endif
    let warp_k = select( WAVE_WARP * kb, 0.0, self_disp );

    // 位相の揺らぎには 2 種類のノイズを共用し、波ごとに重みを変える。
    var ga : vec3<f32>;
    var gb : vec3<f32>;
    let na = sampleNoiseSigned( p_ag, lam_base * PHASE_PERIOD_A, &ga );
    let nb = sampleNoiseSigned( p_ag, lam_base * PHASE_PERIOD_B, &gb );
    let ga2 = vec2<f32>( dot( ga, f_ag ), dot( ga, s_ag ) );
    let gb2 = vec2<f32>( dot( gb, f_ag ), dot( gb, s_ag ) );

    // Gerstner 波の自己変位を逆算し、変位前の位置を求める。
    let q      = p2;
    var jac    = vec3<f32>( 0.0 );      // ∂D/∂p (xx, xy, yy)
    let dscale = u_draw.u_wave_steepness * u_draw.u_wave_height / WAVE_LINEAR_NORM;
#if WATER_SELF_DISP
    if ( self_disp ) {
        var D : vec2<f32>;
        for ( var it = 0; it < GERSTNER_ITER; it++ ) {
            gerstnerDisp( p2, kb, kbs, na, nb, dscale, fp, inv_half_lam_base, false, &D, &jac );
            p2 = q - D;
        }
        // 最終反復後の位置でヤコビアンを評価する。
        gerstnerDisp( p2, kb, kbs, na, nb, dscale, fp, inv_half_lam_base, true, &D, &jac );
        pw = p2;
    }
#endif

    for ( var i = 0; i < WATER_WAVE_LOOP; i++ ) {
        if ( i >= u_draw.u_wave_count ) { break; }
        let wa = WAVE_A[i];
        let wb = WAVE_B[i];
        let inv_lam = 1.0 / wa.z;
        let k       = kb * inv_lam;

        // ピクセルが覆う範囲で半波長を解像できなくなる前に、その波を徐々に弱める。
        let inv_half_len = inv_lam * inv_half_lam_base;
        let fade = 1.0 - smoothstep( 0.35, 1.15, fp * inv_half_len );

        // 最も解像しにくい方向で減衰量を見積もり、失われる傾きを分散として返す。
        let unres = smoothstep( 0.35, 1.15, fp_aa * inv_half_len );
        if ( unres > 0.0 ) {
            let lost = unres * wa.w * k;
            lost2 += 0.5 * lost * lost;
        }
        if ( fade <= 0.0 ) {
            continue;
        }

        let d = vec2<f32>( wa.x, wa.y );         // 主方向は p2 の x 軸

        // 位相を揺らして、波の進行方向を保ちながら稜線を曲げる。
        let ph  = PHASE_EPS * ( wb.z * na + wb.w * nb );
        let phg = PHASE_EPS * ( wb.z * ga2 + wb.w * gb2 );

        let theta = k * dot( d, pw ) + wb.x - kbs * wb.y + ph;

        let sn = sin( theta );
        let cs = cos( theta );

        let amp = fade * wa.w;
        let gt  = k * d + phg;                   // grad(theta)

        acc_h += amp * sn;
        acc_g += ( amp * cs ) * gt;
        acc_H -= ( amp * sn ) * vec3<f32>( gt.x * gt.x, gt.x * gt.y, gt.y * gt.y );

        // 白波の稜線判定には、長い波のラプラシアンだけを使う。
#if WATER_FOAM
        if ( wa.z >= FOAM_CURV_LAM_MIN ) {
            curv_lp -= ( amp * sn ) * ( gt.x * gt.x + gt.y * gt.y );
        }
#endif

        // 波間変位を近似するため、後続の短い波を長い波で変位させる。
        acc_D += ( amp * sn ) * d;
        pw = p2 - warp_k * acc_D;
    }

    const INV_NORM = 1.0 / WAVE_LINEAR_NORM;
    let S   = tanh( acc_h * INV_NORM );
    let dS  = ( 1.0 - S * S ) * INV_NORM;        // dS/d(acc_h)
    let ddS = -2.0 * S * dS * dS;                // d2S/d(acc_h)2
    let gS  = dS * acc_g;
    let HS  = dS * acc_H
            + ddS * vec3<f32>( acc_g.x * acc_g.x, acc_g.x * acc_g.y, acc_g.y * acc_g.y );

    var df  : f32;
    var d2f : f32;
    let f = stokesProfile( S, &df, &d2f );

    *hess = d2f * vec3<f32>( gS.x * gS.x, gS.x * gS.y, gS.y * gS.y ) + df * HS;

    // 解像できなかった傾きにも、解像できた傾きと同じスケールを適用する。
    let slope_scale = df * dS;
    *curv_out = curv_lp * slope_scale;

    var grad = df * gS;

    // ヤコビアンの逆行列で、変位前の座標に対する勾配を変位後の座標に変換する。
#if WATER_SELF_DISP
    if ( self_disp ) {
        let jxx = 1.0 + jac.x;
        let jxy = jac.y;
        let jyy = 1.0 + jac.z;
        var det = jxx * jyy - jxy * jxy;
        // 波面が自己交差する直前は行列式が 0 に近づくため、絶対値に下限を設ける。
        det = select( det, select( 0.15, -0.15, det < 0.0 ), abs( det ) < 0.15 );
        let inv = 1.0 / det;
        grad = inv * vec2<f32>( jyy * grad.x - jxy * grad.y,
                               -jxy * grad.x + jxx * grad.y );
    }
#endif

    return vec4<f32>( f, grad, lost2 * slope_scale * slope_scale );
}


// 波群の包絡を返す。X は振幅の倍率、YZ は波平面上でのその勾配。
fn waveGroup( p_ag : vec3<f32>, f_ag : vec3<f32>, s_ag : vec3<f32>, lam_base : f32, speed : f32 ) -> vec3<f32>
{
    let drift = ( 0.5 * speed * u_draw.u_time ) * f_ag
              + ( lam_base * GROUP_SCALE * u_draw.u_time / max( u_draw.u_wave_cycle_sec, 0.01 ) )
                * cross( f_ag, s_ag );

    var g_ag : vec3<f32>;
    let e = sampleNoiseSigned( p_ag - drift, lam_base * GROUP_SCALE, &g_ag );
    let de = 0.5 * vec2<f32>( dot( g_ag, f_ag ), dot( g_ag, s_ag ) );

    return vec3<f32>( 1.0 - GROUP_STRENGTH + GROUP_STRENGTH * ( 0.5 * e + 0.5 ),
                      GROUP_STRENGTH * de );
}


fn waterWaveAtOpen( p2 : vec2<f32>, p_ag : vec3<f32>, f_ag : vec3<f32>, s_ag : vec3<f32>,
                    fp : f32, fp_aa : f32,
                    hb : ptr<function, f32>, sigma2 : ptr<function, f32>, hess : ptr<function, vec3<f32>> ) -> vec3<f32>
{
    var surf       : f32;
    var crest_curv : f32;
    var group      : f32;
    return waterWaveAt( p2, p_ag, f_ag, s_ag, fp, fp_aa,
                        vec4<f32>( 0.0, 0.0, 1.0, 0.0 ), 0.0, false, hb, sigma2, hess,
                        &surf, &crest_curv, &group );
}


// 集光に使う沖の波のヘッシアン。自己変位の反復は省略する。
fn waterWaveHessAt( p2_in : vec2<f32>, p_ag_in : vec3<f32>, f_ag : vec3<f32>, s_ag : vec3<f32>, fp : f32 ) -> vec3<f32>
{
    let adv2 = u_draw.u_current * u_draw.u_time;
    let p2   = p2_in - adv2;
    let p_ag = p_ag_in - ( adv2.x * f_ag + adv2.y * s_ag );

    var hess_fld : vec3<f32>;
    var curv_fld : f32;
    waveField( p2, p_ag, f_ag, s_ag, u_draw.u_align_size0, u_draw.u_wave_speed, fp, fp, false,
               &hess_fld, &curv_fld );
    let grp = waveGroup( p_ag, f_ag, s_ag, u_draw.u_align_size0, u_draw.u_wave_speed );
    return u_draw.u_wave_height * grp.x * hess_fld;
}


// 岸までの距離から、打ち寄せる波の位相と高さを求める。
fn shoreWave( shore : vec4<f32>, depth_m : f32, depth_known : bool, fp_aa : f32,
              grad_out : ptr<function, vec2<f32>>, phase_out : ptr<function, f32> ) -> f32
{
    let dist_m = shore.z * u_draw.u_shore_max_dist;

    let lam   = max( u_draw.u_align_size0, 0.01 );
    let k     = 2.0 * MAPRAY_TWO_PI / sqrt( 2.0 * lam );
    let d_eff = shoreEffectiveDist( shore.z, dist_m, depth_m, depth_known );

    // 岸に近づいて局所波長が下限に達したら、その位置の波数を維持する。
    let sd_min = k * lam * SHORE_LAM_MIN / ( 2.0 * MAPRAY_TWO_PI );
    let d_min  = sd_min * sd_min;
    let d      = max( d_eff, 0.0 );
    let sd     = max( sqrt( d ), sd_min );
    // d_min より小さい範囲を接線で延長し、境界で位相と勾配を連続に保つ。
    let sp     = select( k * sd_min + ( k / ( 2.0 * sd_min ) ) * ( d - d_min ), k * sqrt( d ), d >= d_min );
    let om     = MAPRAY_TWO_PI * u_draw.u_wave_speed / max( u_draw.u_align_size0, 0.01 );

    // 時間項を足すと、同じ位相の峰は岸に近づく。
    let phase = sp + om * u_draw.u_time;
    let sn = sin( phase );
    let cs = cos( phase );

    // 沖の波と同じ波形で峰と谷の形を揃える。
    var dp  : f32;
    var ddp : f32;
    let w  = stokesProfile( sn, &dp, &ddp );
    let dw = dp * cs;

    // 遠景に縞が出ないよう、ピクセルの幅に対して局所波長が短い波を弱める。
    let lam_local = 2.0 * MAPRAY_TWO_PI * sd / k;
    let lod = smoothstep( 2.0, 5.0, lam_local / max( fp_aa, 1e-3 ) );

    // 岸に向かうほど実効距離が短くなるので、岸の方向への位相勾配は負になる。
    let dedd = select( 0.0, d_eff / dist_m, dist_m > 1e-3 );
    *grad_out  = ( lod * dw * ( -k * dedd / ( 2.0 * sd ) ) ) * shore.xy;
    *phase_out = phase;
    return lod * w;
}


// shore には sampleShore の戻り値を渡す。
fn waterWaveAt( p2_in : vec2<f32>, p_ag_in : vec3<f32>, f_ag : vec3<f32>, s_ag : vec3<f32>,
                fp : f32, fp_aa : f32, shore : vec4<f32>, shore_depth_m : f32,
                shore_depth_known : bool,
                hb : ptr<function, f32>, sigma2 : ptr<function, f32>, hess : ptr<function, vec3<f32>>,
                surf : ptr<function, f32>, crest_curv : ptr<function, f32>, group : ptr<function, f32> ) -> vec3<f32>
{
    *surf = 0.0;

    // 波形と位相を揺らすノイズが同じ流れで移動するよう、両方の座標をずらす。
    let adv2 = u_draw.u_current * u_draw.u_time;
    let p2   = p2_in - adv2;
    let p_ag = p_ag_in - ( adv2.x * f_ag + adv2.y * s_ag );

    var hess_fld : vec3<f32>;
    var curv_fld : f32;
    let fld = waveField( p2, p_ag, f_ag, s_ag, u_draw.u_align_size0, u_draw.u_wave_speed,
                         fp, fp_aa, true, &hess_fld, &curv_fld );
    let grp = waveGroup( p_ag, f_ag, s_ag, u_draw.u_align_size0, u_draw.u_wave_speed );

    // 波の高さに包絡を掛けるため、勾配は積の微分で求める。
    let env = vec3<f32>( grp.x * fld.x, grp.x * fld.yz + fld.x * grp.yz );

    // 法線の回転量の計算に使えるよう、波形を [0, 1] に変換する。
    *hb = 0.5 * env.x + 0.5;

    let height = u_draw.u_wave_height;
    let ge     = height * grp.x;
    *sigma2 = ge * ge * fld.w;

    // ヘッシアンの近似では包絡の微分を省く。
    *hess = ge * hess_fld;
    *crest_curv = ge * curv_fld;

    *group = clamp( ( grp.x - ( 1.0 - GROUP_STRENGTH ) ) / GROUP_STRENGTH, 0.0, 1.0 );

    let open = vec3<f32>( height * env.x, height * env.yz );

#if !WATER_SHORE_WAVES
    return open;
#else
    if ( u_draw.u_use_shore_map == 0u || u_draw.u_shore_waves <= 0.0 ) {
        return open;
    }

    let w = clamp( sqrt( clamp( shore.z, 0.0, 1.0 ) ), 0.0, 1.0 );

    var sg     : vec2<f32>;
    var sphase : f32;
    let sw = shoreWave( shore, shore_depth_m, shore_depth_known, fp_aa, &sg, &sphase );

    // 砕波の帯は、峰の前側では急に、後ろ側では緩やかに減衰する。
    let su   = max( 0.5 + 0.5 * sin( sphase ), 0.0 );
    let past = 0.5 - 0.5 * cos( sphase );          // 峰の手前 0、通過後 1
    *surf = pow( su, mix( SURF_FRONT, SURF_BACK, past ) );

    let amp = height * mix( SHORE_HEIGHT_MIN, 1.0, w );

    // 沖と岸の波で同じ波群の包絡を使う。
    let sh_h = amp * sw;
    let sh_g = amp * sg;
    let shore_wave = vec3<f32>( grp.x * sh_h, grp.x * sh_g + sh_h * grp.yz );

    // うねりが向かう岸に限って砕波を描く。
    *surf *= smoothstep( 0.0, SHORE_FACING_SOFT, dot( shore.xy, u_draw.u_shore_wave_dir ) )
           * smoothstep( SHORE_COH_MIN, 1.0, shore.w )
           * u_draw.u_shore_waves;

    let facing  = dot( shore.xy, u_draw.u_shore_wave_dir );
    var shelter = smoothstep( 0.0, SHORE_FACING_SOFT, facing );

    // 最寄りの岸が切り替わる境界では岸への向きが反転し、法線に筋が出る。周囲で向きが揃わない場所では岸の波を弱める。
    shelter *= smoothstep( SHORE_COH_MIN, 1.0, shore.w );

    let t       = max( w, SHORE_BLEND_MIN );
    let blended = mix( shore_wave, open, t );
    return mix( open, blended, u_draw.u_shore_waves * shelter );
#endif
}


const WATER_IOR = 1.33;

// 空気から水に入る光の変位に使う係数。
const WATER_RAY_C = ( 1.0 - 1.0 / WATER_IOR );
