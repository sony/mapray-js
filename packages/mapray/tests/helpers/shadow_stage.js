import RenderStage from "../../dist/es/RenderStage";
import DrawPass from "../../dist/es/DrawPass";
import LightShadow from "../../dist/es/LightShadow";
import { PrimitiveDrawSource, RenderableDrawSource, MeshDrawSource } from "../../dist/es/DrawSources";
import GeoMath from "../../dist/es/GeoMath";


function alloc( format )
{
    const buffer = new ArrayBuffer( format.byte_size );
    return { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
}


/**
 * マテリアルの 1 描画を、描画ごとの新しい領域へ記録する (DrawRecorder と同じ。マテリアルはステージごとのブロックを書かない)
 *
 * 描画ごとの uniform を名前で読む `uniform` (`i32` は整数で読む) と、バインドした uniform バッファ `uniform_buffers`、
 * テクスチャユニットの番号からバインドしたテクスチャを引く `textures` を返す。
 */
export function recordDraw( material, draw_format, record )
{
    const draw = alloc( draw_format );
    material.beginRecording( new Map( [ [ draw_format, draw ] ] ) );
    let recorded;
    try {
        record();
    }
    finally {
        recorded = new Map( material.endRecording() );
    }
    return {
        uniform: ( name, view = "f32" ) => {
            const entry = draw_format.require( name );
            return Array.from( draw[view].subarray( entry.byte_offset >> 2, ( entry.byte_offset + entry.byte_size ) >> 2 ) );
        },
        uniform_buffers: new Map( [ ...recorded ].filter( ( [ key ] ) => typeof key === "string" ) ),
        textures:        new Map( [ ...recorded ].filter( ( [ key ] ) => typeof key === "number" ) ),
    };
}


/**
 * {@link recordDraw} と同じく 1 描画を記録する。記録先は 0 ではなく `sentinel` で埋めてから渡す
 *
 * 0 で始まる記録先では、0 を書いたのか書かなかったのかが分からない。書かなかった uniform は `sentinel` のまま残る。
 * `written( name )` はマテリアルがその uniform を書いたかを返し、`unwritten( name, view )` は書かなかったときに読める値を返す。
 */
export function recordDrawOverSentinel( material, draw_format, record, sentinel = -12345.5 )
{
    const begin = material.beginRecording;
    material.beginRecording = function ( uniforms ) {
        for ( const region of uniforms.values() ) region.f32.fill( sentinel );
        return begin.call( this, uniforms );
    };
    let recorded;
    try {
        recorded = recordDraw( material, draw_format, record );
    }
    finally {
        delete material.beginRecording;
    }
    const f32 = new Float32Array( [ sentinel ] );
    const i32 = new Int32Array( f32.buffer )[0];
    return {
        ...recorded,
        written:   name => recorded.uniform( name ).some( v => v !== f32[0] ),
        unwritten: ( name, view = "f32" ) => new Array( draw_format.require( name ).byte_size >> 2 ).fill( view === "i32" ? i32 : f32[0] ),
    };
}


/**
 * 開いたパスの区間の中にいる DrawPass。エンコーダを開かず、積む描画を `recorder` へ渡す
 *
 * `render_pass` を渡すとディスクリプタをその描画先で取得し、渡さなければ `owner` の描画先で取得する。
 */
export function openDrawPass( recorder, owner, render_pass = null, counts = null )
{
    return Object.assign( Object.create( DrawPass.prototype ), {
        recorder,
        _owner:       owner,
        _render_pass: render_pass,
        _open_pass:   null,
        _encoder:     {},
        _in_section:  true,
        _counts:      counts,
        _mesh_draw:   new MeshDrawSource(),
    } );
}


/**
 * 影のパスのキャスタ (encodePrimitive・encodeRenderable に影のパスを渡す) とエンティティのパスの Renderable (encodeRenderable) を積む入口が本物の RenderStage
 *
 * パスのレコーダだけを差し替え、積んだ描画ごとにマテリアル・描くもの・インスタンスの範囲・パイプラインのディスクリプタと、マテリアルが記録した描画ごとの uniform を `encoded` へ残す。
 * 記録は DrawRecorder と同じく、描画ごとの新しい領域へ書かせる。`setCascade` で開いているカスケードの光源の行列を替える。
 * `base` を渡すと RenderStage を継がないモックのステージがエンティティのパスの入口を持つ (呼ぶ側のモックが `render_pass` と `getRenderTarget` を持つこと)。
 */
export function createShadowStage( light_view_proj = GeoMath.setIdentity( GeoMath.createMatrix() ), base = Object.create( RenderStage.prototype ) )
{
    const encoded = [];
    const recorder = {
        encode( _encoder, material, option, draw_format, source ) {
            encoded.push( {
                material,
                option,
                renderable: source.renderable,
                primitive:  source.primitive,
                instances:  source.instances ? { ...source.instances } : undefined,
                ...recordDraw( material, draw_format, () => source.record() ),
            } );
            return true;
        },
    };
    const stage = Object.assign( base, {
        _shadow_light_view_proj: GeoMath.createMatrix( light_view_proj ),
        _renderable_draw:        new RenderableDrawSource(),
        _primitive_draw:         new PrimitiveDrawSource(),
    } );
    stage._shadow_pass = openDrawPass( recorder, stage, LightShadow.CASTER_PASS );
    stage._entity_pass = openDrawPass( recorder, stage, null, { encoded: 0, immediate: 0 } );
    if ( !( base instanceof RenderStage ) ) {
        stage.encodeRenderable = RenderStage.prototype.encodeRenderable;
        stage.encodePrimitive  = RenderStage.prototype.encodePrimitive;
        for ( const name of [ "entity_pass", "shadow_pass" ] ) {
            Object.defineProperty( stage, name, Object.getOwnPropertyDescriptor( RenderStage.prototype, name ) );
        }
    }
    const setCascade = m => { stage._shadow_light_view_proj.set( m ); };
    return { stage, encoded, setCascade };
}
