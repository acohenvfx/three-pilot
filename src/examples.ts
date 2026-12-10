// Finds official three.js examples that match a task, for the installed revision.
import { loadIndex } from './threeIndex.js';

const RAW = 'https://raw.githubusercontent.com/mrdoob/three.js';

interface ExampleCatalog { tag: string; files: Record<string, string[]>; tags: Record<string, string[]> }
const catalogs = new Map<string, ExampleCatalog>();

async function fetchJson(url: string): Promise<any> {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
	return res.json();
}

async function catalog(revision: string): Promise<ExampleCatalog> {
	const hit = catalogs.get(revision);
	if (hit) return hit;
	// Use the release tag that matches the installed version; fall back to dev if the tag is missing.
	for (const tag of [revision, 'dev']) {
		try {
			const [files, tags] = await Promise.all([
				fetchJson(`${RAW}/${tag}/examples/files.json`),
				fetchJson(`${RAW}/${tag}/examples/tags.json`).catch(() => ({})),
			]);
			const c = { tag, files, tags };
			catalogs.set(revision, c);
			return c;
		} catch { /* try next */ }
	}
	throw new Error('Could not download the three.js example list from raw.githubusercontent.com.');
}

export async function findExample(query: string, opts: { renderer?: 'webgpu' | 'webgl' | 'any'; limit?: number; includeSource?: boolean }, projectDir?: string) {
	const ix = loadIndex(projectDir);
	const c = await catalog(ix.revision);
	const terms = query.toLowerCase().split(/[\s,]+/).filter((t) => t.length > 1);
	const scored: { name: string; category: string; s: number }[] = [];
	for (const [category, names] of Object.entries(c.files)) {
		for (const name of names) {
			if (opts.renderer === 'webgpu' && !name.startsWith('webgpu')) continue;
			if (opts.renderer === 'webgl' && !name.startsWith('webgl')) continue;
			const words = name.toLowerCase().split('_');
			const tagWords = (c.tags[name] ?? []).map((t) => t.toLowerCase());
			let s = 0;
			for (const t of terms) {
				if (words.includes(t)) s += 10;
				else if (words.some((w) => w.startsWith(t) || t.startsWith(w) && w.length > 3)) s += 6;
				else if (tagWords.some((w) => w.includes(t))) s += 4;
				else if (category.toLowerCase().includes(t)) s += 2;
			}
			if (s > 0) {
				if (name.startsWith('webgpu')) s += 1; // nudge toward the current renderer
				scored.push({ name, category, s });
			}
		}
	}
	scored.sort((a, b) => b.s - a.s);
	const top = scored.slice(0, opts.limit ?? 8);
	const results = top.map((x) => ({
		name: x.name,
		category: x.category,
		tags: c.tags[x.name] ?? [],
		sourceUrl: `${RAW}/${c.tag}/examples/${x.name}.html`,
		liveUrl: `https://threejs.org/examples/#${x.name}`,
	}));
	let source: string | undefined;
	if (opts.includeSource !== false && results[0]) {
		try {
			const res = await fetch(results[0].sourceUrl);
			if (res.ok) {
				const html = await res.text();
				const scripts = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
				const importmap = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1];
				source = [importmap ? `// importmap:\n${importmap.trim()}` : '', ...scripts].join('\n\n').slice(0, 14000);
			}
		} catch { /* source is optional */ }
	}
	return { version: ix.version, examplesTag: c.tag, query, results, topExampleSource: source };
}
