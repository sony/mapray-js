<p align="center">
  <a href="https://mapray.com">
    <img width="200" alt="Mapray logo" src="assets/logo_square.svg">
  </a>
</p>

**Mapray JS** is a JavaScript library for interactive 3D globes and digital twins on the web. It renders with WebGL2 or WebGPU.

Mapray JS works with Mapray Cloud, a service operated by [Sony Group Corporation](https://www.sony.com/) that hosts terrain and your own data.
To get started, sign up for a Mapray Cloud account at [mapray.com](https://mapray.com).
For questions, please use the [contact page](https://mapray.com/contact.html).

This repository contains two npm packages: `@mapray/mapray-js` in [packages/mapray](packages/mapray), the core library, and `@mapray/ui` in [packages/ui](packages/ui), a viewer with mouse and keyboard camera controls.

The documentation is available in Japanese:

- [Getting started](https://mapray.com/documents/start/)
- [Developer guide](https://mapray.com/documents/guides/)
- [API reference](https://mapray.com/documents/api/mapray-js/)
- [Playground](https://mapray.com/documents/playground/)
- [Technical specifications](https://mapray.com/documents/spec/)

This repository also contains [examples](examples).

[<p align="center"><img src="https://resource.mapray.com/assets/www/img/github.jpg" /></p>](examples)

## Development

Building this repository requires Node.js 22.22.2 or later and Yarn 1.22.22. Run the following commands in the repository root.

```bash
yarn install
yarn build        # builds both packages and the API reference in doc/typedoc
```

The unit tests run against a development build of the core library:

```bash
yarn workspace @mapray/mapray-js build-devel --only-es
yarn test:unit
```

## License

Mapray JS is provided under the terms described in [LICENSE](LICENSE).
It also includes third-party software. For their licenses, see [third_party/LICENSES.md](third_party/LICENSES.md).
