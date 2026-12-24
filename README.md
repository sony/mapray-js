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

[![Mapray JS demos showing a passenger jet banking over 3D buildings in Tokyo with Mount Fuji behind, styled buildings in Tokyo, tunnel cross-sections compared before and after a slope collapse in a point cloud, surface changes of a collapsed coastal slope in a point cloud, Toei buses replayed across Tokyo at night, a quadruped robot simulated with physics in front of Tokyo Station, a trail race around Mount Fuji drawn as a speed curtain, and earthquakes around the Pacific](assets/readme-gallery.jpg)](assets/readme-gallery.jpg)

<div align="right">
<details>
<summary>Gallery data sources</summary>
<div align="left">

- **Passenger jet** — [Jet airplane](https://opengameart.org/content/jet-airplane) ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)), with airline markings removed and materials adapted. Tokyo buildings use [Mapray OpenTiles](https://mapray.com/documents/playground/samples/plateau-tokyo-tower/) derived from Project PLATEAU.
- **Tokyo buildings** — [Project PLATEAU](https://www.mlit.go.jp/plateau/), Ministry of Land, Infrastructure, Transport and Tourism, Japan ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The styled view uses Taito City (FY 2025). The bus animation uses Tokyo ward models (FY 2023).
- **Tunnel and coastal slope** — [point clouds surveyed before and after the 2024 slope collapse](https://www.geospatial.jp/ckan/dataset/shizuoka-20240702-hamatome) near Hamatome Tunnel, Yaizu, from VIRTUAL SHIZUOKA by Shizuoka Prefecture ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) / [ODbL](https://opendatacommons.org/licenses/odbl/1-0/)), processed to show the differences.
- **Toei buses** — [GTFS-JP timetable and routes](https://ckan.odpt.org/dataset/b_bus_gtfs_jp-toei), Bureau of Transportation, Tokyo Metropolitan Government / Association for Open Data of Public Transportation ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Positions between stops are interpolated.
- **Tokyo Station** — original geometry with [Poly Haven textures](https://polyhaven.com/license) (CC0). Adapted Sketchfab models ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) include [Tree wind system](https://sketchfab.com/3d-models/tree-wind-system-87a2022bd8ad4c85b4d11825143e4e77) by Node_λrt (credited as RandyGF in the demo), [Low Poly Tree Scene Free](https://sketchfab.com/3d-models/low-poly-tree-scene-free-89daa5e21f0d4f08a59dba0d566e88bd) and [Low Poly Trees Free](https://sketchfab.com/3d-models/low-poly-trees-free-6a2952e0ebdd41fa93cefda6ae0a4102) by Nicholas-3D, and [Populate Models](https://sketchfab.com/3d-models/populate-models-f93c7b439e6746f9a2d5963e628a5c4e) by vicente betoret ferrero.
- **Quadruped robot** — [MuJoCo](https://mujoco.org/) physics with a Go2 walking policy from [go2_rl_gym](https://github.com/wty-yy/go2_rl_gym) (MIT, with BSD-3-Clause Unitree components), converted to ONNX by [robot-unitree-go2-mujoco](https://github.com/syswonder/robot-unitree-go2-mujoco).
- **Trail race** — the demo author's GPS log from [Mt. FUJI 100](https://www.mtfuji100.com/racers/course/) (2024), with checkpoints from the race course files.
- **Earthquakes** — [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/earthquakes/search/), public domain. Column height represents magnitude and color represents depth.
- **Aerial and satellite imagery** — [Geospatial Information Authority of Japan](https://maps.gsi.go.jp/development/ichiran.html#seamlessphoto), including the following sources at low zoom levels:
  - Zoom levels 2–8: Images on 世界衛星モザイク画像 obtained from site https://lpdaac.usgs.gov/data_access maintained by the NASA Land Processes Distributed Active Archive Center (LP DAAC), USGS/Earth Resources Observation and Science (EROS) Center, Sioux Falls, South Dakota
  - Zoom levels 9–13: Landsat8画像 (GSI, TSIC, GEO Grid/AIST), Landsat8画像 (courtesy of the U.S. Geological Survey), 海底地形 (GEBCO)

</div>
</details>
</div>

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
