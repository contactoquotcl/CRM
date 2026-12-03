// Precios de la tienda web (WooCommerce) = costo del CRM / (1 - margen). Margen por defecto 25 % → costo / 0.75.
// Los precios de la web llevan IVA incluido: precio = (costo / 0.75) × 1,19 (ajuste web_includes_iva, 'true' por defecto).
import { query, getSettings } from './db.js';
import { wcEnabled, wcSetRegularPrice } from './woo.js';
import { norm } from './catalog.js';

export const webPrice = (cost, marginPct, includesTax) => {
  const m = Math.min(Math.max(Number(marginPct) || 0, 0), 95) / 100;
  const net = Number(cost) / (1 - m);
  return Math.round(includesTax ? net * 1.19 : net); // un solo redondeo: (costo / 0.75) × 1,19
};

const STOP = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'para', 'con', 'sin', 'y', 'en', 'un', 'una', 'por', 'x']);
const tokens = (t) => norm(t).split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
const hasDigit = (w) => /\d/.test(w);

/** Coincidencia por nombre/descripción para productos cuyo SKU no existe en la tienda.
 *  Exige que estén todas las palabras con números (modelos, medidas) y ≥ 80 % del resto; si hay empate o duda, no propone. */
function nameMatch(prod, cands) {
  const pt = [...new Set(tokens(prod.name))];
  if (pt.length < 2) return null;
  const skuTok = norm(prod.sku).replace(/\s+/g, '');
  let best = null, second = 0;
  for (const c of cands) {
    const hay = new Set(tokens(`${c.name} ${c.sku} ${c.short_description}`));
    const full = new Set(tokens(c.search_text || `${c.name} ${c.description}`));
    const inAny = (w) => hay.has(w) || full.has(w);
    const nums = pt.filter(hasDigit);
    if (nums.some((w) => !inAny(w))) continue;
    const score = pt.filter(inAny).length / pt.length + (skuTok.length >= 4 && (hay.has(skuTok) || full.has(skuTok)) ? 0.5 : 0) + pt.filter((w) => hay.has(w)).length / pt.length * 0.1;
    if (score < 0.8) continue;
    if (!best || score > best.score) { second = best?.score || 0; best = { c, score }; } else if (score > second) second = score;
  }
  if (!best || best.score - second < 0.15) return null;
  return best;
}

/** Compara cada producto del CRM con el catálogo de la tienda: primero por SKU y, si no hay, por nombre/descripción (a revisar). */
export async function webPricePlan() {
  const s = await getSettings();
  const margin = Number(s.web_margin) || 25;
  const inc = s.web_includes_iva !== 'false'; // los precios publicados en la web llevan IVA
  const prods = (await query("SELECT sku, name, description, price AS cost, currency FROM products WHERE active AND price > 0 ORDER BY sku")).rows;
  const cat = (await query("SELECT wc_id, sku, name, short_description, description, search_text, regular_price AS current, product_type FROM catalog_products")).rows;
  const bySku = new Map(cat.filter((c) => c.sku).map((c) => [c.sku.toLowerCase(), c]));
  const used = new Set();
  const matched = [];
  const pending = [];
  for (const p of prods) {
    const c = bySku.get(p.sku.toLowerCase());
    if (c) { matched.push({ p, c, match: 'sku' }); used.add(c.wc_id); } else pending.push(p);
  }
  // por nombre: un producto de la tienda solo se asigna una vez (gana el mejor puntaje)
  const proposals = [];
  for (const p of pending) {
    const m = nameMatch(p, cat.filter((c) => !used.has(c.wc_id)));
    if (m) proposals.push({ p, c: m.c, match: 'nombre', score: m.score });
  }
  proposals.sort((x, y) => y.score - x.score);
  for (const pr of proposals) if (!used.has(pr.c.wc_id)) { used.add(pr.c.wc_id); matched.push(pr); }
  const items = matched.map(({ p, c, match }) => {
    const target = webPrice(p.cost, margin, inc);
    const variable = c.product_type !== 'simple';
    return { sku: p.sku, name: p.name, cost: p.cost, currency: p.currency, wc_id: c.wc_id, current: c.current, target, change: target !== c.current, match, wc_name: c.name, wc_sku: c.sku, skip: variable ? 'Producto variable: se edita en WooCommerce' : null };
  }).sort((x, y) => x.sku.localeCompare(y.sku));
  return { margin, includes_tax: inc, enabled: wcEnabled(), items, unmatched: pending.length - matched.filter((m) => m.match === 'nombre').length };
}

/** Publica los precios en WooCommerce. skus = lista a aplicar; sin lista solo se publican las coincidencias por SKU (las de nombre hay que elegirlas a mano). */
export async function applyWebPrices(skus = null) {
  if (!wcEnabled()) throw new Error('WooCommerce no está configurado en el servidor');
  const plan = await webPricePlan();
  const only = skus?.length ? new Set(skus.map((x) => String(x).toLowerCase())) : null;
  const out = { updated: 0, failed: [], skipped: 0 };
  for (const it of plan.items) {
    if (!it.change || it.skip || (only ? !only.has(it.sku.toLowerCase()) : it.match !== 'sku')) { if (it.skip) out.skipped++; continue; }
    try {
      await wcSetRegularPrice(it.wc_id, it.target);
      // el catálogo local sigue a la tienda; si no hay oferta vigente, price = regular_price
      await query('UPDATE catalog_products SET price = CASE WHEN price = regular_price THEN $1 ELSE price END, regular_price = $1 WHERE wc_id = $2', [it.target, it.wc_id]);
      out.updated++;
    } catch (e) {
      out.failed.push({ sku: it.sku, error: e.message });
      if (/permiso de escritura/.test(e.message)) break; // sin permiso no tiene sentido seguir
    }
  }
  if (out.updated) console.log(`[precios web] ${out.updated} precio(s) publicados en WooCommerce`);
  return out;
}

/** Tras cambiar el dólar: si la publicación automática está activa, sube los precios. Nunca lanza. */
export async function autoPublishWebPrices() {
  try {
    const s = await getSettings();
    if (s.web_price_auto === 'true' && wcEnabled()) await applyWebPrices();
  } catch (e) { console.error('[precios web] automático falló:', e.message); }
}
