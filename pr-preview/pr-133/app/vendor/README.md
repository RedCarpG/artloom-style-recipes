# 第三方文件

原样拷进来的，不改内容；升级时整个文件换掉。

| 文件 | 来源 | 版本 | 许可 | 用在哪 |
|---|---|---|---|---|
| `model-viewer.min.js` | npm `@google/model-viewer` 的 `dist/model-viewer-umd.min.js`（内含 three.js，MIT；lit，BSD-3-Clause） | 4.4.0 | Apache-2.0，见 `model-viewer.LICENSE.txt` | 「作品」页的 3D 预览（`model3d.js`），打开预览时才加载 |
| `meshopt_decoder.js` | npm `meshoptimizer` 的 `meshopt_decoder.cjs`（在网页里也能直接用；开头注释去掉了作者邮箱，公开扫描不许有邮箱） | 1.3.0 | MIT，见 `meshopt_decoder.LICENSE.txt` | 预览用 Meshopt 压缩过的 GLB（有的网站下载的是这种），打开预览时才加载 |
| `three-vrm.min.js` | 用 esbuild 把 npm `three` 0.188.0（WebGLRenderer、GLTFLoader、OrbitControls、MeshoptDecoder 等）和 `@pixiv/three-vrm` 3.7.0 打成一个文件，全局名 `VrmKit`；要哪些导出见 `vrm-view.js` 里用到的 | 见左 | MIT，见 `three-vrm.LICENSE.txt` | `.vrm` 的 3D 预览（`vrm-view.js`），打开时才加载 |
