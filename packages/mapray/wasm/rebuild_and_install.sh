# Rebuild all wasm modules and then place them in ../src/wasm/

rebuild() {
    /bin/mkdir "$1/build.tmp/"
    pushd "$1/build.tmp/"
    emcmake cmake .. -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release
    cmake --build . --target install
    popd
    /bin/rm -f -r "$1/build.tmp/"
}

cd $(dirname $0)
/bin/rm -f "../src/wasm/b3dtile.js" "../src/wasm/b3dtile.wasm"
/bin/rm -f "../src/wasm/sdfield.js" "../src/wasm/sdfield.wasm"
/bin/rm -f "../src/wasm/bc1.js" "../src/wasm/bc1.wasm"
/bin/rm -f "../src/wasm/etc2.js" "../src/wasm/etc2.wasm"
/bin/rm -f "../src/wasm/spz.js" "../src/wasm/spz.wasm"
rebuild "b3dtile"
rebuild "sdfield"
rebuild "bc1"
rebuild "etc2"
rebuild "spz"
