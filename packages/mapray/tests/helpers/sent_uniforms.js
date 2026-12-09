// uniform ブロックへ書き込んだ値を、uniform 名と型に応じたセッターの呼び出しとして記録する。

const SETTER_OF = {
    "@@_UBF_BOOL":  "setBoolean",
    "@@_UBF_INT":   "setInteger",
    "@@_UBF_UINT":  "setInteger",
    "@@_UBF_FLOAT": "setFloat",
    "@@_UBF_VEC2":  "setVector2",
    "@@_UBF_VEC3":  "setVector3",
    "@@_UBF_VEC4":  "setVector4",
    "@@_UBF_MAT3":  "setMatrix3",
    "@@_UBF_MAT4":  "setMatrix",
};


function callSetter( material, uniform, value )
{
    // 配列はブロックではインデックスなしの名前、setter では先頭要素の名前
    const array = uniform.count > 0;
    const setter = array ? ( uniform.type === "@@_UBF_MAT4" ? "setMatrixArray" : "setFloatArray" ) : SETTER_OF[uniform.type];
    const name = array ? uniform.name + "[0]" : uniform.name;
    material[setter]( name, uniform.type === "@@_UBF_BOOL" ? value !== 0 : value );
}


/**
 * sendUniform / sendUniforms をラップし、送った uniform ごとに型に対応する setter を呼ぶ
 *
 * setter はその時点でマテリアルに付いているもの (テストが差し替えた記録用の関数や spy) を呼ぶ。ブロックへの送信もそのまま行う。
 * BOOL は setBoolean と同じく真偽値で渡す。マテリアル 1 つにも、クラスの prototype にも付けられる。
 *
 * @param target - マテリアルかクラスの prototype
 * @returns 渡したもの
 */
export function routeSendsToSetters( target )
{
    const send_one  = target.sendUniform;
    const send_many = target.sendUniforms;
    target.sendUniform = function ( format, uniform, value ) {
        callSetter( this, uniform, value );
        send_one.call( this, format, uniform, value );
    };
    target.sendUniforms = function ( format, values ) {
        for ( const name in values ) callSetter( this, format.require( name ), values[name] );
        send_many.call( this, format, values );
    };
    return target;
}
