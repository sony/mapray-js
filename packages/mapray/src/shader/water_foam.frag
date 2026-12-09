/**
 * 泡マップの更新パス。
 *
 * 泡を状態として持ち、毎フレーム移流・生成・減衰させる。水面シェーダー側で
 * 砕波条件を判定するだけの方式では波が去ると泡も同時に消えるので、砕けた後ろに
 * 引きずられる帯や、うねりが通り過ぎた後の名残はこのバッファでしか出せない。
 *
 * 移流の速さは波の位相速度ではなく水粒子の速さ (Stokes ドリフト) を使う。深水波の
 * ドリフトは位相速度の数 % で、泡は水に乗って動くので峰の進みよりずっと遅い。
 *
 * 波の場は common/water_wave.glsl を可視の水面と共有する。見えている波と
 * 泡の出る場所がずれてはならないので、ここで別実装にはしない。
 */

precision highp float;

in vec2 v_uv;

out vec4 FragColor;

// パッチ (波平面座標 [m])。カメラ周辺だけを覆う。
uniform vec2  u_patch_origin;
uniform float u_patch_size;

// 前フレームのパッチ。カメラが動くとずれるので、移流の引き当てはこちらで行う。
uniform sampler2D u_prev;
uniform vec2  u_prev_origin;
uniform float u_prev_size;
uniform bool  u_has_prev;

// 波平面の基底を align 座標へ写したもの。パッチ座標から align 座標を戻すのに使う。
uniform vec3  u_f_ag;
uniform vec3  u_s_ag;
uniform vec3  u_n_ag;
uniform float u_plane_offset;   // dot( 水面上の点, u_n_ag )

uniform float u_texel;          // テクセル 1 個が覆う距離 [m]。LOD に使う
uniform float u_dt;             // 前フレームからの経過 [sec]
uniform vec2  u_flow;           // 表層の流れ [m/s] (波平面座標)

// 砕波の判定。水面シェーダーと同じ意味のノブ。
uniform float u_foam_slope;
uniform float u_foam_crest;
uniform float u_foam_group;

// 泡が消えるまでの時定数 [sec] と、砕け続けたときに飽和するまでの時間 [sec]。
uniform float u_foam_life;
uniform float u_foam_rise;

// 汀線マップ。浅水砕波 (砂浜に打ち寄せて砕ける波) の生成源。
//
// マップ本体も基底も water_wave.glsl と共有する。原点だけは align 座標で
// 別に受ける (相対にする理由は shoreUVFromRel のコメント)。
uniform bool  u_foam_use_shore;
// 実 DEM か。可視の水面と同じ条件で砕波させるために要る。仮想・混合では帯の外の
// 水深が外挿なので、そこで砕波させると推定値から白波を作ることになる。
uniform bool  u_foam_seabed_real;
uniform vec3  u_shore_rel_origin;   // 汀線マップ原点 - align 原点
uniform float u_foam_break_ratio;


void main()
{
    vec2 p2   = u_patch_origin + v_uv * u_patch_size;
    vec3 p_ag = p2.x * u_f_ag + p2.y * u_s_ag + u_plane_offset * u_n_ag;

    // --- いま砕けている所 ---
    float hb, sigma2, surf, crest_curv, group;
    vec3  hess;
    // 汀線経路は使わない (浅水砕波は下で自前に引く) ので、水深は「不明」で渡す。
    vec3  hg = waterWaveAt( p2, p_ag, u_f_ag, u_s_ag, u_texel, u_texel,
                            vec4( 0.0, 0.0, 1.0, 0.0 ), 0.0, false,
                            hb, sigma2, hess, surf, crest_curv, group );

    // 見える水面と同じ判定を通す (共有の water_wave.glsl)。
    float crest, steep;
    foamCrestSteep( hg, crest_curv, u_foam_crest, u_foam_slope, crest, steep );

    // 波の群れで変調する。白波の被覆率は波のエネルギーに対して強く非線形なので、
    // 群の谷では砕けない。
    float open = steep * crest * mix( 1.0 - u_foam_group, 1.0, group * group );

    // 浅水砕波。水深は汀線マップに書き込んだ値 (A) を使う。外洋の峰の砕波は水面の
    // 1% 以下しか発火しないので、砂浜の打ち寄せる波はこちらが源でなければ出ない。
    //
    // 砕けるのは峰なので、水深の条件だけでなく曲率も掛ける。定常な源にすると
    // 平衡値が 寿命/立ち上がり 倍まで積み上がって必ず飽和し、砕波帯の全域が
    // 動かない白い膜になる。実際の砕波は 1 波ごとの間欠現象で、峰に限れば源が
    // 波の周期で脈打ち、跡が残って薄れる挙動になる。
    float shoal = 0.0;
    if ( u_foam_use_shore ) {
        vec2 suv;
        if ( shoreUVFromRel( p_ag - u_shore_rel_origin, suv ) ) {
            vec4  t     = shoreMapFetch( suv );
            float depth = shoreDepthOf( t.a );
            // t.z は岸までの距離 (1 が沖)。可視側の shore.z と同じ量。
            if ( depth > 0.0 && ( t.z < 1.0 || u_foam_seabed_real ) ) {
                float ratio = u_wave_height / max( depth, 0.05 );
                shoal = smoothstep( 0.7 * u_foam_break_ratio, u_foam_break_ratio, ratio );
            }
        }
    }

    // 沖と岸は別のチャンネルに、倍率を掛けずに積む。倍率は可視側で掛けるので、変えるとすぐ反映される。
    vec2 gen = vec2( open, shoal * crest );

    // --- 前フレームの泡を流す ---
    vec2 prev = vec2( 0.0 );
    if ( u_has_prev ) {
        vec2 src = ( p2 - u_flow * u_dt - u_prev_origin ) / u_prev_size;
        // パッチの外には泡の履歴が無い。外から流れ込ませると縁に帯ができる。
        if ( all( greaterThanEqual( src, vec2( 0.0 ) ) )
          && all( lessThanEqual   ( src, vec2( 1.0 ) ) ) ) {
            prev = texture( u_prev, src ).rg;
        }
    }

    // 減衰は指数。生成は飽和時間で割った速度で足す。どちらも dt で積むので、
    // フレームレートが変わっても見た目の寿命が変わらない。
    //
    // 履歴は各チャンネル 8 bit なので、1 回の減衰が 0.5 LSB に満たない値は丸めで元に戻り、そこで
    // 減衰が止まる。止まり始めるのは prev = 0.5 life/dt [LSB] で、泡がその濃さのまま永久に残る。
    // 1 回に最低 1 LSB 減らせば止まらない。その下の尾は 1 回 1 LSB の直線になるが、
    // 始まりが 0.5 life/dt なので消えきるまでの時間は書き込む頻度に依らず寿命の半分になる。
    // dt が 0 (初回・停止) は積分しないので減らさない。
    vec2 decayed = prev * exp( -u_dt / max( u_foam_life, 0.05 ) );
    decayed = max( min( decayed, prev - step( 1e-6, u_dt ) / 255.0 ), vec2( 0.0 ) );
    vec2 foam = decayed + gen * u_dt / max( u_foam_rise, 0.05 );

    FragColor = vec4( clamp( foam, 0.0, 1.0 ), 0.0, 1.0 );
}
