// Catálogo maestro del CRM (tabla products) a disposición del chatbot.
// Los productos que están en la tienda WooCommerce se atienden con precio/stock en vivo; los que existen SOLO en el CRM
// se muestran con precio = costo / (1 - margen del bot) (el mismo que usará la cotización) y se venden solo por cotización.
import { query, getSettings } from '../db.js';
import { norm } from '../catalog.js';
import { ensureFreshUsd } from '../fx.js';
import { priceFromCost } from '../util.js';

const STOP = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'para', 'con', 'sin', 'y', 'en', 'un', 'una', 'por', 'x', 'o']);
const tokens = (t) => norm(t).split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
const hasDigit = (w) => /\d/.test(w);

export async function botMargin() {
  const s = await getSettings();
  const m = Number(String(s.bot_default_margin).replace(',', '.'));
  return Number.isFinite(m) && m >= 0 && m < 100 ? m : 25;
}

/** Precio de venta neto/con IVA de un producto de la maestra (null si no tiene costo). */
export function crmPrice(cost, margin) {
  if (!(cost > 0)) return null;
  const net = priceFromCost(cost, margin);
  return { precio_neto: net, precio_con_iva: Math.round(net * 1.19) };
}

/** Búsqueda por palabras (cualquier orden, sin tildes) en SKU, nombre y descripción de productos activos. */
export async function searchCrmProducts(text, limit = 8) {
  const q = norm(text || '');
  const qt = [...new Set(tokens(text || ''))];
  if (!qt.length) return [];
  const { rows } = await query('SELECT id, sku, name, description, price FROM products WHERE active=TRUE');
  const compact = q.replace(/\s+/g, '');
  const scored = [];
  for (const p of rows) {
    const skuN = norm(p.sku).replace(/\s+/g, '');
    const hay = new Set(tokens(`${p.name} ${p.sku} ${p.description}`));
    const hayText = norm(`${p.name} ${p.sku} ${p.description}`);
    const has = (w) => hay.has(w) || hayText.includes(w);
    const exactSku = !!skuN && skuN === compact;
    const nums = qt.filter(hasDigit);
    if (!exactSku && nums.some((w) => !has(w))) continue; // modelos y medidas deben estar
    const hits = qt.filter(has).length;
    if (!exactSku && hits / qt.length < 0.6) continue;
    const nameHits = qt.filter((w) => norm(p.name).includes(w)).length;
    scored.push({ p, score: (exactSku ? 10 : 0) + hits / qt.length * 2 + nameHits / qt.length });
  }
  scored.sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name));
  return scored.slice(0, limit).map((s) => s.p);
}

export async function getCrmBySku(sku) {
  if (!sku) return null;
  await ensureFreshUsd(); // productos en USD: precio al dólar del día
  return (await query('SELECT id, sku, name, description, price FROM products WHERE active=TRUE AND lower(sku)=lower($1) LIMIT 1', [sku])).rows[0] || null;
}
