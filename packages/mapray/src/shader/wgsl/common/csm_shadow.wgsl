// カスケードシャドウマップから光の届き方を求める。1 は遮蔽なし、0 は完全な遮蔽を表す。
// viewPos は視点座標系の位置、normal は法線オフセットに使う GOCS の法線。
// マテリアルが u_shadowMapArray とその比較サンプラ、u_shadow のバインディングを宣言する。

// u_cascadeDepthWorldSize と u_cascadeTexelWorldSize の各成分は、同じ番号のカスケードに対応する。
const_assert MAPRAY_CSM_CASCADE_COUNT == 4;


// u_cascadeSplits には視点座標系の深度 (-Z) を昇順で格納する。
fn csmSelectCascade( viewDepth : f32 ) -> i32
{
    if ( viewDepth < u_shadow.u_cascadeSplits.x ) { return 0; }
    if ( viewDepth < u_shadow.u_cascadeSplits.y ) { return 1; }
    if ( viewDepth < u_shadow.u_cascadeSplits.z ) { return 2; }
    return MAPRAY_CSM_CASCADE_COUNT - 1;
}


// カスケードはピクセルごとに選ぶため、非一様な制御フローで使える textureSampleCompareLevel で比較する。
fn csmTap( layerIndex : i32, uv : vec2<f32>, refDepth : f32 ) -> f32
{
    return textureSampleCompareLevel( u_shadowMapArray, u_shadowMapArray_sampler, uv, layerIndex, refDepth );
}


// 3×3 のボックスフィルタを各軸 2 回のバイリニア比較で評価する。s とサンプル位置 o の単位はテクセル。
fn csmPcf3( s : f32, w : ptr<function, vec2<f32>>, o : ptr<function, vec2<f32>> )
{
    *w = vec2<f32>( 3.0 - 2.0 * s, 1.0 + 2.0 * s );
    *o = vec2<f32>( ( 2.0 - s ) / (*w).x - 1.0, s / (*w).y + 1.0 );
}


// 5×5 のボックスフィルタを各軸 3 回のバイリニア比較で評価する。
fn csmPcf5( s : f32, w : ptr<function, vec3<f32>>, o : ptr<function, vec3<f32>> )
{
    *w = vec3<f32>( 4.0 - 3.0 * s, 7.0, 1.0 + 3.0 * s );
    *o = vec3<f32>( ( 3.0 - 2.0 * s ) / (*w).x - 2.0, ( 3.0 + s ) / (*w).y, s / (*w).z + 2.0 );
}


// shadowUV の XY は [0, 1] の UV 座標、Z はバイアス適用後の比較深度。
fn csmSampleLayerPCF( layerIndex : i32, shadowUV : vec3<f32> ) -> f32
{
    // u_viewToShadow は下端を t = 0 とする WebGL のテクスチャ座標を返す。
    // WebGPU のテクスチャは上端が v = 0 なので、V を反転して同じ行を参照する。
    let uv = vec2<f32>( shadowUV.x, 1.0 - shadowUV.y );

    if ( shadowUV.x < 0.0 || shadowUV.x > 1.0 ||
         shadowUV.y < 0.0 || shadowUV.y > 1.0 ||
         shadowUV.z > 1.0 ) {
        return 1.0;
    }
    let refDepth = clamp( shadowUV.z, 0.0, 1.0 );

    if ( u_shadow.u_shadowPcfKernel <= 1 ) {
        return csmTap( layerIndex, uv, refDepth );
    }

    // PCF の重みには、テクセル境界からの位置 st ∈ [0, 1) を使う。
    let texelPos = uv / u_shadow.u_shadowTexelSize;
    let base     = floor( texelPos + 0.5 );
    let st       = texelPos + 0.5 - base;
    let baseUV   = ( base - 0.5 ) * u_shadow.u_shadowTexelSize;

    var sum = 0.0;
    if ( u_shadow.u_shadowPcfKernel <= 3 ) {
        var uw : vec2<f32>; var u : vec2<f32>; var vw : vec2<f32>; var v : vec2<f32>;
        csmPcf3( st.x, &uw, &u );
        csmPcf3( st.y, &vw, &v );
        for ( var j = 0; j < 2; j++ ) {
            for ( var i = 0; i < 2; i++ ) {
                sum += uw[i] * vw[j] * csmTap( layerIndex, baseUV + vec2<f32>( u[i], v[j] ) * u_shadow.u_shadowTexelSize, refDepth );
            }
        }
        return sum / 16.0;
    }

    var uw : vec3<f32>; var u : vec3<f32>; var vw : vec3<f32>; var v : vec3<f32>;
    csmPcf5( st.x, &uw, &u );
    csmPcf5( st.y, &vw, &v );
    for ( var j = 0; j < 3; j++ ) {
        for ( var i = 0; i < 3; i++ ) {
            sum += uw[i] * vw[j] * csmTap( layerIndex, baseUV + vec2<f32>( u[i], v[j] ) * u_shadow.u_shadowTexelSize, refDepth );
        }
    }
    return sum / 144.0;
}


// 深度バイアスには、一定のオフセット [m] と、PCF のカーネル半幅にわたる受光面の深度差を使う。
fn csmSampleCascade( layer : i32, viewPos : vec3<f32>, nView : vec3<f32>, sinTheta : f32,
                     dPdx : vec3<f32>, dPdy : vec3<f32> ) -> f32
{
    let texelWorld = u_shadow.u_cascadeTexelWorldSize[ layer ];
    let depthWorld = u_shadow.u_cascadeDepthWorldSize[ layer ];
    let M          = u_shadow.u_viewToShadow[ layer ];

    let offset = min( u_shadow.u_shadowNormalBias * texelWorld * sinTheta, u_shadow.u_shadowNormalOffsetMax );
    let clip = M * vec4<f32>( viewPos + nView * offset, 1.0 );
    var shadowUV = clip.xyz / clip.w;   // 正射影では w = 1。

    // 正射影とアフィン変換の合成なので、位置の微分は w = 0 で変換できる。
    let duvdx = ( M * vec4<f32>( dPdx, 0.0 ) ).xyz;
    let duvdy = ( M * vec4<f32>( dPdy, 0.0 ) ).xyz;
    let det = duvdx.x * duvdy.y - duvdx.y * duvdy.x;
    let kernelTexels = 0.5 * f32( u_shadow.u_shadowPcfKernel );
    // 面が光にほぼ平行な場合に深度バイアスが大きくなりすぎないよう、勾配を tanθ = 4 相当に制限する。
    let planeBiasMax = texelWorld * kernelTexels * 4.0;
    var planeBias = planeBiasMax;
    if ( abs( det ) > 1e-20 ) {
        let dzduv = vec2<f32>( duvdy.y * duvdx.z - duvdx.y * duvdy.z,
                               duvdx.x * duvdy.z - duvdy.x * duvdx.z ) / det;
        planeBias = min( ( abs( dzduv.x ) + abs( dzduv.y ) ) * u_shadow.u_shadowTexelSize * kernelTexels * depthWorld, planeBiasMax );
    }
    shadowUV.z -= ( u_shadow.u_shadowDepthBias + planeBias ) / depthWorld;

    return csmSampleLayerPCF( layer, shadowUV );
}


fn csmSampleVisibility( viewPos : vec3<f32>, normal : vec3<f32> ) -> f32
{
    // 同じクアッド内でカスケードが分かれる場合も微分できるよう、分岐の前に計算する。
    // WebGPU のピクセル座標は下向きが正なので、-dpdy が WebGL の dFdy に対応する。
    let dPdx = dpdx( viewPos );
    let dPdy = -dpdy( viewPos );

    let viewDepth = -viewPos.z;

    // 最後のカスケードのシャドウマップには、影の最大距離より奥の受光面も含まれる。
    if ( viewDepth >= u_shadow.u_shadowFar ) {
        return 1.0;
    }
    let layer = csmSelectCascade( viewDepth );

    // 法線がない場合は法線オフセットを省き、受光面の勾配による深度バイアスだけを適用する。
    let nlen     = length( normal );
    let n        = select( vec3<f32>( 0.0 ), normal / nlen, nlen > 0.5 );
    let NdotL    = select( 1.0, clamp( dot( n, -u_shadow.u_shadowLightDir ), 0.0, 1.0 ), nlen > 0.5 );
    let sinTheta = sqrt( max( 0.0, 1.0 - NdotL * NdotL ) );
    let nView    = u_shadow.u_gocsToViewRot * n;

    var v = csmSampleCascade( layer, viewPos, nView, sinTheta, dPdx, dPdy );

    // 境界が線として見えないよう、隣り合うカスケードの結果をブレンドする。
    if ( layer < MAPRAY_CSM_CASCADE_COUNT - 1 ) {
        let splitFar = u_shadow.u_cascadeSplits[ layer ];
        let fadeStart = splitFar * u_shadow.u_cascadeFadeStart;
        if ( viewDepth > fadeStart ) {
            let t  = clamp( ( viewDepth - fadeStart ) / ( splitFar - fadeStart ), 0.0, 1.0 );
            let v1 = csmSampleCascade( layer + 1, viewPos, nView, sinTheta, dPdx, dPdy );
            v = mix( v, v1, t );
        }
    }

    // 影の最大距離で線が出ないよう、カスケード境界と同じ割合で影をフェードアウトする。
    let farFadeStart = u_shadow.u_shadowFar * u_shadow.u_cascadeFadeStart;
    if ( viewDepth > farFadeStart ) {
        v = mix( v, 1.0, ( viewDepth - farFadeStart ) / ( u_shadow.u_shadowFar - farFadeStart ) );
    }
    return v;
}


fn csmSampleVisibilityNoNormal( viewPos : vec3<f32> ) -> f32
{
    return csmSampleVisibility( viewPos, vec3<f32>( 0.0 ) );
}


fn csmCascadeDebugColor( viewDepth : f32 ) -> vec3<f32>
{
    let layer = csmSelectCascade( viewDepth );
    if ( layer == 0 ) { return vec3<f32>( 1.0, 0.3, 0.3 ); }
    if ( layer == 1 ) { return vec3<f32>( 0.3, 1.0, 0.3 ); }
    if ( layer == 2 ) { return vec3<f32>( 0.3, 0.3, 1.0 ); }
    return vec3<f32>( 1.0, 1.0, 0.3 );
}
