import { Router } from 'express';
import { query } from '../db.js';
import { authenticate, requireAdmin } from '../auth.js';
import { HttpError } from '../util.js';
import { extractText, saveDoc, searchKnowledge, GUIDE_BUDGET } from '../knowledge.js';

export const botDocsRouter = Router();
botDocsRouter.use(authenticate, requireAdmin);

botDocsRouter.get('/', async (_req, res) => {
  const { rows } = await query(`SELECT d.id, d.title, d.kind, d.sku, d.source_name, d.active, d.updated_at, length(d.content) AS chars,
    (SELECT COUNT(*)::int FROM bot_doc_chunks c WHERE c.doc_id=d.id) AS chunks FROM bot_docs d ORDER BY d.kind, d.title`);
  const guideChars = rows.filter((r) => r.kind === 'guia' && r.active).reduce((a, r) => a + r.chars, 0);
  res.json({ items: rows, guide_chars: guideChars, guide_budget: GUIDE_BUDGET });
});

botDocsRouter.get('/:id', async (req, res) => {
  const d = (await query('SELECT id, title, kind, sku, content, source_name, active FROM bot_docs WHERE id=$1', [Number(req.params.id)])).rows[0];
  if (!d) throw new HttpError(404, 'Documento no encontrado');
  res.json(d);
});

// Prueba de recuperación: qué fragmentos vería el bot para una pregunta
botDocsRouter.post('/test', async (req, res) => {
  const rows = await searchKnowledge(String(req.body?.q || ''), { sku: req.body?.sku });
  res.json(rows.map((r) => ({ title: r.title, kind: r.kind, sku: r.sku, text: r.text })));
});

// Subida: { name, data (base64) } o { name, text }; más title, kind ('ficha'|'guia'), sku
botDocsRouter.post('/', async (req, res) => {
  const b = req.body || {};
  let content = b.text;
  if (!content) {
    if (!b.data) throw new HttpError(400, 'Falta el archivo o el texto');
    const buf = Buffer.from(String(b.data), 'base64');
    if (buf.length > 12 * 1024 * 1024) throw new HttpError(400, 'El archivo supera 12 MB');
    try { content = await extractText(b.name || 'archivo.txt', buf); }
    catch (e) { throw e instanceof HttpError ? e : new HttpError(400, `No pude leer el archivo: ${e.message}`); }
  }
  const title = b.title || String(b.name || '').replace(/\.[^.]+$/, '');
  res.status(201).json(await saveDoc({ title, kind: b.kind, sku: b.sku, content, source_name: b.name, user_id: req.user?.id }));
});

botDocsRouter.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const cur = (await query('SELECT * FROM bot_docs WHERE id=$1', [id])).rows[0];
  if (!cur) throw new HttpError(404, 'Documento no encontrado');
  const b = req.body || {};
  res.json(await saveDoc({ id, title: b.title ?? cur.title, kind: b.kind ?? cur.kind, sku: b.sku !== undefined ? b.sku : cur.sku, content: b.content ?? cur.content, active: b.active }));
});

botDocsRouter.delete('/:id', async (req, res) => {
  await query('DELETE FROM bot_docs WHERE id=$1', [Number(req.params.id)]);
  res.json({ ok: true });
});
