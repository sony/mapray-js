// ./LineMaterial.js のスタブ。本物の LineMaterial は Material のコンストラクタで
// glenv.context を使ってシェーダーを構築するが、Unit Test は WebGL コンテキストの無い
// jsdom で動く。線を描く Unit Test は無いので、マテリアルは存在するだけでよい。
class LineMaterial
{
    constructor( glenv, is_path, options )
    {
        this.glenv = glenv;
        this.options = options || {};
    }
}
module.exports = LineMaterial;
module.exports.default = LineMaterial;
