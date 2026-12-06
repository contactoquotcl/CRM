import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';

process.env.PGLITE_DIR = 'memory://';
process.env.ADMIN_EMAIL = 'admin@test.cl';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.JWT_SECRET = 'test-secret';
for (const k of ['WC_BASE_URL', 'CHATWOOT_BASE_URL', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'RESEND_API_KEY', 'SMTP_HOST']) delete process.env[k];

const { initDb } = await import('../src/db.js');
const { seedAdmin } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');
const { runTool, validateArgs } = await import('../src/chatbot/tools.js');
const { guidesForPrompt, chunkText } = await import('../src/knowledge.js');
const { systemPrompt } = await import('../src/chatbot/prompt.js');

let server, base, admin;
const api = async (method, path, body, token = admin) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const pdfBuf = (text) => new Promise((resolve) => {
  const d = new PDFDocument(); const c = [];
  d.on('data', (x) => c.push(x)); d.on('end', () => resolve(Buffer.concat(c)));
  d.text(text); d.end();
});
before(async () => {
  await initDb(); await seedAdmin();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await api('POST', '/api/auth/login', { email: 'admin@test.cl', password: 'admin-pass-123' }, null)).data.token;
});
after(() => server.close());

test('chunkText parte textos largos en trozos acotados', () => {
  const t = Array.from({ length: 40 }, (_, i) => `Párrafo ${i}. ` + 'Texto de relleno sobre impresoras. '.repeat(6)).join('\n\n');
  const c = chunkText(t);
  assert.ok(c.length > 3); assert.ok(c.every((x) => x.length <= 1400));
});

test('solo admin; subir texto, PDF y Word; listar', async () => {
  assert.equal((await api('GET', '/api/bot-docs', null, null)).status, 401);
  const a = await api('POST', '/api/bot-docs', { title: 'Ficha ZD421', kind: 'ficha', sku: 'ZD421-203', text: 'La impresora Zebra ZD421 admite ribbon de cera, mixto y resina de hasta 74 metros. Resolución 203 dpi. Interfaz USB y Ethernet opcional. Garantía del fabricante de 1 año.' });
  assert.equal(a.status, 201); assert.ok(a.data.chunks >= 1);
  const pdf = await pdfBuf('Ficha lector 3nStar SC100: lector laser USB plug and play, alcance de lectura 40 cm, compatible con Windows y macOS.');
  const b = await api('POST', '/api/bot-docs', { name: 'sc100.pdf', data: pdf.toString('base64'), kind: 'ficha', sku: '3NS-SC100' });
  assert.equal(b.status, 201, JSON.stringify(b.data));
  assert.equal((await api('POST', '/api/bot-docs', { name: 'x.exe', data: Buffer.from('x').toString('base64') })).status, 400);
  const list = (await api('GET', '/api/bot-docs')).data;
  assert.equal(list.items.length, 2);
});

test('el bot consulta fichas por texto y por SKU; sin datos no inventa', async () => {
  const v = validateArgs('consultar_conocimiento', { consulta: 'ribbon compatible' });
  assert.ok(v.ok);
  const r = await runTool('consultar_conocimiento', v.args, {});
  assert.ok(r.total >= 1 && /ribbon/i.test(r.fragmentos[0].texto));
  const s = await runTool('consultar_conocimiento', { consulta: 'alcance de lectura', sku: '3NS-SC100' }, {});
  assert.match(s.fragmentos[0].texto, /40 cm/);
  const none = await runTool('consultar_conocimiento', { consulta: 'helicóptero submarino' }, {});
  assert.equal(none.total, 0); assert.match(none.nota, /No inventes/);
});

test('las guías entran al prompt (con la salvaguarda de reglas) y se pueden desactivar', async () => {
  const g = await api('POST', '/api/bot-docs', { title: 'Cliente pide factura', kind: 'guia', text: 'Si el cliente pide factura, explícale que se emite al confirmar el pago y pide el RUT.' });
  assert.equal(g.status, 201);
  const guides = await guidesForPrompt();
  assert.match(guides, /Cliente pide factura/);
  const p = systemPrompt(guides);
  assert.match(p, /GUÍAS DEL EQUIPO/); assert.match(p, /NUNCA pueden contradecir/); assert.match(p, /consultar_conocimiento/);
  await api('PATCH', `/api/bot-docs/${g.data.id}`, { active: false });
  assert.equal(await guidesForPrompt(), '');
  assert.ok(!systemPrompt('').includes('GUÍAS DEL EQUIPO'));
});

test('editar contenido reindexa y borrar elimina', async () => {
  const id = (await api('GET', '/api/bot-docs')).data.items.find((x) => x.sku === 'ZD421-203').id;
  await api('PATCH', `/api/bot-docs/${id}`, { content: 'Nueva ficha: la ZD421 usa cabezal con garantía de 6 meses.' });
  assert.equal((await runTool('consultar_conocimiento', { consulta: 'ribbon resina' }, {})).total, 0);
  assert.ok((await runTool('consultar_conocimiento', { consulta: 'garantía cabezal' }, {})).total >= 1);
  await api('DELETE', `/api/bot-docs/${id}`);
  assert.equal((await runTool('consultar_conocimiento', { consulta: 'garantía cabezal' }, {})).total, 0);
});
