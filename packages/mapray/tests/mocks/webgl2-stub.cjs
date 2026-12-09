// 最小限の WebGL2 コンテキストのスタブ。
//
// 描画は行わず、呼び出し順とオブジェクトの同一性だけを記録する。
// FBO の生成条件・パスの順序・リサイズ追随のように「どの GL 呼び出しを
// どの順で出すか」が仕様になっている箇所を、実 GPU なしで検証するために使う。

// dist のコード (FrameBuffer / PostProcessPipeline など) は instanceof で GL オブジェクトの
// 種別を判定するため、jsdom に無い WebGL の型を本物のクラスとして用意する。
// 利用側のテストはこれを global.WebGLTexture 等へ割り当てる。
const GL_CONSTANTS = require( "./webgl2-constants.cjs" );

/**
 * GLSL ES 3.00 §2.12.6.4 の規則に従い、uniform ブロックの宣言から std140 でのサイズを求める。
 */
function std140Size( body, source )
{
    const BASE = { float: [ 4, 4 ], int: [ 4, 4 ], uint: [ 4, 4 ], bool: [ 4, 4 ], vec2: [ 8, 8 ], ivec2: [ 8, 8 ],
                   vec3: [ 12, 16 ], ivec3: [ 12, 16 ], vec4: [ 16, 16 ], ivec4: [ 16, 16 ], mat3: [ 48, 16 ], mat4: [ 64, 16 ] };
    const up = ( v, a ) => Math.ceil( v / a ) * a;
    const without_comments = text => text.replace( /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " " );
    const defines = new Map( Array.from( without_comments( source ).matchAll(
        /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)[ \t]+(\d+)[ \t\r]*$/gm
    ), ( [ , name, value ] ) => [ name, Number( value ) ] ) );
    let offset = 0;
    for ( const member of without_comments( body ).split( ";" ) ) {
        if ( member.trim() === "" ) continue;
        const m = member.match( /^\s*(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+\w+\s*(?:\[([^\]]*)\])?\s*$/ );
        if ( !m || !Object.hasOwn( BASE, m[1] ) ) {
            throw new Error( `WebGL stub cannot calculate std140 size for '${member.trim()}'` );
        }
        const [ size, align ] = BASE[m[1]];
        if ( m[2] !== undefined ) {
            // 点光源のように、整数リテラルやプリンブルで定義した定数の積を使う配列を扱う。
            let count = 1;
            for ( const raw_factor of m[2].split( "*" ) ) {
                const factor = raw_factor.trim();
                count *= /^\d+$/.test( factor ) ? Number( factor ) : defines.get( factor );
            }
            if ( !Number.isSafeInteger( count ) || count <= 0 ) {
                throw new Error( `WebGL stub cannot resolve uniform array length '${m[2]}'` );
            }
            // std140 の配列のストライドは vec4 のアライメントに揃える。
            const stride = up( size, 16 );
            offset = up( offset, 16 ) + stride * count;
        }
        else {
            offset = up( offset, align ) + size;
        }
    }
    return up( offset, 16 );
}


/** GLSL の sampler 型名と WebGL の型定数名の対応表。 */
const SAMPLER_TYPE_CONSTANTS = {
    sampler2D: "SAMPLER_2D", sampler3D: "SAMPLER_3D", samplerCube: "SAMPLER_CUBE", sampler2DShadow: "SAMPLER_2D_SHADOW",
    sampler2DArray: "SAMPLER_2D_ARRAY", sampler2DArrayShadow: "SAMPLER_2D_ARRAY_SHADOW", samplerCubeShadow: "SAMPLER_CUBE_SHADOW",
    isampler2D: "INT_SAMPLER_2D", isampler3D: "INT_SAMPLER_3D", isamplerCube: "INT_SAMPLER_CUBE", isampler2DArray: "INT_SAMPLER_2D_ARRAY",
    usampler2D: "UNSIGNED_INT_SAMPLER_2D", usampler3D: "UNSIGNED_INT_SAMPLER_3D", usamplerCube: "UNSIGNED_INT_SAMPLER_CUBE",
    usampler2DArray: "UNSIGNED_INT_SAMPLER_2D_ARRAY",
};


/** `options.extensions` に渡せる `EXT_texture_filter_anisotropic`。定数は拡張の仕様の値 */
const ANISOTROPY_EXT = Object.freeze( { TEXTURE_MAX_ANISOTROPY_EXT: 0x84FE, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84FF } );


class StubTexture {}
class StubRenderbuffer {}
class StubFramebuffer {}
class StubBuffer {}
class StubProgram {}
class StubShader {}
class StubSampler {}

/** uniform の場所。ドライバの不透明ハンドルに名前を持たせて、何を設定したか観測する。 */
class StubUniformLocation {
    constructor( name ) { this.name = name; }
}

/**
 * GL 定数を要求順に採番して返すため、未知の大文字プロパティは数値を返す。
 * 関数プロパティは記録用のスタブを返す。
 *
 * @param options.max_samples   MAX_SAMPLES が返す値 (既定 4)
 * @param options.fp16_samples  RGBA16F のマルチサンプル対応数。0 でマルチサンプル
 *                              非対応の実装を模す (既定は max_samples と同じ)
 * @param options.max_vertex_uniform_vectors  MAX_VERTEX_UNIFORM_VECTORS が返す値
 *                              (既定 256 = GLSL ES 3.0 の最小保証値)
 * @param options.max_texture_image_units  MAX_TEXTURE_IMAGE_UNITS が返す値
 *                              (既定 32 = デスクトップ GPU 相当)
 * @param options.max_combined_texture_image_units  MAX_COMBINED_TEXTURE_IMAGE_UNITS が
 *                              返す値 (既定 32 = GLES 3.0 の最小保証値)
 * @param options.max_vertex_texture_image_units  MAX_VERTEX_TEXTURE_IMAGE_UNITS が返す値 (既定 16)
 * @param options.max_texture_size  MAX_TEXTURE_SIZE が返す値
 *                              (既定 2048 = GLES 3.0 の最小保証値)
 * @param options.extensions    拡張名と `getExtension` が返すオブジェクトの対応表 (既定は空)。
 *                              未登録の名前には null を返す。戻り値の `extensions` から追加できる。
 * @param options.max_anisotropy  `MAX_TEXTURE_MAX_ANISOTROPY_EXT` (0x84FF) が返す値 (既定 16)
 * @param options.uniform_names リンク後のプログラムが持つ uniform 名。与えると
 *                              Material がロケーション辞書を作れるようになり、
 *                              uniform への書き込みを記録できる (既定は空)。
 *                              どのプログラムもこの名前を返し、resolve_uniforms は使われない
 * @param options.uniform_sizes 配列 uniform の要素数 (キーは uniform_names の名前。`{ "u_ramp[0]": 6 }`)。
 *                              ドライバと同じく ACTIVE_UNIFORMS には先頭要素だけが並び、
 *                              残りの要素は getUniformLocation( "u_ramp[3]" ) で場所を得る
 * @param options.resolve_uniforms
 *   true にすると、渡されたシェーダーソースから uniform 宣言を読み、ドライバの
 *   ように場所を返す。`Material` の setter は場所が無い名前を無言で捨てるので、
 *   これが無いと「どの uniform を実際に設定したか」を観測できない。既定は false
 *   (場所を返すと uniform 呼び出しが増え、回数を数える既存テストが変わる)。
 *   実ドライバと違い、使われない (#ifdef で外れた) 宣言にも場所を返す。
 */
function createGLStub( options = {} ) {
    const calls = [];
    const constants = new Map();
    let next_constant = 0x1000;

    const resolve_uniforms = options.resolve_uniforms ?? false;
    const shader_sources = new Map();
    const program_uniforms = new Map();
    const locations = new Map();
    const program_blocks = new Map();

    const max_samples = options.max_samples ?? 4;
    const fp16_samples = options.fp16_samples ?? max_samples;
    const max_vertex_uniform_vectors = options.max_vertex_uniform_vectors ?? 256;
    const max_texture_image_units = options.max_texture_image_units ?? 32;
    const max_combined_texture_image_units = options.max_combined_texture_image_units ?? 32;
    const max_vertex_texture_image_units = options.max_vertex_texture_image_units ?? 16;
    const max_texture_size = options.max_texture_size ?? 2048;
    const max_anisotropy = options.max_anisotropy ?? 16;
    const extensions = { ...options.extensions };

    const uniform_names = options.uniform_names ?? [];
    const uniform_sizes = options.uniform_sizes ?? {};
    const uniform_locations = new Map();
    for ( const name of uniform_names ) {
        uniform_locations.set( name, { uniform_name: name } );
        const size = uniform_sizes[name] ?? 1;
        if ( size > 1 && name.endsWith( "[0]" ) ) {
            const base = name.slice( 0, -3 );
            for ( let k = 1; k < size; ++k ) {
                uniform_locations.set( `${base}[${k}]`, { uniform_name: `${base}[${k}]` } );
            }
        }
    }

    const bound_framebuffers = { read: null, draw: null };

    const record = name => ( ...args ) => {
        calls.push( { name, args } );
        return undefined;
    };

    const impl = {
        // --- オブジェクト生成 ---
        createTexture:      () => { const o = new StubTexture();      calls.push( { name: "createTexture", args: [], result: o } ); return o; },
        createRenderbuffer: () => { const o = new StubRenderbuffer(); calls.push( { name: "createRenderbuffer", args: [], result: o } ); return o; },
        createFramebuffer:  () => { const o = new StubFramebuffer();  calls.push( { name: "createFramebuffer", args: [], result: o } ); return o; },
        createBuffer:       () => new StubBuffer(),
        createProgram:      () => new StubProgram(),
        createShader:       () => new StubShader(),
        createSampler:      () => new StubSampler(),

        // --- コンパイル・リンクは常に成功 ---
        getShaderParameter:  () => true,
        getProgramParameter: ( program, pname ) => {
            if ( pname === impl_proxy.LINK_STATUS ) return true;
            if ( pname === impl_proxy.ACTIVE_UNIFORMS ) {
                if ( uniform_names.length > 0 ) return uniform_names.length;
                if ( resolve_uniforms ) return program_uniforms.get( program )?.size ?? 0;
            }
            return 0;
        },

        // ソースを覚えて uniform 宣言を拾う。ドライバが読むのと同じ文字列。
        shaderSource: ( shader, src ) => {
            calls.push( { name: "shaderSource", args: [ shader, src ] } );
            shader_sources.set( shader, src );
        },
        attachShader: ( program, shader ) => {
            calls.push( { name: "attachShader", args: [ program, shader ] } );
            const src = shader_sources.get( shader ) ?? "";
            const uniforms = program_uniforms.get( program ) ?? new Map();
            // 配列は実ドライバと同じく "name[0]" で報告する (GLES 3.0 §2.12.6)。
            for ( const [ , type, name, array ] of src.matchAll( /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*(\[[^\]]*\])?\s*;/gm ) ) {
                uniforms.set( array ? name + "[0]" : name, type );
            }
            program_uniforms.set( program, uniforms );
            const blocks = program_blocks.get( program ) ?? new Map();
            for ( const [ , name, body ] of src.matchAll( /^\s*(?:layout\s*\([^)]*\)\s*)?uniform\s+(\w+)\s*\{([^}]*)\}/gm ) ) {
                blocks.set( name, { body, source: src } );
            }
            program_blocks.set( program, blocks );
        },
        // uniform block はソースの宣言順を添字にし、無ければ INVALID_INDEX
        getUniformBlockIndex: ( program, name ) => {
            const index = [ ...program_blocks.get( program )?.keys() ?? [] ].indexOf( name );
            return index >= 0 ? index : impl_proxy.INVALID_INDEX;
        },
        // このスタブではブロックのメンバーを個別に列挙しない。
        getActiveUniformBlockParameter: ( program, index, pname ) => {
            if ( pname === impl_proxy.UNIFORM_BLOCK_DATA_SIZE ) {
                const block = [ ...program_blocks.get( program )?.values() ?? [] ][index];
                return block && std140Size( block.body, block.source );
            }
            if ( pname === impl_proxy.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES ) return new Uint32Array( 0 );
            return null;
        },
        getShaderInfoLog:  () => "",
        getProgramInfoLog: () => "",
        getActiveUniform: ( program, index ) => {
            if ( uniform_names.length > 0 ) {
                return index < uniform_names.length ? { name: uniform_names[index], size: uniform_sizes[uniform_names[index]] ?? 1, type: 0 } : null;
            }
            if ( !resolve_uniforms ) return null;
            const names = [ ...program_uniforms.get( program )?.keys() ?? [] ];
            return index < names.length ? { name: names[index], size: 1, type: 0 } : null;
        },
        getActiveAttrib:   () => null,
        // 個別に列挙する uniform はすべて既定のブロックに属する。
        getActiveUniforms: ( program, indices, pname ) => {
            if ( pname === impl_proxy.UNIFORM_BLOCK_INDEX ) return indices.map( () => -1 );
            if ( pname === impl_proxy.UNIFORM_TYPE ) {
                const uniforms = program_uniforms.get( program );
                const names = uniform_names.length > 0 ? uniform_names : [ ...uniforms?.keys() ?? [] ];
                return indices.map( i => {
                    const type = uniforms?.get( names[i] ) ?? "float";
                    const constant = SAMPLER_TYPE_CONSTANTS[type];
                    return constant !== undefined ? GL_CONSTANTS[constant] : GL_CONSTANTS.FLOAT;
                } );
            }
            return indices.map( () => 0 );
        },
        getUniformLocation: ( program, name ) => {
            if ( uniform_names.length > 0 ) return uniform_locations.get( name ) ?? null;
            if ( !resolve_uniforms ) return null;
            if ( !program_uniforms.get( program )?.has( name ) ) return null;
            let per = locations.get( program );
            if ( !per ) { per = new Map(); locations.set( program, per ); }
            if ( !per.has( name ) ) per.set( name, new StubUniformLocation( name ) );
            return per.get( name );
        },
        getAttribLocation:  () => -1,

        checkFramebufferStatus: () => impl_proxy.FRAMEBUFFER_COMPLETE,

        // GpuTexture のラッパーを誤って渡した場合に、WebGL と同じく TypeError を投げる。
        bindTexture: ( target, texture ) => {
            if ( texture !== null && typeof texture === "object" && "handle" in texture ) {
                throw new TypeError( "bindTexture: parameter 2 is a GpuTexture, not a WebGLTexture" );
            }
            calls.push( { name: "bindTexture", args: [ target, texture ] } );
        },

        bindFramebuffer: ( target, framebuffer ) => {
            calls.push( { name: "bindFramebuffer", args: [ target, framebuffer ] } );
            if ( target !== impl_proxy.DRAW_FRAMEBUFFER ) bound_framebuffers.read = framebuffer;
            if ( target !== impl_proxy.READ_FRAMEBUFFER ) bound_framebuffers.draw = framebuffer;
        },

        // --- 実装の対応状況の問い合わせ ---
        getParameter: pname => (
            pname === impl_proxy.READ_FRAMEBUFFER_BINDING ? bound_framebuffers.read :
            pname === impl_proxy.DRAW_FRAMEBUFFER_BINDING ? bound_framebuffers.draw :
            pname === impl_proxy.MAX_SAMPLES ? max_samples :
            pname === impl_proxy.MAX_VERTEX_UNIFORM_VECTORS ? max_vertex_uniform_vectors :
            pname === impl_proxy.MAX_TEXTURE_IMAGE_UNITS ? max_texture_image_units :
            pname === impl_proxy.MAX_COMBINED_TEXTURE_IMAGE_UNITS ? max_combined_texture_image_units :
            pname === impl_proxy.MAX_VERTEX_TEXTURE_IMAGE_UNITS ? max_vertex_texture_image_units :
            pname === impl_proxy.MAX_TEXTURE_SIZE ? max_texture_size :
            pname === ANISOTROPY_EXT.MAX_TEXTURE_MAX_ANISOTROPY_EXT ? max_anisotropy :
            0
        ),
        getExtension: name => {
            calls.push( { name: "getExtension", args: [ name ] } );
            return extensions[name] ?? null;
        },
        // 対応サンプル数は降順の Int32Array。非対応の形式では空配列。
        getInternalformatParameter: ( _target, internalformat, _pname ) => (
            internalformat === impl_proxy.RGBA16F && fp16_samples > 0 ?
            new Int32Array( [ fp16_samples ] ) : new Int32Array( 0 )
        ),
    };

    const handler = {
        get( target, prop ) {
            if ( typeof prop !== "string" ) return target[prop];
            if ( prop in target ) return target[prop];
            // WebGL の定数値で分岐する処理をテストできるよう、既知の定数は実際の値を返す。
            if ( /^[A-Z0-9_]+$/.test( prop ) ) {
                if ( prop in GL_CONSTANTS ) return GL_CONSTANTS[prop];
                if ( !constants.has( prop ) ) constants.set( prop, next_constant++ );
                return constants.get( prop );
            }
            // それ以外は記録用の関数
            const fn = record( prop );
            target[prop] = fn;
            return fn;
        },
    };

    const impl_proxy = new Proxy( impl, handler );

    return {
        gl: impl_proxy,
        calls,
        /** `getExtension` が返す拡張。デバイスを作る前に足す */
        extensions,
        /** 呼び出し名の並びを取得する (引数は無視) */
        names: () => calls.map( c => c.name ),
        /** 指定名の呼び出しだけを取り出す */
        of: name => calls.filter( c => c.name === name ),
        /** uniform_names で与えた uniform のロケーション (同一性で照合する) */
        uniformLocation: name => uniform_locations.get( name ),
        /** 記録を消す */
        clear: () => { calls.length = 0; },
        /**
         * 実際に値を送った uniform 名の集合。
         *
         * `resolve_uniforms` が true のときだけ埋まる。`Material` が場所を引けた
         * 名前だけが入る (使われない宣言も場所を持つ点は実ドライバと違う)。
         */
        assignedUniformNames: () => new Set(
            calls.filter( c => /^uniform/.test( c.name ) )
                 .map( c => c.args[0] )
                 .filter( l => l instanceof StubUniformLocation )
                 .map( l => l.name ) ),
        /** リンクしたプログラムが宣言している uniform 名。 */
        declaredUniformNames: () => new Set(
            [ ...program_uniforms.values() ].flatMap( uniforms => [ ...uniforms.keys() ] ) ),
        /**
         * その uniform へ最後に送った値 (一度も送っていなければ undefined)。
         * `srcOffset` / `srcLength` 付きのベクトルは、送った範囲だけをコピーして返す。
         */
        sentUniformValue: name => {
            const hit = calls.filter( c => /^uniform/.test( c.name )
                                        && c.args[0] instanceof StubUniformLocation
                                        && c.args[0].name === name );
            if ( !hit.length ) return undefined;
            const last = hit[hit.length - 1];
            if ( /^uniform[1-4][fi]v$/.test( last.name ) && last.args.length >= 3 ) {
                const offset = last.args[2];
                const length = last.args[3] ?? last.args[1].length - offset;
                return Array.from( last.args[1].subarray( offset, offset + length ) );
            }
            return last.args[1];
        },
    };
}

module.exports = {
    createGLStub,
    ANISOTROPY_EXT,
    StubTexture,
    StubRenderbuffer,
    StubFramebuffer,
};
