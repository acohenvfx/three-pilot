import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { threeVersion, apiLookup, apiSearch, tslLookup, checkDeprecations } from '../src/reference.ts';

const fixture = fileURLToPath(new URL('./fixtures/old-api', import.meta.url));

test('reports the installed version and modern features', () => {
	const v = threeVersion();
	assert.match(v.version, /^0\.\d+\.\d+$/);
	assert.equal(v.revision, `r${v.version.split('.')[1]}`);
	assert.equal(v.features.webgpuRenderer, true);
	assert.equal(v.features.tsl, true);
});

test('looks up a class with its import path and members', () => {
	const r = apiLookup('RenderPipeline', undefined) as any;
	assert.equal(r.found, true);
	assert.equal(r.import, "import { RenderPipeline } from 'three/webgpu';");
	assert.ok(r.members.some((m: string) => m.startsWith('render()')));
	assert.ok(r.members.some((m: string) => m.includes('renderAsync') && m.includes('DEPRECATED')));
});

test('finds inherited members', () => {
	const r = apiLookup('WebGPURenderer.init', undefined) as any;
	assert.equal(r.found, true);
	assert.equal(r.definedOn, 'Renderer');
});

test('suggests names for unknown symbols', () => {
	const r = apiLookup('RenderPipelin', undefined) as any;
	assert.equal(r.found, false);
	assert.ok(r.didYouMean.includes('RenderPipeline'));
});

test('searches across core and addons', () => {
	const r = apiSearch('orbit controls', {});
	assert.ok(r.results.some((x) => x.name === 'OrbitControls' && x.import.includes('three/addons/controls/OrbitControls.js')));
});

test('looks up TSL functions, including undocumented ones', () => {
	const mix = tslLookup('mix') as any;
	assert.equal(mix.found, true);
	assert.equal(mix.signature, 'mix( a, b, t )');
	const noise = tslLookup('mx_noise_float') as any;
	assert.equal(noise.found, true);
	assert.match(noise.signature, /texcoord/);
});

test('flags deprecated APIs in old code with their replacements', () => {
	const r = checkDeprecations(fixture, {}) as any;
	const names = r.findings.map((f: any) => f.deprecated).join(' | ');
	for (const n of ['PostProcessing', 'Clock', 'RGBELoader', 'PCFSoftShadowMap', 'renderAsync', 'fromEquirectangularAsync', 'cache', 'label']) {
		assert.ok(names.includes(n), `expected a finding for ${n}; got ${names}`);
	}
	// generic .scale( calls are low confidence and hidden by default
	assert.ok(!r.findings.some((f: any) => f.code.includes('mesh.scale')));
});
