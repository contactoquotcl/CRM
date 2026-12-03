import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakes } from './fakes.js';

process.env.PGLITE_DIR = 'memory://';
process.env.ADMIN_EMAIL = 'admin@test.cl';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.JWT_SECRET = 'test-secret';
const fakes = await startFakes({ pageSize: 5 });
const F = fakes.state;
for (const k of ['CHATWOOT_BASE_URL', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'RESEND_API_KEY', 'SMTP_HOST']) delete process.env[k];
Object.assign(process.env, { WC_BASE_URL: fakes.url, WC_CONSUMER_KEY: 'ck', WC_CONSUMER_SECRET: 'cs' });

const { initDb, query } = await import('../src/db.js');
const { seedAdmin } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');
const { syncAll } = await import('../src/catalog.js');
const { webPrice } = await import('../src/webprices.js');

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
  await syncAll({ reason: 'test' });
});
after(async () => { server.close(); await fakes.stop(); });

test('webPrice = costo / 0.75 (neto) y con IVA si la tienda lo guarda así', () => {
  assert.equal(webPrice(75000, 25, false), 100000);
  assert.equal(webPrice(100000, 25, false), 133333);
  assert.equal(webPrice(75000, 25, true), 119000);
  assert.equal(webPrice(100000, 25, true), 158667); // 133.333,33 × 1,19
});

test('vista previa y publicación en WooCommerce', async () => {
  await api('POST', '/api/products', { sku: 'ZD421-203', name: 'Zebra', price: 300000 });
  const plan = (await api('GET', '/api/catalog/web-prices')).data;
  const it = plan.items.find((x) => x.sku === 'ZD421-203');
  assert.equal(it.target, 476000); assert.equal(it.current, 389990); assert.equal(it.change, true);

  const r = (await api('POST', '/api/catalog/web-prices/apply', { skus: ['ZD421-203'] })).data;
  assert.equal(r.updated, 1);
  assert.equal(F.wooPuts[0].id, 101); assert.equal(F.wooPuts[0].body.regular_price, '476000');
  const again = (await api('GET', '/api/catalog/web-prices')).data.items.find((x) => x.sku === 'ZD421-203');
  assert.equal(again.change, false);
});

test('si cambia el dólar y la publicación automática está activa, sube los precios', async () => {
  await api('PUT', '/api/settings', { usd_manual_rate: '1000', usd_spread: '5' });
  assert.equal((await api('POST', '/api/products', { sku: 'ZT231', name: 'ZT231', currency: 'USD', price_usd: 100 })).status, 201);
  await api('PUT', '/api/settings', { web_price_auto: 'true' });
  const n = F.wooPuts.length;
  await api('PUT', '/api/settings', { usd_manual_rate: '1100' });
  const last = F.wooPuts.slice(n).find((x) => x.body.regular_price === String(Math.round(100 * 1105 / 0.75 * 1.19)));
  assert.ok(last, 'publicó el precio del producto en USD');
});

test('sin permiso de escritura informa el error y no sigue', async () => {
  await api('PUT', '/api/settings', { web_price_auto: 'false' });
  await query("UPDATE products SET price = price + 1000 WHERE sku='ZD421-203'");
  F.wooReadOnly = true;
  const r = (await api('POST', '/api/catalog/web-prices/apply', {})).data;
  assert.equal(r.updated, 0); assert.match(r.failed[0].error, /permiso de escritura/);
});

test('productos sin SKU en la tienda: se proponen por nombre/descripción y no se publican sin elegirlos', async () => {
  F.wooReadOnly = false;
  await api('POST', '/api/products', { sku: 'MI-INTERNO-1', name: 'Computador móvil Zebra TC21 Android', price: 300000 });
  await api('POST', '/api/products', { sku: 'MI-INTERNO-2', name: 'Computador móvil Zebra TC99 Android', price: 100 }); // modelo inexistente
  const plan = (await api('GET', '/api/catalog/web-prices')).data;
  const m = plan.items.find((x) => x.sku === 'MI-INTERNO-1');
  assert.ok(m && m.match === 'nombre' && m.wc_id === 112, 'propone el producto 112 por nombre');
  assert.ok(!plan.items.find((x) => x.sku === 'MI-INTERNO-2'), 'un modelo distinto no se propone');
  const before = F.wooPuts.length;
  await api('POST', '/api/catalog/web-prices/apply', {});
  assert.ok(!F.wooPuts.slice(before).some((x) => x.id === 112), 'sin selección no publica coincidencias por nombre');
  const pick = (await api('POST', '/api/catalog/web-prices/apply', { skus: ['MI-INTERNO-1'] })).data;
  assert.equal(pick.updated, 1);
});
