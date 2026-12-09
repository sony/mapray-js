import ConvexPolygon from "../dist/es/ConvexPolygon";

/**
 * 同一三角形同士の交差
 */
test('same_triangle', () =>
{
    for ( let i = 0; i < 100; ++i ) {
        let cp = create_random_triangle();

        // 同一なら交差するはず
        expect(cp.getIntersection( cp )).not.toBeNull()
        // 同一なら交差するはず
        expect(cp.hasIntersection( cp )).toBeTruthy()
    }
});


/**
 * 違う三角形同士の交差
 */
test('different_triangle', () => {

    for ( let i = 0; i < 100; ++i ) {
        let cp1 = create_random_triangle();
        let cp2 = create_random_triangle();

        let icp = check_validity( cp1.getIntersection( cp2 ) );
        expect(icp).toEqual(cp1.getIntersection( cp2 ));
    }
});


/**
 * ダイヤモンドと正方形の交差
 */
test('diamond_square_fit' , () => {
    let {diamond, square} = create_diamond_and_squre( 0, 0 );
    expect(square.includes( diamond )).toBeTruthy();
    expect(diamond.includes( square )).toBeFalsy();

    let icp1 = check_validity( diamond.getIntersection( square ) );
    let icp2 = check_validity( square.getIntersection( diamond ) );
    expect(icp1).not.toBeNull();
    expect(icp2).not.toBeNull();
});


/**
 * ダイヤモンドの周辺に正方形 (かすめるが交差しない)
 */
test('square_around_diamond', () =>
{
    for ( let soy = -2; soy <= 2; soy += 2 ) {
        for ( let sox = -2; sox <= 2; sox += 2 ) {
            if ( sox == 0 && soy == 0 ) continue; // ど真ん中は飛ばす

            let {diamond, square} = create_diamond_and_squre( sox, soy );
            expect(square.includes( diamond )).toBeFalsy();
            expect(diamond.includes( square )).toBeFalsy();
            expect(diamond.hasIntersection( square )).toBeFalsy();
            expect(square.hasIntersection( diamond )).toBeFalsy();


            let icp1 = check_validity( diamond.getIntersection( square ) );
            let icp2 = check_validity( square.getIntersection( diamond ) );
            expect(icp1).toBeNull();
            expect(icp2).toBeNull();
        }
    }
});


/**
 * ダイヤモンドの周辺に正方形 (頂点で交差する)
 */
test('diamond_square_vertex', () =>
{
    for ( let soy = -1; soy <= 1; soy += 1 ) {
        for ( let sox = -1; sox <= 1; sox += 1 ) {
            if ( sox == 0 && soy == 0 ) continue; // ど真ん中は飛ばす

            let {diamond, square} = create_diamond_and_squre( sox, soy );
            expect(square.includes( diamond )).toBeFalsy();
            expect(diamond.includes( square )).toBeFalsy();
            expect(diamond.hasIntersection( square )).toBeTruthy();
            expect(square.hasIntersection( diamond )).toBeTruthy();

            let icp1 = check_validity( diamond.getIntersection( square ) );
            let icp2 = check_validity( square.getIntersection( diamond ) );
            expect(icp1).not.toBeNull();
            expect(icp2).not.toBeNull();
        }
    }
});


/**
 * ほぼ同じ三角形同士
 */
test('similar_triangles', () => {
    // 摂動は Number.EPSILON なので、交差は元の三角形とほぼ同じ面積になるはず。
    // 例外や null を握りつぶすと、交差が常に失敗するようになっても気づけない。
    const TRIALS = 100;
    const random = seeded_random( 20260926 );
    let succeeded = 0;

    for ( let i = 0; i < TRIALS; ++i ) {
        let original_points = create_random_triangle_points( random );
        let  similar_points = [];

        for ( let coord of original_points ) {

            let offset = (2*random() - 1) * Number.EPSILON;

            similar_points.push( coord + offset );
        }

        let ocp = new ConvexPolygon( original_points );
        let scp = new ConvexPolygon( similar_points );  // 稀に妥当にならない可能性はある
        expect(ocp.isValid()).toBe( true );

        // 交差の形は誤差で退化しうる (isValid が落ちることがある) が、面積は
        // 元の三角形と一致していなければならない。
        const icp = ocp.getIntersection( scp );
        expect(icp).not.toBeNull();
        expect(polygon_area( icp )).toBeCloseTo( polygon_area( ocp ), 9 );
        ++succeeded;
    }

    expect(succeeded).toBe( TRIALS );
});


/** 反時計回り凸多角形の面積 */
const polygon_area = cp => {
    const v = cp.vertices;
    let area = 0;
    for ( let i = 0, n = cp.num_vertices; i < n; ++i ) {
        const j = ( i + 1 ) % n;
        area += v[2*i] * v[2*j+1] - v[2*j] * v[2*i+1];
    }
    return 0.5 * area;
};


/**
 * 凸多角形の妥当性を検査
 */
const check_validity = cp => {
    if ( (cp !== null) && !cp.isValid() ) {
        console.error( "invalid convex polygon!" );
    }

    return cp;
}


/**
 * ランダム三角形を生成
 */
const create_random_triangle = () => {
    // 凸多角形を生成
    return check_validity( new ConvexPolygon( create_random_triangle_points() ) );
};


/** 種から決まる [0, 1) の列 (mulberry32)。失敗した入力をそのまま再現できる。 */
const seeded_random = seed => () => {
    seed = ( seed + 0x6D2B79F5 ) | 0;
    let r = Math.imul( seed ^ ( seed >>> 15 ), 1 | seed );
    r = ( r + Math.imul( r ^ ( r >>> 7 ), 61 | r ) ) ^ r;
    return ( ( r ^ ( r >>> 14 ) ) >>> 0 ) / 4294967296;
};


const create_random_triangle_points = ( random = Math.random ) => {
    // 任意周り 3 点
    let points = [];
    for ( let i = 0; i < 3; ++i ) {
        let x = 2 * random() - 1;
        let y = 2 * random() - 1;
        points.push( [x, y] );
    }

    // 反時計回りに変換
    let dirs = [];
    for ( let i = 1; i < 3; ++i ) {
        let x = points[i][0] - points[0][0];
        let y = points[i][1] - points[0][1];
        dirs.push( [x, y] );
    }

    let det = dirs[0][0] * dirs[1][1] - dirs[1][0] * dirs[0][1];
    if ( det < 0 ) {
        points.reverse();
    }

    // 三角形の頂点配列
    return points.flat();
}


const create_diamond_and_squre = ( sox, soy ) => {
    let diamond = check_validity( new ConvexPolygon( [0, 1, -1, 0, 0, -1, 1, 0] ) );
    let square  = check_validity( new ConvexPolygon( [-1 + sox, -1 + soy,
                                                      1 + sox, -1 + soy,
                                                      1 + sox, 1 + soy,
                                                      -1 + sox, 1 + soy] ) );
    return { diamond, square };
}
