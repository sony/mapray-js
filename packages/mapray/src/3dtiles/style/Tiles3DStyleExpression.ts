// 式は第三者のデータ (サーバーのスタイルの JSON、利用者が打った式、タイルの属性) から来て、
// メインスレッドで地物ごとに評価する。止まると画面全体が止まるので、大きさに上限を付ける。

/**
 * 式 1 つの長さ (文字数) の上限。超えた式は解析しない。
 * @internal
 */
export const MAX_EXPRESSION_LENGTH = 65536;

/**
 * 括弧・添字・引数・条件演算子・単項演算子の入れ子の上限 (構文解析の再帰の深さ)。
 * @internal
 */
export const MAX_EXPRESSION_NESTING = 128;

/**
 * 構文木の深さの上限 (評価の再帰の深さ)。`a || b || c …` のような二項演算子の連なりは、
 * 入れ子にならなくても木が深くなる。
 * @internal
 */
export const MAX_EXPRESSION_DEPTH = 1024;

/**
 * `regExp()` の pattern の長さ (文字数) の上限。
 * @internal
 */
export const MAX_REGEXP_PATTERN_LENGTH = 1024;

/**
 * `regExp()` の pattern に書ける、2 回以上繰り返しうる量指定子 (`*`・`+`・`{n,}`・`{n,m}` (m > 1)) の数の上限。
 * `a*a*a*b` や `.*x.*x.*y` のように、同じ文字に一致する量指定子が並ぶと、照合に掛かる時間が
 * 入力の長さの量指定子の数乗に増える。
 * @internal
 */
const MAX_REGEXP_REPEATING_QUANTIFIERS = 2;

/**
 * 正規表現で照合する文字列 (`test()`・`exec()`・`=~`・`!~`) の長さ (文字数) の上限。
 * pattern の検査 ({@link MAX_REGEXP_PATTERN_LENGTH} と量指定子の入れ子の拒否) だけでは、
 * 照合に長く掛かる pattern を全部は防げないので、照合する側の長さでも抑える。
 * @internal
 */
export const MAX_REGEXP_INPUT_LENGTH = 4096;

/**
 * `regExp()` の pattern の分岐の組み合わせの数の上限。
 * 選択 (`|`) は選択肢の数を、`?` と `{0,1}` は 2 を掛けて数える。`(?:a|aa)(?:a|aa)...b` や
 * `(?:aa)?(?:aa)?...a...` のように分岐が並ぶと、群を繰り返さなくても照合に掛かる時間が分岐の数の積に増える。
 * @internal
 */
const MAX_REGEXP_BRANCHES = 1024;

/**
 * 照合に掛かる手間の見積もりの上限。手間は、分岐の組み合わせの数 × 照合する文字列の長さの e 乗と見積もる。
 * e は 2 回以上繰り返しうる量指定子の数で、先頭に固定されない pattern (`^` で始まらない、`m` フラグ付き、
 * 最上位に `|` がある) は開始位置ごとに照合をやり直すので 1 を足す。
 * 照合する文字列の長さの上限は、この見積もりが上限を超えない長さにする (`.*x.*y` なら 256 文字)。
 * @internal
 */
const MAX_REGEXP_MATCH_COST = MAX_REGEXP_INPUT_LENGTH * MAX_REGEXP_INPUT_LENGTH;


/**
 * プロパティ値を名前で解決する関数、またはプロパティのオブジェクト ({@link Tiles3DStyleExpression.PropertyResolver})。
 */
export type PropertyResolver = Tiles3DStyleExpression.PropertyResolver;


/**
 * OGC 3D Tiles 1.1 (OGC 22-025r4) の Styling 式言語。
 *
 * 未対応の演算子・関数はパース時にエラーにする。
 *
 * 式の値の型 (ベクトルの表し方など) を公開の約束として決めていないので、公開しない。
 * 利用者は {@link mapray.Tiles3DStyle} を通して式を使う。
 *
 * @internal
 */
class Tiles3DStyleExpression {

    private _root: Tiles3DStyleExpression.Node;


    private constructor( root: Tiles3DStyleExpression.Node )
    {
        this._root = root;
    }


    /**
     * 式文字列を解析して {@link Tiles3DStyleExpression} を生成する。
     *
     * @param source  式文字列
     * @throws 構文エラー・未対応トークンのとき
     */
    static parse( source: string ): Tiles3DStyleExpression
    {
        if ( source.length > MAX_EXPRESSION_LENGTH ) {
            throw new Error( `expression is longer than ${MAX_EXPRESSION_LENGTH} characters` );
        }
        const tokens = _tokenize( source );
        const parser = new _Parser( tokens );
        const root = parser.parseExpression();
        parser.expectEnd();
        if ( _treeDepth( root ) > MAX_EXPRESSION_DEPTH ) {
            throw new Error( `expression is deeper than ${MAX_EXPRESSION_DEPTH} levels` );
        }
        return new Tiles3DStyleExpression( root );
    }


    /**
     * プロパティ集合に対して式を評価する。
     *
     * @param props  プロパティのオブジェクト、または `(name) => value` の解決関数
     */
    evaluate( props: Tiles3DStyleExpression.PropertyResolver ): unknown
    {
        const resolve: ( name: string ) => unknown =
            typeof props === "function"
                ? props
                : ( name: string ) => ( props == null ? undefined : _ownProperty( props, name ) );

        return _evaluate( this._root, resolve );
    }

}



namespace Tiles3DStyleExpression {

/**
 * {@link Tiles3DStyleExpression.evaluate} に渡すプロパティ集合、または `(name) => value` の解決関数。
 * 関数には `${a.b[0]}` の先頭の名前 `a` だけが渡り、`.b[0]` は戻り値から引く。
 *
 * @internal
 */
export type PropertyResolver = Record<string, unknown> | ( ( name: string ) => unknown );

/**
 * `${a.b['c'][0]}` の `.b` / `['c']` / `[0]` (先頭の `a` は {@link Node} の `name`)。
 *
 * @internal
 */
export type PropertyKey = string | number;

/**
 * パース結果の抽象構文木。
 *
 * 式エンジンの内部表現 (クラスの外から使うのは
 * {@link Tiles3DStyleExpression.parse} と {@link Tiles3DStyleExpression.evaluate} の 2 つ)。
 *
 * @internal
 */
export type Node =
    | { kind: "literal"; value: unknown }
    | { kind: "property"; name: string; path: PropertyKey[] }
    | { kind: "member"; target: Node; key: Node }
    | { kind: "array"; elements: Node[] }
    | { kind: "template"; parts: Node[] }
    | { kind: "unary"; op: string; operand: Node }
    | { kind: "binary"; op: string; left: Node; right: Node }
    | { kind: "logical"; op: string; left: Node; right: Node }
    | { kind: "conditional"; test: Node; consequent: Node; alternate: Node }
    | { kind: "call"; callee: string; args: Node[] }
    | { kind: "method"; target: Node; method: string; args: Node[] };

} // namespace Tiles3DStyleExpression



interface Token {
    type: "num" | "str" | "ident" | "prop" | "op" | "tmpl";
    value: string;
    pos: number;
    /** type が "prop" のとき、先頭の名前に続くアクセス */
    path?: Tiles3DStyleExpression.PropertyKey[];
    /** type が "tmpl" のとき、文字列と変数の並び */
    parts?: Tiles3DStyleExpression.Node[];
}


const _MULTI_OPS = [ "===", "!==", "==", "!=", "<=", ">=", "&&", "||", "=~", "!~" ];
const _SINGLE_OPS = "+-*/%<>!?:(),.[]";

// 文字列リテラル中の単一文字の escape (ECMAScript 5)。表にない文字はそのまま (引用符・バックスラッシュ)
const _STRING_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };


/**
 * `src[at]` が `\` のとき、その escape が表す文字列と次の位置を返す。
 * `\xHH` `\uHHHH` `\u{H…}` は文字に、`\0` は NUL に、行末の `\` は何も出さずに読み捨てる (ECMAScript 5 の行継続)。
 */
function _readEscape( src: string, at: number ): { text: string; next: number }
{
    const c = src[at + 1];
    const bad = (): Error => new Error( `invalid escape sequence at ${at}` );
    if ( c in _STRING_ESCAPES ) {
        return { text: _STRING_ESCAPES[c], next: at + 2 };
    }
    if ( c === "0" && !( src[at + 2] >= "0" && src[at + 2] <= "9" ) ) {
        return { text: "\0", next: at + 2 };
    }
    if ( c === "x" ) {
        const hex = src.slice( at + 2, at + 4 );
        if ( !/^[0-9a-fA-F]{2}$/.test( hex ) ) {
            throw bad();
        }
        return { text: String.fromCharCode( parseInt( hex, 16 ) ), next: at + 4 };
    }
    if ( c === "u" ) {
        const braced = /^\{([0-9a-fA-F]{1,6})\}/.exec( src.slice( at + 2 ) );
        if ( braced ) {
            const code = parseInt( braced[1], 16 );
            if ( code > 0x10FFFF ) {
                throw bad();
            }
            return { text: String.fromCodePoint( code ), next: at + 2 + braced[0].length };
        }
        const hex = src.slice( at + 2, at + 6 );
        if ( !/^[0-9a-fA-F]{4}$/.test( hex ) ) {
            throw bad();
        }
        return { text: String.fromCharCode( parseInt( hex, 16 ) ), next: at + 6 };
    }
    if ( c === "\n" || c === "\u2028" || c === "\u2029" ) {
        return { text: "", next: at + 2 };
    }
    if ( c === "\r" ) {
        return { text: "", next: src[at + 2] === "\n" ? at + 3 : at + 2 };
    }
    return { text: c, next: at + 2 };
}


function _tokenize( src: string ): Token[]
{
    const tokens: Token[] = [];
    let i = 0;
    const n = src.length;

    while ( i < n ) {
        const c = src[i];

        if ( /\s/.test( c ) ) {
            ++i;
            continue;
        }

        if ( c === "$" && src[i + 1] === "{" ) {
            const end = _findVariableEnd( src, i );
            const { name, path } = _parseVariable( src.slice( i + 2, end ), i );
            tokens.push( { type: "prop", value: name, path, pos: i } );
            i = end + 1;
            continue;
        }

        // 文字列。中の ${...} は変数に置き換える (Styling「Meta property」の `'Hello, ${featureName}.'`)
        if ( c === "'" || c === "\"" || c === "`" ) {
            const { parts, end } = _readString( src, i );
            if ( parts.length === 1 && c !== "`" ) {
                tokens.push( { type: "str", value: String( ( parts[0] as { value: unknown } ).value ), pos: i } );
            }
            else {
                tokens.push( { type: "tmpl", value: c, parts, pos: i } );
            }
            i = end;
            continue;
        }

        // 数値 (16 進数は ECMAScript 5 の HexIntegerLiteral)
        if ( c === "0" && ( src[i + 1] === "x" || src[i + 1] === "X" ) ) {
            let j = i + 2;
            while ( j < n && /[0-9a-fA-F]/.test( src[j] ) ) {
                ++j;
            }
            tokens.push( { type: "num", value: src.slice( i, j ), pos: i } );
            i = j;
            continue;
        }
        if ( ( c >= "0" && c <= "9" ) || ( c === "." && src[i + 1] >= "0" && src[i + 1] <= "9" ) ) {
            let j = i;
            while ( j < n && /[0-9.eE+\-]/.test( src[j] ) ) {
                // 指数の符号以外での + - は数値の一部にしない
                if ( ( src[j] === "+" || src[j] === "-" ) && !( src[j - 1] === "e" || src[j - 1] === "E" ) ) {
                    break;
                }
                ++j;
            }
            tokens.push( { type: "num", value: src.slice( i, j ), pos: i } );
            i = j;
            continue;
        }

        if ( /[A-Za-z_]/.test( c ) ) {
            let j = i;
            while ( j < n && /[A-Za-z0-9_]/.test( src[j] ) ) {
                ++j;
            }
            tokens.push( { type: "ident", value: src.slice( i, j ), pos: i } );
            i = j;
            continue;
        }

        let matched = false;
        for ( const op of _MULTI_OPS ) {
            if ( src.startsWith( op, i ) ) {
                tokens.push( { type: "op", value: op, pos: i } );
                i += op.length;
                matched = true;
                break;
            }
        }
        if ( matched ) {
            continue;
        }
        if ( _SINGLE_OPS.indexOf( c ) >= 0 ) {
            tokens.push( { type: "op", value: c, pos: i } );
            ++i;
            continue;
        }

        throw new Error( `unexpected character '${c}' at ${i}` );
    }

    return tokens;
}


/**
 * `src[start]` の引用符で始まる文字列を読む。`${...}` は変数、`\` は escape。
 * 変数が無ければ parts は文字列 1 個だけ。end は閉じ引用符の次の位置。
 */
function _readString( src: string, start: number ): { parts: Tiles3DStyleExpression.Node[]; end: number }
{
    const quote = src[start];
    const parts: Tiles3DStyleExpression.Node[] = [];
    let j = start + 1;
    let value = "";
    while ( j < src.length && src[j] !== quote ) {
        if ( src[j] === "\\" && j + 1 < src.length ) {
            const e = _readEscape( src, j );
            value += e.text;
            j = e.next;
        }
        else if ( src[j] === "$" && src[j + 1] === "{" ) {
            const end = _findVariableEnd( src, j );
            const { name, path } = _parseVariable( src.slice( j + 2, end ), j );
            parts.push( { kind: "literal", value }, { kind: "property", name, path } );
            value = "";
            j = end + 1;
        }
        else {
            value += src[j];
            ++j;
        }
    }
    if ( j >= src.length ) {
        throw new Error( `unterminated string at ${start}` );
    }
    parts.push( { kind: "literal", value } );
    return { parts, end: j + 1 };
}


/** `${` (位置 start) に対応する `}` の位置。ブラケット内の引用符の中の `}` は閉じとみなさない。 */
function _findVariableEnd( src: string, start: number ): number
{
    let quote: string | undefined;
    let in_bracket = false;
    for ( let j = start + 2; j < src.length; ++j ) {
        const c = src[j];
        if ( !in_bracket ) {
            if ( c === "[" ) {
                in_bracket = true;
            }
            else if ( c === "}" ) {
                return j;
            }
        }
        else if ( quote !== undefined ) {
            if ( c === "\\" ) {
                ++j;
            }
            else if ( c === quote ) {
                quote = undefined;
            }
        }
        else if ( c === "'" || c === "\"" ) {
            quote = c;
        }
        else if ( c === "]" ) {
            in_bracket = false;
        }
        else if ( c === "}" ) {
            return j;
        }
    }
    throw new Error( `unterminated \${...} at ${start}` );
}


/**
 * `${...}` の内側を名前とアクセスの並びに分ける (Styling「Variables」)。
 *
 * `${a.b}` は a の副プロパティ b、`${feature['a.b']}` は名前 "a.b" の最上位プロパティ。
 * ドットの後ろの名前は `.` / `[` の手前までを取るので、`${bldg:usage}` のような
 * 仕様では `${feature['…']}` で書くべき名前もそのまま読める。
 * ブラケットの中は文字列リテラルか 0 以上の整数リテラルだけを受ける。
 */
function _parseVariable( inner: string, pos: number ): { name: string; path: Tiles3DStyleExpression.PropertyKey[] }
{
    const keys: Tiles3DStyleExpression.PropertyKey[] = [];
    let s = inner.trim();
    // OGC 22-025r4: `${feature.name}` ≡ `${name}`。`feature` の直後が `.`/`[` のときだけ接頭辞。
    // `${featureType}` を "Type" にしない。接頭辞と `.`/`[` の間の空白は許容する。
    if ( /^feature\s*[.[]/.test( s ) ) {
        s = s.slice( "feature".length ).trim();
    }
    else if ( s[0] !== "[" && s[0] !== "." ) {
        const seg = _readSegment( s, 0 );
        keys.push( seg.key );
        s = s.slice( seg.end );
    }

    let i = 0;
    const n = s.length;
    const skipSpace = (): void => {
        while ( i < n && /\s/.test( s[i] ) ) {
            ++i;
        }
    };
    const invalid = (): Error => new Error( `invalid variable '\${${inner}}' at ${pos}` );

    for ( skipSpace(); i < n; skipSpace() ) {
        if ( s[i] === "." ) {
            ++i;
            skipSpace();
            const seg = _readSegment( s, i );
            if ( seg.key === "" ) {
                throw invalid();
            }
            keys.push( seg.key );
            i = seg.end;
        }
        else if ( s[i] === "[" ) {
            ++i;
            skipSpace();
            const quote = s[i];
            if ( quote === "'" || quote === "\"" ) {
                let value = "";
                ++i;
                while ( i < n && s[i] !== quote ) {
                    if ( s[i] === "\\" && i + 1 < n ) {
                        const e = _readEscape( s, i );
                        value += e.text;
                        i = e.next;
                    }
                    else {
                        value += s[i++];
                    }
                }
                if ( i >= n ) {
                    throw invalid();
                }
                ++i;
                keys.push( value );
            }
            else {
                const digits = /^[0-9]+/.exec( s.slice( i ) );
                if ( !digits ) {
                    throw invalid();
                }
                keys.push( Number( digits[0] ) );
                i += digits[0].length;
            }
            skipSpace();
            if ( s[i] !== "]" ) {
                throw invalid();
            }
            ++i;
        }
        else {
            throw invalid();
        }
    }

    return { name: String( keys[0] ), path: keys.slice( 1 ) };
}


/** s[start] から `.` / `[` の手前までの名前 (前後の空白は除く)。 */
function _readSegment( s: string, start: number ): { key: string; end: number }
{
    let end = start;
    while ( end < s.length && s[end] !== "." && s[end] !== "[" ) {
        ++end;
    }
    return { key: s.slice( start, end ).trim(), end };
}



const _CALL_FUNCTIONS = new Set( [ "color", "rgb", "rgba", "hsl", "hsla", "regExp", "Boolean", "Number", "String" ] );

// 型変換の関数は任意の型を受けるので、引数の数だけをパース時に照らす
const _CONVERSION_ARITY: Record<string, number | undefined> = { Boolean: 1, Number: 1, String: 1 };

/** Styling「Vector」のコンストラクタと成分数。 */
const _VECTOR_CONSTRUCTORS: Record<string, number> = { vec2: 2, vec3: 3, vec4: 4 };

/** 文字列の連結とベクトルの成分ごとの演算を持つ算術演算子 (Operator rules)。 */
const _ARITHMETIC_OPS = new Set( [ "+", "-", "*", "/", "%" ] );

/** ベクトルでなければ数値だけを受ける二項演算子 (Operator rules)。 */
const _NUMBER_OPS = new Set( [ "<", "<=", ">", ">=", "-", "*", "/", "%" ] );


class _Parser {

    private _tokens: Token[];
    private _i: number;
    private _nesting: number;


    constructor( tokens: Token[] )
    {
        this._tokens = tokens;
        this._i = 0;
        this._nesting = 0;
    }


    parseExpression(): Tiles3DStyleExpression.Node
    {
        return this._parseConditional();
    }


    expectEnd(): void
    {
        if ( this._i < this._tokens.length ) {
            const t = this._tokens[this._i];
            throw new Error( `unexpected token '${t.value}' at ${t.pos}` );
        }
    }


    private _peek(): Token | undefined
    {
        return this._tokens[this._i];
    }


    private _isOp( value: string ): boolean
    {
        const t = this._peek();
        return !!t && t.type === "op" && t.value === value;
    }


    private _consumeOp( value: string ): void
    {
        if ( !this._isOp( value ) ) {
            const t = this._peek();
            throw new Error( `expected '${value}' but got '${t ? t.value : "<end>"}'` );
        }
        ++this._i;
    }


    /** 再帰に入る。例外は解析全体を止めるので、抜けるときの減算は正常な戻りだけでよい */
    private _enter(): void
    {
        if ( ++this._nesting > MAX_EXPRESSION_NESTING ) {
            throw new Error( `expression nests deeper than ${MAX_EXPRESSION_NESTING} levels` );
        }
    }


    private _parseConditional(): Tiles3DStyleExpression.Node
    {
        this._enter();
        let node = this._parseBinary( 0 );
        if ( this._isOp( "?" ) ) {
            ++this._i;
            const consequent = this._parseConditional();
            this._consumeOp( ":" );
            const alternate = this._parseConditional();
            node = { kind: "conditional", test: node, consequent, alternate };
        }
        --this._nesting;
        return node;
    }


    // 優先順位テーブル (小さいほど弱い)
    private static readonly _PRECEDENCE: Record<string, number> = {
        "||": 1,
        "&&": 2,
        "===": 3, "!==": 3, "=~": 3, "!~": 3,
        "<": 4, "<=": 4, ">": 4, ">=": 4,
        "+": 5, "-": 5,
        "*": 6, "/": 6, "%": 6,
    };


    private _parseBinary( min_prec: number ): Tiles3DStyleExpression.Node
    {
        let left = this._parseUnary();
        for ( ;; ) {
            const t = this._peek();
            if ( !t || t.type !== "op" ) {
                break;
            }
            // Styling「Operators」の二項演算子に == / != は無い
            if ( t.value === "==" || t.value === "!=" ) {
                throw new Error( `unsupported operator '${t.value}' at ${t.pos}; use '${t.value}=' instead` );
            }
            const prec = _Parser._PRECEDENCE[t.value];
            if ( prec === undefined || prec < min_prec ) {
                break;
            }
            ++this._i;
            const right = this._parseBinary( prec + 1 );
            const kind = ( t.value === "&&" || t.value === "||" ) ? "logical" : "binary";
            left = { kind, op: t.value, left, right } as Tiles3DStyleExpression.Node;
        }
        return left;
    }


    private _parseUnary(): Tiles3DStyleExpression.Node
    {
        if ( this._isOp( "!" ) || this._isOp( "-" ) || this._isOp( "+" ) ) {
            const t = this._tokens[this._i];
            const op = t.value;
            ++this._i;
            this._enter();
            const operand = this._parseUnary();
            --this._nesting;
            return { kind: "unary", op, operand };
        }
        return this._parsePostfix();
    }


    private _parsePostfix(): Tiles3DStyleExpression.Node
    {
        let node = this._parsePrimary();
        for ( ;; ) {
            if ( this._isOp( "." ) ) {
                ++this._i;
                const t = this._peek();
                if ( !t || t.type !== "ident" ) {
                    throw new Error( "expected a name after '.'" );
                }
                ++this._i;
                if ( this._isOp( "(" ) ) {
                    ++this._i;
                    const args = this._parseArguments();
                    node = { kind: "method", target: node, method: t.value, args };
                }
                else {
                    node = { kind: "member", target: node, key: { kind: "literal", value: t.value } };
                }
            }
            else if ( this._isOp( "[" ) ) {
                ++this._i;
                const key = this._parseConditional();
                this._consumeOp( "]" );
                node = { kind: "member", target: node, key };
            }
            else {
                return node;
            }
        }
    }


    private _parsePrimary(): Tiles3DStyleExpression.Node
    {
        const t = this._peek();
        if ( !t ) {
            throw new Error( "unexpected end of expression" );
        }

        if ( this._isOp( "(" ) ) {
            ++this._i;
            const node = this._parseConditional();
            this._consumeOp( ")" );
            return node;
        }

        // Styling Types: Array は JavaScript と同じ構文 (`[0, 1, 2]`)
        if ( this._isOp( "[" ) ) {
            ++this._i;
            return { kind: "array", elements: this._parseList( "]" ) };
        }

        if ( t.type === "num" ) {
            ++this._i;
            const value = Number( t.value );
            if ( Number.isNaN( value ) ) {
                throw new Error( `invalid number '${t.value}' at ${t.pos}` );
            }
            return { kind: "literal", value };
        }

        if ( t.type === "str" ) {
            ++this._i;
            return { kind: "literal", value: t.value };
        }

        if ( t.type === "tmpl" ) {
            ++this._i;
            return { kind: "template", parts: t.parts ?? [] };
        }

        if ( t.type === "prop" ) {
            ++this._i;
            return { kind: "property", name: t.value, path: t.path ?? [] };
        }

        if ( t.type === "ident" ) {
            ++this._i;
            switch ( t.value ) {
                case "true":      return { kind: "literal", value: true };
                case "false":     return { kind: "literal", value: false };
                case "null":      return { kind: "literal", value: null };
                case "undefined": return { kind: "literal", value: undefined };
                // Styling「Types」の Number の例: NaN, Infinity
                case "NaN":       return { kind: "literal", value: NaN };
                case "Infinity":  return { kind: "literal", value: Infinity };
                // Styling「Constants」: Math.PI と Math.E だけ
                case "Math": {
                    const name = this._isOp( "." ) ? this._tokens[this._i + 1] : undefined;
                    if ( name?.type === "ident" && ( name.value === "PI" || name.value === "E" ) ) {
                        this._i += 2;
                        return { kind: "literal", value: Math[name.value] };
                    }
                    throw new Error( `unsupported constant 'Math.${name?.value ?? ""}' at ${t.pos}` );
                }
            }
            if ( this._isOp( "(" ) ) {
                const builtin = _BUILTINS.get( t.value );
                const size = _VECTOR_CONSTRUCTORS[t.value];
                if ( !builtin && !size && !_CALL_FUNCTIONS.has( t.value ) ) {
                    throw new Error( `unsupported function '${t.value}' at ${t.pos}` );
                }
                ++this._i;
                const args = this._parseArguments();
                const arity = builtin?.arity ?? _CONVERSION_ARITY[t.value];
                if ( arity !== undefined && args.length !== arity ) {
                    throw new Error( `'${t.value}' takes ${arity} argument(s) but got ${args.length} at ${t.pos}` );
                }
                // Styling「Vector」: 引数は 1 個 (数値かベクトル) から成分数の個数まで
                if ( size && ( args.length === 0 || args.length > size ) ) {
                    throw new Error( `'${t.value}' takes 1 to ${size} argument(s) but got ${args.length} at ${t.pos}` );
                }
                return { kind: "call", callee: t.value, args };
            }
            throw new Error( `unexpected identifier '${t.value}' at ${t.pos}` );
        }

        throw new Error( `unexpected token '${t.value}' at ${t.pos}` );
    }


    private _parseArguments(): Tiles3DStyleExpression.Node[]
    {
        return this._parseList( ")" );
    }


    /** `,` 区切りの式を閉じ記号 `close` まで読む (開き記号は読み終えている)。 */
    private _parseList( close: string ): Tiles3DStyleExpression.Node[]
    {
        const items: Tiles3DStyleExpression.Node[] = [];
        if ( this._isOp( close ) ) {
            ++this._i;
            return items;
        }
        for ( ;; ) {
            items.push( this._parseConditional() );
            if ( this._isOp( "," ) ) {
                ++this._i;
                continue;
            }
            this._consumeOp( close );
            break;
        }
        return items;
    }

}



function _evaluate( node: Tiles3DStyleExpression.Node, resolve: ( name: string ) => unknown ): unknown
{
    switch ( node.kind ) {
    case "literal":
        return node.value;

    case "property":
        return node.path.reduce( _member, resolve( node.name ) );

    case "member":
        return _member( _evaluate( node.target, resolve ), _evaluate( node.key, resolve ) );

    case "array":
        return node.elements.map( e => _evaluate( e, resolve ) );

    case "template":
        // 文字列化は String() 関数と同じ
        return node.parts.map( p => _toString( _evaluate( p, resolve ) ) ).join( "" );

    case "unary": {
        const v = _evaluate( node.operand, resolve );
        if ( node.op === "!" ) {
            if ( typeof v !== "boolean" ) {
                throw _operandTypeError( node.op, v );
            }
            return !v;
        }
        // Operator rules: 単項 + - は数値とベクトル
        if ( _isVector( v ) ) {
            return node.op === "-" ? _vec( v.map( c => -c ) ) : _vec( v.slice() );
        }
        if ( typeof v !== "number" ) {
            throw _operandTypeError( node.op, v );
        }
        return node.op === "-" ? -v : v;
    }

    case "logical": {
        const l = _evaluate( node.left, resolve );
        if ( typeof l !== "boolean" ) {
            throw _operandTypeError( node.op, l );
        }
        // 左辺で決まれば右辺は評価しない (Styling「Operators」の短絡評価)
        if ( node.op === "&&" ? !l : l ) {
            return l;
        }
        const r = _evaluate( node.right, resolve );
        if ( typeof r !== "boolean" ) {
            throw _operandTypeError( node.op, r );
        }
        return r;
    }

    case "binary":
        return _evaluateBinary( node.op,
            _evaluate( node.left, resolve ),
            _evaluate( node.right, resolve ) );

    case "conditional": {
        const test = _evaluate( node.test, resolve );
        if ( typeof test !== "boolean" ) {
            throw _operandTypeError( "? :", test );
        }
        return test ? _evaluate( node.consequent, resolve ) : _evaluate( node.alternate, resolve );
    }

    case "call":
        return _evaluateCall( node.callee, node.args.map( a => _evaluate( a, resolve ) ) );

    case "method":
        return _evaluateMethod( _evaluate( node.target, resolve ), node.method,
            node.args.map( a => _evaluate( a, resolve ) ) );
    }
}


// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _evaluateBinary( op: string, l: any, r: any ): unknown
{
    if ( _ARITHMETIC_OPS.has( op ) ) {
        // 片方が文字列なら連結 (Operator rules)。文字列化は String() 関数と同じ
        if ( op === "+" && ( typeof l === "string" || typeof r === "string" ) ) {
            return _toString( l ) + _toString( r );
        }
        if ( _isVector( l ) || _isVector( r ) ) {
            return _vectorArithmetic( op, l, r );
        }
    }

    if ( ( _NUMBER_OPS.has( op ) || op === "+" ) && ( typeof l !== "number" || typeof r !== "number" ) ) {
        throw _operandTypeError( op, l, r );
    }

    switch ( op ) {
    case "+":   return l + r;
    case "-":   return l - r;
    case "*":   return l * r;
    case "/":   return l / r;
    case "%":   return l % r;
    case "<":   return l < r;
    case "<=":  return l <= r;
    case ">":   return l > r;
    case ">=":  return l >= r;
    case "===": return _strictEquals( l, r );
    case "!==": return !_strictEquals( l, r );
    case "=~":  return _regexMatch( op, l, r );
    case "!~":  return !_regexMatch( op, l, r );
    }
    throw new Error( `unsupported operator '${op}'` );
}


/**
 * Styling「Operator rules」のベクトルの算術。同じ成分数のベクトル同士は成分ごと、
 * `*` は数値との混在、`/` はベクトル ÷ 数値だけを受ける (Array はベクトルではない)。
 */
function _vectorArithmetic( op: string, l: unknown, r: unknown ): _Vector
{
    const fn = _ARITHMETIC_FUNCTIONS[op];
    if ( _isVector( l ) && _isVector( r ) && l.length === r.length ) {
        return _vec( l.map( ( v, i ) => fn( v, r[i] ) ) );
    }
    if ( _isVector( l ) && typeof r === "number" && ( op === "*" || op === "/" ) ) {
        return _vec( l.map( v => fn( v, r ) ) );
    }
    if ( typeof l === "number" && _isVector( r ) && op === "*" ) {
        return _vec( r.map( v => fn( l, v ) ) );
    }
    throw _operandTypeError( op, l, r );
}


const _ARITHMETIC_FUNCTIONS: Record<string, ( a: number, b: number ) => number> = {
    "+": ( a, b ) => a + b,
    "-": ( a, b ) => a - b,
    "*": ( a, b ) => a * b,
    "/": ( a, b ) => a / b,
    "%": ( a, b ) => a % b,
};


/**
 * `===`。ベクトル同士は成分ごとに比べる (Styling「Vector usage」の `vec4(1.0) === vec4(1.0)`)。
 * Array はベクトルではないので JavaScript と同じ参照比較。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _strictEquals( l: any, r: any ): boolean
{
    if ( _isVector( l ) && _isVector( r ) ) {
        return l.length === r.length && l.every( ( v, i ) => v === r[i] );
    }
    return l === r;
}


/**
 * Styling「String conversions」: ベクトルは `(x, y, …)`、RegExp は toString、それ以外は JavaScript の規則。
 * 仕様の例の表は Array を `"[0, 1, 2]"` と書くが、本文の "JavaScript conventions" (`"0,1,2"`) を優先する。
 */
function _toString( value: unknown ): string
{
    return _isVector( value ) ? `(${value.join( ", " )})` : String( value );
}


/** Styling「Operator rules」の型に合わないオペランドのエラー。値そのものは第三者データなので型名だけを載せる。 */
function _operandTypeError( op: string, ...values: unknown[] ): Error
{
    return new Error( `'${op}' does not accept ${values.map( _typeName ).join( " and " )}` );
}


function _typeName( value: unknown ): string
{
    if ( value === null ) {
        return "null";
    }
    if ( value instanceof RegExp ) {
        return "RegExp";
    }
    if ( _isVector( value ) ) {
        return `vec${value.length}`;
    }
    if ( Array.isArray( value ) ) {
        return "array";
    }
    return typeof value;
}


/** `=~` / `!~`: 片方が文字列、もう片方が RegExp (Operator rules)。どちらの順でもよい。 */
function _regexMatch( op: string, a: unknown, b: unknown ): boolean
{
    if ( a instanceof RegExp && typeof b === "string" ) {
        return a.test( _checkRegExpInput( a, b ) );
    }
    if ( b instanceof RegExp && typeof a === "string" ) {
        return b.test( _checkRegExpInput( b, a ) );
    }
    throw new Error( `${_operandTypeError( op, a, b ).message}; it requires a string and a RegExp` );
}


/** `regExp()` が作った RegExp とその公開用の複製ごとの、照合する文字列の長さの上限 (無ければ {@link MAX_REGEXP_INPUT_LENGTH}) */
const _regexp_input_limits = new WeakMap<RegExp, number>();


function _checkRegExpInput( re: RegExp, input: string ): string
{
    const limit = _regexp_input_limits.get( re ) ?? MAX_REGEXP_INPUT_LENGTH;
    if ( input.length > limit ) {
        throw new Error( `string to match is longer than ${limit} characters` );
    }
    return input;
}


/** 群の中身。繰り返す群の中に量指定子か選択があると、照合の分かれ方が文字数に対して指数的に増える */
interface _RegExpGroup {
    quantified: boolean;
    alternated: boolean;
    /** この群のすぐ中の選択肢の数 */
    alternatives: number;
}


/**
 * `regExp()` の pattern を、照合が長く掛かる形でないか検査する。危ない形なら例外。
 *
 * 回数の決まった `{n}` は分岐しないので量指定子に数えない。
 *
 * 拒否するもの: 量指定子か選択 (`|`) を中に持つ群を、`*`・`+`・`{n,}`・`{n,m}` (m > 1)・`{n}` (n > 1) で繰り返すもの
 * (`(a+)+`、`(a|aa)*`、`((a?)b)+` など) と、後方参照 (`\1`、`\k<name>`)。
 * さらに、2 回以上繰り返しうる量指定子が {@link MAX_REGEXP_REPEATING_QUANTIFIERS} 個を超える pattern と、
 * 分岐の組み合わせが {@link MAX_REGEXP_BRANCHES} を超える pattern も拒否する。
 *
 * 返すのは照合する文字列の長さの上限 ({@link MAX_REGEXP_MATCH_COST} を参照)。
 * 仕様に沿った pattern でも拒否するものがあるが、第三者のデータから来る pattern で画面が止まるのを防ぐ方を優先する。
 */
function _checkRegExpPattern( pattern: string, flags: string | undefined ): number
{
    if ( pattern.length > MAX_REGEXP_PATTERN_LENGTH ) {
        throw new Error( `regExp pattern is longer than ${MAX_REGEXP_PATTERN_LENGTH} characters` );
    }

    const unicode = /[uv]/.test( flags ?? "" );
    const groups: _RegExpGroup[] = [ { quantified: false, alternated: false, alternatives: 1 } ];
    // 直前の要素が閉じた群なら、その中身 (次に量指定子が来るかを見る)
    let closed: _RegExpGroup | undefined = undefined;
    let repeating = 0;
    let branches = 1;
    // 最上位の `|` があると、`^` で始まっても後ろの選択肢は先頭に固定されない
    let top_alternated = false;
    const n = pattern.length;
    let i = 0;
    while ( i < n ) {
        const c = pattern[i];
        const top = groups[groups.length - 1];
        if ( c === "\\" ) {
            const d = pattern[i + 1];
            if ( d !== undefined && ( ( d >= "1" && d <= "9" ) || d === "k" ) ) {
                throw new Error( "regExp pattern must not use back-references" );
            }
            i += 2;
            // u / v フラグの `\u{3042}`・`\p{L}` の `{...}` は量指定子ではない
            if ( unicode && ( d === "u" || d === "p" || d === "P" ) && pattern[i] === "{" ) {
                while ( i < n && pattern[i] !== "}" ) ++i;
                ++i;
            }
            closed = undefined;
        }
        else if ( c === "[" ) {
            // JavaScript では `[]` も `[^]` も、最初の `]` で閉じる。
            ++i;
            if ( pattern[i] === "^" ) ++i;
            while ( i < n && pattern[i] !== "]" ) {
                i += pattern[i] === "\\" ? 2 : 1;
            }
            ++i;
            closed = undefined;
        }
        else if ( c === "(" ) {
            ++i;
            if ( pattern[i] === "?" ) {
                // (?: (?= (?! (?<= (?<! (?<name>
                ++i;
                if ( pattern[i] === "<" && pattern[i + 1] !== "=" && pattern[i + 1] !== "!" ) {
                    while ( i < n && pattern[i] !== ">" ) ++i;
                }
                ++i;
            }
            groups.push( { quantified: false, alternated: false, alternatives: 1 } );
            closed = undefined;
        }
        else if ( c === ")" ) {
            ++i;
            if ( groups.length > 1 ) {
                const inner = groups.pop() as _RegExpGroup;
                const outer = groups[groups.length - 1];
                // 外の群から見ても、中に量指定子・選択がある
                outer.quantified ||= inner.quantified;
                outer.alternated ||= inner.alternated;
                branches *= inner.alternatives;
                closed = inner;
            }
        }
        else if ( c === "|" ) {
            top.alternated = true;
            ++top.alternatives;
            if ( groups.length === 1 ) top_alternated = true;
            ++i;
            closed = undefined;
        }
        else {
            const quantifier = _regExpQuantifierAt( pattern, i );
            if ( quantifier ) {
                // `(a+){2}` も中身を 2 回並べたものになり、分岐と量指定子が増える
                const repeats_group = quantifier.repeats || ( quantifier.times ?? 0 ) > 1;
                if ( closed && repeats_group && ( closed.quantified || closed.alternated ) ) {
                    throw new Error( "regExp pattern must not repeat a group that contains a quantifier or an alternation" );
                }
                if ( quantifier.optional ) {
                    branches *= 2;
                }
                if ( quantifier.repeats && ++repeating > MAX_REGEXP_REPEATING_QUANTIFIERS ) {
                    throw new Error( `regExp pattern must not have more than ${MAX_REGEXP_REPEATING_QUANTIFIERS} repeating quantifiers` );
                }
                // `{n}` は分岐しないので、外から繰り返してよい
                if ( quantifier.times === undefined ) {
                    top.quantified = true;
                }
                i = quantifier.end;
                if ( pattern[i] === "?" ) ++i;   // 最短一致の `?`
            }
            else {
                ++i;
            }
            closed = undefined;
        }
    }

    // 閉じていない群 (RegExp の構築で例外になる) も数える
    for ( const group of groups ) {
        branches *= group.alternatives;
    }
    if ( branches > MAX_REGEXP_BRANCHES ) {
        throw new Error( `regExp pattern must not have more than ${MAX_REGEXP_BRANCHES} combinations of alternatives and optional elements` );
    }

    const anchored = pattern[0] === "^" && !top_alternated && !( flags ?? "" ).includes( "m" );
    return _regExpInputLimit( branches, repeating + ( anchored ? 0 : 1 ) );
}


/** 分岐の組み合わせ × 長さの exponent 乗が {@link MAX_REGEXP_MATCH_COST} を超えない、照合する文字列の長さの上限 */
function _regExpInputLimit( branches: number, exponent: number ): number
{
    const fits = ( length: number ) => branches * length ** exponent <= MAX_REGEXP_MATCH_COST;
    let length = MAX_REGEXP_INPUT_LENGTH;
    if ( exponent > 0 ) {
        // 浮動小数点の誤差を整数で直す
        length = Math.min( length, Math.floor( ( MAX_REGEXP_MATCH_COST / branches ) ** ( 1 / exponent ) ) );
        while ( length < MAX_REGEXP_INPUT_LENGTH && fits( length + 1 ) ) ++length;
        while ( length > 1 && !fits( length ) ) --length;
    }
    return length;
}


// ドキュメント生成の tsconfig は ES5 向けで、`y` フラグの正規表現リテラルを書けない
const _QUANTIFIER_RANGE = new RegExp( "\\{(\\d+)(,(\\d*))?\\}", "y" );


/**
 * `pattern[i]` からの量指定子。`repeats` は 2 回以上繰り返しうるか (`?` と `{0,1}` は偽)、
 * `optional` は 0 回か 1 回か (`?` と `{0,1}`)、`times` は回数が決まっているときのその回数 (`{n}` と `{n,n}`)
 */
function _regExpQuantifierAt( pattern: string, i: number ): { repeats: boolean, optional: boolean, times?: number, end: number } | undefined
{
    const c = pattern[i];
    if ( c === "*" || c === "+" ) {
        return { repeats: true, optional: false, end: i + 1 };
    }
    if ( c === "?" ) {
        return { repeats: false, optional: true, end: i + 1 };
    }
    if ( c === "{" ) {
        // 先頭の 0 で長くなる量指定子も末尾まで読む (pattern 全体は長さを制限済み)
        _QUANTIFIER_RANGE.lastIndex = i;
        const m = _QUANTIFIER_RANGE.exec( pattern );
        if ( m ) {
            const min = Number( m[1] );
            const max = m[2] === undefined ? min : ( m[3] === "" ? Infinity : Number( m[3] ) );
            if ( min === max ) {
                return { repeats: false, optional: false, times: min, end: i + m[0].length };
            }
            return { repeats: max > 1, optional: min === 0 && max === 1, end: i + m[0].length };
        }
    }
    return undefined;
}


/** RegExp キャッシュの上限。pattern はデータからも来るので、満杯になったら全部捨てる */
const _REGEXP_CACHE_MAX = 256;

const _regexp_cache = new Map<string, RegExp>();


/**
 * 同じ pattern・flags の RegExp を使い回す。式は feature ごとに評価されるため。
 * g / y は lastIndex を持ち回るので共有しない。
 */
function _regExp( pattern: string, flags: string | undefined ): RegExp
{
    if ( flags !== undefined && /[gy]/.test( flags ) ) {
        const limit = _checkRegExpPattern( pattern, flags );
        const re = new RegExp( pattern, flags );
        _regexp_input_limits.set( re, limit );
        return re;
    }
    const key = `${flags ?? ""}/${pattern}`;
    let re = _regexp_cache.get( key );
    if ( !re ) {
        const limit = _checkRegExpPattern( pattern, flags );
        re = new RegExp( pattern, flags );
        _regexp_input_limits.set( re, limit );
        if ( _regexp_cache.size >= _REGEXP_CACHE_MAX ) {
            _regexp_cache.clear();
        }
        _regexp_cache.set( key, re );
    }
    return re;
}


// `alpha` は Styling「Point Cloud」の `${COLOR}.alpha`。vec4 の `a` と同じ成分
const _VECTOR_COMPONENTS: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3, alpha: 3 };


/**
 * `target.key` / `target[key]`。無いもの・範囲外は undefined (例外にしない)。
 * 配列と文字列は添字と `length` だけ、ベクトルは添字と成分名 (`.x` `.r` など) だけ、オブジェクトは own property だけを読む。
 */
function _member( target: unknown, key: unknown ): unknown
{
    if ( typeof key !== "string" && typeof key !== "number" ) {
        return undefined;
    }
    if ( Array.isArray( target ) || typeof target === "string" ) {
        const is_vector = _isVector( target );
        // Styling「Types」は Array と String を JavaScript と同じ振る舞いとする。ベクトルは別の型で length を持たない
        if ( key === "length" && !is_vector ) {
            return target.length;
        }
        let index: number | undefined;
        if ( typeof key === "number" ) {
            index = key;
        }
        else if ( /^(0|[1-9][0-9]*)$/.test( key ) ) {
            index = Number( key );
        }
        else if ( is_vector ) {
            index = _VECTOR_COMPONENTS[key];
        }
        // 疎配列の穴は Array.prototype の同じ添字を読んでしまうので、配列は own property だけを読む
        return index !== undefined && Number.isInteger( index ) && index >= 0 && index < target.length &&
            ( typeof target === "string" || Object.prototype.hasOwnProperty.call( target, index ) ) ? target[index] : undefined;
    }
    if ( target !== null && typeof target === "object" && !( target instanceof RegExp ) ) {
        return _ownProperty( target as Record<string, unknown>, String( key ) );
    }
    return undefined;
}


/** Object.prototype 由来 (`constructor` 等) の値を返さない */
function _ownProperty( obj: Record<string, unknown>, name: string ): unknown
{
    return Object.prototype.hasOwnProperty.call( obj, name ) ? obj[name] : undefined;
}


function _evaluateCall( callee: string, args: unknown[] ): unknown
{
    switch ( callee ) {
    case "color":
        if ( args.length === 0 ) {
            return _vec( [ 1, 1, 1, 1 ] );
        }
        _expectArguments( callee, args, [ "string", "number" ], 1 );
        return _colorFromName( args[0] as string, args[1] as number | undefined );
    case "rgb":
        _expectArguments( callee, args, [ "number", "number", "number" ] );
        return _rgba( args[0] as number, args[1] as number, args[2] as number, 1 );
    case "rgba":
        _expectArguments( callee, args, [ "number", "number", "number", "number" ] );
        return _rgba( args[0] as number, args[1] as number, args[2] as number, args[3] as number );
    case "hsl":
        _expectArguments( callee, args, [ "number", "number", "number" ] );
        return _hsla( args[0] as number, args[1] as number, args[2] as number, 1 );
    case "hsla":
        _expectArguments( callee, args, [ "number", "number", "number", "number" ] );
        return _hsla( args[0] as number, args[1] as number, args[2] as number, args[3] as number );
    case "regExp":
        _expectArguments( callee, args, [ "string", "string" ], 0 );
        if ( args[1] !== undefined && !/^(?!.*(.).*\1)[gimuy]*$/.test( args[1] as string ) ) {
            throw new Error( `invalid regular expression flags '${String( args[1] )}' (expects a combination of g, i, m, u, y)` );
        }
        return _regExp( ( args[0] as string | undefined ) ?? "(?:)", args[1] as string | undefined );
    case "Boolean": return Boolean( args[0] );
    case "Number":  return Number( args[0] );
    case "String":  return _toString( args[0] );
    }
    const builtin = _BUILTINS.get( callee );
    if ( builtin ) {
        return builtin.evaluate( callee, args );
    }
    const size = _VECTOR_CONSTRUCTORS[callee];
    if ( size ) {
        return _constructVector( callee, size, args );
    }
    throw new Error( `unsupported function '${callee}'` );
}


/**
 * Styling「Vector」のコンストラクタ (GLSL と同じ規則)。数値 1 つは全成分に、
 * 大きいベクトル 1 つは切り詰め、複数の引数は成分を並べてちょうど成分数になるものだけ。
 */
function _constructVector( name: string, size: number, args: unknown[] ): _Vector
{
    const invalid = (): Error => new Error( `invalid arguments to '${name}' (got ${args.map( _typeName ).join( ", " )})` );
    if ( args.length === 1 ) {
        const x = args[0];
        if ( typeof x === "number" ) {
            return _vec( new Array<number>( size ).fill( x ) );
        }
        if ( _isVector( x ) && x.length >= size ) {
            return _vec( x.slice( 0, size ) );
        }
        throw invalid();
    }
    const components: number[] = [];
    for ( const a of args ) {
        if ( typeof a === "number" ) {
            components.push( a );
        }
        else if ( _isVector( a ) ) {
            components.push( ...a );
        }
        else {
            throw invalid();
        }
    }
    if ( components.length !== size ) {
        throw invalid();
    }
    return _vec( components );
}


/**
 * 引数の数と型を仕様のシグネチャ (Styling「Color」「RegExp」) と照らす。先頭 `required` 個より後ろは省略できる。
 * 型は typeof で比べ、数値の文字列などを変換しない (Type conversions)。
 */
function _expectArguments( name: string, args: unknown[], types: string[], required: number = types.length ): void
{
    if ( args.length < required || args.length > types.length || args.some( ( a, i ) => typeof a !== types[i] ) ) {
        throw new Error( `invalid arguments to '${name}' (got ${args.map( _typeName ).join( ", " ) || "none"}; expects ${types.join( ", " )})` );
    }
}


// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _evaluateMethod( target: any, method: string, args: unknown[] ): unknown
{
    if ( target instanceof RegExp && ( method === "test" || method === "exec" ) ) {
        _expectArguments( method, args, [ "string" ] );
        const input = _checkRegExpInput( target, args[0] as string );
        if ( method === "test" ) {
            return target.test( input );
        }
        const m = target.exec( input );
        // Styling「RegExp」は最初の捕獲文字列を返す。捕獲が無い・任意の群が一致しないときは undefined
        return m ? m[1] : null;
    }
    // Styling「Vector usage」「RegExp」: toString はベクトルと RegExp だけが持つ
    if ( method === "toString" && ( target instanceof RegExp || _isVector( target ) ) ) {
        _expectArguments( method, args, [] );
        return _toString( target );
    }
    throw new Error( `unsupported method '.${method}()'` );
}


interface _Builtin {
    arity: number;
    evaluate: ( name: string, args: unknown[] ) => unknown;
}


/**
 * vec2 / vec3 / vec4 (色を含む) の印。Styling「Types」はベクトルと Array を別の型とし、
 * 算術・成分名・文字列化が違うので、プロパティ由来の数値配列と区別する。列挙されない印なので
 * 外からは number[] (Vector4) に見える。
 */
const _VECTOR_MARK = Symbol( "Tiles3DStyleExpression.vector" );

type _Vector = number[] & { [_VECTOR_MARK]: true };


function _vec( components: number[] ): _Vector
{
    Object.defineProperty( components, _VECTOR_MARK, { value: true } );
    return components as _Vector;
}


function _isVector( v: unknown ): v is _Vector
{
    return Array.isArray( v ) && ( v as Partial<_Vector> )[_VECTOR_MARK] === true;
}


/**
 * `components` に vec2 / vec3 / vec4 の印を付けて返す (配列そのものに付ける)。
 * 式のプロパティ値に渡す Batch Table と EXT_structural_metadata の VEC の値をベクトル型にする。
 *
 * @internal
 */
export function styleVector( components: number[] ): number[]
{
    return _vec( components );
}


/**
 * `v` が式のベクトル型 (vec2 / vec3 / vec4、色を含む) か。印の付いていない配列は Array。
 *
 * @internal
 */
export function isStyleVector( v: unknown ): v is number[]
{
    return _isVector( v );
}


/** 構文木の深さ。評価は再帰なので、再帰せずに数える */
function _treeDepth( root: Tiles3DStyleExpression.Node ): number
{
    let max = 0;
    const stack: [ Tiles3DStyleExpression.Node, number ][] = [ [ root, 1 ] ];
    while ( stack.length > 0 ) {
        const [ node, depth ] = stack.pop() as [ Tiles3DStyleExpression.Node, number ];
        max = Math.max( max, depth );
        for ( const child of _children( node ) ) {
            stack.push( [ child, depth + 1 ] );
        }
    }
    return max;
}


function _children( node: Tiles3DStyleExpression.Node ): Tiles3DStyleExpression.Node[]
{
    switch ( node.kind ) {
    case "literal":
    case "property":    return [];
    case "member":      return [ node.target, node.key ];
    case "array":       return node.elements;
    case "template":    return node.parts;
    case "unary":       return [ node.operand ];
    case "binary":
    case "logical":     return [ node.left, node.right ];
    case "conditional": return [ node.test, node.consequent, node.alternate ];
    case "call":        return node.args;
    case "method":      return [ node.target, ...node.args ];
    }
}


/**
 * 式の値を、利用者へ渡す形にする ({@link mapray.Tiles3DStyle.Value})。
 *
 * ベクトル (色を含む) は印を外した数値の配列の複製にし、配列の中も同じにする。`RegExp` は複製する
 * (評価で使い回すキャッシュと `lastIndex` を共有しないため)。
 * 内部ではベクトルを印付きの配列で表すが、その形は公開の約束にしない。
 *
 * @internal
 */
export function toPublicStyleValue( value: unknown ): unknown
{
    if ( Array.isArray( value ) ) {
        return value.map( toPublicStyleValue );
    }
    if ( value instanceof RegExp ) {
        const copy = new RegExp( value.source, value.flags );
        // 複製を式に渡し直しても、照合する文字列の長さの上限は元と同じ
        const limit = _regexp_input_limits.get( value );
        if ( limit !== undefined ) {
            _regexp_input_limits.set( copy, limit );
        }
        return copy;
    }
    return value;
}


function _invalidArguments( name: string ): Error
{
    return new Error( `invalid arguments to '${name}' (expects numbers or vec2/vec3/vec4 of the same size)` );
}


/**
 * 仕様のシグネチャ `f(x : T, y : T, ...)` (T は Number か同じ大きさの vec) を成分ごとに評価する。
 * `scalar_ok` の位置は vec のときにも Number を受ける (min(vec, Number) など)。
 * Number でも vec でもない引数は変換せずにエラーにする (Type conversions)。
 */
function _componentWise( name: string, args: unknown[], scalar_ok: boolean[], fn: ( ...v: number[] ) => number ): unknown
{
    const x = args[0];
    if ( !_isVector( x ) ) {
        if ( !args.every( a => typeof a === "number" ) ) {
            throw _invalidArguments( name );
        }
        return fn( ...args );
    }
    const vectors = args.map( ( a, i ) => {
        if ( i === 0 ) {
            return x;
        }
        if ( _isVector( a ) && a.length === x.length ) {
            return a;
        }
        if ( scalar_ok[i] && typeof a === "number" ) {
            return undefined;
        }
        throw _invalidArguments( name );
    } );
    return _vec( x.map( ( _v, c ) => fn( ...args.map( ( a, i ) => vectors[i]?.[c] ?? a as number ) ) ) );
}


/** 引数の成分の並び。Number は 1 成分として扱う (length / dot などスカラーを返す関数用)。 */
function _components( name: string, v: unknown ): number[]
{
    if ( _isVector( v ) ) {
        return v;
    }
    if ( typeof v !== "number" ) {
        throw _invalidArguments( name );
    }
    return [ v ];
}


function _sameSize( name: string, x: unknown, y: unknown ): [ number[], number[] ]
{
    const a = _components( name, x );
    const b = _components( name, y );
    if ( a.length !== b.length || _isVector( x ) !== _isVector( y ) ) {
        throw _invalidArguments( name );
    }
    return [ a, b ];
}


function _number( name: string, v: unknown ): number
{
    if ( typeof v !== "number" ) {
        throw new Error( `invalid arguments to '${name}' (expects a number)` );
    }
    return v;
}


function _unary( fn: ( x: number ) => number ): _Builtin
{
    return { arity: 1, evaluate: ( name, args ) => _componentWise( name, args, [ false ], fn ) };
}


const _BUILTINS = new Map<string, _Builtin>( [
    // Styling「Number」: 引数は Number だけ (数値の文字列などを変換しない)
    [ "isNaN",    { arity: 1, evaluate: ( name, args ) => Number.isNaN( _number( name, args[0] ) ) } ],
    [ "isFinite", { arity: 1, evaluate: ( name, args ) => Number.isFinite( _number( name, args[0] ) ) } ],
    [ "abs",     _unary( Math.abs ) ],
    [ "sqrt",    _unary( Math.sqrt ) ],
    [ "cos",     _unary( Math.cos ) ],
    [ "sin",     _unary( Math.sin ) ],
    [ "tan",     _unary( Math.tan ) ],
    [ "acos",    _unary( Math.acos ) ],
    [ "asin",    _unary( Math.asin ) ],
    [ "atan",    _unary( Math.atan ) ],
    [ "radians", _unary( x => x * Math.PI / 180 ) ],
    [ "degrees", _unary( x => x * 180 / Math.PI ) ],
    [ "sign",    _unary( Math.sign ) ],
    [ "floor",   _unary( Math.floor ) ],
    [ "ceil",    _unary( Math.ceil ) ],
    [ "round",   _unary( Math.round ) ],
    [ "exp",     _unary( Math.exp ) ],
    [ "log",     _unary( Math.log ) ],
    [ "exp2",    _unary( x => Math.pow( 2, x ) ) ],
    [ "log2",    _unary( Math.log2 ) ],
    [ "fract",   _unary( x => x - Math.floor( x ) ) ],
    [ "atan2",   { arity: 2, evaluate: ( name, args ) => _componentWise( name, args, [ false, false ], Math.atan2 ) } ],
    [ "pow",     { arity: 2, evaluate: ( name, args ) => _componentWise( name, args, [ false, false ], Math.pow ) } ],
    [ "min",     { arity: 2, evaluate: ( name, args ) => _componentWise( name, args, [ false, true ], Math.min ) } ],
    [ "max",     { arity: 2, evaluate: ( name, args ) => _componentWise( name, args, [ false, true ], Math.max ) } ],
    [ "clamp",   { arity: 3, evaluate: ( name, args ) => _clamp( name, args ) } ],
    [ "mix",     { arity: 3, evaluate: ( name, args ) => _componentWise( name, args, [ false, false, true ], _mix ) } ],
    [ "length",    { arity: 1, evaluate: ( name, args ) => _length( name, args[0] ) } ],
    [ "distance",  { arity: 2, evaluate: ( name, args ) => _distance( name, args[0], args[1] ) } ],
    [ "normalize", { arity: 1, evaluate: ( name, args ) => _normalize( name, args[0] ) } ],
    [ "dot",       { arity: 2, evaluate: ( name, args ) => _dot( name, args[0], args[1] ) } ],
    [ "cross",     { arity: 2, evaluate: ( name, args ) => _cross( name, args[0], args[1] ) } ],
] );


/** clamp(x, min, max): min と max は両方 vec か両方 Number (仕様のシグネチャは混在を挙げていない)。 */
function _clamp( name: string, args: unknown[] ): unknown
{
    if ( _isVector( args[0] ) && _isVector( args[1] ) !== _isVector( args[2] ) ) {
        throw _invalidArguments( name );
    }
    return _componentWise( name, args, [ false, true, true ], ( x, lo, hi ) => Math.min( Math.max( x, lo ), hi ) );
}


function _mix( x: number, y: number, a: number ): number
{
    return x * ( 1 - a ) + y * a;
}


/** 仕様: Number には x をそのまま返す ("If x is a number, length returns x")。 */
function _length( name: string, x: unknown ): number
{
    if ( !_isVector( x ) ) {
        return _components( name, x )[0];
    }
    return Math.sqrt( x.reduce( ( s, v ) => s + v * v, 0 ) );
}


/** 仕様: length(x - y)。 */
function _distance( name: string, x: unknown, y: unknown ): number
{
    const [ a, b ] = _sameSize( name, x, y );
    if ( !_isVector( x ) ) {
        return a[0] - b[0];
    }
    return Math.sqrt( a.reduce( ( s, v, i ) => s + ( v - b[i] ) * ( v - b[i] ), 0 ) );
}


/** 仕様: Number には 1.0 を返す ("When x is a number, normalize returns 1.0")。NaN は NaN のまま。 */
function _normalize( name: string, x: unknown ): unknown
{
    if ( !_isVector( x ) ) {
        return Number.isNaN( _components( name, x )[0] ) ? NaN : 1;
    }
    const len = _length( name, x );
    return _vec( x.map( v => v / len ) );
}


function _dot( name: string, x: unknown, y: unknown ): number
{
    const [ a, b ] = _sameSize( name, x, y );
    return a.reduce( ( s, v, i ) => s + v * b[i], 0 );
}


/** 仕様: vec3 だけを受ける。 */
function _cross( name: string, x: unknown, y: unknown ): _Vector
{
    if ( !_isVector( x ) || !_isVector( y ) || x.length !== 3 || y.length !== 3 ) {
        throw new Error( `invalid arguments to '${name}' (expects two vec3)` );
    }
    return _vec( [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
    ] );
}


function _rgba( r: number, g: number, b: number, a: number ): _Vector
{
    return _vec( [ r / 255, g / 255, b / 255, a ] );
}


function _colorFromName( name: string, alpha?: number ): _Vector
{
    const a = alpha === undefined ? 1 : alpha;
    const s = name.trim();

    if ( s[0] === "#" ) {
        return _hex( s, alpha );
    }
    // CSS3 Color 4.2.3: transparent は rgba(0,0,0,0)
    if ( s.toLowerCase() === "transparent" ) {
        return _vec( [ 0, 0, 0, alpha ?? 0 ] );
    }
    // 色名はタイルのデータからも来る (`color(${name})`)。`constructor` 等の継承プロパティを色にしない
    const named = _NAMED_COLOR_MAP.get( s.toLowerCase() );
    if ( named ) {
        return _vec( [ named[0] / 255, named[1] / 255, named[2] / 255, a ] );
    }
    const functional = _CSS_FUNCTION.exec( s );
    if ( functional ) {
        const [ , fn, inner ] = functional;
        const c = _cssFunctionalColor( fn.toLowerCase(), inner.split( "," ).map( v => v.trim() ) );
        if ( !c ) {
            throw new Error( `invalid CSS color '${name}'` );
        }
        c[3] = alpha ?? c[3];
        return c;
    }
    throw new Error( `unknown color '${name}'` );
}


// CSS3 Color 4.2: 関数名は ASCII 大文字小文字を区別せず、`(` の前に空白は置けない
const _CSS_FUNCTION = /^(rgba?|hsla?)\(([\s\S]*)\)$/i;
const _CSS_INTEGER = /^[+-]?[0-9]+$/;
const _CSS_NUMBER = /^[+-]?([0-9]+|[0-9]*\.[0-9]+)$/;
const _CSS_PERCENTAGE = /^[+-]?([0-9]+|[0-9]*\.[0-9]+)%$/;


function _clamp01( v: number ): number
{
    return Math.min( Math.max( v, 0 ), 1 );
}


/**
 * CSS3 Color 4.2.1〜4.2.5 の関数表記。rgb は 3 つとも整数か 3 つとも百分率、hsl の彩度・明度は百分率。
 * 範囲外は CSS3 のとおり切り詰める (rgb(300,0,0) → 255、alpha は 0..1、色相は 360 で折り返す)。不正なら undefined。
 */
function _cssFunctionalColor( fn: string, args: string[] ): _Vector | undefined
{
    const with_alpha = fn.length === 4;
    if ( args.length !== ( with_alpha ? 4 : 3 ) ) {
        return undefined;
    }
    const alpha_src = with_alpha ? args[3] : undefined;
    if ( alpha_src !== undefined && !_CSS_NUMBER.test( alpha_src ) ) {
        return undefined;
    }
    const alpha = alpha_src === undefined ? 1 : _clamp01( parseFloat( alpha_src ) );
    const rgb = args.slice( 0, 3 );

    if ( fn.startsWith( "rgb" ) ) {
        if ( rgb.every( v => _CSS_INTEGER.test( v ) ) ) {
            const [ r, g, b ] = rgb.map( v => Math.min( Math.max( parseInt( v, 10 ), 0 ), 255 ) );
            return _rgba( r, g, b, alpha );
        }
        if ( rgb.every( v => _CSS_PERCENTAGE.test( v ) ) ) {
            const [ r, g, b ] = rgb.map( v => _clamp01( parseFloat( v ) / 100 ) );
            return _vec( [ r, g, b, alpha ] );
        }
        return undefined;
    }
    if ( !_CSS_NUMBER.test( rgb[0] ) || !_CSS_PERCENTAGE.test( rgb[1] ) || !_CSS_PERCENTAGE.test( rgb[2] ) ) {
        return undefined;
    }
    const hue = ( ( parseFloat( rgb[0] ) % 360 ) + 360 ) % 360;
    return _hsla( hue / 360, _clamp01( parseFloat( rgb[1] ) / 100 ), _clamp01( parseFloat( rgb[2] ) / 100 ), alpha );
}


function _hex( s: string, alpha: number | undefined ): _Vector
{
    let hex = s.slice( 1 );
    if ( hex.length === 3 || hex.length === 4 ) {
        hex = hex.replace( /./g, c => c + c );
    }
    if ( ( hex.length !== 6 && hex.length !== 8 ) || !/^[0-9a-fA-F]+$/.test( hex ) ) {
        throw new Error( `invalid hex color '${s}'` );
    }
    const r = parseInt( hex.slice( 0, 2 ), 16 );
    const g = parseInt( hex.slice( 2, 4 ), 16 );
    const b = parseInt( hex.slice( 4, 6 ), 16 );
    // 第 2 引数の alpha は # の alpha より優先する
    const a = alpha ?? ( hex.length === 8 ? parseInt( hex.slice( 6, 8 ), 16 ) / 255 : 1 );
    return _rgba( r, g, b, a );
}


function _hsla( h: number, s: number, l: number, a: number ): _Vector
{
    // h, s, l は 0..1
    if ( s === 0 ) {
        return _vec( [ l, l, l, a ] );
    }
    // 範囲外の色相は CSS の hsl() と同じく 1 周ごとに折り返す (hue2rgb は ±1 を 1 回しか戻さない)。
    // ( h % 1 + 1 ) % 1 は 0..1 の h でも 1 を足した丸めで値が変わるので floor で引く
    h -= Math.floor( h );
    const q = l < 0.5 ? l * ( 1 + s ) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = ( t: number ): number => {
        if ( t < 0 ) t += 1;
        if ( t > 1 ) t -= 1;
        if ( t < 1 / 6 ) return p + ( q - p ) * 6 * t;
        if ( t < 1 / 2 ) return q;
        if ( t < 2 / 3 ) return p + ( q - p ) * ( 2 / 3 - t ) * 6;
        return p;
    };
    return _vec( [ hue2rgb( h + 1 / 3 ), hue2rgb( h ), hue2rgb( h - 1 / 3 ), a ] );
}


/**
 * CSS Color Module Level 4 の名前付き色 (0..255)。未知の名前はエラー。hex は常に可。
 */
const _NAMED_COLORS: Record<string, [number, number, number]> = {
    "aliceblue":            [ 240, 248, 255 ],
    "antiquewhite":         [ 250, 235, 215 ],
    "aqua":                 [ 0, 255, 255 ],
    "aquamarine":           [ 127, 255, 212 ],
    "azure":                [ 240, 255, 255 ],
    "beige":                [ 245, 245, 220 ],
    "bisque":               [ 255, 228, 196 ],
    "black":                [ 0, 0, 0 ],
    "blanchedalmond":       [ 255, 235, 205 ],
    "blue":                 [ 0, 0, 255 ],
    "blueviolet":           [ 138, 43, 226 ],
    "brown":                [ 165, 42, 42 ],
    "burlywood":            [ 222, 184, 135 ],
    "cadetblue":            [ 95, 158, 160 ],
    "chartreuse":           [ 127, 255, 0 ],
    "chocolate":            [ 210, 105, 30 ],
    "coral":                [ 255, 127, 80 ],
    "cornflowerblue":       [ 100, 149, 237 ],
    "cornsilk":             [ 255, 248, 220 ],
    "crimson":              [ 220, 20, 60 ],
    "cyan":                 [ 0, 255, 255 ],
    "darkblue":             [ 0, 0, 139 ],
    "darkcyan":             [ 0, 139, 139 ],
    "darkgoldenrod":        [ 184, 134, 11 ],
    "darkgray":             [ 169, 169, 169 ],
    "darkgreen":            [ 0, 100, 0 ],
    "darkgrey":             [ 169, 169, 169 ],
    "darkkhaki":            [ 189, 183, 107 ],
    "darkmagenta":          [ 139, 0, 139 ],
    "darkolivegreen":       [ 85, 107, 47 ],
    "darkorange":           [ 255, 140, 0 ],
    "darkorchid":           [ 153, 50, 204 ],
    "darkred":              [ 139, 0, 0 ],
    "darksalmon":           [ 233, 150, 122 ],
    "darkseagreen":         [ 143, 188, 143 ],
    "darkslateblue":        [ 72, 61, 139 ],
    "darkslategray":        [ 47, 79, 79 ],
    "darkslategrey":        [ 47, 79, 79 ],
    "darkturquoise":        [ 0, 206, 209 ],
    "darkviolet":           [ 148, 0, 211 ],
    "deeppink":             [ 255, 20, 147 ],
    "deepskyblue":          [ 0, 191, 255 ],
    "dimgray":              [ 105, 105, 105 ],
    "dimgrey":              [ 105, 105, 105 ],
    "dodgerblue":           [ 30, 144, 255 ],
    "firebrick":            [ 178, 34, 34 ],
    "floralwhite":          [ 255, 250, 240 ],
    "forestgreen":          [ 34, 139, 34 ],
    "fuchsia":              [ 255, 0, 255 ],
    "gainsboro":            [ 220, 220, 220 ],
    "ghostwhite":           [ 248, 248, 255 ],
    "gold":                 [ 255, 215, 0 ],
    "goldenrod":            [ 218, 165, 32 ],
    "gray":                 [ 128, 128, 128 ],
    "green":                [ 0, 128, 0 ],
    "greenyellow":          [ 173, 255, 47 ],
    "grey":                 [ 128, 128, 128 ],
    "honeydew":             [ 240, 255, 240 ],
    "hotpink":              [ 255, 105, 180 ],
    "indianred":            [ 205, 92, 92 ],
    "indigo":               [ 75, 0, 130 ],
    "ivory":                [ 255, 255, 240 ],
    "khaki":                [ 240, 230, 140 ],
    "lavender":             [ 230, 230, 250 ],
    "lavenderblush":        [ 255, 240, 245 ],
    "lawngreen":            [ 124, 252, 0 ],
    "lemonchiffon":         [ 255, 250, 205 ],
    "lightblue":            [ 173, 216, 230 ],
    "lightcoral":           [ 240, 128, 128 ],
    "lightcyan":            [ 224, 255, 255 ],
    "lightgoldenrodyellow": [ 250, 250, 210 ],
    "lightgray":            [ 211, 211, 211 ],
    "lightgreen":           [ 144, 238, 144 ],
    "lightgrey":            [ 211, 211, 211 ],
    "lightpink":            [ 255, 182, 193 ],
    "lightsalmon":          [ 255, 160, 122 ],
    "lightseagreen":        [ 32, 178, 170 ],
    "lightskyblue":         [ 135, 206, 250 ],
    "lightslategray":       [ 119, 136, 153 ],
    "lightslategrey":       [ 119, 136, 153 ],
    "lightsteelblue":       [ 176, 196, 222 ],
    "lightyellow":          [ 255, 255, 224 ],
    "lime":                 [ 0, 255, 0 ],
    "limegreen":            [ 50, 205, 50 ],
    "linen":                [ 250, 240, 230 ],
    "magenta":              [ 255, 0, 255 ],
    "maroon":               [ 128, 0, 0 ],
    "mediumaquamarine":     [ 102, 205, 170 ],
    "mediumblue":           [ 0, 0, 205 ],
    "mediumorchid":         [ 186, 85, 211 ],
    "mediumpurple":         [ 147, 112, 219 ],
    "mediumseagreen":       [ 60, 179, 113 ],
    "mediumslateblue":      [ 123, 104, 238 ],
    "mediumspringgreen":    [ 0, 250, 154 ],
    "mediumturquoise":      [ 72, 209, 204 ],
    "mediumvioletred":      [ 199, 21, 133 ],
    "midnightblue":         [ 25, 25, 112 ],
    "mintcream":            [ 245, 255, 250 ],
    "mistyrose":            [ 255, 228, 225 ],
    "moccasin":             [ 255, 228, 181 ],
    "navajowhite":          [ 255, 222, 173 ],
    "navy":                 [ 0, 0, 128 ],
    "oldlace":              [ 253, 245, 230 ],
    "olive":                [ 128, 128, 0 ],
    "olivedrab":            [ 107, 142, 35 ],
    "orange":               [ 255, 165, 0 ],
    "orangered":            [ 255, 69, 0 ],
    "orchid":               [ 218, 112, 214 ],
    "palegoldenrod":        [ 238, 232, 170 ],
    "palegreen":            [ 152, 251, 152 ],
    "paleturquoise":        [ 175, 238, 238 ],
    "palevioletred":        [ 219, 112, 147 ],
    "papayawhip":           [ 255, 239, 213 ],
    "peachpuff":            [ 255, 218, 185 ],
    "peru":                 [ 205, 133, 63 ],
    "pink":                 [ 255, 192, 203 ],
    "plum":                 [ 221, 160, 221 ],
    "powderblue":           [ 176, 224, 230 ],
    "purple":               [ 128, 0, 128 ],
    "rebeccapurple":        [ 102, 51, 153 ],
    "red":                  [ 255, 0, 0 ],
    "rosybrown":            [ 188, 143, 143 ],
    "royalblue":            [ 65, 105, 225 ],
    "saddlebrown":          [ 139, 69, 19 ],
    "salmon":               [ 250, 128, 114 ],
    "sandybrown":           [ 244, 164, 96 ],
    "seagreen":             [ 46, 139, 87 ],
    "seashell":             [ 255, 245, 238 ],
    "sienna":               [ 160, 82, 45 ],
    "silver":               [ 192, 192, 192 ],
    "skyblue":              [ 135, 206, 235 ],
    "slateblue":            [ 106, 90, 205 ],
    "slategray":            [ 112, 128, 144 ],
    "slategrey":            [ 112, 128, 144 ],
    "snow":                 [ 255, 250, 250 ],
    "springgreen":          [ 0, 255, 127 ],
    "steelblue":            [ 70, 130, 180 ],
    "tan":                  [ 210, 180, 140 ],
    "teal":                 [ 0, 128, 128 ],
    "thistle":              [ 216, 191, 216 ],
    "tomato":               [ 255, 99, 71 ],
    "turquoise":            [ 64, 224, 208 ],
    "violet":               [ 238, 130, 238 ],
    "wheat":                [ 245, 222, 179 ],
    "white":                [ 255, 255, 255 ],
    "whitesmoke":           [ 245, 245, 245 ],
    "yellow":               [ 255, 255, 0 ],
    "yellowgreen":          [ 154, 205, 50 ],
};


// 通常のオブジェクトを引くと `constructor` 等の継承プロパティが当たるので Map にする
const _NAMED_COLOR_MAP = new Map( Object.entries( _NAMED_COLORS ) );



export default Tiles3DStyleExpression;
