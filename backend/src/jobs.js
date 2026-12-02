import { query } from './db.js';
import { wcConfig } from './config.js';
import { wcEnabled } from './woo.js';
import { runAuto } from './followup.js';
import { ensureFreshUsd } from './fx.js';
import { runAlerts } from './alerts.js';
import { syncAll } from './catalog.js';

// Carga inicial del catálogo (si está vacío) y reconciliación periódica con WooCommerce.
export function startBackgroundJobs() {
  // Seguimientos automáticos de cotizaciones (solo actúan si hay correo configurado y cotizaciones en modo "auto").
  setInterval(() => runAuto().then((r) => r.length && console.log(`[seguimiento] ${r.filter((x) => x.ok).length}/${r.length} enviados`)).catch((e) => console.error('[seguimiento] falló:', e.message)), 15 * 60 * 1000).unref();
  setTimeout(() => runAuto().catch(() => {}), 60 * 1000).unref();
  // Alertas de conversaciones sin atender (revisa cada minuto mientras el servicio está despierto).
  setInterval(() => runAlerts().then((r) => r.length && console.log(`[alertas] ${r.length} enviadas`)).catch((e) => console.error('[alertas] falló:', e.message)), 60 * 1000).unref();
  // Dólar observado: se consulta al arrancar y luego cada 30 min (solo vuelve a consultar si el valor guardado no es de hoy)
  setTimeout(() => ensureFreshUsd().catch(() => {}), 5 * 1000).unref();
  setInterval(() => ensureFreshUsd().catch(() => {}), 30 * 60 * 1000).unref();
  if (!wcEnabled()) {
    console.log('[catalog] WooCommerce no configurado: sin sincronización de catálogo');
    return;
  }
  (async () => {
    const n = (await query('SELECT COUNT(*)::int AS n FROM catalog_products')).rows[0].n;
    const last = (await query("SELECT value FROM settings WHERE key='catalog_last_sync'")).rows[0]?.value;
    let lastAt = 0;
    try { lastAt = Date.parse(JSON.parse(last || '{}').at) || 0; } catch { /* sin datos */ }
    const stale = Date.now() - lastAt > Math.max(1, wcConfig().reconcileHours) * 3600 * 1000; // el plan gratis duerme: se reconcilia al despertar
    if (n === 0 || stale) await syncAll({ reason: n === 0 ? 'inicial' : 'reconciliacion' }).then((r) => console.log(`[catalog] sincronizado: ${r.count} productos`)).catch((e) => console.error('[catalog] carga inicial falló:', e.message));
  })();
  const every = Math.max(1, wcConfig().reconcileHours) * 3600 * 1000;
  setInterval(() => syncAll({ reason: 'reconciliacion' }).catch((e) => console.error('[catalog] reconciliación falló:', e.message)), every).unref();
}
