/**
 * シェーダソースのプリプロセッサ
 *
 * WGSL のソースで `#define`、`#ifdef`、`#include` などを使えるようにする。
 * 取り除いた行は空行に置き換え、コンパイルエラーが示す行を特定しやすくする。
 *
 * @internal
 */

const IDENTIFIER_RE = new RegExp( "[A-Za-z_][A-Za-z0-9_]*", "g" );

// 指数部や型接尾辞にある文字はマクロ名として展開しない。
const HEX_LITERAL_RE = /0[xX](?:(?:[0-9a-fA-F]*\.[0-9a-fA-F]+|[0-9a-fA-F]+\.)(?:[pP][+-]?[0-9]+[fh]?)?|[0-9a-fA-F]+(?:[pP][+-]?[0-9]+[fh]?|[iu])?)/;
const DECIMAL_LITERAL_RE = /(?:[0-9]*\.[0-9]+|[0-9]+\.)(?:[eE][+-]?[0-9]+)?[fh]?|[0-9]+[eE][+-]?[0-9]+[fh]?|(?:0|[1-9][0-9]*)[fiuh]?/;
const MACRO_TOKEN_RE = new RegExp( `${HEX_LITERAL_RE.source}|${DECIMAL_LITERAL_RE.source}|(${IDENTIFIER_RE.source})|\\s+|.`, "gs" );

const DIRECTIVE_RE = new RegExp( "^\\s*#\\s*([a-z]+)\\s*(.*)$" );


interface Macro {

    /** 関数マクロの仮引数名。オブジェクトマクロでは `null` */
    params: string[] | null;

    /** マクロの置換テキスト */
    body: string;

}


interface MacroToken {

    text: string;
    identifier?: string;
    hidden?: ReadonlySet<string>;

}


/** 条件ブロックの状態 */
interface Branch {

    /** 現在の分岐を出力するか */
    active: boolean;

    /** 同じ階層で成立した分岐があるか */
    taken: boolean;

    /** 親の分岐を出力するか */
    parent_active: boolean;

}


class ShaderPreprocessor {

    /**
     * @param options - オプション
     */
    constructor( options: ShaderPreprocessor.Option = {} )
    {
        this._macros   = new Map<string, Macro>();
        this._includes = options.includes ?? {};

        for ( const [ name, value ] of Object.entries( options.defines ?? {} ) ) {
            this.define( name, value );
        }
    }


    /**
     * マクロを定義
     *
     * @param name  - マクロ名
     * @param value - 置換後の文字列 (値なしのときは空文字列)
     */
    define( name: string, value: string = "" ): void
    {
        this._macros.set( name, { params: null, body: value } );
    }


    /**
     * マクロが定義済みか
     *
     * @param name - マクロ名
     */
    isDefined( name: string ): boolean
    {
        return this._macros.has( name );
    }


    /**
     * シェーダソースに前処理を適用する
     *
     * @param source - シェーダソース
     * @param origin - エラーメッセージ用の名前
     *
     * @return 処理後のソース
     *
     * @throws Error
     * 条件ディレクティブが対応しない場合や、未対応のディレクティブがある場合
     */
    process( source: string, origin: string = "<source>" ): string
    {
        const out: string[] = [];
        this._processInto( source, origin, out, [] );
        return out.join( "\n" );
    }


    private _processInto( source:   string,
                          origin:   string,
                          out:      string[],
                          includes: string[] ): void
    {
        const lines  = ShaderPreprocessor._withoutComments( source, origin ).split( "\n" );
        const stack: Branch[] = [];

        const isActive = () => stack.length === 0 || stack[stack.length - 1].active;

        for ( let i = 0; i < lines.length; ++i ) {
            const line = lines[i];
            const m    = line.match( DIRECTIVE_RE );

            if ( !m ) {
                out.push( isActive() ? this._expand( line ) : "" );
                continue;
            }

            const name = m[1];
            const args = m[2].trim();
            const at   = `${origin}:${i + 1}`;

            switch ( name ) {
            case "ifdef":
            case "ifndef": {
                const defined = this.isDefined( ShaderPreprocessor._firstIdentifier( args, at ) );
                const value   = ( name === "ifdef" ) ? defined : !defined;
                ShaderPreprocessor._pushBranch( stack, value );
                break;
            }
            case "if": {
                const value = isActive() ? this._evaluate( args, at ) !== 0 : false;
                ShaderPreprocessor._pushBranch( stack, value );
                break;
            }
            case "elif": {
                const branch = ShaderPreprocessor._topBranch( stack, at, "#elif" );
                const value  = ( !branch.taken && branch.parent_active ) ? this._evaluate( args, at ) !== 0 : false;
                branch.active = value;
                branch.taken  = branch.taken || value;
                break;
            }
            case "else": {
                const branch = ShaderPreprocessor._topBranch( stack, at, "#else" );
                branch.active = !branch.taken && branch.parent_active;
                branch.taken  = true;
                break;
            }
            case "endif":
                ShaderPreprocessor._topBranch( stack, at, "#endif" );
                stack.pop();
                break;

            case "define":
                if ( isActive() ) this._defineFromDirective( args, at );
                break;

            case "undef":
                if ( isActive() ) this._macros.delete( ShaderPreprocessor._firstIdentifier( args, at ) );
                break;

            case "include":
                if ( isActive() ) {
                    out.push( "" );
                    this._includeInto( args, at, out, includes );
                    continue;
                }
                break;

            case "version":
            case "extension":
            case "precision":
            case "pragma":
            case "line":
                // これらのディレクティブはシェーダコンパイラにそのまま渡す。
                out.push( isActive() ? line : "" );
                continue;

            default:
                throw new Error( `mapray: unknown preprocessor directive '#${name}' at ${at}` );
            }

            out.push( "" );
        }

        if ( stack.length > 0 ) {
            throw new Error( `mapray: unterminated #if in ${origin}` );
        }
    }


    private static _withoutComments( source: string, origin: string ): string
    {
        source = source.replace( /\r\n|[\v\f\r\u0085\u2028\u2029]/g, "\n" );
        const markers = /\/\/|\/\*|\*\/|"|#[ \t]*include[ \t]*</g;
        let offset = 0;
        let start = 0;
        let depth = 0;
        let result = "";

        for ( let match; ( match = markers.exec( source ) ) !== null; ) {
            const marker = match[0];
            if ( marker === "/*" ) {
                if ( depth++ === 0 ) start = match.index;
            }
            else if ( depth > 0 ) {
                if ( marker === "*/" && --depth === 0 ) {
                    const end = markers.lastIndex;
                    result += source.slice( offset, start )
                            + source.slice( start, end ).replace( /[^\n]+/g, text => " ".repeat( text.length ) );
                    offset = end;
                }
            }
            else if ( marker !== "*/" ) {
                const newline = source.indexOf( "\n", markers.lastIndex );
                const end = newline < 0 ? source.length : newline;
                if ( marker === "//" ) {
                    result += source.slice( offset, match.index ) + " ".repeat( end - match.index );
                    offset = markers.lastIndex = end;
                }
                else {
                    // インクルードのパス内にある区切り文字はコメントの開始にならない。
                    const close = source.indexOf( marker === '"' ? '"' : ">", markers.lastIndex );
                    if ( close >= 0 && close < end ) markers.lastIndex = close + 1;
                }
            }
        }

        if ( depth > 0 ) {
            const line = source.slice( 0, start ).split( "\n" ).length;
            throw new Error( `mapray: unterminated block comment at ${origin}:${line}` );
        }
        return result + source.slice( offset );
    }


    private _includeInto( args:     string,
                          at:       string,
                          out:      string[],
                          includes: string[] ): void
    {
        const m = args.match( new RegExp( "^[\"<]([^\">]+)[\">]" ) );
        if ( !m ) {
            throw new Error( `mapray: malformed #include at ${at}` );
        }
        const path = m[1];

        if ( includes.includes( path ) ) {
            throw new Error( `mapray: circular #include of '${path}' at ${at}` );
        }
        // Object.prototype の名前 (constructor など) を取り違えない
        const source = Object.prototype.hasOwnProperty.call( this._includes, path ) ? this._includes[path] : undefined;
        if ( source === undefined ) {
            throw new Error( `mapray: #include '${path}' not found at ${at}` );
        }

        this._processInto( source, path, out, [ ...includes, path ] );
    }


    private _defineFromDirective( args: string, at: string ): void
    {
        const fn = args.match( new RegExp( "^([A-Za-z_][A-Za-z0-9_]*)\\(([^)]*)\\)\\s*(.*)$", "s" ) );
        if ( fn ) {
            const params = fn[2].trim() === "" ? [] : fn[2].split( "," ).map( s => s.trim() );
            this._macros.set( fn[1], { params, body: fn[3].trim() } );
            return;
        }

        const obj = args.match( new RegExp( "^([A-Za-z_][A-Za-z0-9_]*)\\s*(.*)$", "s" ) );
        if ( !obj ) {
            throw new Error( `mapray: malformed #define at ${at}` );
        }
        this._macros.set( obj[1], { params: null, body: obj[2].trim() } );
    }


    /**
     * 1 行のマクロを展開する
     */
    private _expand( line: string ): string
    {
        if ( this._macros.size > 0 ) {
            for ( const [ name ] of line.matchAll( IDENTIFIER_RE ) ) {
                if ( this._macros.has( name ) ) {
                    const tokens = this._expandTokens( ShaderPreprocessor._tokenize( line ) );
                    return tokens.map( token => token.text ).join( "" );
                }
            }
        }

        return line;
    }


    private _expandTokens( tokens: MacroToken[] ): MacroToken[]
    {
        for ( let index = 0; index < tokens.length; ) {
            const { identifier: name, hidden } = tokens[index];
            const macro = name === undefined ? undefined : this._macros.get( name );
            if ( name === undefined || macro === undefined || hidden?.has( name ) ) {
                ++index;
                continue;
            }

            let end = index + 1;
            let replacement = ShaderPreprocessor._tokenize( macro.body );
            const excluded = new Set( hidden );
            if ( macro.params !== null ) {
                const call = ShaderPreprocessor._matchCall( tokens, end );
                if ( call === null ) {
                    ++index;
                    continue;
                }
                end = call.end;
                replacement = this._substituteParams( replacement, macro.params, call.args );

                // 別名の置換結果と元の行にまたがる呼び出しでは、閉じ括弧にも適用されている抑制だけを継承する。
                const closing_hidden = tokens[end - 1].hidden;
                for ( const excluded_name of excluded ) {
                    if ( !closing_hidden?.has( excluded_name ) ) excluded.delete( excluded_name );
                }
            }
            excluded.add( name );

            // 置換結果を後続のトークンと一緒に読む。再走査で自己参照が復活しないようにトークンごとに抑制を残す。
            const expanded = replacement.map( token => ( {
                ...token,
                hidden: token.hidden ? new Set( [ ...token.hidden, ...excluded ] ) : excluded,
            } ) );
            tokens.splice( index, end - index, ...expanded );
        }

        return tokens;
    }


    private static _tokenize( source: string ): MacroToken[]
    {
        return Array.from( source.matchAll( MACRO_TOKEN_RE ), ( [ text, identifier ] ) => ( { text, identifier } ) );
    }


    /**
     * マクロ名の直後にある実引数リストを読み取る
     */
    private static _matchCall( tokens: readonly MacroToken[], from: number ): { args: MacroToken[][], end: number } | null
    {
        let i = from;
        while ( i < tokens.length && tokens[i].text.trim() === "" ) ++i;
        if ( tokens[i]?.text !== "(" ) return null;

        const args: MacroToken[][] = [];
        let depth = 0;
        let start = i + 1;

        for ( ; i < tokens.length; ++i ) {
            const c = tokens[i].text;
            if ( c === "(" ) ++depth;
            else if ( c === ")" ) {
                if ( --depth === 0 ) {
                    args.push( ShaderPreprocessor._sliceArg( tokens, start, i ) );
                    return { args, end: i + 1 };
                }
            }
            else if ( c === "," && depth === 1 ) {
                args.push( ShaderPreprocessor._sliceArg( tokens, start, i ) );
                start = i + 1;
            }
        }

        return null;
    }


    private static _sliceArg( tokens: readonly MacroToken[], start: number, end: number ): MacroToken[]
    {
        if ( start < end && tokens[start].text.trim() === "" ) ++start;
        if ( start < end && tokens[end - 1].text.trim() === "" ) --end;
        return tokens.slice( start, end );
    }


    private _substituteParams( body: MacroToken[], params: string[], args: MacroToken[][] ): MacroToken[]
    {
        // 引数が空の呼び出しでも、仮引数が 1 個なら空の引数を渡したとみなす。
        if ( params.length === 0 && args.length === 1 && args[0].length === 0 ) args = [];
        if ( params.length !== args.length ) {
            throw new Error(
                `mapray: macro expects ${params.length} argument(s) but got ${args.length}` );
        }

        const by_param = new Map( params.map( ( name, i ) => [ name, i ] ) );
        const expanded: MacroToken[][] = [];

        return body.flatMap( token => {
            const index = token.identifier === undefined ? undefined : by_param.get( token.identifier );
            // F(F(x)) の内側の F は、外側の F が置換結果で再展開されないようにする前に展開する。
            return index === undefined ? [ token ] : expanded[index] ??= this._expandTokens( args[index] );
        } );
    }


    /**
     * `#if` / `#elif` の式を評価する
     *
     * 整数、マクロ、`defined(X)`、単項 `! - +`、二項 `* / % + - < > <= >= == != && ||`、
     * 括弧を扱う。論理演算の短絡と未定義マクロの扱いは C に従う。
     */
    private _evaluate( expression: string, at: string ): number
    {
        const resolved = this._expand(
            expression.replace(
                new RegExp( "defined\\s*(?:\\(\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\)|\\s([A-Za-z_][A-Za-z0-9_]*))", "g" ),
                ( _all, a, b ) => this.isDefined( a ?? b ) ? "1" : "0" ) );

        // 整数は GLSL と同じく 10 進・8 進・16 進と、符号なしの接尾辞 u を受け付ける
        const tokens = resolved.match( /0[xX][0-9a-fA-F]+[uU]?|\d+[uU]?|[A-Za-z_][A-Za-z0-9_]*|&&|\|\||<=|>=|==|!=|\S/g ) ?? [];
        const parser = new ExpressionParser( tokens, at );
        const value  = parser.parse();
        return value;
    }


    private static _pushBranch( stack: Branch[], value: boolean ): void
    {
        const parent_active = stack.length === 0 || stack[stack.length - 1].active;
        const active        = parent_active && value;
        stack.push( { active, taken: active, parent_active } );
    }


    private static _topBranch( stack: Branch[], at: string, what: string ): Branch
    {
        if ( stack.length === 0 ) {
            throw new Error( `mapray: ${what} without #if at ${at}` );
        }
        return stack[stack.length - 1];
    }


    private static _firstIdentifier( args: string, at: string ): string
    {
        const m = args.match( new RegExp( "^[A-Za-z_][A-Za-z0-9_]*" ) );
        if ( !m ) {
            throw new Error( `mapray: macro name expected at ${at}` );
        }
        return m[0];
    }


    private readonly _macros:   Map<string, Macro>;
    private readonly _includes: { [path: string]: string };

}


/**
 * `#if` の式を評価する再帰下降パーサ。短絡した右辺の構文は `evaluate=false` で読む。
 */
class ExpressionParser {

    constructor( tokens: string[], at: string )
    {
        this._tokens = tokens;
        this._at     = at;
        this._pos    = 0;
    }


    /**
     * 式を最後まで読んで値を返す
     *
     * @return 式の値
     */
    parse(): number
    {
        const value = this._or( true );
        if ( this._pos !== this._tokens.length ) {
            throw new Error( `mapray: unexpected '${this._tokens[this._pos]}' in #if at ${this._at}` );
        }
        return value;
    }


    private _or( evaluate: boolean ): number
    {
        let left = this._and( evaluate );
        while ( this._peek() === "||" ) {
            ++this._pos;
            const right = this._and( evaluate && left === 0 );
            if ( evaluate ) left = ( left !== 0 || right !== 0 ) ? 1 : 0;
        }
        return left;
    }


    private _and( evaluate: boolean ): number
    {
        let left = this._equality( evaluate );
        while ( this._peek() === "&&" ) {
            ++this._pos;
            const right = this._equality( evaluate && left !== 0 );
            if ( evaluate ) left = ( left !== 0 && right !== 0 ) ? 1 : 0;
        }
        return left;
    }


    private _equality( evaluate: boolean ): number
    {
        let left = this._relational( evaluate );
        for (;;) {
            const op = this._peek();
            if ( op !== "==" && op !== "!=" ) return left;
            ++this._pos;
            const right = this._relational( evaluate );
            if ( evaluate ) left = ( op === "==" ? left === right : left !== right ) ? 1 : 0;
        }
    }


    private _relational( evaluate: boolean ): number
    {
        let left = this._additive( evaluate );
        for (;;) {
            const op = this._peek();
            if ( op !== "<" && op !== ">" && op !== "<=" && op !== ">=" ) return left;
            ++this._pos;
            const right = this._additive( evaluate );
            if ( !evaluate ) continue;
            left = (
                op === "<"  ? left <  right :
                op === ">"  ? left >  right :
                op === "<=" ? left <= right :
                              left >= right
            ) ? 1 : 0;
        }
    }


    private _additive( evaluate: boolean ): number
    {
        let left = this._multiplicative( evaluate );
        for (;;) {
            const op = this._peek();
            if ( op !== "+" && op !== "-" ) return left;
            ++this._pos;
            const right = this._multiplicative( evaluate );
            if ( evaluate ) left = ( op === "+" ) ? left + right : left - right;
        }
    }


    private _multiplicative( evaluate: boolean ): number
    {
        let left = this._unary( evaluate );
        for (;;) {
            const op = this._peek();
            if ( op !== "*" && op !== "/" && op !== "%" ) return left;
            ++this._pos;
            const right = this._unary( evaluate );
            if ( !evaluate ) continue;
            if ( ( op === "/" || op === "%" ) && right === 0 ) {
                throw new Error( `mapray: division by zero in #if at ${this._at}` );
            }
            left = (
                op === "*" ? left * right :
                op === "/" ? Math.trunc( left / right ) :
                             left % right
            );
        }
    }


    private _unary( evaluate: boolean ): number
    {
        const token = this._peek();
        if ( token === "!" || token === "-" || token === "+" ) {
            ++this._pos;
            const operand = this._unary( evaluate );
            if ( !evaluate ) return 0;
            if ( token === "!" ) return operand === 0 ? 1 : 0;
            return token === "-" ? -operand : operand;
        }
        return this._primary( evaluate );
    }


    private _primary( evaluate: boolean ): number
    {
        const token = this._tokens[this._pos];
        if ( token === undefined ) {
            throw new Error( `mapray: incomplete #if expression at ${this._at}` );
        }
        ++this._pos;

        if ( token === "(" ) {
            const value = this._or( evaluate );
            if ( this._tokens[this._pos] !== ")" ) {
                throw new Error( `mapray: ')' expected in #if at ${this._at}` );
            }
            ++this._pos;
            return value;
        }

        const integer = /^(?:0[xX]([0-9a-fA-F]+)|(0[0-7]*)|([1-9]\d*))[uU]?$/.exec( token );
        if ( integer !== null ) {
            if ( !evaluate ) return 0;
            return integer[1] !== undefined ? parseInt( integer[1], 16 )
                 : integer[2] !== undefined ? parseInt( integer[2], 8 )
                 : parseInt( integer[3]!, 10 );
        }

        // C プリプロセッサと同じく、未定義のマクロは 0 として扱う。
        if ( /^[A-Za-z_]/.test( token ) ) return 0;
        throw new Error( `mapray: unexpected '${token}' in #if at ${this._at}` );
    }


    private _peek(): string | undefined { return this._tokens[this._pos]; }

    private readonly _tokens: string[];
    private readonly _at:     string;
    private _pos:             number;

}


namespace ShaderPreprocessor {

/**
 * {@link ShaderPreprocessor.constructor} のオプション
 */
export interface Option {

    /** 初期マクロ */
    defines?: { [name: string]: string };

    /** `#include` で参照できるソース */
    includes?: { [path: string]: string };

}

} // namespace ShaderPreprocessor


export default ShaderPreprocessor;
