// Dólar observado (Banco Central de Chile) y precios de productos en USD.
// Precio en pesos de un producto en USD = USD × (dólar observado + spread), redondeado al peso. El spread por defecto es $5
// (convención de los mayoristas). Se refresca una vez al día (y al vencer) y reprecia los productos en USD.
import { query, getSettings } from './db.js';

const BCCH_URL = () => process.env.BCCH_URL || 'https://si3.bcentral.cl/indicadoressiete/secure/Indicadoresdiarios.aspx';
const MINDICADOR_URL = () => process.env.MINDICADOR_URL || 'https://mindicador.cl/api/dolar';
export const chileDate = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });

const ENT = { '&oacute;': 'ó', '&Oacute;': 'Ó', '&nbsp;': ' ', '&amp;': '&' };
/** Extrae «Dólar observado» de la página de Indicadores diarios del Banco Central (formato chileno 1.031,93). */
export function parseBcch(html) {
  const text = String(html).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&(?:oacute|Oacute|nbsp|amp);/g, (m) => ENT[m]).replace(/\s+/g, ' ');
  const m = text.match(/D[óo]lar observado.{0,400}?(\d{1,3}(?:\.\d{3})*,\d{1,4})/i);
  if (!m) return null;
  const v = Number(m[1].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(v) && v > 300 && v < 3000 ? v : null;
}

async function http(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (QuotCRM)', Accept: 'text/html,application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

/** Consulta el valor vigente: primero la página del Banco Central; si falla, el espejo mindicador.cl (misma serie del Banco Central). */
export async function fetchObservedUsd() {
  const errors = [];
  try {
    const v = parseBcch(await (await http(BCCH_URL())).text());
    if (v) return { rate: v, source: 'Banco Central de Chile' };
    errors.push('no encontré «Dólar observado» en la página del Banco Central');
  } catch (e) { errors.push(`Banco Central: ${e.message}`); }
  try {
    const j = await (await http(MINDICADOR_URL())).json();
    const v = Number(j?.serie?.[0]?.valor);
    if (Number.isFinite(v) && v > 300 && v < 3000) return { rate: v, source: 'mindicador.cl (serie del Banco Central)' };
    errors.push('mindicador.cl sin valor');
  } catch (e) { errors.push(`mindicador.cl: ${e.message}`); }
  throw new Error(errors.join('; '));
}

const setSetting = (k, v) => query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [k, String(v)]);

/** Estado del tipo de cambio: observado, spread, valor efectivo (observado + spread, o el manual si se definió) y antigüedad. */
export async function usdInfo() {
  const s = await getSettings();
  const spread = Number(s.usd_spread);
  const manual = Number(s.usd_manual_rate);
  const observed = Number(s.usd_rate) || 0;
  const sp = Number.isFinite(spread) ? spread : 5;
  const base = manual > 0 ? manual : observed;
  return {
    observed, spread: sp, manual: manual > 0 ? manual : null, effective: base > 0 ? Math.round((base + sp) * 100) / 100 : 0,
    date: s.usd_rate_date || '', source: manual > 0 ? 'Valor manual (Admin)' : s.usd_rate_source || '', today: chileDate(),
    stale: !(manual > 0) && s.usd_rate_date !== chileDate(), error: s.usd_rate_error || '',
  };
}

export const usdToClp = (usd, effective) => Math.round(Number(usd) * effective);

/** Reprecia en pesos todos los productos en USD con el valor efectivo actual. Devuelve cuántos cambiaron. */
export async function applyUsdPrices() {
  const { effective } = await usdInfo();
  if (!(effective > 0)) return 0;
  const r = await query("UPDATE products SET price = ROUND(price_usd * $1)::int, updated_at = now() WHERE currency = 'USD' AND price_usd IS NOT NULL AND price <> ROUND(price_usd * $1)::int", [effective]);
  return r.rowCount || 0;
}

let lastTry = 0;
let inflight = null;
/** Si el dólar guardado no es de hoy, lo consulta (no más de una vez cada 10 min si falla) y reprecia. Nunca lanza. */
export async function ensureFreshUsd({ force = false } = {}) {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const info = await usdInfo();
      if (!force && (info.manual || info.date === chileDate())) return info;
      if (!force && Date.now() - lastTry < 10 * 60 * 1000) return info;
      lastTry = Date.now();
      try {
        const { rate, source } = await fetchObservedUsd();
        await setSetting('usd_rate', rate); await setSetting('usd_rate_date', chileDate()); await setSetting('usd_rate_source', source); await setSetting('usd_rate_error', '');
        const n = await applyUsdPrices();
        if (n) await (await import('./webprices.js')).autoPublishWebPrices();
        if (n) console.log(`[dolar] observado ${rate} (${source}); ${n} producto(s) en USD repreciados`);
      } catch (e) {
        await setSetting('usd_rate_error', `${new Date().toISOString().slice(0, 16)} ${e.message}`.slice(0, 300));
        console.error('[dolar] no se pudo actualizar:', e.message);
      }
      return await usdInfo();
    } catch (e) { console.error('[dolar]', e.message); return null; }
    finally { inflight = null; }
  })();
  return inflight;
}
