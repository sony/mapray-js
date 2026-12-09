// Minimal mock for mapbox-gl/dist/style-spec/index.es.js so that the heavy ESM
// bundle does not need to be parsed at test load time. Only the symbols that
// the importing modules touch at module evaluation are stubbed; runtime usage
// from within tests is out of scope here.
const noop = () => {};
const stub = new Proxy( function () {}, {
    get: () => stub,
    apply: () => stub,
    construct: () => stub,
} );

module.exports = new Proxy( {}, {
    get: ( _target, prop ) => {
        if ( prop === "__esModule" ) return true;
        if ( prop === "default" ) return stub;
        return stub;
    },
} );
