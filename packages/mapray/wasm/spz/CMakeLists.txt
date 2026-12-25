# 3.18: FetchContent_MakeAvailable が SOURCE_SUBDIR を見る
cmake_minimum_required(VERSION 3.18)

# 展開したファイルの時刻を展開した時刻にする (3.24 からのポリシー。古い CMake では既定のまま)
if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

project(spz C CXX)

set(CMAKE_CXX_STANDARD 17)          # C++ 17
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)       # GNU 拡張を禁止

# spz と Zstandard のソースを固定した版で取り込む。
# SOURCE_SUBDIR に無いディレクトリを指定して、上流の CMakeLists.txt は使わない
# (Emscripten では上流の wasm のターゲットが有効になり、ソースのディレクトリに書き込む)。
include(FetchContent)
# spz はリリースのファイルが無い。GitHub が自動で作るアーカイブは圧縮が変わるとハッシュが変わるので、git の commit で固定する
FetchContent_Declare(spz_src
  GIT_REPOSITORY https://github.com/nianticlabs/spz.git
  GIT_TAG        d5abdee9b37c426a0b66b961c3d43b5857a24f4f
  SOURCE_SUBDIR  no-cmake
)
FetchContent_Declare(zstd_src
  URL https://github.com/facebook/zstd/releases/download/v1.5.6/zstd-1.5.6.tar.gz
  URL_HASH SHA256=8c29e06cf42aacc1eafc4077ae2ec6c6fcb96a626157e0593d5e82a34fd403c1
  SOURCE_SUBDIR no-cmake
)
FetchContent_MakeAvailable(spz_src zstd_src)

set(spz_dir  "${spz_src_SOURCE_DIR}")
set(zstd_dir "${zstd_src_SOURCE_DIR}/lib")

# メインターゲットのソースファイル
set(main_target_src
  spz.cpp
  "${spz_dir}/src/cc/load-spz.cc"
  "${spz_dir}/src/cc/splat-c-types.cc"
  "${spz_dir}/src/cc/splat-types.cc"
  "${spz_dir}/src/cc/zstd-batch.cc"
  "${spz_dir}/src/emscripten/chunked-unpack.cc"
  # 拡張: 座標系の拡張を持つファイルを正しい向きで展開するのに要る
  "${spz_dir}/extensions/cc/splat-extensions.cc"
  "${spz_dir}/extensions/cc/safe-orbit-camera-adobe.cc"
  "${spz_dir}/extensions/cc/coordinate-system-adobe.cc"
  "${spz_dir}/extensions/cc/georeference-niantic.cc"
  "${spz_dir}/extensions/cc/custom-attribute-niantic.cc"
  "${spz_dir}/extensions/cc/extension-frames.cc"
  "${spz_dir}/extensions/cc/quantized-planes.cc"
)

file(GLOB zstd_src
  "${zstd_dir}/common/*.c"
  "${zstd_dir}/compress/*.c"
  "${zstd_dir}/decompress/*.c"
)

# 取り込んだソースの __FILE__ に、ビルドしたディレクトリの絶対パスを残さない
# (残ると、ビルドする場所ごとに wasm が変わる)
set(prefix_map_flags "-ffile-prefix-map=${FETCHCONTENT_BASE_DIR}/=")

# コンパイル構成の共通設定
set(cxx_flags_common "--no-entry --emit-symbol-map --use-port=zlib ${prefix_map_flags}")

# Emscripten 共通設定 (-s オプション)
# 詳細は $EMSDK/upstream/emscripten/src/settings.js
set(em_settings_common
  ENVIRONMENT=web,worker  # 実行環境 (splat の読み込みワーカから使う)
  MODULARIZE=1
  EXPORT_ES6=1
  FILESYSTEM=0
  ALLOW_MEMORY_GROWTH=1
  MAXIMUM_MEMORY=4GB
  MEMORY_GROWTH_GEOMETRIC_STEP=0.5  # 1.5 倍単位でメモリー増加 (変更可)
  MEMORY_GROWTH_GEOMETRIC_CAP=0
  EXPORTED_FUNCTIONS='["_malloc","_free"]'
  EXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPF32"]'
  # print: spz は読めなかった理由を標準出力に書く
  INCOMING_MODULE_JS_API='["wasmBinary","locateFile","print"]'
)

# cxx_flags_common に EM 共通設定を追加
foreach(name IN LISTS em_settings_common)
  set(cxx_flags_common "${cxx_flags_common} -s ${name}")
endforeach(name)

set(cxx_flags_common "${cxx_flags_common} -s DISABLE_EXCEPTION_CATCHING=1 -fno-exceptions")

# ツールセットのフラグを設定
set(CMAKE_CXX_FLAGS_RELEASE "-O3 -g1 -flto -mnontrapping-fptoint -DNDEBUG ${cxx_flags_common}")
set(CMAKE_C_FLAGS_RELEASE "-O3 -flto -mnontrapping-fptoint -DNDEBUG ${prefix_map_flags}")
unset(CMAKE_EXE_LINKER_FLAGS_RELEASE)

file(RELATIVE_PATH source_map_dir "${CMAKE_CURRENT_SOURCE_DIR}/.." "${CMAKE_CURRENT_BINARY_DIR}")

set(CMAKE_CXX_FLAGS_DEBUG "-O0 -gsource-map \
-s STACK_OVERFLOW_CHECK=2 \
-s SAFE_HEAP=1 \
--source-map-base='http://localhost:8080/${source_map_dir}/' \
${cxx_flags_common}")
set(CMAKE_C_FLAGS_DEBUG "-O0 -g ${prefix_map_flags}")
unset(CMAKE_EXE_LINKER_FLAGS_DEBUG)

set(main_target ${PROJECT_NAME})
set(basename ${PROJECT_NAME})

add_library(zstd STATIC ${zstd_src})
target_compile_definitions(zstd PRIVATE ZSTD_DISABLE_ASM)

# ターゲットの設定
add_executable(${main_target} ${main_target_src})
target_link_libraries(${main_target} zstd)
target_include_directories(${main_target} PRIVATE
  "${spz_dir}/src/cc"
  "${spz_dir}/src/emscripten"
  "${spz_dir}/extensions/cc"
  "${zstd_dir}"
)
target_compile_definitions(${main_target} PRIVATE SPZ_BUILD_EXTENSIONS)
# 警告は取り込んだソースには出さない
set_source_files_properties(spz.cpp PROPERTIES COMPILE_OPTIONS "-Wall;-Wextra;-pedantic")

# 消去対象を追加
set_property(DIRECTORY APPEND PROPERTY ADDITIONAL_MAKE_CLEAN_FILES
  "${basename}.wasm"
  "${basename}.js.symbols"
  "${basename}.wasm.map"
)

# .wasm を逆アセンブル
add_custom_target(wast DEPENDS "${basename}.wat")
add_custom_command(OUTPUT "${basename}.wat"
  COMMAND "$ENV{EMSDK}/upstream/bin/wasm-dis" "${basename}.wasm" --output="${basename}.wat"
  DEPENDS ${main_target})

# .js と .wasm のインストール
set(CMAKE_INSTALL_PREFIX "../../../src/wasm")
install(TARGETS ${main_target} DESTINATION ".")
install(FILES "${CMAKE_CURRENT_BINARY_DIR}/${basename}.wasm" DESTINATION ".")
