// 幅の期待値は glTF 2.0 Accessor Data Types の表。INT は glTF に無く、幅は GL_INT (32 bit)。
// 表に無い要素型は throw する。黙って通すと不正データがメッシュまで届く。

import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import { componentTypeByteSize, componentTypeFromGltf, vertexAttributePacking } from "../dist/es/MeshComponentType";
import { packVertexAttribute, meshAttributeOptions } from "../dist/es/3dtiles/packVertexAttribute";
import { sliceIndexAccessor, widenIndexBuffer } from "../dist/es/3dtiles/sliceIndexAccessor";
import GltfTool from "../dist/es/gltf/Tool";
import { itrfToGocs } from "../dist/es/3dtiles/TileGeometry";
import { createMinimalGlb } from "./helpers/tiles3d_bytes";
import { postToMeshWorker } from "./helpers/tiles3d_worker";


// Mesh.ComponentType は const enum なので、dist には文字列リテラルだけが残る。
// テストも同じリテラルを使う。
const CT = {
    BYTE:           "@@_BYTE",
    UNSIGNED_BYTE:  "@@_UNSIGNED_BYTE",
    SHORT:          "@@_SHORT",
    UNSIGNED_SHORT: "@@_UNSIGNED_SHORT",
    INT:            "@@_INT",
    UNSIGNED_INT:   "@@_UNSIGNED_INT",
    FLOAT:          "@@_FLOAT",
};

const UNKNOWN_TYPE = "@@_DOUBLE";


/**
 * 要素型ごとの仕様上の幅・型付き配列・DataView での読み書き・符号や桁で取り違えを検出できる値。
 * DataView で書いて読むので、実装が使う型付き配列の表とは独立に値を作れる。
 */
const SPEC = {
    BYTE:           { ctype: CT.BYTE,           gltf: 5120, bytes: 1, Array: Int8Array,    set: "setInt8",    get: "getInt8",    values: [ -5, 7, -128, 127 ] },
    UNSIGNED_BYTE:  { ctype: CT.UNSIGNED_BYTE,  gltf: 5121, bytes: 1, Array: Uint8Array,   set: "setUint8",   get: "getUint8",   values: [ 200, 3, 255, 1 ] },
    SHORT:          { ctype: CT.SHORT,          gltf: 5122, bytes: 2, Array: Int16Array,   set: "setInt16",   get: "getInt16",   values: [ -30000, 12, 32767, -2 ] },
    UNSIGNED_SHORT: { ctype: CT.UNSIGNED_SHORT, gltf: 5123, bytes: 2, Array: Uint16Array,  set: "setUint16",  get: "getUint16",  values: [ 60000, 4, 65535, 9 ] },
    INT:            { ctype: CT.INT,            gltf: undefined, bytes: 4, Array: Int32Array, set: "setInt32", get: "getInt32", values: [ -100000, 7, 2147483647, -3 ] },
    UNSIGNED_INT:   { ctype: CT.UNSIGNED_INT,   gltf: 5125, bytes: 4, Array: Uint32Array,  set: "setUint32",  get: "getUint32",  values: [ 4000000000, 5, 70000, 11 ] },
    FLOAT:          { ctype: CT.FLOAT,          gltf: 5126, bytes: 4, Array: Float32Array, set: "setFloat32", get: "getFloat32", values: [ 1.5, -2.25, 1024.125, 0.5 ] },
};

const ALL_TYPES = Object.keys( SPEC );


function writeValue( view, offset, spec, value )
{
    view[spec.set]( offset, value, true );
}


function readValue( view, offset, spec )
{
    return view[spec.get]( offset, true );
}


// --- Tiles3DNodeContent.createTypedArray -----------------------------------

describe( "Tiles3DNodeContent.createTypedArray", () => {

    test.each( ALL_TYPES )( "views %s with the matching typed array at byte_offset for length elements", ( name ) => {
        const spec = SPEC[name];
        const byte_offset = 8;
        // 前後に別データを置き、byte_offset と length を無視すると値か要素数が変わるようにする
        const buffer = new ArrayBuffer( byte_offset + 2 * spec.bytes + 8 );
        new Uint8Array( buffer ).fill( 0x5A );
        const view = new DataView( buffer );
        writeValue( view, byte_offset, spec, spec.values[0] );
        writeValue( view, byte_offset + spec.bytes, spec, spec.values[1] );

        const array = Tiles3DNodeContent.createTypedArray( {
            buffer, component_type: spec.ctype, byte_offset, length: 2,
        } );

        expect( array ).toBeInstanceOf( spec.Array );
        expect( array.buffer ).toBe( buffer );
        expect( Array.from( array ) ).toEqual( [ spec.values[0], spec.values[1] ] );
    } );

    test( "views to the end of the buffer when length is omitted", () => {
        const buffer = new ArrayBuffer( 16 );
        const array = Tiles3DNodeContent.createTypedArray( {
            buffer, component_type: CT.UNSIGNED_SHORT, byte_offset: 4,
        } );

        // (16 - 4) / 2
        expect( array.length ).toBe( 6 );
        expect( array.byteOffset ).toBe( 4 );
    } );

    test( "views from the start of the buffer when byte_offset is omitted", () => {
        const buffer = new Float32Array( [ 1.5, -2.25 ] ).buffer;
        const array = Tiles3DNodeContent.createTypedArray( { buffer, component_type: CT.FLOAT } );

        expect( Array.from( array ) ).toEqual( [ 1.5, -2.25 ] );
    } );

    test( "caches the view on the attribute and returns the same instance on the next call", () => {
        const attr = { buffer: new ArrayBuffer( 8 ), component_type: CT.UNSIGNED_INT };

        const first = Tiles3DNodeContent.createTypedArray( attr );

        expect( attr.typed_array ).toBe( first );
        expect( Tiles3DNodeContent.createTypedArray( attr ) ).toBe( first );
    } );

    test( "throws for an unknown component type", () => {
        expect( () => Tiles3DNodeContent.createTypedArray( {
            buffer: new ArrayBuffer( 8 ), component_type: UNKNOWN_TYPE,
        } ) ).toThrow( /unsupported component type/ );
    } );

} );


// --- MeshComponentType.componentTypeByteSize --------------------------------

describe( "componentTypeByteSize", () => {

    test.each( ALL_TYPES )( "returns the byte size of %s", ( name ) => {
        expect( componentTypeByteSize( SPEC[name].ctype ) ).toBe( SPEC[name].bytes );
    } );

    test( "throws for an unknown component type", () => {
        expect( () => componentTypeByteSize( UNKNOWN_TYPE ) ).toThrow( /unsupported component type/ );
    } );

    test( "throws for the bare glTF name without the Mesh.ComponentType prefix", () => {
        expect( () => componentTypeByteSize( "FLOAT" ) ).toThrow( /unsupported component type/ );
    } );

} );


// --- packVertexAttribute ---------------------------------------------------

describe( "packVertexAttribute", () => {

    /**
     * VEC2 の属性 3 要素を、先頭 base バイトと要素ごとの 4 バイトの別データで挟んで置く
     * (他の属性とインターリーブされた bufferView を模す)
     */
    function interleavedSource( spec, base = 4 )
    {
        const num_components = 2;
        const count = 3;
        const elem_bytes = num_components * spec.bytes;
        const stride = elem_bytes + 4;
        const binary = new ArrayBuffer( base + count * stride );
        new Uint8Array( binary ).fill( 0xA5 );
        const view = new DataView( binary );

        const values = [];
        for ( let i = 0; i < count; ++i ) {
            for ( let c = 0; c < num_components; ++c ) {
                const value = spec.values[( i * num_components + c ) % spec.values.length];
                writeValue( view, base + i * stride + c * spec.bytes, spec, value );
                values.push( value );
            }
        }

        return {
            values,
            attribute: {
                element_count: count,
                buffer: { binary, byte_offset: base, byte_stride: stride, num_components, component_type: spec.ctype },
            },
        };
    }

    // 正規化しない整数は float32 で受け取る (WebGPU に整数を浮動小数で読む頂点フォーマットが無い)
    test.each( ALL_TYPES )( "packs an interleaved %s attribute into a tight float32 buffer", ( name ) => {
        const spec = SPEC[name];
        const { values, attribute } = interleavedSource( spec );

        const packed = packVertexAttribute( attribute );

        expect( packed.buffer.byteLength ).toBe( values.length * 4 );
        expect( Array.from( new Float32Array( packed.buffer ) ) ).toEqual( values.map( Math.fround ) );
    } );

    test.each( ALL_TYPES )( "describes a packed %s attribute as tight float32 with offset 0", ( name ) => {
        const spec = SPEC[name];
        const { attribute } = interleavedSource( spec );

        const packed = packVertexAttribute( attribute );

        expect( packed.byte_stride ).toBe( 8 );
        expect( packed.byte_offset ).toBe( 0 );
        expect( packed.num_components ).toBe( 2 );
        expect( packed.component_type ).toBe( CT.FLOAT );
    } );

    test( "pads a normalized unsigned byte VEC3 to 4 components with w = 255", () => {
        const binary = new Uint8Array( [ 9, 10, 20, 30, 9, 40, 50, 60 ] ).buffer;

        const packed = packVertexAttribute( {
            element_count: 2,
            normalized: true,
            buffer: { binary, byte_offset: 1, byte_stride: 4, num_components: 3, component_type: CT.UNSIGNED_BYTE },
        } );

        expect( Array.from( new Uint8Array( packed.buffer ) ) ).toEqual( [ 10, 20, 30, 255, 40, 50, 60, 255 ] );
        expect( packed.byte_stride ).toBe( 4 );
        expect( packed.num_components ).toBe( 4 );
        expect( packed.component_type ).toBe( CT.UNSIGNED_BYTE );
        expect( packed.normalized ).toBe( true );
    } );

    test( "pads a normalized unsigned short scalar to 2 components with y = 0", () => {
        const binary = new Uint16Array( [ 65535, 7 ] ).buffer;

        const packed = packVertexAttribute( {
            element_count: 2,
            normalized: true,
            buffer: { binary, byte_offset: 0, byte_stride: 2, num_components: 1, component_type: CT.UNSIGNED_SHORT },
        } );

        expect( Array.from( new Uint16Array( packed.buffer ) ) ).toEqual( [ 65535, 0, 7, 0 ] );
        expect( packed.byte_stride ).toBe( 4 );
        expect( packed.num_components ).toBe( 2 );
    } );

    test( "throws for an unknown component type", () => {
        expect( () => packVertexAttribute( {
            element_count: 1,
            buffer: { binary: new ArrayBuffer( 8 ), byte_offset: 0, byte_stride: 8, num_components: 1, component_type: UNKNOWN_TYPE },
        } ) ).toThrow( /unsupported component type/ );
    } );

} );


// --- MeshComponentType.vertexAttributePacking ------------------------------

describe( "vertexAttributePacking", () => {

    // [ 要素型, 成分数, 詰めた後の成分数, 足す成分の値 ]。足す値は GL が欠けた成分に入れる (0, 0, 1.0)
    const NORMALIZED = [
        [ "UNSIGNED_BYTE",  1, 4, [ 0, 0, 255 ] ],
        [ "UNSIGNED_BYTE",  2, 4, [ 0, 255 ] ],
        [ "UNSIGNED_BYTE",  3, 4, [ 255 ] ],
        [ "UNSIGNED_BYTE",  4, 4, [] ],
        [ "BYTE",           1, 4, [ 0, 0, 127 ] ],
        [ "BYTE",           2, 4, [ 0, 127 ] ],
        [ "BYTE",           3, 4, [ 127 ] ],
        [ "BYTE",           4, 4, [] ],
        [ "UNSIGNED_SHORT", 1, 2, [ 0 ] ],
        [ "UNSIGNED_SHORT", 2, 2, [] ],
        [ "UNSIGNED_SHORT", 3, 4, [ 65535 ] ],
        [ "UNSIGNED_SHORT", 4, 4, [] ],
        [ "SHORT",          1, 2, [ 0 ] ],
        [ "SHORT",          2, 2, [] ],
        [ "SHORT",          3, 4, [ 32767 ] ],
        [ "SHORT",          4, 4, [] ],
    ];

    test.each( NORMALIZED )( "pads normalized %s x%i to %i components filled with %j", ( name, count, packed_count, fill ) => {
        expect( vertexAttributePacking( CT[name], count, true ) ).toEqual( {
            component_type: CT[name], num_components: packed_count, fill,
        } );
    } );

    const INTEGERS = [ "UNSIGNED_BYTE", "BYTE", "UNSIGNED_SHORT", "SHORT", "UNSIGNED_INT" ];

    test.each( INTEGERS.flatMap( name => [ 1, 2, 3, 4 ].map( count => [ name, count ] ) ) )(
        "converts non-normalized %s x%i to float32 with the same component count", ( name, count ) => {
            expect( vertexAttributePacking( CT[name], count, false ) ).toEqual( {
                component_type: CT.FLOAT, num_components: count, fill: [],
            } );
        } );

    test.each( [ 1, 2, 3, 4 ] )( "keeps float32 x%i as is", ( count ) => {
        expect( vertexAttributePacking( CT.FLOAT, count, false ) ).toEqual( {
            component_type: CT.FLOAT, num_components: count, fill: [],
        } );
    } );

    test( "throws for an unknown component type", () => {
        expect( () => vertexAttributePacking( UNKNOWN_TYPE, 1, false ) ).toThrow( /unsupported component type/ );
    } );

} );


// --- meshAttributeOptions --------------------------------------------------

test( "meshAttributeOptions passes stride and offset through and defaults normalized to false", () => {
    expect( meshAttributeOptions( { byte_stride: 12, byte_offset: 4 } ) ).toEqual( {
        byte_stride: 12,
        byte_offset: 4,
        normalized: false,
    } );
} );


// --- sliceIndexAccessor ----------------------------------------------------

// WebGPU のインデックスは 16 bit と 32 bit だけ
describe( "widenIndexBuffer", () => {

    test( "widens 8-bit indices to 16 bit keeping the values", () => {
        const widened = widenIndexBuffer( new Uint8Array( [ 0, 255, 7 ] ).buffer, CT.UNSIGNED_BYTE );

        expect( widened.component_type ).toBe( CT.UNSIGNED_SHORT );
        expect( Array.from( new Uint16Array( widened.buffer ) ) ).toEqual( [ 0, 255, 7 ] );
    } );

    test.each( [ "UNSIGNED_SHORT", "UNSIGNED_INT" ] )( "returns %s indices as they are", ( name ) => {
        const buffer = new SPEC[name].Array( [ 1, 2, 3 ] ).buffer;

        expect( widenIndexBuffer( buffer, CT[name] ) ).toEqual( { buffer, component_type: CT[name] } );
    } );

} );


describe( "sliceIndexAccessor", () => {

    // glTF 2.0 の indices accessor は UNSIGNED_BYTE / UNSIGNED_SHORT / UNSIGNED_INT だけを許す
    const INDEX_TYPES = [ "UNSIGNED_BYTE", "UNSIGNED_SHORT", "UNSIGNED_INT" ];

    function indexChunk( spec, byte_offset )
    {
        const chunk = new ArrayBuffer( byte_offset + 3 * spec.bytes + 16 );
        new Uint8Array( chunk ).fill( 0xFF );
        const view = new DataView( chunk );
        for ( let i = 0; i < 3; ++i ) {
            writeValue( view, byte_offset + i * spec.bytes, spec, spec.values[i] );
        }
        return chunk;
    }

    test.each( INDEX_TYPES )( "copies exactly the %s index range", ( name ) => {
        const spec = SPEC[name];
        const sliced = sliceIndexAccessor( indexChunk( spec, 8 ), 8, 3, spec.ctype );

        expect( sliced.byteLength ).toBe( 3 * spec.bytes );
        const view = new DataView( sliced );
        expect( [ 0, 1, 2 ].map( i => readValue( view, i * spec.bytes, spec ) ) ).toEqual( spec.values.slice( 0, 3 ) );
    } );

    test.each( INDEX_TYPES )( "rejects the bare glTF name %s without the Mesh.ComponentType prefix", ( name ) => {
        const spec = SPEC[name];

        expect( () => sliceIndexAccessor( indexChunk( spec, 8 ), 8, 3, name ) ).toThrow( /unsupported index component_type/ );
    } );

    test.each( INDEX_TYPES )( "rejects a %s range that runs past the buffer", ( name ) => {
        const spec = SPEC[name];
        // 3 要素ぶんに 1 バイト足りない
        const buffer = new ArrayBuffer( 2 + 3 * spec.bytes - 1 );

        expect( () => sliceIndexAccessor( buffer, 2, 3, spec.ctype ) ).toThrow( /out of buffer/ );
    } );

    test( "returns the same buffer when the range already covers it", () => {
        const buffer = new Uint16Array( [ 3, 1, 2 ] ).buffer;

        expect( sliceIndexAccessor( buffer, 0, 3, CT.UNSIGNED_SHORT ) ).toBe( buffer );
    } );

    test.each( [ "BYTE", "SHORT", "INT", "FLOAT" ] )( "throws for %s, which is not an index type", ( name ) => {
        expect( () => sliceIndexAccessor( new ArrayBuffer( 64 ), 0, 3, SPEC[name].ctype ) )
            .toThrow( /unsupported index component_type/ );
    } );

    test( "throws for an unknown component type", () => {
        expect( () => sliceIndexAccessor( new ArrayBuffer( 64 ), 0, 3, UNKNOWN_TYPE ) )
            .toThrow( /unsupported index component_type/ );
    } );

} );


// --- MeshComponentType.componentTypeFromGltf --------------------------------

describe( "componentTypeFromGltf", () => {

    const GLTF_TYPES = ALL_TYPES.filter( name => SPEC[name].gltf !== undefined );

    test.each( GLTF_TYPES )( "maps the glTF componentType of %s", ( name ) => {
        expect( componentTypeFromGltf( SPEC[name].gltf ) ).toBe( SPEC[name].ctype );
    } );

    // glTF 2.0 の accessor.componentType は 5124 (GL_INT) を許さない
    test.each( [ 5124, 5130, 0, undefined ] )( "throws for the componentType %p that glTF 2.0 does not define", ( gltf ) => {
        expect( () => componentTypeFromGltf( gltf ) ).toThrow( /unsupported glTF componentType/ );
    } );

} );


// --- gltf/Content: glTF の componentType 番号 → Mesh.ComponentType ----------

describe( "gltf Content.convertModelData", () => {

    const GLTF_TYPES = ALL_TYPES.filter( name => SPEC[name].gltf !== undefined );

    /** 属性 `_C<番号>` ごとに VEC2 × 2 要素の accessor を 1 つずつ持つ glb。byte_strides[i] があれば bufferView に書く */
    function attributeGlb( byte_strides = {} )
    {
        const attributes = { POSITION: 0 };
        const accessors = [ { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" } ];
        const buffer_views = [ { buffer: 0, byteOffset: 0, byteLength: 36 } ];
        let offset = 36;
        for ( const name of GLTF_TYPES ) {
            const spec = SPEC[name];
            const stride = byte_strides[name];
            const view = { buffer: 0, byteOffset: offset, byteLength: stride ? stride * 2 : 2 * 2 * spec.bytes };
            if ( stride ) {
                view.byteStride = stride;
            }
            attributes["_C" + spec.gltf] = accessors.length;
            accessors.push( { bufferView: buffer_views.length, componentType: spec.gltf, count: 2, type: "VEC2" } );
            buffer_views.push( view );
            offset += view.byteLength;
        }
        const total = Math.ceil( offset / 4 ) * 4;
        const json = {
            asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0 } ],
            meshes: [ { primitives: [ { attributes } ] } ],
            buffers: [ { byteLength: total } ],
            bufferViews: buffer_views,
            accessors,
        };
        return createMinimalGlb( json, new ArrayBuffer( total ) );
    }

    async function convertedAttributes( byte_strides )
    {
        const content = await GltfTool.load( attributeGlb( byte_strides ) );
        return content.convertModelData().scenes[0].root_nodes[0].meshes[0].primitives[0].attributes;
    }

    test.each( GLTF_TYPES )( "maps the glTF componentType of %s to its Mesh.ComponentType", async ( name ) => {
        const attributes = await convertedAttributes();

        expect( attributes["_C" + SPEC[name].gltf].buffer.component_type ).toBe( SPEC[name].ctype );
    } );

    test.each( GLTF_TYPES )( "derives the stride of a tightly packed %s VEC2 from the glTF byte size", async ( name ) => {
        const attributes = await convertedAttributes();

        expect( attributes["_C" + SPEC[name].gltf].buffer.byte_stride ).toBe( 2 * SPEC[name].bytes );
    } );

    test( "keeps a declared bufferView byteStride as the stride", async () => {
        const attributes = await convertedAttributes( { UNSIGNED_BYTE: 4, FLOAT: 12 } );

        expect( attributes._C5121.buffer.byte_stride ).toBe( 4 );
        expect( attributes._C5126.buffer.byte_stride ).toBe( 12 );
    } );

} );


// 量子化した POSITION を、仕様の式で FLOAT 復元した glb と突き合わせる。変換は同じ経路なので、読み出しが正しければ一致する。
// BYTE: max(c / 127, -1)  UNSIGNED_BYTE: c / 255  SHORT: max(c / 32767, -1)  UNSIGNED_SHORT: c / 65535。式は glTF 2.0 の normalized 整数と KHR_mesh_quantization による。

describe( "3D Tiles mesh worker POSITION decoding", () => {

    /** 東京付近の ECEF。原点付近だと worker 側の itrfToGocs が退化する */
    const RTC = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];

    const DECODE_NORMALIZED = {
        BYTE:           c => Math.max( c / 127, -1 ),
        UNSIGNED_BYTE:  c => c / 255,
        SHORT:          c => Math.max( c / 32767, -1 ),
        UNSIGNED_SHORT: c => c / 65535,
    };

    function positionGlb( component_type, normalized, buffer, byte_stride )
    {
        const view = { buffer: 0, byteOffset: 0, byteLength: buffer.byteLength };
        if ( byte_stride !== undefined ) {
            view.byteStride = byte_stride;
        }
        const accessor = { bufferView: 0, componentType: component_type, count: 3, type: "VEC3" };
        if ( normalized ) {
            accessor.normalized = true;
        }
        const json = {
            asset: { version: "2.0" },
            extensionsUsed: [ "KHR_mesh_quantization" ],
            extensionsRequired: [ "KHR_mesh_quantization" ],
            scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0 } ],
            meshes: [ { primitives: [ { attributes: { POSITION: 0 }, mode: 4 } ] } ],
            buffers: [ { byteLength: buffer.byteLength } ],
            bufferViews: [ view ],
            accessors: [ accessor ],
        };
        return createMinimalGlb( json, buffer );
    }

    /** 3 頂点 × VEC3 を stride ごとに置き、要素の後ろの余りを別データで埋める */
    function quantizedBuffer( spec, raw, stride )
    {
        const buffer = new ArrayBuffer( 3 * stride );
        new Uint8Array( buffer ).fill( 0x7F );
        const view = new DataView( buffer );
        raw.forEach( ( v, i ) => v.forEach( ( c, k ) => writeValue( view, i * stride + k * spec.bytes, spec, c ) ) );
        return buffer;
    }

    function floatBuffer( values )
    {
        return new Float32Array( values.flat() ).buffer;
    }

    function bake( glb )
    {
        const translation = [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  RTC[0], RTC[1], RTC[2], 1 ];
        return postToMeshWorker( {
            // 出力は box_center からの差を float32 で持つ。中心を頂点の近くに置かないと、
            // 数百万 m の座標の float32 の刻み (0.25 m 以上) に 1 m 以下の復元誤差が埋もれる
            box_center: Array.from( itrfToGocs( RTC ) ),
            box_size: [ 1, 1, 1 ],
            transform: translation,
            mesh_type: "glb",
            max_texture_size: 4096,
            buffer: glb,
        } );
    }

    async function bakedPositions( glb )
    {
        const reply = await bake( glb );
        expect( reply.error ).toBeUndefined();
        return Array.from( new Float32Array( reply.model_data[0].vertices.positions.buffer ) );
    }

    const RAW = {
        BYTE:           [ [ -128, 5, 127 ], [ 64, -64, 1 ], [ -1, 100, -100 ] ],
        UNSIGNED_BYTE:  [ [ 1, 2, 3 ], [ 255, 128, 64 ], [ 10, 200, 250 ] ],
        SHORT:          [ [ -32768, 5, 32767 ], [ 16000, -16000, 1 ], [ -1, 300, -300 ] ],
        UNSIGNED_SHORT: [ [ 1, 2, 3 ], [ 65535, 32768, 100 ], [ 1000, 50000, 7 ] ],
    };

    // glTF 2.0 は頂点属性の要素を 4 バイト境界に揃える (byteStride は 4 の倍数) ので、VEC3 の要素の後ろに余りが出る
    const ALIGNED_STRIDE = { BYTE: 4, UNSIGNED_BYTE: 4, SHORT: 8, UNSIGNED_SHORT: 8 };

    test.each( Object.keys( RAW ) )( "decodes a normalized %s POSITION with the glTF normalization formula", async ( name ) => {
        const spec = SPEC[name];
        const stride = ALIGNED_STRIDE[name];

        const quantized = await bakedPositions( positionGlb( spec.gltf, true, quantizedBuffer( spec, RAW[name], stride ), stride ) );
        const decoded = RAW[name].map( v => v.map( DECODE_NORMALIZED[name] ) );
        const reference = await bakedPositions( positionGlb( 5126, false, floatBuffer( decoded ) ) );

        expect( quantized ).toEqual( reference );
    } );

    test.each( Object.keys( RAW ) )( "reads a non-normalized %s POSITION as the integer value", async ( name ) => {
        const spec = SPEC[name];
        const stride = ALIGNED_STRIDE[name];

        const quantized = await bakedPositions( positionGlb( spec.gltf, false, quantizedBuffer( spec, RAW[name], stride ), stride ) );
        const reference = await bakedPositions( positionGlb( 5126, false, floatBuffer( RAW[name] ) ) );

        expect( quantized ).toEqual( reference );
    } );

    test( "reads an interleaved FLOAT POSITION by byteStride", async () => {
        const spec = SPEC.FLOAT;
        const raw = [ [ 1.5, -2.25, 3 ], [ 4.5, 5, -6.75 ], [ 7, 8.5, 9.25 ] ];

        const interleaved = await bakedPositions( positionGlb( spec.gltf, false, quantizedBuffer( spec, raw, 16 ), 16 ) );
        const reference = await bakedPositions( positionGlb( 5126, false, floatBuffer( raw ) ) );

        expect( interleaved ).toEqual( reference );
    } );

    // KHR_mesh_quantization も POSITION に UNSIGNED_INT を許さない
    test( "rejects an UNSIGNED_INT POSITION with an error reply", async () => {
        const spec = SPEC.UNSIGNED_INT;
        const reply = await bake( positionGlb( spec.gltf, false, quantizedBuffer( spec, [ [ 1, 2, 3 ], [ 4, 5, 6 ], [ 7, 8, 9 ] ], 12 ) ) );

        expect( reply.model_data ).toBeUndefined();
        expect( reply.error.message ).toMatch( /unsupported component type for POSITION\/NORMAL/ );
    } );

    // 未知の要素型はタイルの読み込み失敗 (parse_error) として主スレッドへ届く
    test( "reports a componentType glTF 2.0 does not define as a parse_error error reply", async () => {
        const spec = SPEC.INT;
        const reply = await bake( positionGlb( 5124, false, quantizedBuffer( spec, [ [ 1, 2, 3 ], [ 4, 5, 6 ], [ 7, 8, 9 ] ], 12 ) ) );

        expect( reply.model_data ).toBeUndefined();
        expect( reply.error.code ).toBe( "parse_error" );
        expect( reply.error.message ).toMatch( /componentType/ );
    } );

} );
