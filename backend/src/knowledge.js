// Conocimiento del chatbot: fichas técnicas y guías cargadas por el admin (PDF, Word, texto, CSV o pegado).
// - Guías (kind 'guia'): instrucciones por situación; entran SIEMPRE al prompt del bot (hasta un presupuesto de caracteres).
// - Fichas (kind 'ficha'): se consultan bajo demanda con la herramienta consultar_conocimiento (búsqueda por texto).
import { query } from './db.js';
import { norm } from './catalog.js';
import { HttpError } from './util.js';

export const GUIDE_BUDGET = 12000; // caracteres de guías que viajan siempre en el prompt
export const MAX_CHARS = 400000;
const CHUNK = 900;

export async function extractText(name, buf) {
  const ext = String(name).toLowerCase().split('.').pop();
  if (['txt', 'md', 'csv', 'json', 'html', 'htm'].includes(ext)) {
    let t = buf.toString('utf8');
    if (['html', 'htm'].includes(ext)) t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    return t;
  }
  if (ext === 'pdf') {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await pdfText(pdf, { mergePages: true });
    return Array.isArray(text) ? text.join('\n') : text;
  }
  if (ext === 'docx') {
    const mammoth = (await import('mammoth')).default;
    return (await mammoth.extractRawText({ buffer: buf })).value;
  }
  throw new HttpError(400, `Formato .${ext} no soportado. Usa PDF, Word (.docx), TXT, MD, CSV o pega el texto.`);
}

const clean = (t) => String(t || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

/** Parte el texto en trozos de ~900 caracteres respetando párrafos y frases. */
export function chunkText(text) {
  const paras = clean(text).split(/\n\s*\n/).flatMap((p) => {
    if (p.length <= CHUNK) return [p];
    return p.match(/[^.!?\n]+[.!?]*\s*|\n/g)?.reduce((acc, s) => {
      const last = acc[acc.length - 1];
      if (last !== undefined && last.length + s.length <= CHUNK) acc[acc.length - 1] = last + s; else acc.push(s);
      return acc;
    }, []).flatMap((x) => (x.length > CHUNK * 1.5 ? x.match(new RegExp(`.{1,${CHUNK}}`, 'gs')) : [x])) || [p];
  });
  const chunks = [];
  let cur = '';
  for (const p of paras.map((x) => x.trim()).filter(Boolean)) {
    if (cur && cur.length + p.length + 2 > CHUNK) { chunks.push(cur); cur = p; } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function reindex(docId, title, sku, content) {
  await query('DELETE FROM bot_doc_chunks WHERE doc_id=$1', [docId]);
  const chunks = chunkText(content);
  for (let i = 0; i < chunks.length; i++) {
    await query('INSERT INTO bot_doc_chunks(doc_id, idx, text, search_text) VALUES($1,$2,$3,$4)', [docId, i, chunks[i], norm(`${title} ${sku || ''} ${chunks[i]}`)]);
  }
  return chunks.length;
}

export async function saveDoc({ id, title, kind, sku, content, source_name, active, user_id }) {
  const t = String(title || '').trim();
  if (!t) throw new HttpError(400, 'Falta el título');
  const text = clean(content);
  if (!text) throw new HttpError(400, 'El documento no tiene texto (si es un PDF escaneado como imagen, no se puede leer: pega el texto o sube una versión con texto).');
  if (text.length > MAX_CHARS) throw new HttpError(400, `El documento es demasiado largo (${text.length.toLocaleString('es-CL')} caracteres; máximo ${MAX_CHARS.toLocaleString('es-CL')}). Divídelo en partes.`);
  const k = kind === 'guia' ? 'guia' : 'ficha';
  const s = String(sku || '').trim() || null;
  let docId = id;
  if (docId) {
    await query('UPDATE bot_docs SET title=$1, kind=$2, sku=$3, content=$4, active=COALESCE($5, active), updated_at=now() WHERE id=$6', [t, k, s, text, active ?? null, docId]);
  } else {
    docId = (await query('INSERT INTO bot_docs(title, kind, sku, content, source_name, uploaded_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [t, k, s, text, source_name || '', user_id || null])).rows[0].id;
  }
  const n = await reindex(docId, t, s, text);
  return { id: docId, chunks: n, chars: text.length };
}

const STOP = new Set(['de', 'la', 'el', 'los', 'las', 'un', 'una', 'que', 'es', 'y', 'o', 'en', 'con', 'para', 'por', 'del', 'al', 'se', 'su', 'como', 'cual', 'cuales', 'tiene', 'tienen']);

/** Busca fragmentos relevantes (texto completo en español; con SKU prioriza la ficha de ese producto). */
export async function searchKnowledge(q, { sku, limit = 4 } = {}) {
  const words = [...new Set(norm(q).split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/[^a-z0-9]/g, '')).filter(Boolean))].slice(0, 12);
  const params = [];
  let where = 'd.active';
  let rank = '0';
  if (words.length) {
    params.push(words.join(' | '));
    where += ` AND to_tsvector('spanish', c.search_text) @@ to_tsquery('spanish', $${params.length})`;
    rank = `ts_rank(to_tsvector('spanish', c.search_text), to_tsquery('spanish', $${params.length}))`;
  }
  let boost = '0';
  if (sku) { params.push(String(sku).toLowerCase()); boost = `CASE WHEN lower(d.sku)=$${params.length} THEN 1 ELSE 0 END`; }
  if (!words.length && !sku) return [];
  if (!words.length) where = `d.active AND lower(d.sku)=$${params.length}`;
  params.push(Math.min(Math.max(limit, 1), 8));
  const { rows } = await query(
    `SELECT d.id AS doc_id, d.title, d.kind, d.sku, c.idx, c.text, (${rank}) + (${boost}) AS score
     FROM bot_doc_chunks c JOIN bot_docs d ON d.id=c.doc_id WHERE ${where} ORDER BY score DESC, d.id, c.idx LIMIT $${params.length}`, params);
  return rows;
}

/** Guías activas que viajan siempre en el prompt (más recientes primero hasta el presupuesto). */
export async function guidesForPrompt() {
  const { rows } = await query("SELECT title, content FROM bot_docs WHERE active AND kind='guia' ORDER BY updated_at DESC, id DESC");
  let used = 0;
  const out = [];
  for (const g of rows) {
    if (used + g.content.length > GUIDE_BUDGET) continue;
    used += g.content.length;
    out.push(`### ${g.title}\n${g.content}`);
  }
  return out.length ? out.join('\n\n') : '';
}

export async function hasFicha(sku) {
  if (!sku) return false;
  return (await query("SELECT 1 FROM bot_docs WHERE active AND lower(sku)=lower($1) LIMIT 1", [sku])).rows.length > 0;
}
