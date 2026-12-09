// gpu/ の外で、具体的なバックエンド名や型による分岐を認める箇所。
//
// gpu/ の上のコードは、デバイスの上限・能力・メソッドだけを見る。名前を見てよいのは backend・point_cloud・gl_object
// の 3 種類だけで、remaining は後の直しで消す行。分岐を足しても減らしても落ちるので、減ったら一覧の数を直す。
import fs from "fs";
import path from "path";

const SRC_DIR = path.join( __dirname, "..", "src" );
const EXCLUDED_DIRS = [ "gpu", "wasm" ].map( dir => path.join( SRC_DIR, dir ) );

const stripComments = src => src.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );

// 1 行に複数あっても 1 回と数える
const BACKEND_NAME = new RegExp( [
    /\.backend\b/,
    /\bDevice\.Backend\./,
    /\b(?:WebGL2|WebGPU)\w*/,
    /\bWebGL[A-Z]\w*/,
    /\bGPU[A-Z]\w*/,
    /["'][^"']*\bgpu\/(?:webgl2|webgpu)\//,
    /\bwebgl2_device\b/,
    /glenv\.context\b/,
].map( re => re.source ).join( "|" ) );

/**
 * 種類:
 * - backend:     バックエンドそのものを扱う (デバイスを選ぶ・作る、公開 API がバックエンドの名前を返す、シェーダの言語を選ぶ、GpuLayer)
 * - point_cloud: 点群の GL を直接呼ぶ描画 (継承したマテリアルと、実行時に足す uniform・頂点バッファ) と、WebGL2 の点群の動きを変えない決まりで残す分岐
 * - gl_object:   dev に在る公開の、GL のオブジェクトを返す口
 * - remaining:   後の直しで消す。why の先頭に、どの直しで消えるかを書く
 */
const ALLOWED = {
    "FrameBuffer.ts":               { point_cloud: 6,
                                      why: "point_cloud: 点群の GL を直接呼ぶ描画がバインドしたレンダーバッファを戻す。"
                                         + "点群の GL を直接呼ぶ描画 (PointCloudBoxRenderObject の withLegacyState) は、パスの外で、bind が積んだフレームバッファへ描く" },
    "GLEnv.ts":                     { backend: 3, point_cloud: 16, gl_object: 1,
                                      why: "backend: デバイスを差す。"
                                         + "point_cloud: assertWebGL2Only・context・webgl2_device・状態のキャッシュ・withLegacyState。"
                                         + "gl_object: dev に在る拡張のフィールドを返す getter が読む、WebGL2 のデバイスの拡張" },
    "GpuLayer.ts":                  { backend: 7, why: "GpuLayer は仕様で WebGPU だけ。生の WebGPU の型を利用者へ渡す" },
    "Material.ts":                  { point_cloud: 53, remaining: 1,
                                      why: "point_cloud: プログラムのリンク・uniform の setter・頂点属性・テクスチャのバインド (公開の bindTexture2D などの WebGLTexture の引数を含む)。remaining は案の報告まで: 構築子が GLSL をコンパイルして例外で知らせるのを、Device のパイプラインの検査で置き換えられるか" },
    "PointCloud.ts":                { point_cloud: 13, why: "実行時に足す頂点バッファを生の GL で作る・消す。足せるかの判断と、WebGPU でメタデータを読まない知らせの文" },
    "PointCloudBoxCollector.ts":    { point_cloud: 2,
                                      why: "WebGL2 の点群の LOD を変えない決まりで分けている (selectsNearestLevel)。能力の違いではない" },
    "PointCloudMaterial.ts":        { point_cloud: 1, why: "継承したマテリアルの GL のプログラムへ、送った値を覚える" },
    "PointCloudBoxRenderObject.ts": { point_cloud: 1, why: "ディスクリプタを持たない点群の箱を、生の GL で描く" },
    "RenderStage.ts":               { backend: 8, point_cloud: 1,
                                      why: "backend: GpuLayer へ生の WebGPU のエンコーダを渡す。point_cloud: withLegacyState" },
    "Shader.ts":                    { point_cloud: 7, why: "GLSL をコンパイルする (点群の GL を直接呼ぶ描画と、Material の構築子のコンパイルの検査)" },
    "TextureBinder.ts":             { point_cloud: 2,
                                      why: "Material のテクスチャバインダ (bindTexture2D などの、点群の GL を直接呼ぶ描画のバインド) が、WebGL2 のテクスチャバインダを指す" },
    "Viewer.ts":                    { backend: 10,
                                      why: "backend: バックエンドを選ぶ・GpuLayer・ログの文のバックエンドの名前" },
};

const KINDS = [ "backend", "point_cloud", "gl_object", "remaining" ];

// 種類ごとの合計。直しで remaining が減ったら、ここも減らす
const TOTALS = { backend: 28, point_cloud: 102, gl_object: 1, remaining: 1 };


function sourceFiles( dir )
{
    return fs.readdirSync( dir, { withFileTypes: true } ).flatMap( entry => {
        const full = path.join( dir, entry.name );
        if ( entry.isDirectory() ) return EXCLUDED_DIRS.includes( full ) ? [] : sourceFiles( full );
        return ( entry.name.endsWith( ".ts" ) || entry.name.endsWith( ".js" ) ) && !entry.name.endsWith( ".d.ts" ) ? [ full ] : [];
    } );
}


/** ファイル (src からの相対) → バックエンドの名前を見る行の数 */
function scanBackendNames()
{
    const counts = {};
    for ( const file of sourceFiles( SRC_DIR ) ) {
        const lines = stripComments( fs.readFileSync( file, "utf8" ) ).split( "\n" );
        const n = lines.filter( line => BACKEND_NAME.test( line ) ).length;
        if ( n > 0 ) counts[path.relative( SRC_DIR, file ).split( path.sep ).join( "/" )] = n;
    }
    return counts;
}


const sumKinds = entry => KINDS.reduce( ( sum, kind ) => sum + ( entry[kind] ?? 0 ), 0 );


test( "the scan finds the files that read the backend name", () => {
    // 走査が何も検出しない状態でも比較が通るため、既知の箇所を検出できることを確認する。
    const counts = scanBackendNames();
    expect( counts["GLEnv.ts"] ).toBeGreaterThan( 0 );
    expect( Object.keys( counts ).some( file => file.startsWith( "gpu/" ) ) ).toBe( false );
} );


test( "only the listed files read the backend name, each with the listed number of lines", () => {
    const counts = scanBackendNames();
    const mismatches = [];
    for ( const file of new Set( [ ...Object.keys( counts ), ...Object.keys( ALLOWED ) ] ) ) {
        const found    = counts[file] ?? 0;
        const expected = ALLOWED[file] ? sumKinds( ALLOWED[file] ) : 0;
        if ( found !== expected ) mismatches.push( `${file}: ${found} lines read the backend name, the list allows ${expected}` );
    }
    expect( mismatches ).toEqual( [] );
} );


test( "every listed file has a reason and only the known kinds", () => {
    for ( const [ file, entry ] of Object.entries( ALLOWED ) ) {
        expect( { file, why: typeof entry.why === "string" && entry.why.length > 0 } ).toEqual( { file, why: true } );
        expect( { file, keys: Object.keys( entry ).filter( key => key !== "why" && !KINDS.includes( key ) ) } ).toEqual( { file, keys: [] } );
    }
} );


test( "the lines of each kind add up to the recorded totals", () => {
    const totals = Object.fromEntries( KINDS.map( kind => [ kind, Object.values( ALLOWED ).reduce( ( sum, entry ) => sum + ( entry[kind] ?? 0 ), 0 ) ] ) );
    expect( totals ).toEqual( TOTALS );
} );
