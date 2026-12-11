import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { gltfInspect, gltfOptimize } from '../src/gltf.ts';

/** Writes a small GLB: 10 nodes sharing one box mesh, exported 100x too large (centimetres). */
async function makeModel(dir: string) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const p = [-50, -50, -50, 50, -50, -50, 50, 50, -50, -50, 50, -50, -50, -50, 50, 50, -50, 50, 50, 50, 50, -50, 50, 50];
	const idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
	const prim = doc.createPrimitive()
		.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(p)).setBuffer(buffer))
		.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buffer))
		.setMaterial(doc.createMaterial('box').setBaseColorFactor([0.8, 0.3, 0.2, 1]));
	const mesh = doc.createMesh('box').addPrimitive(prim);
	const scene = doc.createScene('scene');
	for (let i = 0; i < 10; i++) scene.addChild(doc.createNode(`box${i}`).setMesh(mesh).setTranslation([i * 150, 0, 0]));
	const path = join(dir, 'boxes.glb');
	await new NodeIO().write(path, doc);
	return path;
}

test('inspects a model and reports real-time problems', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'tp-'));
	const r = await gltfInspect(await makeModel(dir)) as any;
	assert.equal(r.counts.meshes, 1);
	assert.equal(r.counts.nodes, 10);
	assert.ok(r.problems.some((x: string) => x.includes('no normals')));
	assert.ok(r.problems.some((x: string) => x.includes('centimetres') || x.includes('cm or mm')));
});

test('optimizes to a new file and never overwrites the input', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'tp-'));
	const input = await makeModel(dir);
	const r = await gltfOptimize(input, { compression: 'meshopt' });
	assert.ok(existsSync(r.output));
	assert.notEqual(r.output, input);
	assert.ok(r.steps.includes('meshopt compression'));
	await assert.rejects(gltfOptimize(input, { output: input }));
});
