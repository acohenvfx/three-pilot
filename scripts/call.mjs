// Minimal stdio MCP client for manual testing: node scripts/call.mjs <tool> '<json args>'
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const [tool, args = '{}'] = process.argv.slice(2);
const server = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
const pending = new Map();
server.stdout.on('data', (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf('\n')) >= 0) {
		const line = buf.slice(0, i); buf = buf.slice(i + 1);
		if (!line.trim()) continue;
		const msg = JSON.parse(line);
		pending.get(msg.id)?.(msg); pending.delete(msg.id);
	}
});
let id = 0;
const rpc = (method, params) => new Promise((ok) => { const n = ++id; pending.set(n, ok); server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'call', version: '0' } });
server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const res = tool === 'list' ? await rpc('tools/list', {}) : await rpc('tools/call', { name: tool, arguments: JSON.parse(args) });
const out = res.result ?? res.error;
if (out?.content) for (const c of out.content) {
	if (c.type === 'text') console.log(c.text);
	else if (c.type === 'image') { const f = `/tmp/preview-${Math.random().toString(36).slice(2, 7)}.png`; (await import('node:fs')).writeFileSync(f, Buffer.from(c.data, 'base64')); console.log('[image]', f); }
} else console.log(JSON.stringify(out, null, 2));
server.kill();
