// Provide Node globals that jest-environment-jsdom does not expose by default.
const { TextDecoder, TextEncoder } = require( "util" );

if ( typeof global.TextDecoder === "undefined" ) {
    global.TextDecoder = TextDecoder;
}
if ( typeof global.TextEncoder === "undefined" ) {
    global.TextEncoder = TextEncoder;
}

// jsdom does not implement canvas getContext; SurfaceMaterial module init calls it.
// Return a minimal stub sufficient for module load.
if ( typeof HTMLCanvasElement !== "undefined" ) {
    HTMLCanvasElement.prototype.getContext = function () {
        return {
            fillRect: () => {},
            clearRect: () => {},
            getImageData: () => ( { data: [] } ),
            putImageData: () => {},
            createImageData: () => [],
            setTransform: () => {},
            drawImage: () => {},
            save: () => {},
            fillText: () => {},
            restore: () => {},
            beginPath: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            stroke: () => {},
            translate: () => {},
            scale: () => {},
            rotate: () => {},
            arc: () => {},
            fill: () => {},
            measureText: () => ( { width: 0 } ),
            transform: () => {},
            rect: () => {},
            clip: () => {},
        };
    };
}

// jsdom は WebGPU のグローバルを持たない。値は仕様で固定されているのでここに置く。
// 実際の値で動くことは browser-test 側の実機テストが確かめている。
if ( typeof global.GPUShaderStage === "undefined" ) {
    global.GPUShaderStage = { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 };
}
if ( typeof global.GPUColorWrite === "undefined" ) {
    global.GPUColorWrite = { RED: 0x1, GREEN: 0x2, BLUE: 0x4, ALPHA: 0x8, ALL: 0xF };
}
