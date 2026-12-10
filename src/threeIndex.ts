// Builds a searchable index of the Three.js package installed in a project.
// Everything is read from node_modules/three, so answers match the version in use.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve, sep } from 'node:path';

export type SymbolKind = 'class' | 'function' | 'const' | 'method' | 'property' | 'tsl';

export interface Member {
	name: string;
	kind: 'method' | 'getter' | 'setter' | 'static' | 'property';
	signature: string;
	doc: string;
	line: number;
	deprecated?: string;
}

export interface SymbolEntry {
	name: string;
	kind: SymbolKind;
	file: string; // path relative to the three package root
	line: number;
	signature: string;
	doc: string;
	extends?: string;
	members: Member[];
	imports: string[]; // module specifiers that export it, e.g. "three", "three/webgpu", "three/addons/..."
	deprecated?: string;
	addon: boolean;
}

export interface Deprecation {
	symbol: string; // deprecated identifier (class, method, function)
	owner?: string; // class that owns a deprecated method
	kind: 'class' | 'method' | 'function' | 'option' | 'other';
	message: string;
	file: string;
	line: number;
}

export interface ThreeIndex {
	root: string;
	version: string;
	revision: string;
	symbols: Map<string, SymbolEntry[]>;
	deprecations: Deprecation[];
	entryPoints: Record<string, string>;
}

const cache = new Map<string, ThreeIndex>();

/** Walks up from dir looking for node_modules/three. */
function findThreeFrom(dir: string): string | undefined {
	let d = resolve(dir);
	for (;;) {
		const p = join(d, 'node_modules', 'three', 'package.json');
		if (existsSync(p)) return dirname(p);
		const up = dirname(d);
		if (up === d) return undefined;
		d = up;
	}
}

/** Finds the three package root, preferring the given project directory, then the copy bundled with three-pilot. */
export function resolveThreeRoot(projectDir?: string): string {
	const candidates = [projectDir, process.env.THREE_PILOT_PROJECT, process.cwd()].filter(Boolean) as string[];
	for (const dir of candidates) {
		const found = findThreeFrom(dir);
		if (found) return found;
	}
	const bundled = findThreeFrom(dirname(fileURLToPath(import.meta.url)));
	if (bundled) return bundled;
	throw new Error('Could not find a "three" package. Pass project_dir pointing at a project with three installed.');
}

function walk(dir: string, out: string[] = []): string[] {
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir)) {
		if (name === 'libs' || name.startsWith('.')) continue;
		const p = join(dir, name);
		const s = statSync(p);
		if (s.isDirectory()) walk(p, out);
		else if (name.endsWith('.js')) out.push(p);
	}
	return out;
}

/** Collects the set of files reachable from an entry file through export statements. */
function exportedFiles(entry: string, seen = new Set<string>()): Set<string> {
	if (seen.has(entry) || !existsSync(entry)) return seen;
	seen.add(entry);
	const text = readFileSync(entry, 'utf8');
	const re = /(?:export|import)\s[^;]*?from\s*['"](\.[^'"]+)['"]|import\s*['"](\.[^'"]+)['"]/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const spec = m[1] ?? m[2];
		exportedFiles(resolve(dirname(entry), spec), seen);
	}
	return seen;
}

function cleanDoc(raw: string): string {
	return raw
		.replace(/^\/\*\*|\*\/$/g, '')
		.split('\n')
		.map((l) => l.trim().replace(/^\/\*\*\s?/, '').replace(/\*\/$/, '').replace(/^\*\s?/, ''))
		.join('\n')
		.trim();
}

function docDeprecated(doc: string): string | undefined {
	const m = doc.match(/@deprecated\s*(.*)/);
	return m ? (m[1].trim() || 'deprecated') : undefined;
}

/** Parameter names of an arrow function expression such as "( a = uv(), b = 1 ) =>" or "Fn( ( [ a, b ] ) => ...". */
function arrowParams(expr: string): string[] {
	const start = expr.replace(/^\/\*@__PURE__\*\/\s*/, '').replace(/^Fn\(\s*/, '').replace(/^async\s*/, '');
	if (!start.startsWith('(')) return [];
	let depth = 0;
	let end = -1;
	for (let i = 0; i < start.length; i++) {
		if (start[i] === '(') depth++;
		else if (start[i] === ')' && --depth === 0) { end = i; break; }
	}
	if (end < 0 || !/^\s*=>/.test(start.slice(end + 1))) return [];
	const inner = start.slice(1, end).trim().replace(/^\[|\]$/g, '').replace(/^\{|\}$/g, '');
	const names: string[] = [];
	let d = 0;
	let cur = '';
	for (const ch of inner) {
		if ('([{'.includes(ch)) d++;
		if (')]}'.includes(ch)) d--;
		if (ch === ',' && d === 0) { names.push(cur); cur = ''; } else cur += ch;
	}
	names.push(cur);
	return names.map((n) => n.trim()).filter(Boolean).map((n) => n.split('=')[0].trim() + (n.includes('=') ? ' = ' + n.split('=').slice(1).join('=').trim() : ''));
}

interface Pending { doc: string; endLine: number }

function parseFile(abs: string, rel: string, imports: string[], addon: boolean): SymbolEntry[] {
	const text = readFileSync(abs, 'utf8');
	const lines = text.split('\n');
	const out: SymbolEntry[] = [];
	let pending: Pending | null = null;
	let current: SymbolEntry | null = null;
	let docBuf: string[] | null = null;

	const takeDoc = (lineNo: number): string => {
		if (pending && lineNo - pending.endLine <= 2) {
			const d = pending.doc;
			pending = null;
			return d;
		}
		pending = null;
		return '';
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (docBuf) {
			docBuf.push(line);
			if (line.includes('*/')) {
				pending = { doc: cleanDoc(docBuf.join('\n')), endLine: i };
				docBuf = null;
			}
			continue;
		}
		const trimmed = line.trim();
		if (trimmed.startsWith('/**')) {
			if (trimmed.includes('*/')) pending = { doc: cleanDoc(trimmed), endLine: i };
			else docBuf = [line];
			continue;
		}

		// Top-level class
		let m = line.match(/^(?:export\s+)?(?:default\s+)?class\s+(\w+)(?:\s+extends\s+([\w.]+))?/);
		if (m) {
			const doc = takeDoc(i);
			current = {
				name: m[1], kind: 'class', file: rel, line: i + 1, signature: trimmed.replace(/\s*\{\s*$/, ''),
				doc, extends: m[2], members: [], imports, addon, deprecated: docDeprecated(doc),
			};
			out.push(current);
			continue;
		}
		if (/^\}/.test(line)) { current = null; }

		// Class members: one tab of indentation in three.js style
		if (current) {
			m = line.match(/^\t(static\s+)?(async\s+)?(get\s+|set\s+)?(\*?[A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/);
			if (m && !/^(if|for|while|switch|return|catch|function)$/.test(m[4])) {
				const doc = takeDoc(i);
				const name = m[4].replace('*', '').trim();
				const kind: Member['kind'] = m[3] ? (m[3].trim() === 'get' ? 'getter' : 'setter') : m[1] ? 'static' : 'method';
				current.members.push({
					name, kind, line: i + 1, doc, deprecated: docDeprecated(doc),
					signature: `${m[1] ?? ''}${m[2] ?? ''}${m[3] ?? ''}${name}( ${m[5].trim()} )`.replace(/\(\s+\)/, '()'),
				});
				continue;
			}
			// Instance properties assigned in the constructor, documented with JSDoc
			m = line.match(/^\t\tthis\.(\w+)\s*=/);
			if (m && pending && i - pending.endLine <= 2) {
				const doc = takeDoc(i);
				if (!current.members.some((x) => x.name === m![1])) {
					current.members.push({ name: m[1], kind: 'property', line: i + 1, doc, signature: `.${m[1]}`, deprecated: docDeprecated(doc) });
				}
				continue;
			}
		}

		// Top-level exported functions and consts (TSL lives here)
		m = line.match(/^export\s+(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/);
		if (m) {
			const doc = takeDoc(i);
			const tslFile = rel.startsWith('src/nodes/') && imports.includes('three/tsl');
			out.push({ name: m[1], kind: doc.includes('@tsl') || tslFile ? 'tsl' : 'function', file: rel, line: i + 1,
				signature: `${m[1]}( ${m[2].trim()} )`.replace(/\(\s+\)/, '()'), doc, members: [], imports, addon, deprecated: docDeprecated(doc) });
			continue;
		}
		m = line.match(/^export\s+const\s+(\w+)\s*=\s*(.*)$/);
		if (m) {
			const doc = takeDoc(i);
			let params = [...doc.matchAll(/@param\s+\{[^}]*\}\s+\[?(\w+)(?![\w.])/g)].map((x) => x[1]);
			if (!params.length) params = arrowParams(m[2]);
			const isTsl = doc.includes('@tsl') || /Fn\(|nodeProxy|nodeObject|nodeImmutable|uniform\(|attribute\(/.test(m[2]) || (rel.startsWith('src/nodes/') && imports.includes('three/tsl'));
			out.push({ name: m[1], kind: isTsl ? 'tsl' : 'const', file: rel, line: i + 1,
				signature: params.length ? `${m[1]}( ${params.join(', ')} )` : m[1], doc, members: [], imports, addon, deprecated: docDeprecated(doc) });
			continue;
		}
		if (trimmed && !trimmed.startsWith('//') && !trimmed.startsWith('*')) {
			// any other statement breaks the doc association after two lines
			if (pending && i - pending.endLine > 2) pending = null;
		}
	}
	return out;
}

/** Finds warn()/warnOnce() calls that announce a deprecation, rename or removal. */
function parseDeprecations(abs: string, rel: string): Deprecation[] {
	const text = readFileSync(abs, 'utf8');
	const lines = text.split('\n');
	const out: Deprecation[] = [];
	const re = /(?:warn|warnOnce|console\.warn)\(\s*(['"`])((?:(?!\1).)*?(?:deprecated|renamed|removed|has been replaced)(?:(?!\1).)*)\1/i;
	let cls: string | undefined;
	let member: { name: string; kind: 'method' | 'function' } | undefined;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		let m = line.match(/^(?:export\s+)?(?:default\s+)?class\s+(\w+)/);
		if (m) { cls = m[1]; member = undefined; }
		m = line.match(/^\t(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?(\w+)\s*\([^)]*\)\s*\{/);
		if (m && cls && !/^(if|for|while|switch)$/.test(m[1])) member = { name: m[1], kind: 'method' };
		m = line.match(/^export\s+(?:const|function)\s+(\w+)/) ?? line.match(/^(?:const|function)\s+(\w+)\s*=?/);
		if (m) { member = { name: m[1], kind: 'function' }; if (!line.startsWith('\t')) cls = undefined; }
		if (/^\}/.test(line)) { cls = undefined; member = undefined; }

		const w = line.match(re);
		if (!w) continue;
		const message = w[2].trim();
		let symbol = member?.name ?? cls ?? '';
		let kind: Deprecation['kind'] = member?.kind === 'method' ? 'method' : member ? 'function' : cls ? 'class' : 'other';
		let owner = kind === 'method' ? cls : undefined;
		// A warning in a constructor deprecates the class itself
		if (symbol === 'constructor' && cls) { symbol = cls; kind = 'class'; owner = undefined; }
		// The message usually names the old API more precisely than the enclosing scope does.
		const prefix = message.match(/^(?:THREE\.)?(\w+):/)?.[1];
		const quoted = message.match(/"\.?([A-Za-z_$][\w$]*)(?:\(\))?"/)?.[1] ?? message.match(/\s\.([A-Za-z_$][\w$]*)\(\)/)?.[1];
		const subject = message.match(/(?:^|:\s*)(?:THREE\.)?([A-Z]\w+) has been/)?.[1];
		if (quoted && quoted !== symbol) {
			symbol = quoted;
			if (/param|propert|option/i.test(message)) kind = 'option';
			else if (prefix === 'TSL') { kind = 'function'; owner = undefined; }
			else if (/^[A-Z]/.test(quoted) && !message.includes(`.${quoted}`)) { kind = 'class'; owner = undefined; }
			else { kind = 'method'; owner = prefix && prefix !== 'TSL' ? prefix : cls; }
		} else if (subject && subject !== symbol && subject !== prefix) {
			symbol = subject; kind = 'other'; owner = undefined;
		}
		out.push({ symbol, owner, kind, message, file: rel, line: i + 1 });
	}
	return out;
}

export function loadIndex(projectDir?: string): ThreeIndex {
	const root = resolveThreeRoot(projectDir);
	const hit = cache.get(root);
	if (hit) return hit;

	const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	const version: string = pkg.version;
	const revision = `r${version.split('.')[1]}`;

	const entries: Record<string, string> = {
		three: 'src/Three.js',
		'three/webgpu': 'src/Three.WebGPU.js',
		'three/tsl': 'src/Three.TSL.js',
	};
	const fileImports = new Map<string, string[]>();
	for (const [spec, entry] of Object.entries(entries)) {
		for (const f of exportedFiles(join(root, entry))) {
			const r = relative(root, f);
			const list = fileImports.get(r) ?? [];
			list.push(spec);
			fileImports.set(r, list);
		}
	}

	const symbols = new Map<string, SymbolEntry[]>();
	const deprecations: Deprecation[] = [];
	const add = (e: SymbolEntry) => {
		const list = symbols.get(e.name) ?? [];
		list.push(e);
		symbols.set(e.name, list);
	};

	for (const abs of walk(join(root, 'src'))) {
		const rel = relative(root, abs).split(sep).join('/');
		const imports = fileImports.get(rel) ?? [];
		for (const e of parseFile(abs, rel, imports, false)) {
			// TSL functions are exported from three/tsl (and three/webgpu re-exports TSL)
			if (e.kind === 'tsl' && !e.imports.includes('three/tsl')) e.imports = [...e.imports, 'three/tsl'];
			add(e);
		}
		deprecations.push(...parseDeprecations(abs, rel));
	}
	for (const abs of walk(join(root, 'examples', 'jsm'))) {
		const rel = relative(root, abs).split(sep).join('/');
		const spec = 'three/addons/' + rel.replace(/^examples\/jsm\//, '');
		for (const e of parseFile(abs, rel, [spec], true)) add(e);
		deprecations.push(...parseDeprecations(abs, rel));
	}

	// Mark symbols named by deprecation warnings
	for (const d of deprecations) {
		if (d.kind === 'class' || d.kind === 'function') {
			for (const e of symbols.get(d.symbol) ?? []) {
				// TSL renames often warn from a wrapper in another file; match any TSL symbol of that name.
				if (e.file === d.file || (d.message.startsWith('TSL') && e.kind === 'tsl')) e.deprecated ??= d.message;
			}
		} else if (d.kind === 'method' && d.owner) {
			for (const e of symbols.get(d.owner) ?? []) {
				const mem = e.members.find((x) => x.name === d.symbol);
				if (mem) mem.deprecated ??= d.message;
			}
		}
	}

	for (const list of symbols.values()) {
		list.sort((a, b) => Number(a.addon) - Number(b.addon) || Number(b.imports.length > 0) - Number(a.imports.length > 0));
	}

	const index: ThreeIndex = { root, version, revision, symbols, deprecations, entryPoints: pkg.exports ?? {} };
	cache.set(root, index);
	return index;
}

export function allSymbols(index: ThreeIndex): SymbolEntry[] {
	return [...index.symbols.values()].flat();
}
