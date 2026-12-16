import { Router } from 'express';
import { authenticate, requireAdmin } from '../auth.js';
import { HttpError } from '../util.js';
import { query } from '../db.js';
import { CATEGORIES, MANUAL_GROUPS, incomeStatement, analysis, closeStatus, closePeriod, reopenPeriod, closesList, setSupplierCategory, setPurchaseCategory } from '../finance.js';

export const financeRouter = Router();
financeRouter.use(authenticate, requireAdmin);

const period = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : '');
const need = (v) => { const p = period(v); if (!p) throw new HttpError(400, 'Período inválido (usa AAAA-MM)'); return p; };

financeRouter.get('/categories', (_req, res) => res.json({ categories: CATEGORIES, manual_groups: MANUAL_GROUPS }));

// Estado de resultados mensual + cierres
financeRouter.get('/statement', async (req, res) => {
  const [st, closes] = await Promise.all([incomeStatement({ from: period(req.query.from), to: period(req.query.to) }), closesList()]);
  res.json({ ...st, closes });
});

// Análisis financiero de un mes
financeRouter.get('/analysis', async (req, res) => res.json(await analysis(period(req.query.period))));

// Compras: documentos, filtrables
financeRouter.get('/purchases', async (req, res) => {
  const where = []; const params = [];
  const p = period(req.query.period);
  if (p) { params.push(`${p}-01`); params.push(`${p}-31`); where.push(`fecha BETWEEN $${params.length - 1} AND $${params.length}`); }
  if (req.query.category === 'none') where.push('category IS NULL');
  else if (CATEGORIES[req.query.category]) { params.push(req.query.category); where.push(`category = $${params.length}`); }
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q) { params.push(`%${q}%`); where.push(`(lower(razon) LIKE $${params.length} OR rut LIKE $${params.length} OR folio LIKE $${params.length})`); }
  const rows = (await query(`SELECT id, tipo, folio, fecha::text AS fecha, rut, razon, neto, exento, iva, total, category, cat_source FROM purchases ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY fecha DESC, id DESC LIMIT 500`, params)).rows;
  res.json({ items: rows });
});
financeRouter.patch('/purchases/:id', async (req, res) => {
  await setPurchaseCategory(Number(req.params.id), req.body?.category || null);
  res.json({ ok: true });
});

// Proveedores: totales y regla de categoría
financeRouter.get('/suppliers', async (req, res) => {
  const p = period(req.query.period);
  const params = []; let w = '';
  if (p) { params.push(`${p}-01`, `${p}-31`); w = 'WHERE fecha BETWEEN $1 AND $2'; }
  const rows = (await query(
    `SELECT p.rut, MAX(p.razon) AS razon, COUNT(*)::int AS docs, SUM(CASE WHEN p.tipo=61 THEN -(p.neto+p.exento) ELSE (p.neto+p.exento) END)::bigint AS net,
            COUNT(*) FILTER (WHERE p.category IS NULL)::int AS sin_clasificar,
            (SELECT category FROM supplier_rules r WHERE r.rut = p.rut) AS rule,
            MODE() WITHIN GROUP (ORDER BY p.category) AS category
       FROM purchases p ${w} GROUP BY p.rut ORDER BY net DESC LIMIT 300`, params)).rows;
  res.json({ items: rows.map((r) => ({ ...r, net: Number(r.net) })) });
});
financeRouter.put('/suppliers/:rut', async (req, res) => {
  const razon = (await query('SELECT razon FROM purchases WHERE rut=$1 LIMIT 1', [String(req.params.rut).replace(/[^0-9kK]/g, '').toUpperCase()])).rows[0]?.razon;
  res.json(await setSupplierCategory(req.params.rut, razon, req.body?.category || null));
});

// Ajustes manuales (remuneraciones, honorarios, variación de inventario, otros)
financeRouter.get('/entries', async (req, res) => {
  const p = period(req.query.period);
  res.json({ items: (await query(`SELECT id, period, concept, grp, amount FROM manual_entries ${p ? 'WHERE period=$1' : ''} ORDER BY period DESC, id DESC LIMIT 500`, p ? [p] : [])).rows });
});
financeRouter.post('/entries', async (req, res) => {
  const b = req.body || {};
  const amount = Math.round(Number(b.amount));
  if (!period(b.period)) throw new HttpError(400, 'Período inválido');
  if (!String(b.concept || '').trim()) throw new HttpError(400, 'Falta el concepto');
  if (!MANUAL_GROUPS[b.grp]) throw new HttpError(400, 'Tipo de ajuste inválido');
  if (!Number.isFinite(amount) || amount === 0) throw new HttpError(400, 'Monto inválido');
  const r = await query('INSERT INTO manual_entries(period, concept, grp, amount, created_by) VALUES($1,$2,$3,$4,$5) RETURNING id', [b.period, String(b.concept).trim().slice(0, 200), b.grp, amount, req.user.id]);
  res.status(201).json({ id: r.rows[0].id });
});
financeRouter.delete('/entries/:id', async (req, res) => { await query('DELETE FROM manual_entries WHERE id=$1', [Number(req.params.id)]); res.json({ ok: true }); });

// Cierre de mes
financeRouter.get('/close/:period', async (req, res) => res.json(await closeStatus(need(req.params.period))));
financeRouter.post('/close/:period', async (req, res) => res.json(await closePeriod(need(req.params.period), req.user.id, { notes: req.body?.notes, force: !!req.body?.force })));
financeRouter.delete('/close/:period', async (req, res) => { await reopenPeriod(need(req.params.period)); res.json({ ok: true }); });
