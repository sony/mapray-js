// TextureBinder: 冗長バインドの省略回数・外部バインド時のキャッシュ更新・整合性検証。
import fs from "fs";
import path from "path";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import TextureBinder from "../dist/es/TextureBinder";
import FrameTextures from "../dist/es/FrameTextures";
import Material from "../dist/es/Material";
import Texture from "../dist/es/Texture";
import SamplerState from "../dist/es/gpu/SamplerState";
import Primitive from "../dist/es/Primitive";
import PointCloud from "../dist/es/PointCloud";
import PointCloudBoxRenderObject from "../dist/es/PointCloudBoxRenderObject";
import RenderStage from "../dist/es/RenderStage";
import GeoMath from "../dist/es/GeoMath";
import TileTexture from "../dist/es/TileTexture";
import { TextureFormat } from "../dist/es/gpu/index";
import Noise3DTexture from "../dist/es/Noise3DTexture";
import WaterPainter from "../dist/es/WaterPainter";


/** activeTexture / bindTexture / TEXTURE_BINDING_* をステートとして保持するスタブ */
function createGL()
{
    const stub = createGLStub();
    const gl = stub.gl;
    const bound = new Map();   // "ユニット:ターゲット" -> テクスチャ
    let active = gl.TEXTURE0;

    const get_parameter = gl.getParameter;
    gl.activeTexture = unit => { stub.calls.push( { name: "activeTexture", args: [ unit ] } ); active = unit; };
    gl.bindTexture = ( target, tex ) => {
        stub.calls.push( { name: "bindTexture", args: [ target, tex ] } );
        bound.set( `${active - gl.TEXTURE0}:${target}`, tex );
    };
    gl.deleteTexture = texture => {
        stub.calls.push( { name: "deleteTexture", args: [ texture ] } );
        for ( const [ key, value ] of bound ) {
            if ( value === texture ) bound.set( key, null );
        }
    };
    gl.getParameter = pname => {
        if ( pname === gl.ACTIVE_TEXTURE ) return active;
        const targets = {
            [gl.TEXTURE_BINDING_2D]: gl.TEXTURE_2D,
            [gl.TEXTURE_BINDING_3D]: gl.TEXTURE_3D,
            [gl.TEXTURE_BINDING_2D_ARRAY]: gl.TEXTURE_2D_ARRAY,
            [gl.TEXTURE_BINDING_CUBE_MAP]: gl.TEXTURE_CUBE_MAP,
        };
        return pname in targets ? bound.get( `${active - gl.TEXTURE0}:${targets[pname]}` ) ?? null
                                : get_parameter( pname );
    };
    return { stub, gl, bound_at: ( unit, target ) => bound.get( `${unit}:${target}` ) ?? null };
}

function setup()
{
    const env = createGL();
    const binder = TextureBinder.of( env.gl );
    const glenv = createGLEnvStub( env );
    const count = () => ( {
        active: env.stub.of( "activeTexture" ).length,
        bind: env.stub.of( "bindTexture" ).length,
    } );
    return { ...env, binder, glenv, count };
}

/** ユニット 0・1・2 に、2D・3D・2D 配列のテクスチャをバインドする */
function bindThree( gl, binder, [ a, b, c ] )
{
    binder.bindUnit( 0, gl.TEXTURE_2D, a );
    binder.bindUnit( 1, gl.TEXTURE_3D, b );
    binder.bindUnit( 2, gl.TEXTURE_2D_ARRAY, c );
}


test( "Material.bindTexture2D keeps the cache coherent", () => {
    const { gl, glenv, binder, count } = setup();
    const material = new Material( glenv, "void main(){}", "void main(){}" );
    const a = gl.createTexture(), b = gl.createTexture(), other = gl.createTexture();
    binder.bindUnit( 0, gl.TEXTURE_2D, a );
    binder.bindUnit( 1, gl.TEXTURE_2D, b );
    expect( count() ).toEqual( { active: 2, bind: 2 } );

    material.bindTexture2D( 1, other );
    const after_material = count();
    expect( after_material ).toEqual( { active: 3, bind: 3 } );

    // Material.bindTexture2D でバインドされたテクスチャと同一であれば、bindUnit() は WebGL API を呼ばない
    binder.bindUnit( 0, gl.TEXTURE_2D, a );
    binder.bindUnit( 1, gl.TEXTURE_2D, other );
    expect( count() ).toEqual( after_material );

    // Material.bindTexture2D も、キャッシュと同一であれば WebGL API を呼ばない
    material.bindTexture2D( 1, other );
    expect( count() ).toEqual( after_material );

    // 異なるテクスチャを要求するユニット 1 のみ再バインドされる
    binder.bindUnit( 0, gl.TEXTURE_2D, a );
    binder.bindUnit( 1, gl.TEXTURE_2D, b );
    expect( count() ).toEqual( { active: after_material.active + 1, bind: after_material.bind + 1 } );
    expect( () => binder.verify() ).not.toThrow();
} );


test( "Texture upload binds the work unit once and the cache matches GL", () => {
    const { gl, glenv, binder, count, bound_at } = setup();
    const a = gl.createTexture();
    binder.bindUnit( 0, gl.TEXTURE_2D, a );
    const before = count();

    new Texture( glenv, { width: 2, height: 2 }, { sampler: SamplerState.LINEAR_REPEAT } );

    // 作業ユニットへのバインドは、領域の確保 (サンプラの設定を含む)・ピクセルの書き込みの 2 回
    expect( count() ).toEqual( { active: before.active + 2, bind: before.bind + 2 } );
    expect( bound_at( 0, gl.TEXTURE_2D ) ).toBe( a );

    binder.bindUnit( 0, gl.TEXTURE_2D, a );
    expect( count() ).toEqual( { active: before.active + 2, bind: before.bind + 2 } );
    expect( () => binder.verify() ).not.toThrow();
} );


test( "verify detects a raw bind that bypasses the binder", () => {
    const { gl, binder } = setup();
    bindThree( gl, binder, [ gl.createTexture(), gl.createTexture(), gl.createTexture() ] );
    expect( () => binder.verify() ).not.toThrow();

    gl.activeTexture( gl.TEXTURE0 );
    gl.bindTexture( gl.TEXTURE_2D, gl.createTexture() );
    expect( () => binder.verify() ).toThrow( /unit 0/ );
} );


test( "verify restores the active unit", () => {
    const { gl, binder } = setup();
    binder.bindUnit( 0, gl.TEXTURE_2D, gl.createTexture() );
    gl.activeTexture( gl.TEXTURE0 + 5 );
    binder.verify();
    expect( gl.getParameter( gl.ACTIVE_TEXTURE ) ).toBe( gl.TEXTURE0 + 5 );
} );


test( "FrameTextures registers, replaces and deletes by name", () => {
    const table = new FrameTextures();
    const t1 = {}, t2 = {};
    expect( table.get( "shadow_map" ) ).toBeUndefined();

    table.set( "shadow_map", t1 );
    expect( table.get( "shadow_map" ) ).toBe( t1 );

    table.set( "shadow_map", t2 );
    expect( table.get( "shadow_map" ) ).toBe( t2 );

    table.delete( "shadow_map" );
    expect( table.get( "shadow_map" ) ).toBeUndefined();
} );


test( "TextureBinder.of returns one binder per context", () => {
    const a = createGL().gl, b = createGL().gl;
    expect( TextureBinder.of( a ) ).toBe( TextureBinder.of( a ) );
    expect( TextureBinder.of( a ) ).not.toBe( TextureBinder.of( b ) );
} );


test( "Material.unbindTexture invalidates the unit it clears", () => {
    const { gl, glenv, binder, count } = setup();
    const material = new Material( glenv, "void main(){}", "void main(){}" );
    const t = gl.createTexture();
    binder.bindUnit( 0, gl.TEXTURE_3D, t );
    material.unbindTexture( 0, gl.TEXTURE_3D );
    const before = count();

    binder.bindUnit( 0, gl.TEXTURE_3D, t );
    expect( count() ).toEqual( { active: before.active + 1, bind: before.bind + 1 } );
} );


test( "Material.unbindTexture of another kind also clears the binding left on the unit", () => {
    const { gl, glenv, binder, bound_at } = setup();
    const material = new Material( glenv, "void main(){}", "void main(){}" );
    binder.bindUnit( 0, gl.TEXTURE_2D, gl.createTexture() );
    material.unbindTexture( 0, gl.TEXTURE_3D );

    expect( bound_at( 0, gl.TEXTURE_2D ) ).toBeNull();
    expect( () => binder.verify() ).not.toThrow();
} );


test( "updateSubImage goes through the work unit and keeps the cache coherent", () => {
    const { gl, glenv, binder, count, bound_at } = setup();
    const texture = new Texture( glenv, { data: new Uint8Array( 16 ), width: 2, height: 2 },
                                 { flip_y: false, sampler: SamplerState.LINEAR_REPEAT } );
    binder.bindUnit( 0, gl.TEXTURE_2D, texture.handle );

    texture.updateSubImage( 0, 0, 1, 1, new Uint8Array( 4 ) );
    expect( () => binder.verify() ).not.toThrow();

    const before = count();
    binder.bindUnit( 0, gl.TEXTURE_2D, texture.handle );
    expect( count() ).toEqual( before );
    expect( bound_at( 0, gl.TEXTURE_2D ) ).toBe( texture.handle );
} );


test( "forget invalidates the units holding a deleted texture, Texture.dispose calls it", () => {
    const { gl, glenv, binder, count } = setup();
    const texture = new Texture( glenv, { width: 2, height: 2 }, { sampler: SamplerState.LINEAR_REPEAT } );
    const handle = texture.handle.handle;
    const other = gl.createTexture();
    const bindBoth = () => {
        binder.bindUnit( 0, gl.TEXTURE_2D, handle );
        binder.bindUnit( 1, gl.TEXTURE_2D, other );
    };
    bindBoth();
    const before = count();

    bindBoth();
    expect( count() ).toEqual( before );

    texture.dispose();
    bindBoth();
    expect( count() ).toEqual( { active: before.active + 1, bind: before.bind + 1 } );
} );

test.each( [ "tile", "noise" ] )( "disposing a %s texture clears its cached bindings", kind => {
    const { gl, glenv, binder, bound_at } = setup();
    const gpu_texture = glenv.device.createTexture( { width: 1, height: 1, format: TextureFormat.Format.RGBA8 } );
    const deleted = gpu_texture.handle;
    binder.bindForUpload( gl.TEXTURE_2D, deleted );
    binder.bindUnit( 0, gl.TEXTURE_2D, deleted );
    const texture = kind === "tile" ? new TileTexture( 0, 0, 0, gpu_texture )
                                   : new Noise3DTexture.Noise3DGLTexture( gpu_texture );
    texture.dispose();

    expect( () => binder.verify() ).not.toThrow();
    expect( bound_at( 0, gl.TEXTURE_2D ) ).toBeNull();
} );


test.each( [ "pending", "cached" ] )( "disposing %s shore textures clears every deleted handle from the binder", kind => {
    const { gl, binder, glenv, count } = setup();
    const create = () => glenv.device.createTexture( { width: 1, height: 1, format: TextureFormat.Format.RGBA8 } );
    const textures = { index: create(), tiles: create(), depth: create() };
    binder.bindUnit( 0, gl.TEXTURE_2D, textures.index.handle );
    binder.bindUnit( 1, gl.TEXTURE_2D_ARRAY, textures.tiles.handle );
    binder.bindUnit( 2, gl.TEXTURE_2D, textures.depth.handle );
    const before = count();
    // 汀線マップの生成はこの解放経路の検証には不要なので、解放待ちの3テクスチャだけを用意する。
    const painter = Object.create( WaterPainter.prototype );
    painter._shore_tex_pending = kind === "pending" ? [ [ glenv, textures ] ] : [];
    painter._shore_tex_cache = new Map( kind === "cached" ? [ [ {}, new Map( [ [ glenv, textures ] ] ) ] ] : [] );
    painter.dispose();

    expect( () => binder.verify() ).not.toThrow();
    expect( count().bind ).toBe( before.bind );
    expect( painter._shore_tex_pending ).toEqual( [] );
} );


test( "deleting a texture preserves cache hits for surviving textures", () => {
    const { gl, binder, count } = setup();
    const deleted = gl.createTexture();
    const other = gl.createTexture();
    binder.bindUnit( 0, gl.TEXTURE_2D, deleted );
    binder.bindUnit( 1, gl.TEXTURE_2D, other );
    binder.deleteTexture( deleted );
    const before = count();
    binder.bindUnit( 1, gl.TEXTURE_2D, other );
    expect( count() ).toEqual( before );
    expect( () => binder.verify() ).not.toThrow();
} );


test( "deleting a texture issues no state query or texture binding calls", () => {
    const { gl, binder, count } = setup();
    const texture = gl.createTexture();
    binder.bindUnit( 0, gl.TEXTURE_2D, texture );
    const before = count();
    const query = jest.spyOn( gl, "getParameter" );
    binder.deleteTexture( texture );
    expect( query ).not.toHaveBeenCalled();
    expect( count() ).toEqual( before );
    query.mockRestore();
} );


test( "bindUnit skips an identical bind and keeps the cache coherent for fixed-unit callers", () => {
    const { gl, binder, count } = setup();
    const t = gl.createTexture();
    binder.bindUnit( 21, gl.TEXTURE_2D, t );
    binder.bindUnit( 21, gl.TEXTURE_2D, t );
    expect( count() ).toEqual( { active: 1, bind: 1 } );
    expect( () => binder.verify() ).not.toThrow();
} );


test( "bindForUpload always binds, so a raw bind on the work unit cannot leave the cache stale", () => {
    const { gl, binder } = setup();
    const work = gl.getParameter( gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS ) - 1;
    const t = gl.createTexture();
    binder.bindForUpload( gl.TEXTURE_2D, t );

    gl.activeTexture( gl.TEXTURE0 + work );
    gl.bindTexture( gl.TEXTURE_2D, gl.createTexture() );
    binder.bindForUpload( gl.TEXTURE_2D, t );
    expect( () => binder.verify() ).not.toThrow();
} );


test( "verify detects a raw bind of another target at a cached unit", () => {
    const { gl, binder } = setup();
    binder.bindUnit( 0, gl.TEXTURE_2D, gl.createTexture() );
    gl.activeTexture( gl.TEXTURE0 );
    gl.bindTexture( gl.TEXTURE_CUBE_MAP, gl.createTexture() );
    expect( () => binder.verify() ).toThrow( /unit 0/ );
} );


test( "changing the target of a unit unbinds the previous target", () => {
    const { gl, binder, bound_at } = setup();
    binder.bindUnit( 3, gl.TEXTURE_2D, gl.createTexture() );
    binder.bindUnit( 3, gl.TEXTURE_3D, gl.createTexture() );
    expect( bound_at( 3, gl.TEXTURE_2D ) ).toBeNull();
    expect( () => binder.verify() ).not.toThrow();
} );


test( "invalidateAll makes the next bind of every unit issue GL calls again", () => {
    const { gl, binder, count } = setup();
    const textures = [ gl.createTexture(), gl.createTexture(), gl.createTexture() ];
    bindThree( gl, binder, textures );
    binder.invalidateAll();
    bindThree( gl, binder, textures );
    expect( count() ).toEqual( { active: 6, bind: 6 } );

    bindThree( gl, binder, textures );
    expect( count() ).toEqual( { active: 6, bind: 6 } );
    expect( () => binder.verify() ).not.toThrow();
} );


test( "verify skips the units discarded by invalidateAll until they are bound again", () => {
    const { gl, binder } = setup();
    bindThree( gl, binder, [ gl.createTexture(), gl.createTexture(), gl.createTexture() ] );
    binder.invalidateAll();
    gl.activeTexture( gl.TEXTURE0 + 1 );
    gl.bindTexture( gl.TEXTURE_2D, gl.createTexture() );
    expect( () => binder.verify() ).not.toThrow();

    binder.bindUnit( 1, gl.TEXTURE_3D, gl.createTexture() );
    expect( () => binder.verify() ).toThrow( /unit 1/ );
} );


test( "TextureBinder.unbindUnit clears the binding and its cache", () => {
    const { gl, binder, count, bound_at } = setup();
    const t = gl.createTexture();
    binder.bindUnit( 2, gl.TEXTURE_2D, t );
    binder.unbindUnit( 2, gl.TEXTURE_2D );
    expect( bound_at( 2, gl.TEXTURE_2D ) ).toBeNull();
    expect( () => binder.verify() ).not.toThrow();

    const before = count();
    binder.bindUnit( 2, gl.TEXTURE_2D, t );
    expect( count() ).toEqual( { active: before.active + 1, bind: before.bind + 1 } );
} );


// アプリケーションは公開クラス Material を継承し、glenv.context の WebGL API を直接呼び出しうるため、エンジン側でキャッシュを無効化して整合性を保つ
describe( "an app material that calls GL directly", () => {

    /** setParameters / isTranslucent で指定したコールバックを実行するテスト用マテリアル。点群の箱を GL を直接呼んで描ける */
    class HookMaterial extends Material {
        constructor( glenv, { set_parameters = () => {}, is_translucent = () => false } = {} )
        {
            super( glenv, "void main(){}", "void main(){}" );
            this._set_parameters = set_parameters;
            this._is_translucent = is_translucent;
        }
        selectDrawMaterial() { return this; }
        isDoubleSided() { return false; }
        setParameters() { this._set_parameters( this, this.glenv.context ); }
        isTranslucent() { return this._is_translucent( this, this.glenv.context ); }
        updatePointCloudMaterial() {}
        useImmediateShader() {}
        bindVertexAttribs() {}
        setDebugBoundsParameter() {}
        setPointSize() {}
        setRenderId() {}
    }

    /** ディスクリプタを持たないマテリアルの点群の箱を 1 つ描く (GL を直接呼ぶ描画) */
    function drawPointCloudBox( material, stage )
    {
        const point_cloud = {
            getMaterial:       () => material,
            getDebugPlugin:    () => undefined,
            getRenderId:       () => undefined,
            getPointSizeType:  () => PointCloud.PointSizeType.PIXEL,
            getPointSize:      () => 1,
            getPointSizeLimit: () => 10,
        };
        const box = { owner: point_cloud, status: PointCloud.Box.Status.LOADED, vertex_length: 4, vertex_attribs: {} };
        const ro = new PointCloudBoxRenderObject( box, 0, 1 );
        ro.setWholeRegion( 1 );
        ro.draw( stage, GeoMath.setIdentity( GeoMath.createMatrix() ) );
    }

    function drawSetup()
    {
        const env = setup();
        const glenv = createGLEnvStub( env );
        const primitive = material => Object.assign( Object.create( Primitive.prototype ), {
            material, transform: GeoMath.setIdentity( GeoMath.createMatrix() ), _glenv: glenv,
        } );
        const stage = {
            glenv,
            viewer: { point_cloud_point_count: 0, point_cloud_compute_enabled: false,
                      point_cloud_draw_counts: { encoded: 0, immediate: 0 } },
            getRenderTarget: () => RenderStage.RenderTarget.SCENE,
            noteSkippedTarget() {},
            withLegacyState: body => glenv.withLegacyState( body ),
        };
        const rawBind = texture => ( _material, gl ) => {
            gl.activeTexture( gl.TEXTURE0 );
            gl.bindTexture( gl.TEXTURE_2D, texture );
        };
        return { ...env, glenv, stage, rawBind, draw: material => drawPointCloudBox( material, stage ), primitive };
    }


    // アプリケーション側のコード実行前後の両方でキャッシュを無効化する
    const PATHS = {
        "PointCloudBoxRenderObject.draw": ( primitive, material, stage ) => drawPointCloudBox( material, stage ),
        "Primitive.isTranslucent": ( primitive, material, stage ) => primitive( material ).isTranslucent( stage ),
    };
    const hookOf = ( name, fn ) => name === "Primitive.isTranslucent" ? { is_translucent: fn } : { set_parameters: fn };

    for ( const [ name, run ] of Object.entries( PATHS ) ) {

        test( `${name}: an engine bind after the app code is not skipped when the app bound through the binder and then with raw GL`, () => {
            const { gl, glenv, binder, primitive, stage, rawBind, bound_at } = drawSetup();
            const engine_texture = gl.createTexture();

            run( primitive, new HookMaterial( glenv, hookOf( name, ( material, gl ) => {
                material.bindTexture2D( 0, engine_texture );
                rawBind( gl.createTexture() )( material, gl );
            } ) ), stage );
            binder.bindUnit( 0, gl.TEXTURE_2D, engine_texture );

            expect( bound_at( 0, gl.TEXTURE_2D ) ).toBe( engine_texture );
            expect( () => binder.verify() ).not.toThrow();
        } );


        test( `${name}: bindTexture2D after a raw bind on the same unit is not skipped by the cache from earlier engine draws`, () => {
            const { gl, glenv, binder, primitive, stage, rawBind, bound_at } = drawSetup();
            const engine_texture = gl.createTexture();
            binder.bindUnit( 0, gl.TEXTURE_2D, engine_texture );

            run( primitive, new HookMaterial( glenv, hookOf( name, ( material, gl ) => {
                rawBind( gl.createTexture() )( material, gl );
                material.bindTexture2D( 0, engine_texture );
            } ) ), stage );

            expect( bound_at( 0, gl.TEXTURE_2D ) ).toBe( engine_texture );
            expect( () => binder.verify() ).not.toThrow();
        } );

    }


    // マテリアルの種別を問わず無効化するため、GL を直接呼んで描く点群の箱は同一テクスチャであっても描画ごとに再バインドされる
    test( "a point cloud box drawn with GL directly binds its texture once per draw", () => {
        const { gl, glenv, draw, count } = drawSetup();
        const t = gl.createTexture();
        const material = new HookMaterial( glenv, { set_parameters: m => m.bindTexture2D( 0, t ) } );
        draw( material );
        draw( material );
        draw( material );
        expect( count() ).toEqual( { active: 3, bind: 3 } );
    } );


    test( "engine binds after a point cloud box drawn with GL directly keep skipping identical binds", () => {
        const { gl, glenv, binder, draw, count } = drawSetup();
        const engine = gl.createTexture();
        draw( new HookMaterial( glenv ) );
        binder.bindUnit( 0, gl.TEXTURE_2D, engine );
        binder.bindUnit( 0, gl.TEXTURE_2D, engine );
        binder.bindUnit( 0, gl.TEXTURE_2D, engine );
        expect( count() ).toEqual( { active: 1, bind: 1 } );
    } );

} );


// src 配下で WebGL のテクスチャバインド・破棄 API を直接呼び出す箇所が TextureBinder のみであれば、エンジン内部でキャッシュと実ステートの不整合は発生しない
test( "only TextureBinder.ts calls raw texture binding or deletion methods in src", () => {
    const SRC_DIR = path.join( __dirname, "..", "src" );
    const stripComments = src => src.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );
    // worker/dist はビルドが生成する worker のバンドルで、エンジンのソースではない。1 行が 1 MB 近くあり、下の正規表現で数分かかる
    const GENERATED_DIR = path.join( SRC_DIR, "worker", "dist" );
    const walk = dir => fs.readdirSync( dir, { withFileTypes: true } ).flatMap( e => {
        const full = path.join( dir, e.name );
        if ( !e.isDirectory() ) return [ full ];
        return full === GENERATED_DIR ? [] : walk( full );
    } );

    // deleteTexture は受け手の名前を問わずに拾い、TextureBinder を受け手にした呼び出し
    // (binder.deleteTexture・TextureBinder.of( gl ).deleteTexture) だけを除く
    const BINDER_RECEIVER = /(?:binder!?|TextureBinder\.of\(\s*[\w.]+\s*\))\s*$/i;
    const callsRawGL = src =>
        /\.(bindTexture|activeTexture)\s*\(/.test( src ) ||
        [ ...src.matchAll( /([^\n]*?)\.deleteTexture\s*\(/g ) ].some( m => !BINDER_RECEIVER.test( m[1] ) );

    const sources = walk( SRC_DIR ).filter( file => /\.(ts|js)$/.test( file ) );
    const callers = sources
        .filter( file => callsRawGL( stripComments( fs.readFileSync( file, "utf8" ) ) ) )
        .map( file => path.relative( SRC_DIR, file ) );

    expect( sources.length ).toBeGreaterThan( 100 );
    expect( callers ).toEqual( [ "gpu/webgl2/WebGL2TextureBinder.ts" ] );
} );
