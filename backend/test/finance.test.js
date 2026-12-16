import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PGLITE_DIR = 'memory://';
process.env.ADMIN_EMAIL = 'admin@test.cl';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.JWT_SECRET = 'test-secret';
for (const k of ['WC_BASE_URL', 'CHATWOOT_BASE_URL', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'RESEND_API_KEY', 'SMTP_HOST']) delete process.env[k];

const { initDb } = await import('../src/db.js');
const { seedAdmin } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');
const { autoCategory } = await import('../src/finance.js');

let server, base, admin;
const api = async (method, path, body, token = admin) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const H = ['TipoDTE', 'Folio', 'FechaEmision', 'RutEmisor', 'RazonSocialEmisor', 'RutReceptor', 'RazonSocialReceptor', 'Total-Neto', 'Total-Exento', 'Total-IVA', 'Total-MontoTotal'];
const html = (rows) => `<html><body><table>${[H, ...rows].map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
const QUOT = '77.372.977-8';
const INGRAM = '96.999.999-9', TBK = '88.888.888-8', OTRO = '55.555.555-5';

before(async () => {
  await initDb(); await seedAdmin();
  server = createApp().listen(0); base = `http://127.0.0.1:${server.address().port}`;
  admin = (await api('POST', '/api/auth/login', { email: 'admin@test.cl', password: 'admin-pass-123' }, null)).data.token;
});
after(() => server?.close());

const ventas = html([
  ['33', '1001', '2026-11-05', QUOT, 'QUOT', '76.086.428-5', 'Acme SpA', '100000', '0', '19000', '119000'],
  ['33', '1002', '2026-11-06', QUOT, 'QUOT', '76.086.428-5', 'Acme SpA', '200000', '0', '38000', '238000'],
  ['61', '55', '2026-11-07', QUOT, 'QUOT', '76.086.428-5', 'Acme SpA', '10000', '0', '1900', '11900'],
]);
const compras = html([
  ['33', '501', '2026-11-03', INGRAM, 'INGRAM MICRO CHILE', QUOT, 'QUOT', '150000', '0', '28500', '178500'],
  ['33', '88', '2026-11-04', TBK, 'TRANSBANK S.A.', QUOT, 'QUOT', '3000', '0', '570', '3570'],
  ['33', '9', '2026-11-10', OTRO, 'Servicios Varios Ltda', QUOT, 'QUOT', '20000', '0', '3800', '23800'],
]);

test('clasificación automática por razón social', () => {
  assert.equal(autoCategory('INGRAM MICRO CHILE'), 'costo_ventas');
  assert.equal(autoCategory('Transbank S.A.'), 'financiero');
  assert.equal(autoCategory('Servicios Varios Ltda'), null);
});

test('subida de ventas y compras con el mismo flujo; estado de resultados del mes', async () => {
  const up = (await api('POST', '/api/conversion/upload', { files: [{ name: 'DTE_DOWN.xls', text: ventas }, { name: 'DTE_DOWN(1).xls', text: compras }] })).data;
  assert.equal(up.files[0].documents, 3); assert.equal(up.files[0].compras, 0);
  assert.equal(up.files[1].compras, 3); assert.equal(up.files[1].compras_created, 3);
  const again = (await api('POST', '/api/conversion/upload', { files: [{ name: 'DTE_DOWN(1).xls', text: compras }] })).data;
  assert.equal(again.files[0].compras_created, 0); assert.equal(again.files[0].compras_updated, 3);

  const st = (await api('GET', '/api/finance/statement')).data;
  const m = st.months.find((x) => x.period === '2026-11');
  assert.equal(m.ventas, 290000);
  assert.equal(m.costo_total, 150000);
  assert.equal(m.margen_bruto, 140000); assert.equal(m.margen_bruto_pct, 48.3);
  assert.equal(m.opex.sin_clasificar, 20000);
  assert.equal(m.financieros, 3000);
  assert.equal(m.resultado_antes_impuestos, 117000);
  assert.equal(m.iva_debito, 19000 + 38000 - 1900);
  assert.equal(m.iva_credito, 28500 + 570 + 3800);
  assert.equal(m.iva_a_pagar, 55100 - 32870);
});

test('clasificar proveedor, ajustes manuales y análisis', async () => {
  const r = await api('PUT', `/api/finance/suppliers/${OTRO.replace(/[^0-9kK]/g, '')}`, { category: 'marketing' });
  assert.equal(r.data.updated, 1);
  assert.equal((await api('POST', '/api/finance/entries', { period: '2026-11', concept: 'Remuneraciones', grp: 'opex', amount: 50000 })).status, 201);
  assert.equal((await api('POST', '/api/finance/entries', { period: '2026-11', concept: 'x', grp: 'otro', amount: 1 })).status, 400);
  const m = (await api('GET', '/api/finance/statement')).data.months.find((x) => x.period === '2026-11');
  assert.equal(m.opex.marketing, 20000); assert.equal(m.opex.sin_clasificar, undefined);
  assert.equal(m.opex_total, 70000);
  assert.equal(m.resultado_antes_impuestos, 140000 - 70000 - 3000);
  const a = (await api('GET', '/api/finance/analysis?period=2026-11')).data;
  assert.equal(a.top_clients[0].share, 100);
  assert.ok(a.alerts.some((x) => /Concentración de clientes/.test(x.text)));
  assert.equal(a.break_even, Math.round(73000 / 0.483));
  assert.equal(a.f29.vence, '2026-12-12');
});

test('cierre de mes: checklist, cierre, cambios posteriores y reapertura', async () => {
  const st = (await api('GET', '/api/finance/close/2026-11')).data;
  assert.equal(st.can_close, true);
  assert.equal(st.checks.find((c) => c.key === 'clasificacion').status, 'ok');
  const c = (await api('POST', '/api/finance/close/2026-11', { notes: 'ok' })).data;
  assert.ok(c.closed); assert.equal(c.closed.changed_after_close.length, 0);
  // nueva compra sin clasificar tras el cierre → el período queda marcado como modificado
  const extra = html([['33', '700', '2026-11-20', '44.444.444-4', 'Proveedor Nuevo', QUOT, 'QUOT', '10000', '0', '1900', '11900']]);
  await api('POST', '/api/conversion/upload', { files: [{ name: 'x(1).xls', text: extra }] });
  const after = (await api('GET', '/api/finance/close/2026-11')).data;
  assert.ok(after.closed.changed_after_close.some((d) => d.key === 'opex_total'));
  assert.equal((await api('POST', '/api/finance/close/2026-11', {})).status, 409); // pendiente sin clasificar
  assert.equal((await api('POST', '/api/finance/close/2026-11', { force: true })).status, 200);
  assert.equal((await api('DELETE', '/api/finance/close/2026-11')).status, 200);
  assert.equal((await api('GET', '/api/finance/close/2026-11')).data.closed, null);
});

test('solo administradores', async () => {
  assert.equal((await api('GET', '/api/finance/statement', null, null)).status, 401);
});
