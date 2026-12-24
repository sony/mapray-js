import { shCoefficientCount, shWordsPerSplat } from "../dist/es/splat/SplatData";


describe( "SH sizes", () => {

    test.each( [
        // 次数, 色の成分ごとの係数の数 ((次数 + 1)² − 1)
        [ 0, 0 ],
        [ 1, 3 ],
        [ 2, 8 ],
        [ 3, 15 ],
    ] )( "degree %i has %i coefficients per channel", ( degree, coefficients ) => {
        expect( shCoefficientCount( degree ) ).toBe( coefficients );
    } );

    test.each( [
        // 次数, 1 splat の u32 の数 (係数 × 3 成分の u8 を 4 B 単位に切り上げ)
        [ 0, 0 ],
        [ 1, 3 ],
        [ 2, 6 ],
        [ 3, 12 ],
    ] )( "degree %i takes %i words per splat", ( degree, words ) => {
        expect( shWordsPerSplat( degree ) ).toBe( words );
    } );

} );
