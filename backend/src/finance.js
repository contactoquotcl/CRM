// Finanzas: compras (facturas recibidas del SII), clasificación de gastos, estado de resultados mensual, IVA, análisis y cierre de mes.
// Base devengada por fecha de emisión de los documentos del SII; lo que no viene en facturas (remuneraciones, honorarios, ajustes de inventario) se agrega como «ajuste manual».
import { query, getSettings } from './db.js';
import { HttpError } from './util.js';

const cleanRut = (v = '') => String(v).replace(/[^0-9kK]/g, '').toUpperCase();

export const CATEGORIES = {
  costo_ventas: { label: 'Costo de ventas (mercadería)', group: 'costo' },
  logistica: { label: 'Fletes y logística', group: 'costo' },
  marketing: { label: 'Marketing y publicidad', group: 'opex' },
  tecnologia: { label: 'Software y tecnología', group: 'opex' },
  servicios: { label: 'Servicios profesionales', group: 'opex' },
  oficina: { label: 'Oficina, arriendo y servicios básicos', group: 'opex' },
  otros_opex: { label: 'Otros gastos operacionales', group: 'opex' },
  financiero: { label: 'Gastos financieros y comisiones', group: 'financiero' },
  activo_fijo: { label: 'Activo fijo / inversión (no es gasto del mes)', group: 'excluir' },
  no_considerar: { label: 'No considerar (personal / ajeno al negocio)', group: 'excluir' },
};
export const MANUAL_GROUPS = { ingreso: 'Otros ingresos', costo: 'Costo de ventas', opex: 'Gastos operacionales', financiero: 'Gastos financieros' };

const norm = (s = '') => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const KEYWORDS = [
  ['costo_ventas', ['ingram', 'intcomex', 'tech data', 'techdata', 'zebra', 'nexsys', 'tecnoglobal', 'dimerc', 'distribuidora', 'mayorista', 'importadora', 'comercial']],
  ['financiero', ['transbank', 'santander', 'banco', 'bci', 'itau', 'scotiabank', 'bice', 'mercado pago', 'mercadopago', 'getnet', 'webpay', 'fintoc', 'khipu', 'flow ', 'tenpo', 'factoring', 'leasing']],
  ['marketing', ['google ads', 'google ireland', 'google cloud', 'meta platforms', 'facebook', 'tiktok', 'linkedin', 'publicidad', 'marketing', 'mailchimp', 'canva']],
  ['tecnologia', ['render', 'vercel', 'github', 'anthropic', 'openai', 'amazon web', 'aws', 'microsoft', 'notion', 'zoom', 'godaddy', 'nic chile', 'cloudflare', 'digitalocean', 'hosting', 'software', 'twilio', 'chatwoot', 'wordpress', 'woocommerce', 'atlassian', 'slack']],
  ['logistica', ['starken', 'chilexpress', 'correos de chile', 'blue express', 'bluex', 'transporte', 'flete', 'courier', 'despacho', 'pullman cargo']],
  ['servicios', ['asesor', 'contab', 'abogad', 'consult', 'honorario', 'auditor']],
  ['oficina', ['arriendo', 'inmobiliaria', 'enel', 'aguas ', 'entel', 'movistar', 'claro', 'wom', 'vtr', 'gtd', 'luz ', 'cge', 'coworking']],
];
/** Clasificación automática por palabras clave de la razón social (heurística: se puede corregir por proveedor). */
export function autoCategory(razon) {
  const t = ` ${norm(razon)} `;
  for (const [cat, words] of KEYWORDS) if (words.some((w) => t.includes(w))) return cat;
  return null;
}

export async function supplierRules() {
  return new Map((await query('SELECT rut, category FROM supplier_rules')).rows.map((r) => [r.rut, r.category]));
}

export async function setSupplierCategory(rut, razon, category) {
  const r = cleanRut(rut);
  if (!r) throw new HttpError(400, 'RUT inválido');
  if (category !== null && !CATEGORIES[category]) throw new HttpError(400, 'Categoría inválida');
  if (category === null) {
    await query('DELETE FROM supplier_rules WHERE rut=$1', [r]);
    const rows = (await query("SELECT id, razon FROM purchases WHERE rut=$1 AND cat_source <> 'manual'", [r])).rows;
    for (const p of rows) { const c = autoCategory(p.razon); await query("UPDATE purchases SET category=$1, cat_source=$2 WHERE id=$3", [c, c ? 'auto' : '', p.id]); }
    return { updated: rows.length };
  }
  await query('INSERT INTO supplier_rules(rut, razon, category) VALUES($1,$2,$3) ON CONFLICT (rut) DO UPDATE SET category=EXCLUDED.category, razon=EXCLUDED.razon, updated_at=now()', [r, String(razon || '').slice(0, 200), category]);
  const u = await query("UPDATE purchases SET category=$1, cat_source='rule' WHERE rut=$2 AND cat_source <> 'manual'", [category, r]);
  return { updated: u.rowCount || 0 };
}

export async function setPurchaseCategory(id, category) {
  if (category !== null && !CATEGORIES[category]) throw new HttpError(400, 'Categoría inválida');
  const p = (await query('SELECT rut, razon FROM purchases WHERE id=$1', [id])).rows[0];
  if (!p) throw new HttpError(404, 'Documento no encontrado');
  if (category === null) {
    const rule = (await query('SELECT category FROM supplier_rules WHERE rut=$1', [p.rut])).rows[0]?.category;
    const c = rule || autoCategory(p.razon);
    await query('UPDATE purchases SET category=$1, cat_source=$2 WHERE id=$3', [c || null, rule ? 'rule' : c ? 'auto' : '', id]);
  } else await query("UPDATE purchases SET category=$1, cat_source='manual' WHERE id=$2", [category, id]);
}

// ---------------------------------------------------------------- estado de resultados
const monthOf = (d) => String(d).slice(0, 7);
const nextMonth = (p) => { const [y, m] = p.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
const prevMonth = (p) => { const [y, m] = p.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const monthsBetween = (a, b) => { const out = []; for (let p = a; p <= b; p = nextMonth(p)) { out.push(p); if (out.length > 600) break; } return out; };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const sign = (tipo) => (tipo === 61 ? -1 : 1);
const netOf = (r) => {
  const n = r.neto + r.exento;
  return (r.tipo === 39 || r.tipo === 41) && !n ? Math.round(r.total / 1.19) : n;
};

async function loadAll() {
  const sales = (await query("SELECT id, tipo, fecha::text AS fecha, rut, razon, neto, exento, iva, total FROM invoices WHERE tipo IN (33,34,39,41,56,61)")).rows;
  const purchases = (await query('SELECT id, tipo, folio, fecha::text AS fecha, rut, razon, neto, exento, iva, total, category, cat_source FROM purchases')).rows;
  const manual = (await query('SELECT id, period, concept, grp, amount FROM manual_entries ORDER BY id')).rows;
  return { sales, purchases, manual };
}

function emptyMonth(period) {
  return { period, ventas: 0, ventas_docs: 0, nc_emitidas: 0, otros_ingresos: 0, ingresos: 0, costo: {}, costo_total: 0, margen_bruto: 0, margen_bruto_pct: null, opex: {}, opex_total: 0, resultado_operacional: 0, resultado_operacional_pct: null, financieros: 0, resultado_antes_impuestos: 0, resultado_pct: null, compras_docs: 0, compras_netas: 0, excluidos: 0, sin_clasificar_docs: 0, manual: [], iva_debito: 0, iva_credito: 0 };
}

/** Estado de resultados de todos los meses con datos (desde el primero hasta el último), con IVA encadenado. */
export async function statements() {
  const { sales, purchases, manual } = await loadAll();
  const periods = [...sales.map((r) => monthOf(r.fecha)), ...purchases.map((r) => monthOf(r.fecha)), ...manual.map((m) => m.period)].sort();
  if (!periods.length) return { months: [], data: { sales, purchases, manual } };
  const months = new Map(monthsBetween(periods[0], periods[periods.length - 1]).map((p) => [p, emptyMonth(p)]));
  for (const r of sales) {
    const m = months.get(monthOf(r.fecha)); const s = sign(r.tipo);
    m.ventas += s * netOf(r); m.iva_debito += s * r.iva;
    if (r.tipo === 61) m.nc_emitidas += netOf(r); else m.ventas_docs++;
  }
  for (const r of purchases) {
    const m = months.get(monthOf(r.fecha)); const s = sign(r.tipo); const v = s * (r.neto + r.exento);
    m.compras_docs++;
    const cat = r.category && CATEGORIES[r.category] ? r.category : null;
    if (cat !== 'no_considerar') m.iva_credito += s * r.iva;
    if (!cat) { m.sin_clasificar_docs++; m.opex.sin_clasificar = (m.opex.sin_clasificar || 0) + v; continue; }
    const g = CATEGORIES[cat].group;
    if (g === 'excluir') { m.excluidos += v; continue; }
    m.compras_netas += v;
    if (g === 'costo') m.costo[cat] = (m.costo[cat] || 0) + v;
    else if (g === 'opex') m.opex[cat] = (m.opex[cat] || 0) + v;
    else m.financieros += v;
  }
  for (const e of manual) {
    const m = months.get(e.period); if (!m) continue;
    m.manual.push({ id: e.id, concept: e.concept, grp: e.grp, amount: e.amount });
    if (e.grp === 'ingreso') m.otros_ingresos += e.amount;
    else if (e.grp === 'costo') m.costo.ajuste_manual = (m.costo.ajuste_manual || 0) + e.amount;
    else if (e.grp === 'opex') m.opex.ajuste_manual = (m.opex.ajuste_manual || 0) + e.amount;
    else if (e.grp === 'financiero') m.financieros += e.amount;
  }
  let rem = 0;
  for (const m of months.values()) {
    m.ingresos = m.ventas + m.otros_ingresos;
    m.costo_total = Object.values(m.costo).reduce((a, b) => a + b, 0);
    m.margen_bruto = m.ingresos - m.costo_total; m.margen_bruto_pct = pct(m.margen_bruto, m.ingresos);
    m.opex_total = Object.values(m.opex).reduce((a, b) => a + b, 0);
    m.resultado_operacional = m.margen_bruto - m.opex_total; m.resultado_operacional_pct = pct(m.resultado_operacional, m.ingresos);
    m.resultado_antes_impuestos = m.resultado_operacional - m.financieros; m.resultado_pct = pct(m.resultado_antes_impuestos, m.ingresos);
    const net = m.iva_debito - m.iva_credito - rem; // IVA del mes menos remanente de crédito de meses anteriores
    m.iva_remanente_anterior = rem;
    if (net >= 0) { m.iva_a_pagar = net; rem = 0; } else { m.iva_a_pagar = 0; rem = -net; }
    m.iva_remanente = rem;
  }
  return { months: [...months.values()], data: { sales, purchases, manual } };
}

const latestWithData = (months) => { for (let i = months.length - 1; i >= 0; i--) if (months[i].ventas_docs || months[i].compras_docs || months[i].ingresos || months[i].costo_total) return months[i].period; return months.at(-1)?.period || null; };

export async function incomeStatement({ from, to } = {}) {
  const { months } = await statements();
  if (!months.length) return { months: [], categories: CATEGORIES, range: null };
  const last = to || latestWithData(months);
  const first = from || months.find((m) => m.period >= prevMonthN(last, 11))?.period || months[0].period;
  const sel = months.filter((m) => m.period >= first && m.period <= last);
  return { months: sel, categories: CATEGORIES, range: { from: first, to: last }, available: { from: months[0].period, to: months.at(-1).period } };
}
function prevMonthN(p, n) { let x = p; for (let i = 0; i < n; i++) x = prevMonth(x); return x; }

// ---------------------------------------------------------------- análisis
export async function analysis(period) {
  const { months, data } = await statements();
  if (!months.length) return null;
  const P = period || latestWithData(months);
  const byP = new Map(months.map((m) => [m.period, m]));
  const cur = byP.get(P);
  if (!cur) throw new HttpError(404, 'No hay datos para ese mes');
  const prev = byP.get(prevMonth(P)) || null; const yoy = byP.get(prevMonthN(P, 12)) || null;
  const year = P.slice(0, 4);
  const ytdMonths = months.filter((m) => m.period.startsWith(year) && m.period <= P);
  const sum = (k) => ytdMonths.reduce((a, m) => a + m[k], 0);
  const ytd = { ingresos: sum('ingresos'), costo_total: sum('costo_total'), margen_bruto: sum('margen_bruto'), opex_total: sum('opex_total'), financieros: sum('financieros'), resultado_antes_impuestos: sum('resultado_antes_impuestos') };
  ytd.margen_bruto_pct = pct(ytd.margen_bruto, ytd.ingresos); ytd.resultado_pct = pct(ytd.resultado_antes_impuestos, ytd.ingresos);

  const top = (rows, keyFn, valFn) => {
    const m = new Map();
    for (const r of rows) { const k = keyFn(r); const e = m.get(k) || m.set(k, { rut: r.rut, name: r.razon || r.rut, net: 0, docs: 0, category: r.category }).get(k); e.net += valFn(r); e.docs++; }
    return [...m.values()].filter((x) => x.net > 0).sort((a, b) => b.net - a.net);
  };
  const sP = data.sales.filter((r) => monthOf(r.fecha) === P);
  const clients = top(sP, (r) => r.rut || r.razon, (r) => sign(r.tipo) * netOf(r));
  const totalSales = clients.reduce((a, c) => a + c.net, 0);
  const pP = data.purchases.filter((r) => monthOf(r.fecha) === P && r.category !== 'no_considerar');
  const suppliers = top(pP, (r) => r.rut || r.razon, (r) => sign(r.tipo) * (r.neto + r.exento));
  const totalPurch = suppliers.reduce((a, c) => a + c.net, 0);
  const withShare = (list, total) => list.slice(0, 5).map((c) => ({ ...c, share: pct(c.net, total) }));

  const breakdown = [];
  for (const [k, v] of Object.entries({ ...cur.costo, ...cur.opex })) if (v) breakdown.push({ key: k, label: CATEGORIES[k]?.label || (k === 'sin_clasificar' ? 'Sin clasificar' : k === 'ajuste_manual' ? 'Ajustes manuales' : k), amount: v, share: pct(v, cur.costo_total + cur.opex_total + cur.financieros) });
  if (cur.financieros) breakdown.push({ key: 'financiero', label: 'Gastos financieros', amount: cur.financieros, share: pct(cur.financieros, cur.costo_total + cur.opex_total + cur.financieros) });
  breakdown.sort((a, b) => b.amount - a.amount);

  const mbp = cur.margen_bruto_pct;
  const breakEven = mbp && mbp > 0 ? Math.round((cur.opex_total + cur.financieros) / (mbp / 100)) : null;
  const [yy, mm] = nextMonth(P).split('-');
  const f29 = { period: P, vence: `${yy}-${mm}-12`, vence_en_linea: `${yy}-${mm}-20`, iva_debito: cur.iva_debito, iva_credito: cur.iva_credito, remanente_anterior: cur.iva_remanente_anterior, a_pagar: cur.iva_a_pagar, remanente: cur.iva_remanente };

  const alerts = [];
  const add = (level, text) => alerts.push({ level, text });
  if (clients[0] && pct(clients[0].net, totalSales) > 40) add('warn', `Concentración de clientes: ${clients[0].name} representa el ${pct(clients[0].net, totalSales)}% de las ventas netas del mes.`);
  if (suppliers[0] && pct(suppliers[0].net, totalPurch) > 30) add('info', `Proveedor dominante: ${suppliers[0].name} concentra el ${pct(suppliers[0].net, totalPurch)}% de las compras netas.`);
  if (cur.sin_clasificar_docs) add('warn', `${cur.sin_clasificar_docs} documento(s) de compra sin clasificar; hoy se cuentan como gasto operacional. Clasifícalos en la pestaña Compras.`);
  if (cur.resultado_antes_impuestos < 0) add('bad', `El mes cierra con pérdida antes de impuestos (${cur.resultado_antes_impuestos.toLocaleString('es-CL')}).`);
  if (prev && prev.ingresos > 0 && cur.ingresos < prev.ingresos * 0.8) add('warn', `Las ventas cayeron ${Math.round((1 - cur.ingresos / prev.ingresos) * 100)}% respecto del mes anterior.`);
  if (prev && prev.margen_bruto_pct !== null && mbp !== null && mbp < prev.margen_bruto_pct - 5) add('warn', `El margen bruto bajó ${Math.round((prev.margen_bruto_pct - mbp) * 10) / 10} puntos respecto del mes anterior.`);
  if (cur.ingresos > 0 && cur.costo_total === 0) add('warn', 'Hay ventas pero no hay costo de ventas: revisa que estén cargadas las facturas de compra o agrega un ajuste manual de costo.');
  if (cur.ingresos > 0 && cur.financieros / cur.ingresos > 0.02) add('info', `Los gastos financieros son ${pct(cur.financieros, cur.ingresos)}% de las ventas.`);
  if (cur.nc_emitidas) add('info', `Notas de crédito emitidas en el mes: ${cur.nc_emitidas.toLocaleString('es-CL')} netos.`);
  add('info', f29.a_pagar ? `IVA del mes a pagar en el F29: ${f29.a_pagar.toLocaleString('es-CL')} (vence el ${dmy(f29.vence)}; ${dmy(f29.vence_en_linea)} si declaras en línea).` : `IVA: crédito fiscal remanente de ${f29.remanente.toLocaleString('es-CL')} para el mes siguiente (F29 vence el ${dmy(f29.vence)}).`);

  const trend = months.filter((m) => m.period <= P).slice(-12);
  return { period: P, current: cur, previous: prev, last_year: yoy, ytd, top_clients: withShare(clients, totalSales), top_suppliers: withShare(suppliers, totalPurch), breakdown, break_even: breakEven, f29, alerts, trend };
}

// ---------------------------------------------------------------- cierre de mes
const SNAP_KEYS = ['ingresos', 'costo_total', 'opex_total', 'financieros', 'resultado_antes_impuestos', 'iva_a_pagar'];
const dmy = (iso) => iso.split('-').reverse().join('-');
const monthEnd = (p) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

export async function closeStatus(period) {
  const { months, data } = await statements();
  const m = months.find((x) => x.period === period);
  if (!m) throw new HttpError(404, 'No hay datos para ese mes');
  const today = new Date().toISOString().slice(0, 10);
  const end = monthEnd(period);
  const lastUp = async (table, from, to) => (await query(`SELECT MAX(uploaded_at) AS d, COUNT(*)::int AS n FROM ${table} WHERE fecha BETWEEN $1 AND $2`, [from, to])).rows[0];
  const start = `${period}-01`;
  const si = await lastUp('invoices', start, end); const pu = await lastUp('purchases', start, end);
  const checks = [];
  const add = (key, label, status, detail, blocking = false) => checks.push({ key, label, status, detail, blocking });
  add('mes_terminado', 'El mes ya terminó', today > end ? 'ok' : 'warn', today > end ? `Terminó el ${end}.` : `Faltan días para que termine (${end}); las cifras aún pueden cambiar.`, today <= end);
  add('ventas', 'Facturas de venta cargadas', si.n ? (si.d && new Date(si.d) > new Date(`${end}T23:59:59Z`) ? 'ok' : 'warn') : 'bad', si.n ? `${si.n} documento(s). ${si.d && new Date(si.d) > new Date(`${end}T23:59:59Z`) ? 'Cargadas después del cierre del mes.' : 'La última carga fue antes de que terminara el mes: vuelve a descargar y subir el archivo del SII.'}` : 'No hay facturas de venta del mes. Sube el DTE_DOWN de emitidas.', !si.n);
  add('compras', 'Facturas de compra cargadas', pu.n ? (pu.d && new Date(pu.d) > new Date(`${end}T23:59:59Z`) ? 'ok' : 'warn') : 'bad', pu.n ? `${pu.n} documento(s). ${pu.d && new Date(pu.d) > new Date(`${end}T23:59:59Z`) ? 'Cargadas después del cierre del mes.' : 'La última carga fue antes de que terminara el mes: vuelve a descargar y subir el archivo del SII.'}` : 'No hay facturas de compra del mes. Sube el DTE_DOWN de recibidas.', !pu.n);
  add('clasificacion', 'Compras clasificadas', m.sin_clasificar_docs ? 'bad' : 'ok', m.sin_clasificar_docs ? `${m.sin_clasificar_docs} documento(s) sin categoría (hoy cuentan como gasto operacional).` : 'Todas las compras tienen categoría.');
  add('costo', 'Costo de ventas registrado', m.ingresos > 0 && m.costo_total === 0 ? 'warn' : 'ok', m.ingresos > 0 && m.costo_total === 0 ? 'Hay ventas pero ningún costo de ventas.' : 'Hay costo de ventas para el período.');
  add('ajustes', 'Ajustes manuales revisados (remuneraciones, honorarios, inventario)', m.manual.length ? 'ok' : 'warn', m.manual.length ? `${m.manual.length} ajuste(s) registrados.` : 'No hay ajustes: las remuneraciones y honorarios no vienen en las facturas del SII. Si no hay, puedes cerrar igual.');
  add('iva', 'IVA y F29', 'info', m.iva_a_pagar ? `IVA a pagar ${m.iva_a_pagar.toLocaleString('es-CL')} (débito ${m.iva_debito.toLocaleString('es-CL')} − crédito ${m.iva_credito.toLocaleString('es-CL')}).` : `Crédito fiscal remanente ${m.iva_remanente.toLocaleString('es-CL')}.`);
  const row = (await query('SELECT closed_at, closed_by, notes, snapshot FROM period_closes WHERE period=$1', [period])).rows[0];
  let closed = null;
  if (row) {
    const snap = JSON.parse(row.snapshot || '{}');
    const diffs = SNAP_KEYS.filter((k) => (snap[k] ?? 0) !== (m[k] ?? 0)).map((k) => ({ key: k, closed: snap[k] ?? 0, now: m[k] ?? 0 }));
    closed = { closed_at: row.closed_at, notes: row.notes, snapshot: snap, changed_after_close: diffs };
  }
  return { period, checks, can_close: !checks.some((c) => c.blocking), closed, month: m };
}

export async function closePeriod(period, userId, { notes = '', force = false } = {}) {
  const st = await closeStatus(period);
  const blocking = st.checks.filter((c) => c.blocking);
  if (blocking.length) throw new HttpError(400, `No se puede cerrar: ${blocking.map((c) => c.label).join('; ')}.`);
  const pending = st.checks.filter((c) => c.status === 'bad');
  if (pending.length && !force) throw new HttpError(409, `Hay pendientes: ${pending.map((c) => c.label).join('; ')}. Confirma para cerrar igual.`);
  const snap = Object.fromEntries(SNAP_KEYS.map((k) => [k, st.month[k]]));
  Object.assign(snap, { margen_bruto: st.month.margen_bruto, resultado_operacional: st.month.resultado_operacional });
  await query('INSERT INTO period_closes(period, closed_by, notes, snapshot) VALUES($1,$2,$3,$4) ON CONFLICT (period) DO UPDATE SET closed_at=now(), closed_by=EXCLUDED.closed_by, notes=EXCLUDED.notes, snapshot=EXCLUDED.snapshot', [period, userId || null, String(notes).slice(0, 1000), JSON.stringify(snap)]);
  return closeStatus(period);
}
export const reopenPeriod = (period) => query('DELETE FROM period_closes WHERE period=$1', [period]);
export async function closesList() {
  const { months } = await statements();
  const rows = (await query('SELECT period, closed_at, snapshot FROM period_closes')).rows;
  const byP = new Map(months.map((m) => [m.period, m]));
  return Object.fromEntries(rows.map((r) => { const s = JSON.parse(r.snapshot || '{}'); const m = byP.get(r.period); return [r.period, { closed_at: r.closed_at, changed: !!m && SNAP_KEYS.some((k) => (s[k] ?? 0) !== (m[k] ?? 0)) }]; }));
}
export { getSettings };
