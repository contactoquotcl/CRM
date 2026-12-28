import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakes, llmText, llmTool } from './fakes.js';

process.env.PGLITE_DIR = 'memory://';
process.env.ADMIN_EMAIL = 'admin@test.cl';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.JWT_SECRET = 'test-secret';
process.env.PDF_NO_COMPRESS = '1';

const fakes = await startFakes({ pageSize: 5 });
const F = fakes.state;
Object.assign(process.env, {
  WC_BASE_URL: fakes.url, WC_CONSUMER_KEY: 'ck', WC_CONSUMER_SECRET: 'cs', WC_WEBHOOK_SECRET: 'wc-hook',
  ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: fakes.url,
  BOT_RATE_IP_PER_MIN: '1000', BOT_SESSIONS_PER_IP_HOUR: '1000', BOT_RATE_SESSION_PER_MIN: '1000',
});

const { initDb, query } = await import('../src/db.js');
const { seedAdmin } = await import('../src/auth.js');
const { createApp } = await import('../src/app.js');
const { runTool, validateArgs } = await import('../src/chatbot/tools.js');
const { systemPrompt } = await import('../src/chatbot/prompt.js');
const { sanitizeUrls, createSession } = await import('../src/chatbot/engine.js');
const { waNumber } = await import('../src/util.js');
const { syncAll } = await import('../src/catalog.js');

let server, base, admin;
const api = async (method, path, { token, body } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text() };
};
const realSession = async () => {
  const { id } = await createSession();
  await query("UPDATE chat_sessions SET customer_rut='76.086.428-5', customer_company='Empresa Test SpA', customer_name='Cliente Test', customer_email='c@test.cl', customer_phone='+56987654321' WHERE id=$1", [id]);
  return (await query('SELECT * FROM chat_sessions WHERE id=$1', [id])).rows[0];
};
const ctx = (session = { id: 'x', order_fails: 0 }) => ({ session, handoff: async () => ({ ok: true }), saveContact: async () => {} });

before(async () => {
  await initDb(); await seedAdmin();
  server = createApp().listen(0); base = `http://127.0.0.1:${server.address().port}`;
  admin = (await api('POST', '/api/auth/login', { body: { email: 'admin@test.cl', password: 'admin-pass-123' } })).data.token;
  await syncAll({ reason: 'test' });
  // Producto solo del CRM (no existe en WooCommerce) y otro con el mismo SKU que uno de la tienda
  await query("INSERT INTO products(sku,name,description,price) VALUES('CRM-ONLY-1','Cabezal térmico Datamax I-4212','Repuesto cabezal 203 dpi para impresora industrial',150000)");
  await query("INSERT INTO products(sku,name,description,price) VALUES('ETQ-100X150-TD','Etiqueta térmica 100x150 (CRM)','Rollo etiquetas',3000)");
});
after(async () => { server?.close(); await fakes.stop(); });

test('waNumber normaliza celulares chilenos y rechaza basura', () => {
  assert.equal(waNumber('+56 9 1234 5678'), '56912345678');
  assert.equal(waNumber('9 1234 5678'), '56912345678');
  assert.equal(waNumber('abc'), '');
  assert.equal(waNumber('123'), '');
});

test('prompt: siempre ofrece chat, cotización y WhatsApp (solo con el número configurado)', () => {
  const p = systemPrompt('', { whatsapp: '56912345678' });
  assert.match(p, /OPCIONES PARA EL CLIENTE/);
  assert.match(p, /https:\/\/wa\.me\/56912345678/);
  assert.match(p, /por el chat/);
  assert.match(p, /Generar una cotización/);
  const sin = systemPrompt('');
  assert.doesNotMatch(sin, /wa\.me/);
  assert.match(sin, /derivar_ejecutivo\) para que lo contacte/);
});

test('sanitizeUrls: solo deja pasar el wa.me configurado', () => {
  const o = { whatsapp: '56912345678' };
  assert.match(sanitizeUrls('Escríbenos https://wa.me/56912345678 gracias', o), /wa\.me\/56912345678/);
  assert.match(sanitizeUrls('Escríbenos https://wa.me/56999999999', o), /enlace removido/);
  assert.match(sanitizeUrls('Escríbenos https://wa.me/56912345678', {}), /enlace removido/);
});

test('el ajuste chatbot_whatsapp se valida y se guarda', async () => {
  assert.equal((await api('PUT', '/api/settings', { token: admin, body: { chatbot_whatsapp: 'hola' } })).status, 400);
  const ok = await api('PUT', '/api/settings', { token: admin, body: { chatbot_whatsapp: '+56 9 1234 5678' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.chatbot_whatsapp, '+56 9 1234 5678');
});

test('buscar_productos encuentra productos que solo están en el CRM', async () => {
  const r = await runTool('buscar_productos', validateArgs('buscar_productos', { query: 'cabezal datamax' }).args, ctx());
  const crm = r.resultados.find((x) => x.sku === 'CRM-ONLY-1');
  assert.ok(crm, 'debe aparecer el producto del CRM');
  assert.equal(crm.origen, 'catalogo_crm');
  assert.match(r.nota, /solo por cotización/);
  assert.equal(JSON.stringify(r).includes('150000'), false); // sin costos ni precios en la búsqueda
  // sin tildes y en cualquier orden
  const r2 = await runTool('buscar_productos', { query: 'termico cabezal' }, ctx());
  assert.ok(r2.resultados.some((x) => x.sku === 'CRM-ONLY-1'));
});

test('un SKU que está en la tienda se muestra como producto de la tienda, no como "solo CRM"', async () => {
  const r = await runTool('buscar_productos', { query: 'ETQ-100X150-TD' }, ctx());
  const hits = r.resultados.filter((x) => x.sku === 'ETQ-100X150-TD');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].origen, undefined);
  assert.ok(hits[0].id);
});

test('ver_producto de un producto solo-CRM: precio costo/(1-margen), solo cotización', async () => {
  const r = await runTool('ver_producto', { sku: 'CRM-ONLY-1' }, ctx());
  assert.equal(r.ok, true);
  assert.equal(r.origen, 'catalogo_crm');
  assert.equal(r.precio_neto, 200000); // 150000 / 0.75
  assert.equal(r.precio_con_iva, 238000);
  assert.match(r.instruccion, /generar_cotizacion/);
});

test('armar_carrito rechaza productos solo-CRM y generar_cotizacion los cotiza con margen', async () => {
  const sess = await realSession();
  const c = await runTool('armar_carrito', { items: [{ sku: 'CRM-ONLY-1', cantidad: 2 }] }, ctx(sess));
  assert.equal(c.ok, false);
  assert.match(c.error, /solo se puede cotizar/);

  const q = await runTool('generar_cotizacion', {
    items: [{ sku: 'CRM-ONLY-1', cantidad: 2 }],
    cliente: { rut: '76.086.428-5', razon_social: 'Empresa Test SpA', nombre: 'Cliente Test', correo: 'c@test.cl', telefono: '+56987654321' },
  }, ctx(sess));
  assert.equal(q.ok, true, JSON.stringify(q));
  assert.equal(q.subtotal_neto, 400000);
  assert.equal(q.total_con_iva, 476000);
  assert.match(q.aviso, /Cabezal/);
});

test('auditoría «cursos»: «capacitación» (sin tilde) encuentra la categoría «Capacitaciones» y el bot la conoce', async () => {
  const { buildSearchText, searchCatalog, catalogCategories } = await import('../src/catalog.js');
  const p = { sku: 'CAP-ZEBRA-01', name: 'Taller de operación de impresoras Zebra', categories: 'Capacitaciones', short_description: 'Para tu equipo', description: '', attributes: '' };
  await query("INSERT INTO catalog_products(wc_id,sku,name,short_description,description,search_text,categories,regular_price,price,stock_status,permalink,product_type) VALUES(9001,$1,$2,$3,'',$4,$5,10000,10000,'instock','https://quot.cl/x','simple')",
    [p.sku, p.name, p.short_description, buildSearchText(p), p.categories]);
  for (const q of ['capacitación', 'capacitacion', 'capacitaciones', 'cursos', 'quiero un curso', 'talleres', 'entrenamiento para mi equipo']) {
    assert.ok((await searchCatalog({ query: q })).some((r) => r.sku === 'CAP-ZEBRA-01'), `«${q}» debe encontrar la capacitación`);
  }
  assert.ok((await catalogCategories()).includes('Capacitaciones'));
  const pr = systemPrompt('', { categories: ['Capacitaciones', 'Impresoras'] });
  assert.match(pr, /Capacitaciones · Impresoras/);
  assert.doesNotMatch(pr, /herramientas \(cursos/); // ya no se lista como algo ajeno al catálogo
  assert.match(pr, /NUNCA digas "no ofrecemos"/);
});

test('auditoría: si el modelo niega sin haber encontrado nada, se reemplaza la respuesta', async () => {
  const { handleUserMessage, createSession } = await import('../src/chatbot/engine.js');
  F.llmQueue = [llmText('Lamentablemente no ofrecemos cursos.')];
  const { id } = await createSession();
  const session = (await query('SELECT * FROM chat_sessions WHERE id=$1', [id])).rows[0];
  const r = await handleUserMessage(session, 'Tienen cursos?');
  const txt = JSON.stringify(r);
  assert.doesNotMatch(txt, /no ofrecemos cursos/);
  assert.match(txt, /No lo encontré/);
  F.llmQueue = [llmText('No tenemos descuentos por volumen en línea, pero un ejecutivo puede verlo.')];
  const r2 = await handleUserMessage(session, 'Hay descuentos?');
  assert.match(JSON.stringify(r2), /No tenemos descuentos/);
});
