// Asset tools: inspect and optimize glTF / GLB files (for example, exports from Blender).
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { NodeIO, type Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
	inspect, dedup, prune, weld, resample, simplify, draco, meshopt, textureCompress, flatten, join as joinMeshes,
	instance, getBounds, quantize,
} from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

/** Collects gltf-transform log lines instead of printing them: stdout carries the MCP protocol. */
class CollectingLogger {
	lines: string[] = [];
	debug(_t: string) {}
	info(t: string) { this.lines.push(t); }
	warn(t: string) { this.lines.push(`warning: ${t}`); }
	error(t: string) { this.lines.push(`error: ${t}`); }
	take() { const l = this.lines; this.lines = []; return l; }
}
const logger = new CollectingLogger();

let ioPromise: Promise<NodeIO> | null = null;

async function io(): Promise<NodeIO> {
	ioPromise ??= (async () => {
		await MeshoptDecoder.ready;
		await MeshoptEncoder.ready;
		return new NodeIO()
			.setLogger(logger)
			.registerExtensions(ALL_EXTENSIONS)
			.registerDependencies({
				'draco3d.decoder': await draco3d.createDecoderModule(),
				'draco3d.encoder': await draco3d.createEncoderModule(),
				'meshopt.decoder': MeshoptDecoder,
				'meshopt.encoder': MeshoptEncoder,
			});
	})();
	return ioPromise;
}

function kb(n: number) { return Math.round(n / 1024); }

function checkPath(path: string): string {
	const p = resolve(path);
	if (!existsSync(p)) throw new Error(`File not found: ${p}`);
	if (!['.glb', '.gltf'].includes(extname(p).toLowerCase())) throw new Error('Expected a .glb or .gltf file.');
	return p;
}

/** Practical problems for real-time use, judged against common web budgets. */
function problems(doc: Document, report: ReturnType<typeof inspect>, fileSize: number): string[] {
	const out: string[] = [];
	const root = doc.getRoot();
	const totalVerts = report.scenes.properties.reduce((n, s) => n + s.renderVertexCount, 0);
	if (totalVerts > 1_000_000) out.push(`${(totalVerts / 1e6).toFixed(1)}M rendered vertices: heavy for mobile; consider simplify (ratio 0.5) or LODs.`);
	if (fileSize > 20 * 1024 * 1024) out.push(`File is ${kb(fileSize) / 1024 | 0} MB: compress geometry (meshopt or draco) and textures (webp/ktx2).`);
	for (const t of report.textures.properties) {
		const [w, h] = t.resolution.split('x').map(Number);
		if (w > 2048 || h > 2048) out.push(`Texture "${t.name || t.uri}" is ${t.resolution}: over 2048 px; resize unless it is a hero asset.`);
		if (w && h && ((w & (w - 1)) || (h & (h - 1)))) out.push(`Texture "${t.name || t.uri}" is ${t.resolution}: not a power of two, which blocks mipmaps on some paths and KTX2.`);
		if (t.mimeType === 'image/png' && t.slots.some((s) => /baseColor|emissive/.test(s)) && (t.size ?? 0) > 1_000_000) out.push(`Texture "${t.name || t.uri}" is a large PNG color map: webp or KTX2 would cut it a lot.`);
	}
	if (report.materials.properties.length > 30) out.push(`${report.materials.properties.length} materials: each is at least one draw call; merge or atlas where you can.`);
	const meshCount = root.listMeshes().length;
	if (meshCount > 200) out.push(`${meshCount} meshes: run join/flatten (or instance for repeated meshes) to cut draw calls.`);
	for (const m of report.meshes.properties) {
		if (!m.attributes.some((a) => a.startsWith('NORMAL'))) out.push(`Mesh "${m.name}" has no normals: lit materials will render flat or black.`);
	}
	for (const mat of root.listMaterials()) {
		if (mat.getAlphaMode() === 'BLEND' && mat.getAlpha() >= 0.999 && !mat.getBaseColorTexture()) out.push(`Material "${mat.getName()}" uses BLEND but is fully opaque: set it to OPAQUE to avoid sorting issues.`);
		if (mat.getDoubleSided()) { /* common and fine; reported in materials list */ }
	}
	const skins = root.listSkins().length;
	if (skins) {
		for (const s of root.listSkins()) if (s.listJoints().length > 256) out.push(`Skin "${s.getName()}" has ${s.listJoints().length} joints: too many for some GPUs (limit 256 in many setups).`);
	}
	const scene = root.getDefaultScene() ?? root.listScenes()[0];
	if (scene) {
		const b = getBounds(scene);
		const size = b.max.map((v, i) => v - b.min[i]);
		const largest = Math.max(...size);
		if (largest > 1000) out.push(`Scene is ${largest.toFixed(0)} units across: likely exported in cm or mm; three.js and glTF use metres. Apply scale in Blender before export.`);
		if (largest > 0 && largest < 0.01) out.push(`Scene is ${largest.toFixed(4)} units across: tiny; check the export unit scale.`);
	}
	return out;
}

export async function gltfInspect(path: string) {
	const p = checkPath(path);
	logger.take();
	const doc = await (await io()).read(p);
	doc.setLogger(logger);
	const report = inspect(doc);
	const fileSize = statSync(p).size;
	const root = doc.getRoot();
	const scene = root.getDefaultScene() ?? root.listScenes()[0];
	const b = scene ? getBounds(scene) : null;
	return {
		file: p,
		fileSizeKB: kb(fileSize),
		generator: root.getAsset().generator,
		extensionsUsed: root.listExtensionsUsed().map((e) => e.extensionName),
		bounds: b ? { min: b.min.map((v) => +v.toFixed(4)), max: b.max.map((v) => +v.toFixed(4)), size: b.max.map((v, i) => +(v - b.min[i]).toFixed(4)) } : null,
		counts: {
			scenes: root.listScenes().length, nodes: root.listNodes().length, meshes: root.listMeshes().length,
			materials: root.listMaterials().length, textures: root.listTextures().length, animations: root.listAnimations().length,
			skins: root.listSkins().length, cameras: root.listCameras().length,
			lights: root.listNodes().filter((n) => n.getExtension('KHR_lights_punctual')).length,
			renderVertices: report.scenes.properties.reduce((n, s) => n + s.renderVertexCount, 0),
		},
		meshes: report.meshes.properties.slice(0, 40).map((m) => ({ name: m.name, vertices: m.vertices, primitives: m.meshPrimitives, instances: m.instances, attributes: m.attributes, sizeKB: kb(m.size) })),
		materials: report.materials.properties.slice(0, 40).map((m) => ({ name: m.name, alphaMode: m.alphaMode, doubleSided: m.doubleSided, textures: m.textures })),
		textures: report.textures.properties.slice(0, 40).map((t) => ({ name: t.name || t.uri, resolution: t.resolution, mimeType: t.mimeType, slots: t.slots, sizeKB: kb(t.size), gpuSizeKB: t.gpuSize ? kb(t.gpuSize) : null })),
		animations: report.animations.properties.map((a) => ({ name: a.name, durationSec: +a.duration.toFixed(3), channels: a.channels, keyframes: a.keyframes })),
		morphTargets: root.listMeshes().reduce((n, m) => n + m.listPrimitives().reduce((k, pr) => Math.max(k, pr.listTargets().length), 0), 0),
		problems: problems(doc, report, fileSize),
		loaderHint: loaderHint(root.listExtensionsUsed().map((e) => e.extensionName)),
	};
}

function loaderHint(exts: string[]): string {
	const lines = ["import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';", 'const loader = new GLTFLoader();'];
	if (exts.includes('KHR_draco_mesh_compression')) {
		lines.splice(1, 0, "import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';");
		lines.push("loader.setDRACOLoader( new DRACOLoader().setDecoderPath( 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/' ) );");
	}
	if (exts.includes('EXT_meshopt_compression')) {
		lines.splice(1, 0, "import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';");
		lines.push('loader.setMeshoptDecoder( MeshoptDecoder );');
	}
	if (exts.includes('KHR_texture_basisu')) {
		lines.splice(1, 0, "import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';");
		lines.push("loader.setKTX2Loader( new KTX2Loader().setTranscoderPath( '/basis/' ) /* copy node_modules/three/examples/jsm/libs/basis/ to your public folder */.detectSupport( renderer ) );");
	}
	lines.push("const gltf = await loader.loadAsync( 'model.glb' );", 'scene.add( gltf.scene );');
	return lines.join('\n');
}

export interface OptimizeOptions {
	output?: string;
	compression?: 'meshopt' | 'draco' | 'none';
	simplifyRatio?: number;
	simplifyError?: number;
	textureFormat?: 'webp' | 'avif' | 'jpeg' | 'png' | 'keep';
	textureMaxSize?: number;
	joinMeshes?: boolean;
	instanceRepeated?: boolean;
}

export async function gltfOptimize(path: string, o: OptimizeOptions) {
	const p = checkPath(path);
	const out = resolve(o.output ?? join(dirname(p), basename(p, extname(p)) + '.optimized.glb'));
	if (out === p) throw new Error('Output path must differ from the input path.');
	const nio = await io();
	logger.take();
	const doc = await nio.read(p);
	doc.setLogger(logger);
	const before = statSync(p).size;
	const steps: string[] = [];
	const transforms = [dedup(), prune()];
	steps.push('dedup', 'prune');
	if (o.instanceRepeated !== false) { transforms.push(instance({ min: 5 })); steps.push('instance (5+ repeats)'); }
	if (o.joinMeshes) { transforms.push(flatten(), joinMeshes()); steps.push('flatten', 'join'); }
	transforms.push(weld(), resample());
	steps.push('weld', 'resample animations');
	if (o.simplifyRatio !== undefined && o.simplifyRatio < 1) {
		await MeshoptSimplifier.ready;
		transforms.push(simplify({ simplifier: MeshoptSimplifier, ratio: o.simplifyRatio, error: o.simplifyError ?? 0.001 }));
		steps.push(`simplify (ratio ${o.simplifyRatio}, error ${o.simplifyError ?? 0.001})`);
	}
	const fmt = o.textureFormat ?? 'webp';
	if (fmt !== 'keep' && doc.getRoot().listTextures().length) {
		let sharp: unknown = null;
		try { sharp = (await import('sharp')).default; } catch { /* optional dependency */ }
		if (sharp) {
			const size = o.textureMaxSize ?? 2048;
			transforms.push(textureCompress({ encoder: sharp, targetFormat: fmt as 'webp', resize: [size, size] }));
			steps.push(`textures → ${fmt}, max ${size}px`);
		} else {
			steps.push('textures skipped: install "sharp" to compress textures');
		}
	}
	const comp = o.compression ?? 'meshopt';
	if (comp === 'meshopt') { transforms.push(meshopt({ encoder: MeshoptEncoder, level: 'medium' })); steps.push('meshopt compression'); }
	else if (comp === 'draco') { transforms.push(draco()); steps.push('draco compression'); }
	else { transforms.push(quantize()); steps.push('quantize'); }
	await doc.transform(...transforms);
	await nio.write(out, doc);
	const after = statSync(out).size;
	return {
		input: p, output: out, beforeKB: kb(before), afterKB: kb(after),
		reduction: `${Math.round((1 - after / before) * 100)}%`, steps, log: logger.take().slice(0, 30),
		loaderHint: loaderHint(doc.getRoot().listExtensionsUsed().map((e) => e.extensionName)),
	};
}
