import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Alert, Badge, Field, Modal } from '../ui.jsx';
import { clp, fmtDate } from '../util.js';

const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const monthLabel = (p) => (p ? `${MES[Number(p.slice(5, 7)) - 1]} ${p.slice(2, 4)}` : '');
const monthLong = (p) => (p ? `${MES[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}` : '');
const pctTxt = (v) => (v === null || v === undefined ? '—' : `${String(v).replace('.', ',')}%`);
const short = (n) => { const a = Math.abs(n); const s = a >= 1e6 ? `$${(a / 1e6).toFixed(1).replace('.', ',')}M` : a >= 1e3 ? `$${Math.round(a / 1e3)}K` : `$${a}`; return n < 0 ? `-${s}` : s; };
const delta = (cur, prev) => (prev ? Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10 : null);

const CAT_LABEL = {
  costo_ventas: 'Costo de ventas (mercadería)', logistica: 'Fletes y logística', marketing: 'Marketing y publicidad', tecnologia: 'Software y tecnología',
  servicios: 'Servicios profesionales', oficina: 'Oficina, arriendo y servicios básicos', otros_opex: 'Otros gastos operacionales', financiero: 'Gastos financieros y comisiones',
  activo_fijo: 'Activo fijo / inversión (no es gasto del mes)', no_considerar: 'No considerar (personal / ajeno al negocio)',
  sin_clasificar: 'Sin clasificar', ajuste_manual: 'Ajustes manuales',
};
const CAT_OPTIONS = Object.entries(CAT_LABEL).filter(([k]) => !['sin_clasificar', 'ajuste_manual'].includes(k));

export function MonthPicker({ value, onChange, label = 'Mes' }) {
  return <label className="muted">{label} <input type="month" value={value || ''} onChange={(e) => onChange(e.target.value)} style={{ width: 'auto' }} /></label>;
}

function Kpi({ label, value, sub, color, d }) {
  return (
    <div className="kpi" style={{ borderTopColor: color }}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {d !== undefined && d !== null && <div className="kpi-sub" style={{ color: d >= 0 ? '#15803d' : '#b91c1c' }}>{d >= 0 ? '▲' : '▼'} {pctTxt(Math.abs(d))} vs mes anterior</div>}
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

// Barras: ingresos vs egresos por mes, con el resultado como etiqueta
function Trend({ months }) {
  if (!months.length) return <p className="muted">Sin datos.</p>;
  const W = Math.max(520, months.length * 58), H = 230, pad = { l: 50, r: 8, t: 10, b: 40 };
  const eg = (m) => m.costo_total + m.opex_total + m.financieros;
  const max = Math.max(...months.flatMap((m) => [m.ingresos, eg(m)]), 1);
  const bw = (W - pad.l - pad.r) / months.length;
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - Math.max(v, 0) / max);
  return (
    <div style={{ overflowX: 'auto' }}>
      <svg width={W} height={H} role="img" aria-label="Ingresos y egresos mensuales">
        {[0, 0.5, 1].map((t) => <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(max * t)} y2={y(max * t)} stroke="#e2e8f0" /><text x={pad.l - 6} y={y(max * t) + 4} fontSize="10" textAnchor="end" fill="#64748b">{short(max * t)}</text></g>)}
        {months.map((m, i) => {
          const x = pad.l + i * bw; const w = Math.min(18, bw / 3);
          return (
            <g key={m.period}>
              <title>{`${monthLong(m.period)}\nIngresos: ${clp(m.ingresos)}\nEgresos: ${clp(eg(m))}\nResultado: ${clp(m.resultado_antes_impuestos)} (${pctTxt(m.resultado_pct)})`}</title>
              <rect x={x + bw / 2 - w - 1} y={y(m.ingresos)} width={w} height={Math.max(0, H - pad.b - y(m.ingresos))} fill="#16a34a" rx="2" />
              <rect x={x + bw / 2 + 1} y={y(eg(m))} width={w} height={Math.max(0, H - pad.b - y(eg(m)))} fill="#f87171" rx="2" />
              <text x={x + bw / 2} y={H - 24} fontSize="10" textAnchor="middle" fill="#334155">{monthLabel(m.period)}</text>
              <text x={x + bw / 2} y={H - 11} fontSize="10" textAnchor="middle" fontWeight="600" fill={m.resultado_antes_impuestos >= 0 ? '#15803d' : '#b91c1c'}>{short(m.resultado_antes_impuestos)}</text>
            </g>
          );
        })}
      </svg>
      <div className="muted" style={{ fontSize: 12 }}><span style={{ color: '#16a34a' }}>■</span> Ingresos &nbsp; <span style={{ color: '#f87171' }}>■</span> Egresos (costo + gastos) &nbsp; <b>Resultado antes de impuestos</b> bajo cada mes</div>
    </div>
  );
}

// ------------------------------------------------------------------ Resumen / análisis
export function Summary({ period, setPeriod, refreshKey }) {
  const [a, setA] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/api/finance/analysis${period ? `?period=${period}` : ''}`).then((r) => { setA(r); setError(''); if (r && !period) setPeriod(r.period); }).catch((e) => setError(e.message));
  }, [period, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Alert>{error}</Alert>;
  if (!a) return <Alert kind="info">Aún no hay facturación cargada. Usa «Subir facturas del SII» con el archivo de emitidas (ventas) y el de recibidas (compras).</Alert>;
  const c = a.current, p = a.previous, y = a.last_year;
  const egr = (m) => (m ? m.costo_total + m.opex_total + m.financieros : 0);
  return (
    <div>
      <div className="toolbar"><MonthPicker value={a.period} onChange={setPeriod} /><span className="muted">Base devengada según la fecha de emisión de los documentos del SII.</span></div>
      <div className="kpis">
        <Kpi label="Ventas netas" value={clp(c.ingresos)} d={p ? delta(c.ingresos, p.ingresos) : null} sub={y ? `mismo mes año anterior: ${clp(y.ingresos)}` : `${c.ventas_docs} documentos`} color="#16a34a" />
        <Kpi label="Margen bruto" value={clp(c.margen_bruto)} d={p ? delta(c.margen_bruto, p.margen_bruto) : null} sub={`${pctTxt(c.margen_bruto_pct)} de las ventas`} color="#7c3aed" />
        <Kpi label="Gastos operacionales" value={clp(c.opex_total)} d={p ? delta(c.opex_total, p.opex_total) : null} sub={c.ingresos ? `${pctTxt(Math.round((c.opex_total / c.ingresos) * 1000) / 10)} de las ventas` : ''} color="#f59e0b" />
        <Kpi label="Resultado operacional" value={clp(c.resultado_operacional)} sub={`${pctTxt(c.resultado_operacional_pct)} de las ventas`} color="#0ea5e9" />
        <Kpi label="Resultado antes de impuestos" value={clp(c.resultado_antes_impuestos)} d={p ? delta(c.resultado_antes_impuestos, p.resultado_antes_impuestos) : null} sub={`${pctTxt(c.resultado_pct)} de las ventas`} color={c.resultado_antes_impuestos >= 0 ? '#15803d' : '#dc2626'} />
        <Kpi label={a.f29.a_pagar ? 'IVA a pagar (F29)' : 'IVA: remanente a favor'} value={clp(a.f29.a_pagar || a.f29.remanente)} sub={`vence el ${fmtDate(a.f29.vence)}`} color="#f97316" />
      </div>

      <h3>Ingresos vs egresos (últimos 12 meses)</h3>
      <div className="panel"><Trend months={a.trend} /></div>

      <div className="two-col">
        <div>
          <h3>Acumulado del año</h3>
          <div className="table-wrap" style={{ marginBottom: 16 }}>
            <table><tbody>
              <tr><td>Ingresos</td><td className="num">{clp(a.ytd.ingresos)}</td></tr>
              <tr><td>Costo de ventas</td><td className="num">{clp(a.ytd.costo_total)}</td></tr>
              <tr><td><b>Margen bruto</b> ({pctTxt(a.ytd.margen_bruto_pct)})</td><td className="num"><b>{clp(a.ytd.margen_bruto)}</b></td></tr>
              <tr><td>Gastos operacionales</td><td className="num">{clp(a.ytd.opex_total)}</td></tr>
              <tr><td>Gastos financieros</td><td className="num">{clp(a.ytd.financieros)}</td></tr>
              <tr><td><b>Resultado antes de impuestos</b> ({pctTxt(a.ytd.resultado_pct)})</td><td className="num"><b>{clp(a.ytd.resultado_antes_impuestos)}</b></td></tr>
            </tbody></table>
          </div>
          {a.break_even && <p className="muted">Punto de equilibrio mensual: necesitas vender unos <b>{clp(a.break_even)}</b> netos para cubrir gastos operacionales y financieros con el margen bruto de este mes. {c.ingresos >= a.break_even ? 'Este mes lo superaste.' : 'Este mes quedaste bajo ese nivel.'}</p>}
        </div>
        <div>
          <h3>¿En qué se fue el egreso?</h3>
          <div className="table-wrap" style={{ marginBottom: 16 }}>
            <table>
              <thead><tr><th>Categoría</th><th className="num">Monto</th><th className="num">%</th></tr></thead>
              <tbody>
                {a.breakdown.map((r) => (
                  <tr key={r.key}><td>{r.label}<div style={{ height: 4, background: '#e2e8f0', borderRadius: 2, marginTop: 3 }}><div style={{ width: `${Math.min(100, r.share || 0)}%`, height: 4, background: r.key === 'sin_clasificar' ? '#f59e0b' : '#60a5fa', borderRadius: 2 }} /></div></td><td className="num">{clp(r.amount)}</td><td className="num">{pctTxt(r.share)}</td></tr>
                ))}
                {!a.breakdown.length && <tr><td colSpan="3" className="muted">Sin egresos en el mes. Sube las facturas de compra.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="two-col">
        <div>
          <h3>Principales clientes</h3>
          <div className="table-wrap" style={{ marginBottom: 16 }}><table>
            <thead><tr><th>Cliente</th><th className="num">Neto</th><th className="num">%</th></tr></thead>
            <tbody>{a.top_clients.map((r) => <tr key={r.rut || r.name}><td>{r.name}</td><td className="num">{clp(r.net)}</td><td className="num">{pctTxt(r.share)}</td></tr>)}{!a.top_clients.length && <tr><td colSpan="3" className="muted">Sin ventas</td></tr>}</tbody>
          </table></div>
        </div>
        <div>
          <h3>Principales proveedores</h3>
          <div className="table-wrap" style={{ marginBottom: 16 }}><table>
            <thead><tr><th>Proveedor</th><th className="num">Neto</th><th className="num">%</th></tr></thead>
            <tbody>{a.top_suppliers.map((r) => <tr key={r.rut || r.name}><td>{r.name}</td><td className="num">{clp(r.net)}</td><td className="num">{pctTxt(r.share)}</td></tr>)}{!a.top_suppliers.length && <tr><td colSpan="3" className="muted">Sin compras</td></tr>}</tbody>
          </table></div>
        </div>
      </div>

      <h3>Alertas e insights</h3>
      <div className="stack">{a.alerts.map((x, i) => <Alert key={i} kind={x.level === 'bad' ? 'error' : x.level === 'warn' ? 'warn' : 'info'}>{x.text}</Alert>)}</div>
      {egr(c) === 0 && <p className="muted">Sin egresos cargados en el mes: el resultado solo refleja las ventas.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ Estado de resultados
const csvCell = (v) => `"${String(v).replace(/"/g, '""')}"`;

export function Statement({ refreshKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [open, setOpen] = useState({});
  const [entry, setEntry] = useState(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams(); if (range.from) qs.set('from', range.from); if (range.to) qs.set('to', range.to);
      setData(await api.get(`/api/finance/statement?${qs}`)); setError('');
    } catch (e) { setError(e.message); }
  }, [range]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const months = data?.months || [];
  const catKeys = (field) => [...new Set(months.flatMap((m) => Object.keys(m[field])))].sort((a, b) => (a === 'sin_clasificar' ? 1 : b === 'sin_clasificar' ? -1 : months.reduce((s, m) => s + (m[field][b] || 0), 0) - months.reduce((s, m) => s + (m[field][a] || 0), 0)));
  const total = (fn) => months.reduce((s, m) => s + fn(m), 0);

  const lines = useMemo(() => {
    const L = [];
    L.push({ label: 'Ventas netas', fn: (m) => m.ventas });
    L.push({ label: 'Otros ingresos (ajustes)', fn: (m) => m.otros_ingresos, hideZero: true });
    L.push({ label: 'Ingresos', fn: (m) => m.ingresos, strong: true });
    L.push({ label: 'Costo de ventas', fn: (m) => m.costo_total, neg: true, group: 'costo', children: catKeys('costo') });
    L.push({ label: 'Margen bruto', fn: (m) => m.margen_bruto, strong: true });
    L.push({ label: '% margen bruto', fn: (m) => m.margen_bruto_pct, pct: true });
    L.push({ label: 'Gastos operacionales', fn: (m) => m.opex_total, neg: true, group: 'opex', children: catKeys('opex') });
    L.push({ label: 'Resultado operacional', fn: (m) => m.resultado_operacional, strong: true });
    L.push({ label: '% resultado operacional', fn: (m) => m.resultado_operacional_pct, pct: true });
    L.push({ label: 'Gastos financieros', fn: (m) => m.financieros, neg: true });
    L.push({ label: 'Resultado antes de impuestos', fn: (m) => m.resultado_antes_impuestos, strong: true, mark: true });
    L.push({ label: '% resultado', fn: (m) => m.resultado_pct, pct: true });
    L.push({ label: 'IVA débito (ventas)', fn: (m) => m.iva_debito, memo: true });
    L.push({ label: 'IVA crédito (compras)', fn: (m) => m.iva_credito, memo: true });
    L.push({ label: 'IVA a pagar (F29)', fn: (m) => m.iva_a_pagar, memo: true });
    return L;
  }, [months]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportCsv = () => {
    const rows = [['Concepto', ...months.map((m) => m.period), 'Total']];
    for (const l of lines) {
      rows.push([l.label, ...months.map((m) => l.fn(m) ?? ''), l.pct ? '' : total(l.fn)]);
      if (l.children) for (const k of l.children) rows.push([`  ${CAT_LABEL[k] || k}`, ...months.map((m) => m[l.group][k] || 0), total((m) => m[l.group][k] || 0)]);
    }
    const blob = new Blob(['﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `estado-de-resultados-${months[0]?.period}_${months.at(-1)?.period}.csv`; a.click();
  };

  if (error) return <Alert>{error}</Alert>;
  if (data && !months.length) return <Alert kind="info">Aún no hay datos. Sube las facturas emitidas y recibidas del SII para armar el estado de resultados.</Alert>;
  const cell = (l, m) => { const v = l.fn(m); if (l.pct) return pctTxt(v); if (l.hideZero && !v) return '—'; return clp(v); };
  const tot = (l) => (l.hideZero && !total(l.fn) ? '—' : l.pct ? pctTxt(l.label.includes('operacional') ? (total((m) => m.ingresos) ? Math.round((total((m) => m.resultado_operacional) / total((m) => m.ingresos)) * 1000) / 10 : null) : l.label.includes('bruto') ? (total((m) => m.ingresos) ? Math.round((total((m) => m.margen_bruto) / total((m) => m.ingresos)) * 1000) / 10 : null) : (total((m) => m.ingresos) ? Math.round((total((m) => m.resultado_antes_impuestos) / total((m) => m.ingresos)) * 1000) / 10 : null)) : clp(total(l.fn)));

  return (
    <div>
      <div className="toolbar">
        <h3 style={{ margin: 0 }}>Estado de resultados mensual</h3>
        {data?.available && <>
          <MonthPicker label="Desde" value={range.from || data.range?.from} onChange={(v) => setRange({ ...range, from: v })} />
          <MonthPicker label="Hasta" value={range.to || data.range?.to} onChange={(v) => setRange({ ...range, to: v })} />
        </>}
        <button className="btn" onClick={exportCsv} disabled={!months.length}>Descargar CSV</button>
        <button className="btn" onClick={() => setEntry({ period: months.at(-1)?.period || '', concept: '', grp: 'opex', amount: '' })}>+ Ajuste manual</button>
      </div>
      <p className="muted small">Montos netos (sin IVA), base devengada por fecha de emisión. El costo y los gastos salen de las facturas de compra según su categoría; lo que no viene en facturas (remuneraciones, honorarios, variación de inventario) se agrega como ajuste manual.</p>
      <div className="table-wrap" style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr><th>Concepto</th>{months.map((m) => <th key={m.period} className="num">{monthLabel(m.period)}{data.closes?.[m.period] && <div><Badge color={data.closes[m.period].changed ? '#f59e0b' : '#16a34a'}>{data.closes[m.period].changed ? 'Modificado' : 'Cerrado'}</Badge></div>}</th>)}<th className="num">Total</th></tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <Fragment key={l.label}>
                <tr style={{ fontWeight: l.strong ? 700 : 400, background: l.strong ? '#f8fafc' : undefined, color: l.memo ? '#64748b' : undefined, fontSize: l.pct || l.memo ? 12 : undefined }}>
                  <td>{l.children?.length ? <button className="icon-btn" aria-label="Detalle" onClick={() => setOpen({ ...open, [l.label]: !open[l.label] })}>{open[l.label] ? '▾' : '▸'}</button> : null} {l.label}</td>
                  {months.map((m) => { const v = l.fn(m); return <td key={m.period} className="num" style={l.mark || (l.strong && !l.pct) ? { color: v < 0 ? '#b91c1c' : undefined } : undefined}>{cell(l, m)}</td>; })}
                  <td className="num">{tot(l)}</td>
                </tr>
                {open[l.label] && l.children.map((k) => (
                  <tr key={k} style={{ fontSize: 12, color: k === 'sin_clasificar' ? '#b45309' : '#475569' }}>
                    <td style={{ paddingLeft: 28 }}>{CAT_LABEL[k] || k}</td>
                    {months.map((m) => <td key={m.period} className="num">{m[l.group][k] ? clp(m[l.group][k]) : '—'}</td>)}
                    <td className="num">{clp(total((m) => m[l.group][k] || 0))}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <ManualEntries months={months} refreshKey={refreshKey} onChanged={load} />
      {entry && <EntryModal init={entry} onClose={() => setEntry(null)} onSaved={() => { setEntry(null); load(); }} />}
    </div>
  );
}

const GRP = { ingreso: 'Otros ingresos', costo: 'Costo de ventas', opex: 'Gastos operacionales', financiero: 'Gastos financieros' };

function ManualEntries({ months, refreshKey, onChanged }) {
  const [items, setItems] = useState([]);
  const load = useCallback(async () => { try { setItems((await api.get('/api/finance/entries')).items || []); } catch { /* sin datos */ } }, []);
  useEffect(() => { load(); }, [load, refreshKey, months.length]);
  if (!items.length) return null;
  const del = async (id) => { await api.del(`/api/finance/entries/${id}`); await load(); onChanged(); };
  return (
    <div style={{ marginTop: 16 }}>
      <h3>Ajustes manuales</h3>
      <div className="table-wrap"><table>
        <thead><tr><th>Mes</th><th>Concepto</th><th>Va en</th><th className="num">Monto neto</th><th /></tr></thead>
        <tbody>{items.map((e) => <tr key={e.id}><td>{monthLabel(e.period)}</td><td>{e.concept}</td><td>{GRP[e.grp]}</td><td className="num">{clp(e.amount)}</td><td className="num"><button className="icon-btn" aria-label="Eliminar" onClick={() => del(e.id)}>×</button></td></tr>)}</tbody>
      </table></div>
    </div>
  );
}

function EntryModal({ init, onClose, onSaved }) {
  const [f, setF] = useState(init);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => { try { await api.post('/api/finance/entries', { ...f, amount: Number(f.amount) }); onSaved(); } catch (e) { setError(e.message); } };
  return (
    <Modal title="Ajuste manual" onClose={onClose}>
      <Alert>{error}</Alert>
      <p className="muted small">Para lo que no viene en las facturas del SII: remuneraciones, boletas de honorarios, depreciación, variación de inventario (un monto negativo reduce el costo) u otros ingresos/gastos.</p>
      <div className="grid2">
        <Field label="Mes"><input type="month" value={f.period} onChange={set('period')} /></Field>
        <Field label="Va en"><select value={f.grp} onChange={set('grp')}>{Object.entries(GRP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      <Field label="Concepto"><input value={f.concept} onChange={set('concept')} placeholder="Remuneraciones noviembre" /></Field>
      <Field label="Monto neto (CLP)" hint="Positivo suma al concepto elegido; negativo lo reduce"><input type="number" value={f.amount} onChange={set('amount')} /></Field>
      <div className="row modal-actions" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={save}>Guardar</button></div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Compras
export function Purchases({ period, refreshKey, onChanged }) {
  const [view, setView] = useState('suppliers');
  const [scope, setScope] = useState('all');
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const p = scope === 'month' ? period : '';

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams(); if (p) qs.set('period', p);
      if (view === 'docs') { if (cat) qs.set('category', cat); if (q) qs.set('q', q); }
      setItems((await api.get(`/api/finance/${view === 'docs' ? 'purchases' : 'suppliers'}?${qs}`)).items); setError('');
    } catch (e) { setError(e.message); }
  }, [view, p, cat, q]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q, refreshKey]);

  const setSupplier = async (rut, category) => { try { await api.put(`/api/finance/suppliers/${rut}`, { category: category || null }); await load(); onChanged?.(); } catch (e) { setError(e.message); } };
  const setDoc = async (id, category) => { try { await api.patch(`/api/finance/purchases/${id}`, { category: category || null }); await load(); onChanged?.(); } catch (e) { setError(e.message); } };
  const pending = view === 'suppliers' ? items.filter((i) => i.sin_clasificar).length : items.filter((i) => !i.category).length;
  const Select = ({ value, onChange, warn }) => (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} style={{ minWidth: 190, borderColor: warn ? '#f59e0b' : undefined }}>
      <option value="">{view === 'suppliers' ? '(sin regla: automático)' : '(automático)'}</option>
      {CAT_OPTIONS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
  return (
    <div>
      <div className="toolbar">
        <div className="seg"><button className={view === 'suppliers' ? 'on' : ''} onClick={() => setView('suppliers')}>Por proveedor</button><button className={view === 'docs' ? 'on' : ''} onClick={() => setView('docs')}>Documentos</button></div>
        <div className="seg"><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>Todo</button><button className={scope === 'month' ? 'on' : ''} onClick={() => setScope('month')}>{period ? monthLong(period) : 'Mes'}</button></div>
        {view === 'docs' && <>
          <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Todas las categorías</option><option value="none">Sin clasificar</option>{CAT_OPTIONS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <input className="search" placeholder="Proveedor, RUT o folio…" value={q} onChange={(e) => setQ(e.target.value)} />
        </>}
      </div>
      <p className="muted small">Cada proveedor tiene una categoría que se aplica a todas sus facturas (pasadas y futuras); define cómo entra al estado de resultados. Si no hay regla, se intenta clasificar por el nombre. «Activo fijo» y «No considerar» no se cuentan como gasto.</p>
      <Alert>{error}</Alert>
      {pending > 0 && <Alert kind="warn">{pending} {view === 'suppliers' ? 'proveedor(es)' : 'documento(s)'} sin clasificar; mientras tanto cuentan como gasto operacional.</Alert>}
      <div className="table-wrap">
        {view === 'suppliers' ? (
          <table>
            <thead><tr><th>Proveedor</th><th>RUT</th><th className="num">Docs</th><th className="num">Neto</th><th>Categoría</th></tr></thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.rut}><td>{s.razon || '—'}{s.sin_clasificar > 0 && <> <Badge color="#f59e0b">{s.sin_clasificar} sin clasificar</Badge></>}</td><td><code>{s.rut}</code></td><td className="num">{s.docs}</td><td className="num">{clp(s.net)}</td>
                  <td><Select value={s.rule} warn={!s.rule && !s.category} onChange={(v) => setSupplier(s.rut, v)} />{!s.rule && s.category && <div className="muted small">automático: {CAT_LABEL[s.category]}</div>}</td></tr>
              ))}
              {!items.length && <tr><td colSpan="5" className="muted">Sin compras cargadas</td></tr>}
            </tbody>
          </table>
        ) : (
          <table>
            <thead><tr><th>Fecha</th><th>Doc.</th><th>Proveedor</th><th className="num">Neto</th><th className="num">IVA</th><th>Categoría</th></tr></thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id}><td>{fmtDate(d.fecha)}</td><td>{{ 33: 'Factura', 34: 'Exenta', 46: 'Fact. compra', 56: 'N. débito', 61: 'N. crédito' }[d.tipo] || d.tipo} {d.folio}</td><td>{d.razon || d.rut}</td>
                  <td className="num" style={{ color: d.tipo === 61 ? '#b91c1c' : undefined }}>{clp((d.tipo === 61 ? -1 : 1) * (d.neto + d.exento))}</td><td className="num">{clp(d.iva)}</td>
                  <td><Select value={d.cat_source === 'manual' ? d.category : ''} warn={!d.category} onChange={(v) => setDoc(d.id, v)} />{d.cat_source !== 'manual' && <div className="muted small">{d.category ? `${CAT_LABEL[d.category]} (${d.cat_source === 'rule' ? 'regla' : 'auto'})` : 'sin clasificar'}</div>}</td></tr>
              ))}
              {!items.length && <tr><td colSpan="6" className="muted">Sin documentos</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      {view === 'docs' && items.length >= 500 && <p className="muted small">Se muestran los 500 más recientes; filtra por mes o proveedor.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ Cierre de mes
const ICON = { ok: ['✔', '#15803d'], warn: ['!', '#b45309'], bad: ['✖', '#b91c1c'], info: ['i', '#2563eb'] };

export function CloseMonth({ period, setPeriod, refreshKey, onChanged }) {
  const [st, setSt] = useState(null);
  const [list, setList] = useState(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await api.get('/api/finance/statement'));
      if (period) setSt(await api.get(`/api/finance/close/${period}`));
      setError('');
    } catch (e) { setError(e.message); setSt(null); }
  }, [period]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const doClose = async (force) => {
    setBusy(true); setError('');
    try { await api.post(`/api/finance/close/${period}`, { notes, force }); await load(); onChanged?.(); }
    catch (e) {
      if (/pendientes/i.test(e.message) && !force && confirm(`${e.message}\n\n¿Cerrar el mes de todas formas?`)) { setBusy(false); return doClose(true); }
      setError(e.message);
    } finally { setBusy(false); }
  };
  const reopen = async () => { if (!confirm('¿Reabrir el mes? Se borra el cierre guardado (las cifras no cambian).')) return; await api.del(`/api/finance/close/${period}`); await load(); onChanged?.(); };

  const m = st?.month;
  return (
    <div>
      <div className="toolbar"><h3 style={{ margin: 0 }}>Cierre de mes</h3><MonthPicker value={period} onChange={setPeriod} /></div>
      <Alert>{error}</Alert>
      {!period && <Alert kind="info">Elige el mes que quieres cerrar.</Alert>}
      {st && (
        <>
          {st.closed && (
            <Alert kind={st.closed.changed_after_close.length ? 'warn' : 'ok'}>
              Mes cerrado el {fmtDate(String(st.closed.closed_at).slice(0, 10))}.{st.closed.notes ? ` Nota: ${st.closed.notes}.` : ''}
              {st.closed.changed_after_close.length > 0 && <> Desde el cierre cambiaron cifras (por cargas posteriores): {st.closed.changed_after_close.map((d) => `${{ ingresos: 'ingresos', costo_total: 'costo', opex_total: 'gastos operacionales', financieros: 'gastos financieros', resultado_antes_impuestos: 'resultado', iva_a_pagar: 'IVA a pagar' }[d.key]} ${clp(d.closed)} → ${clp(d.now)}`).join('; ')}. Revisa y vuelve a cerrar.</>}
            </Alert>
          )}
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Lista de verificación · {monthLong(period)}</h3>
            {st.checks.map((c) => (
              <div key={c.key} className="row" style={{ alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
                <span style={{ width: 22, height: 22, borderRadius: 11, background: ICON[c.status][1], color: '#fff', textAlign: 'center', lineHeight: '22px', fontSize: 12, flex: '0 0 auto' }}>{ICON[c.status][0]}</span>
                <div><b>{c.label}</b><div className="muted small">{c.detail}</div></div>
              </div>
            ))}
          </div>
          <div className="kpis">
            <Kpi label="Ingresos" value={clp(m.ingresos)} color="#16a34a" />
            <Kpi label="Margen bruto" value={clp(m.margen_bruto)} sub={pctTxt(m.margen_bruto_pct)} color="#7c3aed" />
            <Kpi label="Gastos (operac. + financ.)" value={clp(m.opex_total + m.financieros)} color="#f59e0b" />
            <Kpi label="Resultado antes de impuestos" value={clp(m.resultado_antes_impuestos)} sub={pctTxt(m.resultado_pct)} color={m.resultado_antes_impuestos >= 0 ? '#15803d' : '#dc2626'} />
            <Kpi label={m.iva_a_pagar ? 'IVA a pagar' : 'IVA remanente'} value={clp(m.iva_a_pagar || m.iva_remanente)} sub={`débito ${clp(m.iva_debito)} · crédito ${clp(m.iva_credito)}`} color="#f97316" />
          </div>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input className="search" placeholder="Nota del cierre (opcional)" value={notes} onChange={(e) => setNotes(e.target.value)} style={{ maxWidth: 360 }} />
            <button className="btn primary" disabled={busy || !st.can_close} onClick={() => doClose(false)}>{st.closed ? 'Volver a cerrar' : 'Cerrar mes'}</button>
            {st.closed && <button className="btn" onClick={reopen}>Reabrir</button>}
            {!st.can_close && <span className="muted small">Hay puntos bloqueantes (✖ con fondo rojo arriba).</span>}
          </div>
        </>
      )}
      {list?.months?.length > 0 && (
        <>
          <h3 style={{ marginTop: 24 }}>Meses</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Mes</th><th className="num">Ingresos</th><th className="num">Resultado</th><th className="num">Sin clasificar</th><th>Estado</th></tr></thead>
            <tbody>{[...list.months].reverse().map((x) => (
              <tr key={x.period} className="clickable" onClick={() => setPeriod(x.period)} style={x.period === period ? { background: '#eff6ff' } : undefined}>
                <td>{monthLong(x.period)}</td><td className="num">{clp(x.ingresos)}</td><td className="num" style={{ color: x.resultado_antes_impuestos < 0 ? '#b91c1c' : undefined }}>{clp(x.resultado_antes_impuestos)}</td><td className="num">{x.sin_clasificar_docs || '—'}</td>
                <td>{list.closes?.[x.period] ? <Badge color={list.closes[x.period].changed ? '#f59e0b' : '#16a34a'}>{list.closes[x.period].changed ? 'Cerrado · modificado' : 'Cerrado'}</Badge> : <Badge color="#9ca3af">Abierto</Badge>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </>
      )}
    </div>
  );
}
