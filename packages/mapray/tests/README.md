# Unit tests (Jest)

## CloudAPI tests (mock only)

CloudAPIV1 is deprecated and is not tested.

**CloudAPI tests use mock only (no real API).** Fetch is always mocked. No `MAPRAY_API_KEY`, access token, or network is required.

- **List tests**: 2D, 3D, PointCloud list — all run with mock.
- **2D Sequence**: CRUD — stateful mock.
- **3D Sequence**: create/upload/convert/load/scene/update/delete — stateful mock (B3D list/count/get included).
- **PointCloud Sequence**: list/count/get/resource — dummy JSON (no real binary).
- **Tileset Sequence**: list/count/load/get/resource — read-only mock.

Dummy data lives in **`tests/cloudapi_mock_data.json`** (strings and numbers for easy edits).

| variable             | note                                                                 |
|----------------------|----------------------------------------------------------------------|
| `MAPRAY_API_BASE_PATH` | Optional. API base path for mock URL matching (default: cloud.mapray.com). |

```shell
# Optional: only if you change mock URL matching
export MAPRAY_API_BASE_PATH=https://cloud.mapray.com
```

The variables below are **not** required for the default mock suite. They are listed only as reference if you extend tests toward a real API.

| Data Type  | token scope (reference)           |
|------------|-----------------------------------|
| 2D         | Read / Create / Update / Delete   |
| 3D         | Read / Create / Update / Delete   |
| PointCloud | Read                              |
| Tileset    | Read                              |

### Mock data (`cloudapi_mock_data.json`)

- **pcdatasets**: list / count (one dummy entry; fileinfo with bbox / content_root / format).
- **3ddatasets**: default (request-style values such as name, x / y / z and src_file_type; records are built from them in the server response shape), scene (entity_list with ref_model, index).
- **b3ddatasets**: list / count (fileinfo with format, tile_format, rho, transform).
- **tilesetdatasets**: list (one entry, mock-tileset-1, with cs_map) / default (name, description, url, etc.).

Add strings, numbers, or arrays in JSON; the mock returns them as-is.

### Jest stubs (`tests/mocks/`)

`jest.config.cjs` `moduleNameMapper` maps `./LineMaterial.js` in `dist/es` to a stub, because the real `LineMaterial` builds shaders through a WebGL context that jsdom does not provide.

## Running tests

From the **repository root**:

```shell
yarn test:unit
```

From **`packages/mapray`** (this package only):

```shell
yarn test
yarn jest ./tests/orderedmap_tests.js
```

`yarn test` at the root runs unit tests and then Playwright (`yarn test:unit` then `yarn test:playwright`). To run only Jest, use `yarn test:unit`.
