import { useRef, useState } from 'react';
import { api } from '../api.js';
import { Alert } from '../ui.jsx';
import Conversion from './Conversion.jsx';
import { Summary, Statement, Purchases, CloseMonth } from './FinancePanels.jsx';

const TABS = [['resumen', 'Resumen financiero'], ['conversion', 'Conversión'], ['resultados', 'Estado de resultados'], ['compras', 'Compras'], ['cierre', 'Cierre de mes']];

const prevMonthIso = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export default function Dashboard() {
  const [tab, setTab] = useState(() => localStorage.getItem('dash_tab') || 'resumen');
  const [period, setPeriod] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const bump = () => setRefreshKey((k) => k + 1);
  const go = (t) => { setTab(t); try { localStorage.setItem('dash_tab', t); } catch { /* sin almacenamiento */ } };

  const upload = async (list) => {
    const files = [...list];
    if (!files.length) return;
    setBusy(true); setReport(null); setError('');
    try {
      const payload = [];
      for (const f of files) payload.push({ name: f.name, text: await f.text() });
      setReport(await api.post('/api/conversion/upload', { files: payload }));
      bump();
    } catch (e) { setError(e.message); }
    setBusy(false);
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <div>
      <div className="toolbar">
        <h2>Dashboard</h2>
        <div className="seg">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => go(k)}>{l}</button>)}</div>
        <button className="btn primary" disabled={busy} onClick={() => fileRef.current?.click()}>{busy ? 'Procesando…' : 'Subir facturas del SII'}</button>
        <input ref={fileRef} type="file" multiple accept=".xls,.html,.htm,.csv,.txt" style={{ display: 'none' }} onChange={(e) => upload(e.target.files)} />
      </div>
      <Alert>{error}</Alert>
      {report && (
        <div className="alert ok" style={{ marginBottom: 12 }}>
          {report.files.map((f) => (
            <div key={f.name}>{f.ok
              ? `✔ ${f.name}: ${f.documents ? `${f.documents} facturas de venta (${f.created} nuevas, ${f.updated} actualizadas)` : ''}${f.documents && f.compras ? ' · ' : ''}${f.compras ? `${f.compras} documentos de compra (${f.compras_created} nuevos, ${f.compras_updated} actualizados)` : ''}${!f.documents && !f.compras ? 'sin documentos reconocibles' : ''}`
              : `✖ ${f.name}: ${f.error}`}</div>
          ))}
          <div>Cotizaciones conciliadas automáticamente: {report.matched}</div>
        </div>
      )}
      <p className="muted small" style={{ marginTop: 0 }}>Sube desde el SII el archivo de documentos <b>emitidos</b> (ventas) y el de <b>recibidos</b> (compras): el sistema detecta cuál es cuál. Repetir una carga es seguro: no duplica.</p>

      {tab === 'resumen' && <Summary period={period} setPeriod={setPeriod} refreshKey={refreshKey} />}
      {tab === 'conversion' && <Conversion refreshKey={refreshKey} />}
      {tab === 'resultados' && <Statement refreshKey={refreshKey} />}
      {tab === 'compras' && <Purchases period={period} refreshKey={refreshKey} onChanged={bump} />}
      {tab === 'cierre' && <CloseMonth period={period || prevMonthIso()} setPeriod={setPeriod} refreshKey={refreshKey} onChanged={bump} />}
    </div>
  );
}
