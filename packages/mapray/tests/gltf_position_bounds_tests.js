// glTF の POSITION の境界 (ModelEntity の境界箱とインスタンスのピック判定の元)。
//
// accessor.min / max は、正規化された整数 (KHR_mesh_quantization) では量子化された整数のまま
// 書かれている。GPU は [-1, 1] / [0, 1] へ戻した値を読むので、境界も同じ値へ戻さないと
// 境界箱が的外れになる (three.js の GLTFLoader computeBounds と同じ扱い)。
import { positionBounds } from "../dist/es/ModelContainer";


const FLOAT = 5126, BYTE = 5120, UNSIGNED_BYTE = 5121, SHORT = 5122, UNSIGNED_SHORT = 5123;

/** positionBounds が読む分だけの gltf.Primitive 相当 */
function primitiveWith( position )
{
    return { attributes: position ? { POSITION: position } : {} };
}

function accessor( componentType, normalized, min, max )
{
    return { componentType, normalized, min, max };
}


test( "float positions use min / max as they are", () => {
    const b = positionBounds( primitiveWith( accessor( FLOAT, false, [ -1, -2, -3 ], [ 4, 5, 6 ] ) ) );
    expect( Array.from( b[0] ) ).toEqual( [ -1, -2, -3 ] );
    expect( Array.from( b[1] ) ).toEqual( [ 4, 5, 6 ] );
} );


test.each( [
    [ "SHORT",          SHORT,          [ -32767, 0, 16384 ], [ 32767, 32767, 32767 ], [ -1, 0, 16384 / 32767 ], [ 1, 1, 1 ] ],
    [ "UNSIGNED_SHORT", UNSIGNED_SHORT, [ 0, 0, 0 ],          [ 65535, 32768, 65535 ], [ 0, 0, 0 ],             [ 1, 32768 / 65535, 1 ] ],
    [ "BYTE",           BYTE,           [ -127, -64, 0 ],     [ 127, 127, 127 ],       [ -1, -64 / 127, 0 ],    [ 1, 1, 1 ] ],
    [ "UNSIGNED_BYTE",  UNSIGNED_BYTE,  [ 0, 0, 0 ],          [ 255, 51, 255 ],        [ 0, 0, 0 ],             [ 1, 0.2, 1 ] ],
] )( "normalized %s positions are dequantized the way the GPU reads them", ( _name, type, min, max, exp_min, exp_max ) => {
    const b = positionBounds( primitiveWith( accessor( type, true, min, max ) ) );
    for ( let i = 0; i < 3; ++i ) {
        expect( b[0][i] ).toBeCloseTo( exp_min[i], 12 );
        expect( b[1][i] ).toBeCloseTo( exp_max[i], 12 );
    }
} );


test.each( [
    [ "BYTE",  BYTE,  -128 ],
    [ "SHORT", SHORT, -32768 ],
] )( "normalized %s positions clamp the most negative integer to -1 exactly", ( _name, type, lowest ) => {
    const b = positionBounds( primitiveWith( accessor( type, true, [ lowest, lowest, lowest ], [ 0, 0, 0 ] ) ) );
    expect( Array.from( b[0] ) ).toEqual( [ -1, -1, -1 ] );
} );


test( "non-normalized integer positions are mesh coordinates as they are (the node matrix scales them)", () => {
    // glTF-Sample-Models の Duck/glTF-Quantized の POSITION (UNSIGNED_SHORT、正規化なし)
    const b = positionBounds( primitiveWith( accessor( UNSIGNED_SHORT, false, [ 0, 0, 0 ], [ 16383, 15251, 11411 ] ) ) );
    expect( Array.from( b[1] ) ).toEqual( [ 16383, 15251, 11411 ] );
} );


test( "no POSITION or no min / max gives no bounds", () => {
    expect( positionBounds( primitiveWith( null ) ) ).toBeNull();
    expect( positionBounds( primitiveWith( accessor( FLOAT, false, null, null ) ) ) ).toBeNull();
} );
