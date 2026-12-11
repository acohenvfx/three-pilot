// Renders a glTF / GLB in headless Chrome with the installed three.js, from several angles.
import { createServer, type Server } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, normalize, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadIndex } from './threeIndex.js';

const MIME: Record<string, string> = {
	'.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm',
	'.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream',
};

function page(modelUrl: string, size: number, background: string, forceWebGL: boolean) {
	return `<!doctype html><html><head><meta charset="utf-8">
<link rel="icon" href="data:,"><style>html,body{margin:0;background:${background}}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"/three/build/three.webgpu.js","three/webgpu":"/three/build/three.webgpu.js","three/tsl":"/three/build/three.tsl.js","three/addons/":"/three/examples/jsm/"}}</script>
</head><body><script type="module">
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
window.__errors = [];
window.addEventListener('error', e => window.__errors.push(String(e.message)));
try {
	const renderer = new THREE.WebGPURenderer({ antialias: true, alpha: false, forceWebGL: ${forceWebGL} });
	renderer.setSize(${size}, ${size});
	renderer.setPixelRatio(1);
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	document.body.appendChild(renderer.domElement);
	await renderer.init();
	const scene = new THREE.Scene();
	scene.background = new THREE.Color('${background}');
	const pmrem = new THREE.PMREMGenerator(renderer);
	scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
	const key = new THREE.DirectionalLight(0xffffff, 1.5); key.position.set(3, 5, 4); scene.add(key);
	const loader = new GLTFLoader()
		.setDRACOLoader(new DRACOLoader().setDecoderPath('/three/examples/jsm/libs/draco/gltf/'))
		.setKTX2Loader(new KTX2Loader().setTranscoderPath('/three/examples/jsm/libs/basis/').detectSupport(renderer))
		.setMeshoptDecoder(MeshoptDecoder);
	const gltf = await loader.loadAsync('${modelUrl}');
	const model = gltf.scene;
	scene.add(model);
	const box = new THREE.Box3().setFromObject(model);
	const center = box.getCenter(new THREE.Vector3());
	const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1;
	const camera = new THREE.PerspectiveCamera(35, 1, radius / 100, radius * 100);
	let mixer = null;
	if (gltf.animations.length) { mixer = new THREE.AnimationMixer(model); mixer.clipAction(gltf.animations[0]).play(); mixer.setTime(gltf.animations[0].duration * 0.25); }
	const dist = radius / Math.sin(THREE.MathUtils.degToRad(35 / 2)) * 1.05;
	window.__info = {
		backend: renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2',
		bounds: { min: box.min.toArray(), max: box.max.toArray() }, animations: gltf.animations.map(a => a.name),
	};
	// Render every frame so the canvas always holds a presented image for screenshots.
	renderer.setAnimationLoop(() => renderer.render(scene, camera));
	window.__view = async (azimuthDeg, elevationDeg) => {
		const az = THREE.MathUtils.degToRad(azimuthDeg), el = THREE.MathUtils.degToRad(elevationDeg);
		camera.position.set(center.x + dist * Math.cos(el) * Math.sin(az), center.y + dist * Math.sin(el), center.z + dist * Math.cos(el) * Math.cos(az));
		camera.lookAt(center);
		for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r));
		return renderer.info.render ? { drawCalls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles } : {};
	};
	window.__ready = true;
} catch (e) { window.__errors.push(String(e && e.stack || e)); window.__ready = true; }
</script></body></html>`;
}

function serve(threeRoot: string, modelPath: string, html: string): Promise<Server> {
	const modelDir = resolve(modelPath, '..');
	const server = createServer((req, res) => {
		const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
		let file: string | null = null;
		if (url === '/' || url === '/index.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return; }
		if (url.startsWith('/three/')) file = normalize(join(threeRoot, url.slice('/three/'.length)));
		else if (url.startsWith('/model/')) file = normalize(join(modelDir, url.slice('/model/'.length)));
		// Never serve anything outside the three package or the model's own folder.
		const inside = file && (file.startsWith(threeRoot + sep) || file.startsWith(modelDir + sep));
		if (!file || !inside || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
		res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' });
		createReadStream(file).pipe(res);
	});
	return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

async function launchBrowser() {
	const { chromium } = await import('playwright-core');
	const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader', '--ignore-gpu-blocklist'];
	const exe = process.env.THREE_PILOT_CHROME;
	if (exe) return chromium.launch({ executablePath: exe, args });
	try { return await chromium.launch({ channel: 'chrome', args }); } catch { /* try bundled */ }
	try { return await chromium.launch({ args }); } catch {
		throw new Error('No Chrome found. Install Google Chrome, or set THREE_PILOT_CHROME to a Chrome/Chromium executable.');
	}
}

export async function gltfPreview(path: string, opts: { size?: number; views?: { azimuth: number; elevation: number }[]; background?: string; projectDir?: string; renderer?: 'webgpu' | 'webgl' }) {
	const modelPath = resolve(path);
	if (!existsSync(modelPath)) throw new Error(`File not found: ${modelPath}`);
	const ix = loadIndex(opts.projectDir);
	const size = Math.min(Math.max(opts.size ?? 512, 128), 1024);
	const views = opts.views?.length ? opts.views.slice(0, 6) : [
		{ azimuth: 0, elevation: 10 }, { azimuth: 90, elevation: 10 }, { azimuth: 180, elevation: 10 }, { azimuth: 45, elevation: 35 },
	];
	const modelUrl = '/model/' + encodeURIComponent(modelPath.split(sep).pop()!);
	const server = await serve(ix.root, modelPath, page(modelUrl, size, opts.background ?? '#808080', opts.renderer !== 'webgpu'));
	const port = (server.address() as AddressInfo).port;
	const browser = await launchBrowser();
	try {
		const ctx = await browser.newContext({ viewport: { width: size, height: size } });
		const pg = await ctx.newPage();
		const consoleErrors: string[] = [];
		pg.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleErrors.push(`${m.type()}: ${m.text()}`.slice(0, 300)); });
		await pg.goto(`http://127.0.0.1:${port}/`);
		await pg.waitForFunction('window.__ready === true', null, { timeout: 60000 });
		const errors: string[] = await pg.evaluate('window.__errors');
		if (errors.length && !(await pg.evaluate('!!window.__info'))) {
			return { ok: false, errors, consoleErrors, images: [] as Buffer[], info: null, stats: [] };
		}
		const images: Buffer[] = [];
		const stats: unknown[] = [];
		for (const v of views) {
			stats.push(await pg.evaluate(`window.__view(${Number(v.azimuth)}, ${Number(v.elevation)})`));
			images.push(await pg.locator('canvas').screenshot({ type: 'png' }));
		}
		const info = await pg.evaluate('window.__info');
		return { ok: true, errors, consoleErrors: consoleErrors.slice(0, 20), images, info, stats, views, threeVersion: ix.version };
	} finally {
		await browser.close();
		server.close();
	}
}
