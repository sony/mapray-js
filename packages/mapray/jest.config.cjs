module.exports = {
  "testRegex": "/tests/.*_tests\\.js$",
  "testEnvironment": "jsdom",
  "testEnvironmentOptions": {
  },
  "setupFiles": ["<rootDir>/tests/jest.setup.cjs"],
  "moduleNameMapper": {
    "^localforage/src/localforage\\.js$": "localforage",
    "^mapbox-gl/dist/style-spec/index\\.es\\.js$": "<rootDir>/tests/mocks/mapbox-gl-style-spec.cjs",
    // 本物の LineMaterial は WebGL コンテキストでシェーダーを構築するが、Unit Test には
    // WebGL コンテキストが無いため、dist/es から読み込むエンティティにはこのスタブを渡す。
    "^\\./LineMaterial\\.js$": "<rootDir>/tests/mocks/line-material-stub.cjs"
  },
  "reporters": [
    "default",
    ["jest-html-reporter", {
      "includeConsoleLog": true,
      "includeFailureMsg": true,
      "outputPath": "./tests/report.html"
    }],
    // "jest-stare",
  ],
};

