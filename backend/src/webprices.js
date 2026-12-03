// Precios de la tienda web (WooCommerce) = costo del CRM / (1 - margen). Margen por defecto 25 % → costo / 0.75.
// El precio de Woo se envía neto, o con IVA si la tienda guarda precios con IVA (WC_PRICES_INCLUDE_TAX).
import { query, getSettings } from './db.js';
import { wcConfig } from './config.js';
import { wcEnabled, wcSetRegularPrice } from './woo.js';

export const webPrice = (cost, marginPct, includesTax) => {
  const m = Math.min(Math.max(Number(marginPct) || 0, 0), 95) / 100;
  const net = Math.round(Number(cost) / (1 - m));
  return includesTax ? Math.round(net * 1.19) : net;
};

/** Compara cada producto del CRM (por SKU) con el catálogo de la tienda y devuelve lo que cambiaría. */
export async function webPricePlan() {
  const s = await getSettings();
  const margin = Number(s.web_margin) || 25;
  const inc = wcConfig().pricesIncludeTax;
  const rows = (await query(`
    SELECT p.sku, p.name, p.price AS cost, p.currency, c.wc_id, c.regular_price AS current, c.product_type
    FROM products p JOIN catalog_products c ON lower(c.sku) = lower(p.sku)
    WHERE p.active AND p.price > 0 AND c.sku <> '' ORDER BY p.sku`)).rows;
  const items = rows.map((r) => {
    const target = webPrice(r.cost, margin, inc);
    const variable = r.product_type !== 'simple';
    return { sku: r.sku, name: r.name, cost: r.cost, currency: r.currency, wc_id: r.wc_id, current: r.current, target, change: target !== r.current, skip: variable ? 'Producto variable: se edita en WooCommerce' : null };
  });
  return { margin, includes_tax: inc, enabled: wcEnabled(), items };
}

/** Publica los precios en WooCommerce. skus = lista a aplicar (vacío/omitido = todos los que cambian). */
export async function applyWebPrices(skus = null) {
  if (!wcEnabled()) throw new Error('WooCommerce no está configurado en el servidor');
  const plan = await webPricePlan();
  const only = skus?.length ? new Set(skus.map((x) => String(x).toLowerCase())) : null;
  const out = { updated: 0, failed: [], skipped: 0 };
  for (const it of plan.items) {
    if (!it.change || it.skip || (only && !only.has(it.sku.toLowerCase()))) { if (it.skip) out.skipped++; continue; }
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
