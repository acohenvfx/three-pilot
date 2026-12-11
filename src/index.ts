#!/usr/bin/env node
// three-pilot: MCP server with version-accurate Three.js reference tools and glTF asset tools.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { threeVersion, apiLookup, apiSearch, tslLookup, checkDeprecations, listDeprecations } from './reference.js';
import { findExample } from './examples.js';
import { gltfInspect, gltfOptimize } from './gltf.js';
import { gltfPreview } from './preview.js';

const VERSION = '0.1.0';

// stdout carries the MCP protocol: send any stray library logging to stderr instead.
console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);

const projectDir = z.string().optional().describe('Project folder whose node_modules/three should be used. Defaults to THREE_PILOT_PROJECT or the current directory, then the copy bundled with three-pilot.');

function json(value: unknown) {
	return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function fail(e: unknown) {
	return { isError: true, content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }] };
}

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

export function createServer(): McpServer {
	const server = new McpServer(
		{ name: 'three-pilot', version: VERSION },
		{
			capabilities: { tools: {} },
			instructions: 'three-pilot answers Three.js questions from the three package installed in the project, so the API matches the version in use. Call three_version before writing Three.js code, and api_lookup or tsl_lookup instead of recalling APIs from memory. Run check_deprecations on code before finishing. For models, gltf_inspect then gltf_optimize; gltf_preview renders one to check it.',
		},
	);

	server.registerTool('three_version', {
		title: 'Three.js version',
		description: 'Installed three.js version, entry points and which modern features exist (WebGPURenderer, TSL, RenderPipeline, Timer, Inspector). Call this first.',
		inputSchema: z.object({ project_dir: projectDir }),
		annotations: readOnly,
	}, async ({ project_dir }) => {
		try { return json(threeVersion(project_dir)); } catch (e) { return fail(e); }
	});

	server.registerTool('api_lookup', {
		title: 'Look up a Three.js API',
		description: 'Signature, import line, JSDoc, inheritance, members and deprecation status for a class, function or member, read from the installed source. Examples: "RenderPipeline", "WebGPURenderer.init", "Mesh" with member "raycast".',
		inputSchema: z.object({
			symbol: z.string().describe('Class, function or constant name; "Class.member" also works.'),
			member: z.string().optional().describe('A method or property of the class, searched up the inheritance chain.'),
			project_dir: projectDir,
		}),
		annotations: readOnly,
	}, async ({ symbol, member, project_dir }) => {
		try { return json(apiLookup(symbol, member, project_dir)); } catch (e) { return fail(e); }
	});

	server.registerTool('api_search', {
		title: 'Search Three.js APIs',
		description: 'Find classes, functions and TSL nodes by words in their name, summary or file path, across core, addons and TSL. Example: "shadow map", "orbit controls", "bloom".',
		inputSchema: z.object({
			query: z.string(),
			kind: z.enum(['class', 'function', 'const', 'tsl']).optional(),
			include_addons: z.boolean().optional().describe('Default true.'),
			limit: z.number().int().min(1).max(50).optional(),
			project_dir: projectDir,
		}),
		annotations: readOnly,
	}, async ({ query, kind, include_addons, limit, project_dir }) => {
		try { return json(apiSearch(query, { kind, includeAddons: include_addons, limit }, project_dir)); } catch (e) { return fail(e); }
	});

	server.registerTool('tsl_lookup', {
		title: 'Look up a TSL function',
		description: 'Signature, parameters, return type and import for a TSL (Three Shading Language) function such as "mix", "mx_noise_float", "pass", "bloom", "texture", "positionLocal".',
		inputSchema: z.object({ name: z.string(), project_dir: projectDir }),
		annotations: readOnly,
	}, async ({ name, project_dir }) => {
		try { return json(tslLookup(name, project_dir)); } catch (e) { return fail(e); }
	});

	server.registerTool('check_deprecations', {
		title: 'Check code for deprecated Three.js APIs',
		description: 'Scans a file or folder for APIs that the installed three.js has deprecated, renamed or removed, using the warnings three.js itself prints. Each finding names the replacement. With no path, lists every deprecation in this version.',
		inputSchema: z.object({
			path: z.string().optional().describe('File or folder to scan. node_modules, dist and build are skipped.'),
			min_confidence: z.enum(['high', 'medium', 'low']).optional().describe('Default medium. low includes generic names like .scale( that may be false positives.'),
			project_dir: projectDir,
		}),
		annotations: readOnly,
	}, async ({ path, min_confidence, project_dir }) => {
		try { return json(path ? checkDeprecations(path, { minConfidence: min_confidence }, project_dir) : listDeprecations(project_dir)); } catch (e) { return fail(e); }
	});

	server.registerTool('find_example', {
		title: 'Find an official Three.js example',
		description: 'Finds official three.js examples for a task at the installed release tag, with links and the source of the best match. Example: "postprocessing bloom", "skinning blending", "compute particles". Needs network access to raw.githubusercontent.com.',
		inputSchema: z.object({
			query: z.string(),
			renderer: z.enum(['webgpu', 'webgl', 'any']).optional().describe('Default any (WebGPU examples are ranked slightly higher).'),
			limit: z.number().int().min(1).max(20).optional(),
			include_source: z.boolean().optional().describe('Default true: include the module script of the top match.'),
			project_dir: projectDir,
		}),
		annotations: { readOnlyHint: true, openWorldHint: true },
	}, async ({ query, renderer, limit, include_source, project_dir }) => {
		try { return json(await findExample(query, { renderer, limit, includeSource: include_source }, project_dir)); } catch (e) { return fail(e); }
	});

	server.registerTool('gltf_inspect', {
		title: 'Inspect a glTF/GLB model',
		description: 'Reports meshes, materials, textures, animations, bounds, extensions and real-time problems (unit scale, huge textures, missing normals, too many draw calls) for a .glb or .gltf, plus the GLTFLoader setup it needs.',
		inputSchema: z.object({ path: z.string() }),
		annotations: readOnly,
	}, async ({ path }) => {
		try { return json(await gltfInspect(path)); } catch (e) { return fail(e); }
	});

	server.registerTool('gltf_optimize', {
		title: 'Optimize a glTF/GLB model (writes a file)',
		description: 'WRITES A NEW FILE (never overwrites the input). Runs dedup, prune, instancing, weld, animation resampling, optional simplification, texture compression (needs the optional "sharp" package) and meshopt or draco geometry compression. Returns sizes before and after and the loader setup the result needs.',
		inputSchema: z.object({
			path: z.string(),
			output: z.string().optional().describe('Default: <name>.optimized.glb next to the input.'),
			compression: z.enum(['meshopt', 'draco', 'none']).optional().describe('Default meshopt.'),
			simplify_ratio: z.number().min(0.01).max(1).optional().describe('Fraction of vertices to keep, e.g. 0.5. Omit to skip simplification.'),
			simplify_error: z.number().min(0).max(1).optional().describe('Max error as a fraction of mesh radius. Default 0.001.'),
			texture_format: z.enum(['webp', 'avif', 'jpeg', 'png', 'keep']).optional().describe('Default webp.'),
			texture_max_size: z.number().int().min(64).max(8192).optional().describe('Default 2048.'),
			join_meshes: z.boolean().optional().describe('Flatten and join meshes to cut draw calls. Breaks per-object animation; default false.'),
			instance_repeated: z.boolean().optional().describe('Default true.'),
		}),
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
	}, async (a) => {
		try {
			return json(await gltfOptimize(a.path, {
				output: a.output, compression: a.compression, simplifyRatio: a.simplify_ratio, simplifyError: a.simplify_error,
				textureFormat: a.texture_format, textureMaxSize: a.texture_max_size, joinMeshes: a.join_meshes, instanceRepeated: a.instance_repeated,
			}));
		} catch (e) { return fail(e); }
	});

	server.registerTool('gltf_preview', {
		title: 'Render a glTF/GLB model',
		description: 'Renders a model with the installed three.js (WebGPURenderer, WebGL 2 backend by default) under a neutral studio environment, from 4 angles by default, in headless Chrome. Returns PNG images, draw calls, triangles and any load or console errors. Use it to check a Blender export before using it in a scene.',
		inputSchema: z.object({
			path: z.string(),
			size: z.number().int().min(128).max(1024).optional().describe('Image size in px. Default 512.'),
			views: z.array(z.object({ azimuth: z.number(), elevation: z.number() })).max(6).optional().describe('Camera angles in degrees. Default front, side, back, three-quarter above.'),
			background: z.string().optional().describe('CSS colour. Default #808080.'),
			renderer: z.enum(['webgl', 'webgpu']).optional().describe('Backend of WebGPURenderer. Default webgl: screenshots of a WebGPU canvas can come out blank in headless Chrome without a GPU. Try webgpu on a machine with a GPU.'),
			project_dir: projectDir,
		}),
		annotations: { readOnlyHint: true, openWorldHint: false },
	}, async ({ path, size, views, background, renderer, project_dir }) => {
		try {
			const r = await gltfPreview(path, { size, views, background, renderer, projectDir: project_dir });
			const { images, ...rest } = r;
			return {
				isError: !r.ok,
				content: [
					{ type: 'text' as const, text: JSON.stringify(rest, null, 2) },
					...images.map((b) => ({ type: 'image' as const, data: b.toString('base64'), mimeType: 'image/png' })),
				],
			};
		} catch (e) { return fail(e); }
	});

	return server;
}

serveStdio(() => createServer());
