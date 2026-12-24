// @ts-check
const js = require("@eslint/js");
const tsPlugin = require("@typescript-eslint/eslint-plugin");
const tsParser = require("@typescript-eslint/parser");
const globals = require("globals");

/** @type {import("eslint").Linter.Config[]} */
module.exports = [
    js.configs.recommended,
    // TS の namespace+class 宣言合成等、JS の基礎ルールが誤検知する箇所を無効化する
    tsPlugin.configs["flat/eslint-recommended"],
    {
        files: ["src/**/*.ts", "src/**/*.js"],
        languageOptions: {
            parser: tsParser,
            parserOptions: {
                project: "./tsconfig.json",
                tsconfigRootDir: __dirname,
            },
            globals: {
                ...globals.browser,
                ...globals.node,
                ...globals.es2015,
            },
        },
        plugins: {
            "@typescript-eslint": tsPlugin,
        },
        rules: {
            ...tsPlugin.configs["recommended-type-checked"].rules,
            '@typescript-eslint/adjacent-overload-signatures': 1,
            '@typescript-eslint/no-non-null-assertion': 1,

            // 0: 無効 1:warning 2:error

            // 潜在的不具合検出など(error)
            'no-var': 1, // varを使わずletかconstにすべき // @ToDo: 2
            'prefer-const': 1, // 再代入しない変数はconstにすべき // @ToDo: 2
            'no-dupe-class-members': 0, // class member名の重複 static memberで `static` で改行していると誤検知するのと overload も許容されなくなる
            'no-prototype-builtins': 1, // Object.hasOwnPropertiesなどを使うべきでない // @ToDo: 2
            'no-cond-assign': 1, // if内部での代入 // @ToDo: 2
            '@typescript-eslint/no-deprecated': 1, // 非推奨の API を使っている箇所を出す
            'no-unused-labels': 1, // 未使用のラベル // @ToDo: 2
            'no-this-before-super': 2, // super() を呼び出す前に this または super を使わないこと
            '@typescript-eslint/prefer-nullish-coalescing': 1, // || ではなく ?? を使う // @ToDo: 2

            '@typescript-eslint/unbound-method': 1, // bindせずにmethodを変数へ代入禁止 // @ToDo: 2
            '@typescript-eslint/no-unsafe-argument': 1, // anyや型違いの使用禁止 // @ToDo: 2
            '@typescript-eslint/no-unsafe-return': 1, // anyや型違いの使用禁止 // @ToDo: 2
            '@typescript-eslint/no-unsafe-assignment': 1, // anyや型違いの使用禁止 // @ToDo: 2
            '@typescript-eslint/no-unsafe-member-access': 1, // anyや型違いの使用禁止 // @ToDo: 2
            '@typescript-eslint/no-unsafe-call': 1, // anyや型違いの使用禁止 // @ToDo: 2
            '@typescript-eslint/require-await': 1, // promiseは待つ
            '@typescript-eslint/no-floating-promises': 1, // 処理されないpromise禁止
            '@typescript-eslint/await-thenable': 1, // promise以外をawait禁止 // @ToDo: 2
            '@typescript-eslint/no-unnecessary-type-assertion': 1, // 不要な型Assertion禁止
            '@typescript-eslint/no-loss-of-precision': 1, // 精度の低下する代入等禁止
            'no-duplicate-imports': 1, // ひとつのモジュールにはひとつのimport文を使用する
            'no-extra-boolean-cast': 1, // 不要なbooleanのキャストをしない
            'no-floating-decimal': 1, // 浮動小数点数のゼロ省略は禁止

            'no-inner-declarations': 0, // namespace内部のみでの宣言禁止
            'no-empty': 1, // 空block
            'no-constant-condition': 0, // while (true) などの禁止
            'no-lonely-if': 1, // else 内に 単独の if文 は書いてはいけない // @ToDo: 2
            'no-negated-condition': 0, // else句を持つ if文 は 否定構文 で記述しないこと
            'consistent-this': [1, "self"], // this を代入できるのは self だけ // @ToDo: 2
            '@typescript-eslint/ban-ts-comment': 0, // @ts-ignore等の禁止
            '@typescript-eslint/no-namespace': 0, // namespace禁止
            '@typescript-eslint/restrict-plus-operands': 0, // 数値以外の`+`使用の禁止
            '@typescript-eslint/no-empty-function': 0, //空関数禁止
            '@typescript-eslint/no-inferrable-types': 0, // 初期値代入などで確定する型の型定義禁止
            '@typescript-eslint/no-array-constructor': 1, // `Array()` でなく `[]` を使うべき
            '@typescript-eslint/no-this-alias': 0, // this を変数に代入禁止
            '@typescript-eslint/no-empty-interface': 0, // 空Interface禁止

            // format指定(error)
            'eol-last': 2, // ファイルの末尾は必ず改行とする
            'no-trailing-spaces': 1, // 行末に不要な空白を残さない
            'no-irregular-whitespace': 1, // イレギュラーな空白は禁止
            'no-tabs': 2, // tab禁止
            'linebreak-style': [2, "unix"], // 改行文字を \n とする

            // format指定(warning)
            'indent': [1, 4, // インデント
                {
                    'SwitchCase': 1,
                    'MemberExpression': 'off', // メソッドチェインのインデント設定 "off"は指定なし
                    "flatTernaryExpressions": true, // 入れ子の3項演算子でインデントを入れない
                    "ignoredNodes": [ // インデントチェックしない項目
                    ],
                }
            ],
            'semi': [1, "always"], // セミコロンを強制する
            "quotes": [1, "double"], // ダブルクオートとする
            '@typescript-eslint/naming-convention': [ // private member を `_` で始める
                1,
                {
                    selector: ['memberLike'],
                    modifiers: ['private'],
                    format: ['snake_case', 'camelCase'],
                    prefix: ['_']
                }
            ],
            'comma-spacing': 1, // コンマの後ろにスペース
            'comma-style': 1, // コンマスタイル
            'brace-style': 0, // ブレーススタイル (if,forなどの構文は適用したいが、関数名は適用したくないため有効にできない)
            'space-in-parens': 0, // () 内にスペースがあってもなくても良い
            'space-before-blocks': [1, 'always'], // {} 前後にスペース
            'computed-property-spacing': [1, "never"], // [] 前後にスペースを入れない
            'semi-spacing': 1, // セミコロンの後にはスペースが必要。また、セミコロン前のスペースは不要
            'block-spacing': 1, // ブロックの内側にスペースを入れる
            'space-before-function-paren': [1, 'never'], // 関数名と()の間にスペース禁止
            'func-call-spacing': [1, 'never'], // 関数呼び出し時の関数名と()の間にスペース禁止
            'keyword-spacing': [ // キーワード(`if` `switch` など)前後にスペース
                1,
                {
                    before: true,
                    after: true,
                }
            ],
            '@typescript-eslint/no-unused-vars': [ 1, { 'argsIgnorePattern': '^_' } ], // 未使用引数は `_` で始まるものは許容

            // 既存コードに違反が残るため warning にしている (CI は error 0 のみ見る)
            '@typescript-eslint/no-explicit-any': 1,
            '@typescript-eslint/no-unsafe-enum-comparison': 1,
            'no-useless-assignment': 1,
            '@typescript-eslint/no-empty-object-type': 1,
            '@typescript-eslint/no-base-to-string': 1,
            '@typescript-eslint/no-wrapper-object-types': 1,
            '@typescript-eslint/no-redundant-type-constituents': 1,
            '@typescript-eslint/prefer-promise-reject-errors': 1,
            'no-loss-of-precision': 1,
            '@typescript-eslint/no-for-in-array': 1,
            'preserve-caught-error': 1,
            'no-control-regex': 1,
            '@typescript-eslint/only-throw-error': 1,
            '@typescript-eslint/restrict-template-expressions': 1,
            'no-useless-escape': 1,
            '@typescript-eslint/no-array-delete': 1,
            '@typescript-eslint/no-unused-expressions': 1,
        },
    },
    {
        ignores: ["dist/**", "src/wasm/**", "src/worker/dist/**"],
    },
];
