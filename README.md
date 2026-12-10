# three-pilot

An MCP server that gives Claude (or any MCP client) **version-accurate Three.js knowledge** and **glTF asset tools**.

Three.js ships a release every 6 to 8 weeks and renames APIs often, so models trained months ago write code that is already deprecated (`PostProcessing`, `Clock`, `renderAsync()`, `PCFSoftShadowMap`, ...). three-pilot answers from the `three` package installed in *your* project, so its answers always match the version you use.

It is meant to sit beside [paprika3d](https://www.npmjs.com/package/paprika3d), which runs and playtests three.js pages. three-pilot covers what paprika3d does not: API reference and the Blender → glTF → three.js asset path.

## Tools

| Tool | What it does |
| --- | --- |
| `three_version` | Installed version, entry points, and which modern features exist (WebGPURenderer, TSL, RenderPipeline, Timer, Inspector) |
| `api_lookup` | Signature, import line, JSDoc, inheritance, members and deprecation status of a class, function or member (`RenderPipeline`, `WebGPURenderer.init`) |
| `api_search` | Find classes, functions and TSL nodes by words, across core, addons and TSL |
| `tsl_lookup` | Signature, parameters and import for a TSL function (`mix`, `mx_noise_float`, `bloom`) |
| `check_deprecations` | Scan a file or folder for APIs the installed three.js has deprecated, renamed or removed; each finding names the fix. With no path, list all of them |
| `find_example` | Official three.js examples for a task at your installed release tag, with the source of the best match |
| `gltf_inspect` | Meshes, materials, textures, animations, bounds and real-time problems (unit scale, big textures, missing normals, draw calls) of a .glb/.gltf, plus the loader setup it needs |
| `gltf_optimize` | **Writes a new file.** dedup, prune, instancing, weld, resample, optional simplify, texture compression, meshopt or draco |
| `gltf_preview` | Renders a model with your three.js in headless Chrome from 4 angles; returns images, draw calls, triangles and errors |

Everything runs locally. Only `find_example` uses the network (raw.githubusercontent.com).

## Install

Needs Node 20.11+. `gltf_preview` needs Google Chrome (or set `THREE_PILOT_CHROME` to a Chrome/Chromium binary).

```bash
git clone https://github.com/acohenvfx/three-pilot.git
cd three-pilot
npm install        # also builds dist/
```

Add it to Claude Code (user scope, so every project gets it):

```bash
claude mcp add --scope user three-pilot -- node /absolute/path/to/three-pilot/dist/index.js
```

Claude Desktop / other clients:

```json
{
  "mcpServers": {
    "three-pilot": { "command": "node", "args": ["/absolute/path/to/three-pilot/dist/index.js"] }
  }
}
```

### Which `three` does it read?

In order: the `project_dir` argument of a tool call, the `THREE_PILOT_PROJECT` environment variable, the server's working directory, then the copy of `three` bundled with three-pilot (r187 today). Claude Code starts servers in the project folder, so the project's own version is picked up automatically.

### Texture compression

`gltf_optimize` compresses textures to WebP/AVIF when the optional `sharp` package is installed (it is by default). Without it, textures are left as they are and the result says so.

## Development

```bash
npm run build                      # tsc → dist/
npm test                           # node:test + tsx
node scripts/call.mjs list         # list tools over stdio
node scripts/call.mjs api_lookup '{"symbol":"RenderPipeline"}'
node scripts/call.mjs gltf_preview '{"path":"/path/model.glb"}'   # images written to /tmp
```

Built on the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), `@gltf-transform`, `meshoptimizer`, `draco3dgltf` and `playwright-core`.
