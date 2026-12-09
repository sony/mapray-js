// Cascaded Shadow Maps サンプリングチャンク (GLSL ES 3.00)
//
// LightShadow.ts (4 cascade Texture2DArray + HW PCF) 用のフラグメント側
// サンプリングコード。
//
// 利用側 (mat. shader) の責務:
//
//   ── 頂点シェーダ ──
//     in  vec4  a_position;       // オブジェクト座標
//     uniform mat4 u_obj_to_view; // CPU 側で f64 合成した obj → view
//     uniform mat4 u_obj_to_clip;
//     out vec3 v_view_position;   // view 空間位置 (カメラ相対なので fp32 で精度が出る)
//
//     void main() {
//         v_view_position = ( u_obj_to_view * a_position ).xyz;
//         gl_Position     = u_obj_to_clip * a_position;
//     }
//
//   位置は GOCS ではなく view 空間で渡す。GOCS 位置 (~6.4e6 m) を fp32 の varying と
//   行列積に通すと丸め誤差が数 texel / 深度 1e-3 のオーダーになり、bias で覆えない
//   自己遮蔽 (acne) になる。
//
//   ── フラグメントシェーダ ──
//     #include "csm_shadow.glsl"            // 本ファイル
//     ...
//     in vec3  v_view_position;
//     ...
//     float visibility = csmSampleVisibility( v_view_position );
//     // 可視性はシャドウマップをベイクした光源 (u_shadow_light_select) の直接光にだけ乗算する
//     // (atmosphere_ground.glsl の mapray_shadowed_irradiance)。全体には乗算しない
//
//   ── JS 側の値 ──
//     uniform は StageBlocks の u_shadow ブロック (AtmosphereUniforms.SHADOW_BLOCK) がステージごとに送る。
//     シャドウマップ (u_shadowMapArray) は LightShadow.registerTo() が FrameTextures に
//     "shadow_map" の名前で登録したものを読む。
//
//   ── PCF ──
//     カーネル (u_shadowPcfKernel) は 1 / 3 / 5 テクセル。1 はハードウェアの 2×2 バイリニア比較 1 回、
//     3 と 5 はバイリニア比較の重みを選んで 3×3 / 5×5 の箱フィルタと等価にしたもの (3×3 を 4 回、5×5 を 9 回。
//     Castaño の optimized PCF)。ノイズを使わないので粒も這いも出ない。
//

#ifndef CSM_SHADOW_GLSL_INCLUDED
#define CSM_SHADOW_GLSL_INCLUDED

// カスケード数は ShaderConstants.CSM_CASCADE_COUNT (LightShadow と共有)。
#define CSM_CASCADE_COUNT MAPRAY_CSM_CASCADE_COUNT
#if CSM_CASCADE_COUNT != 4
#error u_cascadeDepthWorldSize and u_cascadeTexelWorldSize hold one cascade per vec4 component
#endif

// 深度比較と view 座標 (~1e3 m) の丸めを避けるため highp
precision highp float;
precision highp sampler2DArrayShadow;
precision highp int;

uniform sampler2DArrayShadow u_shadowMapArray;
uniform mat4  u_viewToShadow[ CSM_CASCADE_COUNT ];  // view → shadow tex [0,1]^3
uniform mat3  u_gocsToViewRot;                      // GOCS → view の回転部 (法線オフセットを view 空間へ)
uniform vec4  u_cascadeSplits;                      // 各カスケード遠面 (linear view depth)
uniform float u_shadowFar;                          // これより奥 (linear view depth) には影を描かない
uniform float u_shadowTexelSize;                    // 1.0 / texture_resolution
uniform float u_shadowDepthBias;                    // 一定の深度バイアス (m)
uniform float u_shadowNormalBias;                   // 法線オフセット (カスケードのテクセルワールド幅に対する倍数)
uniform float u_shadowNormalOffsetMax;              // 法線オフセットの上限 (m)
uniform vec4  u_cascadeDepthWorldSize;              // 各カスケードの光の投影の奥行き (m)。深度 1.0 に対応。成分がカスケード
uniform int   u_shadowPcfKernel;                    // PCF のカーネル幅 (テクセル。1 / 3 / 5)
uniform float u_cascadeFadeStart;                   // カスケード境界フェード開始 (cascade far に対する比率)
uniform int   u_shadowDebug;                        // デバッグ: 0=通常 / 1=visibility / 2=cascade 色分け / 3=光の当たり方
uniform vec4  u_cascadeTexelWorldSize;              // 各カスケードの 1 テクセルのワールド幅 (m)。成分がカスケード
uniform vec3  u_shadowLightDir;                     // 光の進行方向 (光源→物体, GOCS, 正規化済み)

// レイヤ番号を view 深度 (-viewPos.z) から選択する。
// u_cascadeSplits は increasing (split[0] < split[1] < split[2] < split[3]).
int csmSelectCascade( float viewDepth )
{
    // GLSL ES 3.00 はループ展開しやすいよう ascending 比較。
    // CSM_CASCADE_COUNT == 4 を仮定したアンロール (任意の値でもループで動作)。
    if ( viewDepth < u_cascadeSplits.x ) return 0;
    if ( viewDepth < u_cascadeSplits.y ) return 1;
    if ( viewDepth < u_cascadeSplits.z ) return 2;
    return CSM_CASCADE_COUNT - 1;
}


// 1 回のハードウェア比較 (2×2 バイリニアの通過率)
float csmTap( int layerIndex, vec2 uv, float refDepth )
{
    return texture( u_shadowMapArray, vec4( uv, float( layerIndex ), refDepth ) );
}


// 3×3 の箱フィルタを 2 回のバイリニア比較で作る重み w とタップ位置 o (テクセル単位、s はテクセル内の位置)
void csmPcf3( float s, out vec2 w, out vec2 o )
{
    w = vec2( 3.0 - 2.0 * s, 1.0 + 2.0 * s );
    o = vec2( ( 2.0 - s ) / w.x - 1.0, s / w.y + 1.0 );
}


// 5×5 の箱フィルタを 3 回のバイリニア比較で作る重みとタップ位置
void csmPcf5( float s, out vec3 w, out vec3 o )
{
    w = vec3( 4.0 - 3.0 * s, 7.0, 1.0 + 3.0 * s );
    o = vec3( ( 3.0 - 2.0 * s ) / w.x - 2.0, ( 3.0 + s ) / w.y, s / w.z + 2.0 );
}


// 1 レイヤをサンプル: 固定カーネルの PCF。
// shadowUV.xy は [0,1]、shadowUV.z は比較対象の深度 (post-bias)。
float csmSampleLayerPCF( int layerIndex, vec3 shadowUV )
{
    // UV 範囲外は影なし扱い (= 1.0)
    if ( shadowUV.x < 0.0 || shadowUV.x > 1.0 ||
         shadowUV.y < 0.0 || shadowUV.y > 1.0 ||
         shadowUV.z > 1.0 ) {
        return 1.0;
    }
    // 深度クランプ (depth32f はそのまま比較できるが負値は弾く)
    float refDepth = clamp( shadowUV.z, 0.0, 1.0 );

    if ( u_shadowPcfKernel <= 1 ) {
        return csmTap( layerIndex, shadowUV.xy, refDepth );
    }

    // テクセルの角に揃えた基準位置と、そこからの位置 st (0〜1)
    vec2 texelPos = shadowUV.xy / u_shadowTexelSize;
    vec2 base = floor( texelPos + 0.5 );
    vec2 st = texelPos + 0.5 - base;
    vec2 baseUV = ( base - 0.5 ) * u_shadowTexelSize;

    float sum = 0.0;
    if ( u_shadowPcfKernel <= 3 ) {
        vec2 uw, u, vw, v;
        csmPcf3( st.x, uw, u );
        csmPcf3( st.y, vw, v );
        for ( int j = 0; j < 2; ++j ) {
            for ( int i = 0; i < 2; ++i ) {
                sum += uw[i] * vw[j] * csmTap( layerIndex, baseUV + vec2( u[i], v[j] ) * u_shadowTexelSize, refDepth );
            }
        }
        return sum / 16.0;
    }

    vec3 uw, u, vw, v;
    csmPcf5( st.x, uw, u );
    csmPcf5( st.y, vw, v );
    for ( int j = 0; j < 3; ++j ) {
        for ( int i = 0; i < 3; ++i ) {
            sum += uw[i] * vw[j] * csmTap( layerIndex, baseUV + vec2( u[i], v[j] ) * u_shadowTexelSize, refDepth );
        }
    }
    return sum / 144.0;
}


// 1 カスケードを採取する。バイアスは
//   法線オフセット: normal_bias × テクセル幅 × sinθ (θ は法線と光の角)、上限 u_shadowNormalOffsetMax。
//                   斜度で増強しない (遠いカスケードで m 単位に膨らみ接地影が浮く)
//   深度バイアス:   一定分 (m) + 受光面の勾配分 (receiver-plane depth bias。視点空間位置の画面微分を
//                   光の投影に通して影マップ上の深度勾配を求め、PCF のカーネルの半幅ぶんの深度差を足す)
float csmSampleCascade( int layer, vec3 viewPos, vec3 nView, float sinTheta, vec3 dpdx, vec3 dpdy )
{
    float texelWorld = u_cascadeTexelWorldSize[ 0 ];
    float depthWorld = u_cascadeDepthWorldSize[ 0 ];
    mat4  M          = u_viewToShadow[ 0 ];
    if ( layer == 1 )      { texelWorld = u_cascadeTexelWorldSize[ 1 ]; depthWorld = u_cascadeDepthWorldSize[ 1 ]; M = u_viewToShadow[ 1 ]; }
    else if ( layer == 2 ) { texelWorld = u_cascadeTexelWorldSize[ 2 ]; depthWorld = u_cascadeDepthWorldSize[ 2 ]; M = u_viewToShadow[ 2 ]; }
    else if ( layer == 3 ) { texelWorld = u_cascadeTexelWorldSize[ 3 ]; depthWorld = u_cascadeDepthWorldSize[ 3 ]; M = u_viewToShadow[ 3 ]; }

    float offset = min( u_shadowNormalBias * texelWorld * sinTheta, u_shadowNormalOffsetMax );
    vec4 clip = M * vec4( viewPos + nView * offset, 1.0 );
    vec3 shadowUV = clip.xyz / clip.w;   // ortho なので w = 1

    // 影マップの uv に対する深度の勾配 (M は ortho × affine なので方向は線形に写る)
    vec3 duvdx = ( M * vec4( dpdx, 0.0 ) ).xyz;
    vec3 duvdy = ( M * vec4( dpdy, 0.0 ) ).xyz;
    float det = duvdx.x * duvdy.y - duvdx.y * duvdy.x;
    float kernelTexels = 0.5 * float( u_shadowPcfKernel );
    // 勾配は面が光を掠めるほど大きい。輪郭や視線に平行な面では発散するので tanθ = 4 相当で頭打ち
    float planeBiasMax = texelWorld * kernelTexels * 4.0;
    float planeBias = planeBiasMax;
    if ( abs( det ) > 1e-20 ) {
        vec2 dzduv = vec2( duvdy.y * duvdx.z - duvdx.y * duvdy.z,
                           duvdx.x * duvdy.z - duvdy.x * duvdx.z ) / det;
        planeBias = min( ( abs( dzduv.x ) + abs( dzduv.y ) ) * u_shadowTexelSize * kernelTexels * depthWorld, planeBiasMax );
    }
    shadowUV.z -= ( u_shadowDepthBias + planeBias ) / depthWorld;

    return csmSampleLayerPCF( layer, shadowUV );
}


// 公開エントリ:
//   viewPos   : v_view_position (メインビュー空間位置, カメラ相対)
//   normal    : 表面法線 (GOCS) — 法線オフセット用 (任意。零ベクトルでもよい)
// 返り値: 可視性 [0,1]。1.0 = 完全に光が届く、0.0 = 完全に影。
float csmSampleVisibility( vec3 viewPos, vec3 normal )
{
    float viewDepth = -viewPos.z;

    // 画面微分はカスケードの分岐の外で取る (quad 内で層が割れても位置の微分は定義できる)
    vec3 dpdx = dFdx( viewPos );
    vec3 dpdy = dFdy( viewPos );

    // 最後のカスケードの正射影は球で覆うので、最大距離より奥の受光面も影マップの範囲に入る
    if ( viewDepth >= u_shadowFar ) {
        return 1.0;
    }
    int layer = csmSelectCascade( viewDepth );

    // 法線が有効か (1 引数版は零ベクトルを渡す。normalize(0)=NaN を避ける)
    float nlen = length( normal );
    vec3  n    = ( nlen > 0.5 ) ? ( normal / nlen ) : vec3( 0.0 );
    // 法線が無い場合は光に正対する扱い (法線オフセット 0。斜面は勾配分の深度バイアスが受け持つ)
    float NdotL = ( nlen > 0.5 ) ? clamp( dot( n, -u_shadowLightDir ), 0.0, 1.0 ) : 1.0;
    float sinTheta = sqrt( max( 0.0, 1.0 - NdotL * NdotL ) );
    vec3 nView = u_gocsToViewRot * n;

    float v = csmSampleCascade( layer, viewPos, nView, sinTheta, dpdx, dpdy );

    // カスケード境界の縫い目を緩和: viewDepth が境界に近い時、次レイヤとブレンド
    if ( layer < CSM_CASCADE_COUNT - 1 ) {
        float splitFar = ( layer == 0 ) ? u_cascadeSplits.x
                       : ( layer == 1 ) ? u_cascadeSplits.y
                       : ( layer == 2 ) ? u_cascadeSplits.z
                       : u_cascadeSplits.w;
        // 境界の手前をフェード域に使う (u_cascadeFadeStart = cascade far に対する開始比率)
        float fadeStart = splitFar * u_cascadeFadeStart;
        if ( viewDepth > fadeStart ) {
            float t = clamp( ( viewDepth - fadeStart ) / ( splitFar - fadeStart ),
                             0.0, 1.0 );
            float v1 = csmSampleCascade( layer + 1, viewPos, nView, sinTheta, dpdx, dpdy );
            v = mix( v, v1, t );
        }
    }

    // 最大距離で影が途切れる線が見えないよう、カスケード境界と同じ割合の手前から光の当たる側へ寄せる
    float farFadeStart = u_shadowFar * u_cascadeFadeStart;
    if ( viewDepth > farFadeStart ) {
        v = mix( v, 1.0, ( viewDepth - farFadeStart ) / ( u_shadowFar - farFadeStart ) );
    }
    return v;
}


// 法線が不要な簡易呼び出し
float csmSampleVisibility( vec3 viewPos )
{
    return csmSampleVisibility( viewPos, vec3( 0.0 ) );
}


// デバッグ可視化: 使用カスケードを色分け (赤=0 / 緑=1 / 青=2 / 黄=3)。
vec3 csmCascadeDebugColor( float viewDepth )
{
    int layer = csmSelectCascade( viewDepth );
    if ( layer == 0 ) return vec3( 1.0, 0.3, 0.3 );
    if ( layer == 1 ) return vec3( 0.3, 1.0, 0.3 );
    if ( layer == 2 ) return vec3( 0.3, 0.3, 1.0 );
    return vec3( 1.0, 1.0, 0.3 );
}

#endif // CSM_SHADOW_GLSL_INCLUDED
