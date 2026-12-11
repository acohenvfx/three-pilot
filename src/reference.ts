// Reference tools: answer API questions from the installed three package.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, extname } from 'node:path';
import { loadIndex, allSymbols, type SymbolEntry, type ThreeIndex, type Deprecation } from './threeIndex.js';

const MAX_DOC = 1800;

function shortDoc(doc: string, max = MAX_DOC): string {
	return doc.length > max ? doc.slice(0, max) + '\n…' : doc;
}

function firstLine(doc: string): string {
	return doc.split('\n').find((l) => l.trim() && !l.trim().startsWith('@'))?.trim() ?? '';
}

function importLine(e: SymbolEntry): string {
	if (!e.imports.length) return '(internal: not exported from a public entry point)';
	const spec = e.imports.includes('three') ? 'three' : e.imports.includes('three/tsl') && e.kind === 'tsl' ? 'three/tsl' : e.imports[0];
	return `import { ${e.name} } from '${spec}';`;
}

export function threeVersion(projectDir?: string) {
	const ix = loadIndex(projectDir);
	const has = (n: string) => ix.symbols.has(n);
	return {
		version: ix.version,
		revision: ix.revision,
		packageRoot: ix.root,
		entryPoints: Object.keys(ix.entryPoints).filter((k) => !k.includes('*') || k.startsWith('./addons')),
		features: {
			webgpuRenderer: has('WebGPURenderer'),
			tsl: has('Fn'),
			renderPipeline: has('RenderPipeline'),
			timer: has('Timer'),
			inspector: has('Inspector'),
		},
		symbolCount: allSymbols(ix).length,
		deprecationWarnings: ix.deprecations.length,
		note: 'Answers from three-pilot reflect this installed version. Prefer three/webgpu + TSL for new work; WebGPURenderer falls back to WebGL 2 automatically.',
	};
}

export function apiLookup(symbol: string, member: string | undefined, projectDir?: string) {
	const ix = loadIndex(projectDir);
	let name = symbol.trim();
	let mem = member?.trim();
	if (!mem && name.includes('.')) [name, mem] = name.split('.', 2) as [string, string];
	const hits = ix.symbols.get(name);
	if (!hits?.length) {
		const close = suggest(ix, name);
		return { found: false, version: ix.version, message: `No symbol "${name}" in three ${ix.version}.`, didYouMean: close };
	}
	const e = hits[0];
	const chain = inheritance(ix, e);
	if (mem) {
		for (const cls of chain) {
			const m = cls.members.find((x) => x.name === mem);
			if (m) {
				return {
					found: true, version: ix.version, symbol: `${e.name}.${m.name}`, definedOn: cls.name,
					kind: m.kind, signature: m.signature, deprecated: m.deprecated, doc: shortDoc(m.doc),
					source: `${cls.file}:${m.line}`,
				};
			}
		}
		return { found: false, version: ix.version, message: `${e.name} has no member "${mem}" (searched ${chain.map((c) => c.name).join(' → ')}).`,
			didYouMean: chain.flatMap((c) => c.members.map((x) => x.name)).filter((n) => n.toLowerCase().includes(mem!.toLowerCase().slice(0, 4))).slice(0, 10) };
	}
	const ownMembers = e.members.filter((m) => !m.name.startsWith('_'));
	return {
		found: true,
		version: ix.version,
		symbol: e.name,
		kind: e.kind,
		import: importLine(e),
		signature: e.signature,
		extends: chain.slice(1).map((c) => c.name),
		deprecated: e.deprecated,
		doc: shortDoc(e.doc),
		source: `${e.file}:${e.line}`,
		members: ownMembers.map((m) => `${m.signature}${m.deprecated ? '  [DEPRECATED]' : ''}${firstLine(m.doc) ? ' — ' + firstLine(m.doc).slice(0, 100) : ''}`).slice(0, 80),
		inheritedMemberCount: chain.slice(1).reduce((n, c) => n + c.members.length, 0),
		otherDefinitions: hits.slice(1).map((h) => `${h.file}:${h.line}`),
	};
}

function inheritance(ix: ThreeIndex, e: SymbolEntry): SymbolEntry[] {
	const out = [e];
	let cur = e;
	for (let i = 0; i < 12 && cur.extends; i++) {
		const parent = ix.symbols.get(cur.extends.split('.').pop()!)?.find((x) => x.kind === 'class');
		if (!parent || out.includes(parent)) break;
		out.push(parent);
		cur = parent;
	}
	return out;
}

function suggest(ix: ThreeIndex, name: string): string[] {
	const low = name.toLowerCase();
	return [...ix.symbols.keys()]
		.map((k) => ({ k, s: score(k.toLowerCase(), low) }))
		.filter((x) => x.s > 0)
		.sort((a, b) => b.s - a.s)
		.slice(0, 8)
		.map((x) => x.k);
}

function score(candidate: string, q: string): number {
	if (candidate === q) return 100;
	if (candidate.startsWith(q)) return 60;
	if (candidate.includes(q)) return 40;
	if (q.includes(candidate) && candidate.length > 3) return 20;
	return 0;
}

export function apiSearch(query: string, opts: { kind?: string; limit?: number; includeAddons?: boolean }, projectDir?: string) {
	const ix = loadIndex(projectDir);
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	const results: { e: SymbolEntry; s: number }[] = [];
	for (const e of allSymbols(ix)) {
		if (opts.kind && e.kind !== opts.kind) continue;
		if (opts.includeAddons === false && e.addon) continue;
		if (e.name.startsWith('_')) continue;
		const name = e.name.toLowerCase();
		const summary = firstLine(e.doc).toLowerCase();
		let s = 0;
		for (const t of terms) {
			const ns = score(name, t);
			if (ns) s += ns;
			else if (summary.includes(t)) s += 10;
			else if (e.file.toLowerCase().includes(t)) s += 5;
			else { s = 0; break; }
		}
		if (s > 0) {
			if (e.deprecated) s -= 15;
			if (!e.imports.length) s -= 10;
			results.push({ e, s });
		}
	}
	results.sort((a, b) => b.s - a.s);
	const seen = new Set<string>();
	const out = [];
	for (const { e } of results) {
		const key = `${e.name}|${e.file}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ name: e.name, kind: e.kind, import: importLine(e), summary: firstLine(e.doc).slice(0, 160), deprecated: e.deprecated ? true : undefined, source: `${e.file}:${e.line}` });
		if (out.length >= (opts.limit ?? 20)) break;
	}
	return { version: ix.version, query, count: out.length, results: out };
}

export function tslLookup(name: string, projectDir?: string) {
	const ix = loadIndex(projectDir);
	const hits = (ix.symbols.get(name.trim()) ?? []).filter((e) => e.kind === 'tsl');
	if (!hits.length) {
		const close = allSymbols(ix).filter((e) => e.kind === 'tsl' && e.name.toLowerCase().includes(name.toLowerCase())).slice(0, 15).map((e) => e.name);
		return { found: false, version: ix.version, message: `No TSL function "${name}" in three ${ix.version}.`, didYouMean: [...new Set(close)] };
	}
	const e = hits[0];
	const params = [...e.doc.matchAll(/@param\s+\{([^}]*)\}\s+(\[?[\w.=]+\]?)\s*-?\s*(.*)/g)].map((m) => ({ name: m[2], type: m[1], description: m[3].trim() }));
	const returns = e.doc.match(/@returns?\s+\{([^}]*)\}/)?.[1];
	return {
		found: true, version: ix.version, name: e.name, import: importLine(e), signature: e.signature, params, returns,
		summary: firstLine(e.doc), deprecated: e.deprecated, source: `${e.file}:${e.line}`,
		usage: `import { ${e.name} } from '${e.addon ? e.imports[0] : 'three/tsl'}';\n// e.g. inside a node material:  material.colorNode = ${e.name}( ${paramNames(e.signature).join(', ')} );`,
		otherDefinitions: hits.slice(1).map((h) => `${h.file}:${h.line}`),
	};
}

/** Parameter names from a signature like "f( a = uv(), b = 1 )", dropping default values. */
function paramNames(sig: string): string[] {
	const open = sig.indexOf('(');
	if (open < 0) return [];
	const inner = sig.slice(open + 1, sig.lastIndexOf(')'));
	const out: string[] = [];
	let depth = 0;
	let cur = '';
	for (const ch of inner) {
		if ('([{'.includes(ch)) depth++;
		if (')]}'.includes(ch)) depth--;
		if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
	}
	out.push(cur);
	return out.map((x) => x.split('=')[0].trim()).filter(Boolean);
}

// ---------- deprecation checking ----------

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.html']);

function collectFiles(target: string, out: string[] = []): string[] {
	const s = statSync(target);
	if (s.isFile()) { out.push(target); return out; }
	for (const name of readdirSync(target)) {
		if (['node_modules', 'dist', 'build', '.git', '.next', 'coverage'].includes(name) || name.startsWith('.')) continue;
		const p = join(target, name);
		const st = statSync(p);
		if (st.isDirectory()) collectFiles(p, out);
		else if (CODE_EXT.has(extname(name))) out.push(p);
		if (out.length > 5000) break;
	}
	return out;
}

function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

interface Rule { d: Deprecation; re: RegExp; confidence: 'high' | 'medium' | 'low' }

function buildRules(ix: ThreeIndex): Rule[] {
	// Names that are also live members elsewhere produce noise; lower confidence for those.
	const liveMembers = new Set<string>();
	for (const e of allSymbols(ix)) for (const m of e.members) if (!m.deprecated) liveMembers.add(m.name);
	const seen = new Set<string>();
	const rules: Rule[] = [];
	for (const d of ix.deprecations) {
		if (!d.symbol || d.symbol.length < 3) continue;
		const key = `${d.kind}|${d.owner ?? ''}|${d.symbol}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const n = escapeRe(d.symbol);
		let re: RegExp;
		let confidence: Rule['confidence'];
		switch (d.kind) {
			case 'class':
				re = new RegExp(`\\b${n}\\b`);
				confidence = /^[A-Z]/.test(d.symbol) ? 'high' : 'medium';
				break;
			case 'method':
				re = new RegExp(`\\.${n}\\s*\\(`);
				confidence = liveMembers.has(d.symbol) ? 'low' : 'high';
				break;
			case 'function':
				re = new RegExp(`(?<![.\\w])${n}\\s*\\(|\\.${n}\\s*\\(`);
				confidence = liveMembers.has(d.symbol) ? 'low' : 'high';
				break;
			case 'option':
				re = new RegExp(`\\b${n}\\b`);
				confidence = 'low';
				break;
			default:
				re = new RegExp(`\\b${n}\\b`);
				confidence = /^[A-Z]/.test(d.symbol) ? 'high' : 'low';
		}
		rules.push({ d, re, confidence });
	}
	return rules;
}

export function checkDeprecations(path: string, opts: { minConfidence?: 'high' | 'medium' | 'low' }, projectDir?: string) {
	const ix = loadIndex(projectDir ?? (existsSync(path) && statSync(path).isDirectory() ? path : undefined));
	const target = resolve(path);
	if (!existsSync(target)) return { error: `Path not found: ${target}` };
	const rules = buildRules(ix);
	const order = { high: 3, medium: 2, low: 1 } as const;
	const min = order[opts.minConfidence ?? 'medium'];
	const findings: { file: string; line: number; code: string; deprecated: string; message: string; confidence: string; threeSource: string }[] = [];
	const files = collectFiles(target);
	for (const f of files) {
		const text = readFileSync(f, 'utf8');
		if (!/three|THREE|tsl|WebGPU|Renderer|Material|Geometry/.test(text)) continue;
		const lines = text.split('\n');
		lines.forEach((line, i) => {
			if (/^\s*(\/\/|\*)/.test(line)) return;
			const isThreeImport = /^\s*import\b.*from\s*['"]three(\/[\w/.-]*)?['"]/.test(line);
			const hitOnLine = new Set<string>();
			for (const r of rules) {
				// Several classes can deprecate the same method name; report each name once per line.
				if (hitOnLine.has(r.d.symbol)) continue;
				const importHit = isThreeImport && r.d.kind === 'function' && new RegExp(`[{,]\\s*${escapeRe(r.d.symbol)}\\s*[,}]`).test(line);
				if (!importHit && order[r.confidence] < min) continue;
				if (importHit || r.re.test(line)) {
					hitOnLine.add(r.d.symbol);
					const owners = rules.filter((x) => x.d.symbol === r.d.symbol && x.d.kind === r.d.kind && x.d.owner).map((x) => x.d.owner);
					findings.push({
						file: relative(process.cwd(), f) || f, line: i + 1, code: line.trim().slice(0, 160),
						deprecated: owners.length > 1 ? `${r.d.symbol}() on ${[...new Set(owners)].join(', ')}` : r.d.owner ? `${r.d.owner}.${r.d.symbol}` : r.d.symbol, message: r.d.message,
						confidence: importHit ? 'high' : r.confidence, threeSource: `${r.d.file}:${r.d.line}`,
					});
				}
			}
		});
	}
	return {
		version: ix.version,
		scannedFiles: files.length,
		rulesChecked: rules.length,
		findingCount: findings.length,
		findings: findings.slice(0, 300),
		note: findings.length ? 'Each message is the warning three.js itself prints; it names the replacement.' : `No deprecated three.js APIs found for ${ix.version}.`,
	};
}

export function listDeprecations(projectDir?: string) {
	const ix = loadIndex(projectDir);
	const seen = new Set<string>();
	return {
		version: ix.version,
		deprecations: ix.deprecations.filter((d) => {
			const k = d.message;
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		}).map((d) => ({ api: d.owner ? `${d.owner}.${d.symbol}` : d.symbol, kind: d.kind, message: d.message, source: `${d.file}:${d.line}` })),
	};
}
