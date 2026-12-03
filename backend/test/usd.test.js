import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.PGLITE_DIR = 'memory://';
process.env.ADMIN_EMAIL = 'admin@test.cl';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.JWT_SECRET = 'test-secret';
for (const k of ['WC_BASE_URL', 'CHATWOOT_BASE_URL', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'RESEND_API_KEY', 'SMTP_HOST']) delete process.env[k];

let bcchValue = '1.031,93';
const fx = http.createServer((req, res) => {
  if (req.url.startsWith('/bcch')) { res.setHeader('Content-Type', 'text/html'); return res.end(`<html><body><table><tr><td>D&oacute;lar observado <img alt="x"></td><td>${bcchValue}</td></tr></table></body></html>`); }
  res.statusCode = 404; res.end();
});
await new Promise((r) => fx.listen(0, r));
process.env.BCCH_URL = `http://127.0.0.1:${fx.address().port}/bcch`;
process.env.MINDICADOR_URL = `http://127.0.0.1:${fx.address().port}/nope`;

const { initDb, query } = await import('../src/db.js');
const { seedAdmin } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');
const { parseBcch, ensureFreshUsd } = await import('../src/fx.js');

let server, base, admin;
const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: `Bearer ${admin}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
before(async () => {
  await initDb(); await seedAdmin();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await api('POST', '/api/auth/login', { email: 'admin@test.cl', password: 'admin-pass-123' })).data.token;
});
after(() => { server.close(); fx.close(); });

test('parseBcch lee el formato chileno', () => {
  assert.equal(parseBcch('<td>Dólar observado</td><td>1.031,93</td>'), 1031.93);
  assert.equal(parseBcch('<td>D&oacute;lar observado</td><td>967,79</td>'), 967.79);
  assert.equal(parseBcch('<td>Euro</td><td>1.100,00</td>'), null);
});

test('producto en USD: precio = USD × (observado + 5); los existentes siguen en CLP y se pueden pasar a USD', async () => {
  const clp = (await api('POST', '/api/products', { sku: 'A-CLP', name: 'En pesos', price: 10000 })).data;
  assert.equal(clp.currency, 'CLP'); assert.equal(clp.price, 10000);

  const u = await api('POST', '/api/products', { sku: 'A-USD', name: 'En dólares', currency: 'USD', price_usd: 10 });
  assert.equal(u.status, 201);
  assert.equal(u.data.currency, 'USD');
  assert.equal(u.data.price, Math.round(10 * (1031.93 + 5))); // 10.369

  const fxInfo = (await api('GET', '/api/products/fx')).data;
  assert.equal(fxInfo.observed, 1031.93); assert.equal(fxInfo.effective, 1036.93);

  // pasar el producto en pesos a USD
  const sw = await api('PATCH', `/api/products/${clp.id}`, { currency: 'USD', price_usd: 2.5 });
  assert.equal(sw.data.currency, 'USD'); assert.equal(sw.data.price, Math.round(2.5 * 1036.93));
  // y de vuelta a pesos
  const back = await api('PATCH', `/api/products/${clp.id}`, { currency: 'CLP', price: 9000 });
  assert.equal(back.data.currency, 'CLP'); assert.equal(back.data.price, 9000); assert.equal(back.data.price_usd, null);
});

test('USD sin precio en dólares se rechaza; un precio en pesos no pisa a un producto en USD', async () => {
  assert.equal((await api('POST', '/api/products', { sku: 'B', name: 'x', currency: 'USD' })).status, 400);
  const p = (await query("SELECT id FROM products WHERE sku='A-USD'")).rows[0];
  const r = await api('PATCH', `/api/products/${p.id}`, { price: 1, name: 'En dólares 2' });
  assert.equal(r.data.price, Math.round(10 * 1036.93));
});

test('cambio de día: reprecia todos los productos en USD', async () => {
  bcchValue = '1.000,00';
  await query("UPDATE settings SET value='2000-01-01' WHERE key='usd_rate_date'");
  await ensureFreshUsd({ force: true });
  const p = (await query("SELECT price FROM products WHERE sku='A-USD'")).rows[0];
  assert.equal(p.price, 10 * 1005);
});

test('si el Banco Central falla se conserva el último valor; el valor manual manda', async () => {
  bcchValue = 'sin dato';
  await ensureFreshUsd({ force: true });
  const info = (await api('GET', '/api/products/fx')).data;
  assert.equal(info.observed, 1000); assert.ok(info.error);
  const s = await api('PUT', '/api/settings', { usd_manual_rate: '1100', usd_spread: '5' });
  assert.equal(s.status, 200);
  const p = (await query("SELECT price FROM products WHERE sku='A-USD'")).rows[0];
  assert.equal(p.price, 10 * 1105);
});

test('importar CSV con precio USD', async () => {
  const r = await api('POST', '/api/products/import', { rows: [{ sku: 'IMP-1', name: 'Imp', price_usd: '3,5' }, { sku: 'IMP-2', name: 'Imp2', price: '5000' }] });
  assert.equal(r.data.created, 2);
  const a = (await query("SELECT currency, price FROM products WHERE sku='IMP-1'")).rows[0];
  assert.equal(a.currency, 'USD'); assert.equal(a.price, Math.round(3.5 * 1105));
});

test('búsqueda de productos: varias palabras en cualquier orden, sin tildes, en nombre y descripción', async () => {
  await api('POST', '/api/products', { sku: 'S-1', name: 'Impresora Zebra térmica', description: 'Etiquetas 4 pulgadas', price: 1000 });
  const f = async (q) => (await api('GET', `/api/products?q=${encodeURIComponent(q)}`)).data.map((p) => p.sku);
  assert.deepEqual(await f('termica zebra'), ['S-1']);
  assert.deepEqual(await f('ETIQUETAS pulgadas'), ['S-1']);
  assert.deepEqual(await f('zebra inexistente'), []);
});
