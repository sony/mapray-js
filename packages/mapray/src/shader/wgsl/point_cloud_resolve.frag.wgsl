// 点群をラスタライズした結果をシーンの描画先へ書き戻す。
//
// コンピュートシェーダは点の中心にだけ書き込む。ここでは近傍を調べ、現在のピクセルを覆う点のうち最も手前にあるものを選ぶ。
// 点が覆わないピクセルには書き込まない。地表や B3D との前後関係は深度テストで判定する。
// WebGL2 の点描画と同様に、点の形状がピクセルの中心を含むかを調べる。
// 点の大きさと中心の小数部は、色の 2 ワード目の上位 16 bit に compute 側が詰める。
// `mapray_pc_scan` はディスクリプタの側 (PointCloudComputePipeline) が走査半径ごとに展開して組み立てる。
// 量子化とタイルの定数 (`MAPRAY_PC_DEPTH_SCALE`・`MAPRAY_PC_SIZE_STEP`・`MAPRAY_PC_FRAC_STEP`・`MAPRAY_PC_TILE`) も、
// 書く側の compute と同じ値になるよう、ディスクリプタの側が前に置く。

/** 走査で見つけた「自分を覆う最も手前の点」。`inv_depth` が 0 なら空 */
struct MaprayPcBest {
    inv_depth : u32,
    at        : u32,
};


struct PointCloudResolve {
    @location(0)         color : vec4<f32>,
    @builtin(frag_depth) depth : f32,
};


/**
 * 現在のピクセルを覆い得る点の中心を探す範囲。
 * タイルの一辺は最大走査半径より長いため、中心は現在のタイルか隣接する 8 タイルにある。
 * その範囲の最大点サイズから半径を求め、小さい点しかなければ中心の 1 ピクセルだけを調べる。
 */
fn mapray_pc_tile_radius( at : vec2<i32>, dims : vec2<i32> ) -> i32
{
    let tiles = ( dims + vec2<i32>( MAPRAY_PC_TILE - 1 ) ) / MAPRAY_PC_TILE;
    let tile  = at / MAPRAY_PC_TILE;

    var bits : u32 = 0u;
    for ( var dy = -1; dy <= 1; dy = dy + 1 ) {
        let y = tile.y + dy;
        if ( y < 0 || y >= tiles.y ) { continue; }
        for ( var dx = -1; dx <= 1; dx = dx + 1 ) {
            let x = tile.x + dx;
            if ( x < 0 || x >= tiles.x ) { continue; }
            bits = max( bits, u_tile_size[ u32( y * tiles.x + x ) ] );
        }
    }

    // 点のサイズには上限があるため、走査半径も各バリアントが扱える範囲に収まる。
    let size = f32( bits ) / MAPRAY_PC_SIZE_STEP;
    return max( 0, i32( ceil( size * 0.5 - 0.5 ) ) );
}


/**
 * 近傍の点が現在のピクセルを覆い、候補より手前にあれば候補を更新する。
 * 色は走査後に、選ばれた点についてだけ読み出す。
 */
fn mapray_pc_tap( best : MaprayPcBest, at : vec2<i32>, dims : vec2<i32>,
                  dx : i32, dy : i32 ) -> MaprayPcBest
{
    let y = at.y + dy;
    let x = at.x + dx;
    if ( y < 0 || y >= dims.y || x < 0 || x >= dims.x ) { return best; }

    let k   = u32( y * dims.x + x );
    let inv = u_inv_depth[k];
    // 深度は値が大きいほど手前。0 は空のピクセルを表す。
    if ( inv <= best.inv_depth ) { return best; }

    let attr = u_color[k * 2u + 1u] >> 16u;
    let size = f32( attr & 0x7Fu ) / MAPRAY_PC_SIZE_STEP;
    // 量子化区間の中央を使うと、切り捨てで格納した値の復元誤差は 1/32 px 以下になる。
    let frac = ( vec2<f32>( f32( ( attr >>  7u ) & 0xFu ),
                            f32( ( attr >> 11u ) & 0xFu ) ) + vec2<f32>( 0.5 ) )
             / MAPRAY_PC_FRAC_STEP;

    // 点の中心から自分のピクセルの中心へのずれ。走査は自分から点へなので符号が逆
    let d = vec2<f32>( f32( -dx ), f32( -dy ) ) + vec2<f32>( 0.5 ) - frac;
    let r = size * 0.5;

    var covered : bool;
    if ( size <= 1.0 ) {
        // 1 ピクセルしか覆わない点。形の判定は compute 側が正確な小数部で済ませてある
        covered = ( dx == 0 && dy == 0 );
    }
    else if ( ( attr & 0x8000u ) != 0u ) {
        // 円。クアッドの経路の `length( coord - 0.5 ) < 0.5` と同じ判定を px で書いたもの
        covered = length( d ) < r;
    }
    else {
        covered = max( abs( d.x ), abs( d.y ) ) < r;
    }
    if ( !covered ) { return best; }

    var out = best;
    out.inv_depth = inv;
    out.at        = k;
    return out;
}


@fragment
fn main( @builtin(position) frag_coord : vec4<f32> ) -> PointCloudResolve
{
    let dims = vec2<i32>( i32( u_resolve.u_viewport_size.x ), i32( u_resolve.u_viewport_size.y ) );
    let at   = vec2<i32>( frag_coord.xy );

    let best = mapray_pc_scan( at, dims, mapray_pc_tile_radius( at, dims ) );

    var rgb : vec3<f32> = vec3<f32>( 0.0 );
    if ( best.inv_depth != 0u ) {
        rgb = vec3<f32>( unpack2x16float( u_color[best.at * 2u] ),
                         unpack2x16float( u_color[best.at * 2u + 1u] ).x );
    }

    var out : PointCloudResolve;
    out.color = vec4<f32>( rgb, 1.0 );
    out.depth = f32( 0xFFFFFFu - ( best.inv_depth >> 8u ) ) / MAPRAY_PC_DEPTH_SCALE;
    if ( best.inv_depth == 0u ) { discard; }
    return out;
}
