import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Alert, Badge, Modal } from '../ui.jsx';
import { clp, fmtDate } from '../util.js';

const STAGES = ['Cotizado', 'Seguimiento 1', 'Seguimiento 2'];
const STAGE_COLOR = { Cotizado: '#2563eb', 'Seguimiento 1': '#d97706', 'Seguimiento 2': '#ea580c' };
const MODE = { manual: ['Manual', '#64748b'], auto: ['Automático', '#16a34a'], pausado: ['Pausado', '#b45309'] };
const STEP_LABEL = { s1: 'Seguimiento 1', s2: 'Seguimiento 2', close: 'Archivado', reply: 'Respuesta del cliente', quote: 'Cotización enviada' };
const fmtDT = (t) => new Date(t).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' });
const cut = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// Cada cliente cae en un solo grupo de trabajo; de eso sale su «situación» y la acción principal de la fila
const BUCKETS = [
  ['respuesta', 'Respondieron', '#dc2626', 'El cliente escribió: requiere tu respuesta'],
  ['hoy', 'Tocan hoy', '#16a34a', 'Ya cumplieron los días de su etapa'],
  ['auto', 'Automáticos / programados', '#0891b2', 'Saldrán solos o ya tienen fecha'],
  ['espera', 'Esperando', '#64748b', 'Aún no cumplen los días de su etapa'],
  ['problema', 'Con problema / pausados', '#b45309', 'Sin correo válido o pausados'],
];
const RANK = Object.fromEntries(BUCKETS.map(([k], i) => [k, i]));
const nextLabel = (r) => (r.state_name === 'Seguimiento 2' ? 'archivar' : `enviar ${r.next_label}`);
function situation(r) {
  const noMail = r.problems.includes('sin correo válido');
  if (r.needs_reply) return { bucket: 'respuesta', title: 'Respondió', sub: r.reply?.text ? `“${cut(r.reply.text, 110)}”` : 'Revisa tu casilla y contéstale', color: '#dc2626' };
  if (noMail) return { bucket: 'problema', title: 'Sin correo válido', sub: 'Corrige el correo para poder seguirlo', color: '#dc2626' };
  if (r.follow_mode === 'pausado') return { bucket: 'problema', title: 'Pausado', sub: 'No se enviará nada hasta que lo retomes', color: '#b45309' };
  if (r.follow_sched_at) return { bucket: 'auto', title: `Programado: ${fmtDT(r.follow_sched_at)}`, sub: `Saldrá solo: ${nextLabel(r)}`, color: '#0891b2' };
  if (r.due) return { bucket: 'hoy', title: `Toca hoy: ${nextLabel(r)}`, sub: r.follow_mode === 'auto' ? 'Automático: saldrá en el próximo ciclo' : `${r.days_in_state} d en ${r.state_name}`, color: '#16a34a' };
  if (r.follow_mode === 'auto') return { bucket: 'auto', title: `Automático en ${r.due_in_days} d`, sub: `Enviará: ${nextLabel(r)}`, color: '#0891b2' };
  return { bucket: 'espera', title: `En ${r.due_in_days} d: ${nextLabel(r)}`, sub: `${r.days_in_state} d en ${r.state_name}`, color: '#64748b' };
}

export default function Followups() {
  const [data, setData] = useState(null);
  const [channel, setChannel] = useState('all');
  const [view, setView] = useState('lista'); // lista | historial
  const [bucket, setBucket] = useState('todos');
  const [exec, setExec] = useState('todos'); // ejecutivo que creó la cotización
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState(new Set());
  const [log, setLog] = useState([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null); // { groups, ids }
  const [results, setResults] = useState(null);
  const [sched, setSched] = useState(null); // { ids, at }
  const [drawer, setDrawer] = useState(null); // { row, detail, reply }
  const [archAsk, setArchAsk] = useState(null); // ids a archivar (con confirmación)

  const load = useCallback(async () => {
    try {
      setData(await api.get(`/api/followups?channel=${channel}`));
      if (view === 'historial') setLog(await api.get('/api/followups/log'));
    } catch (e) { setError(e.message); }
  }, [channel, view]);
  useEffect(() => { load(); }, [load]);
  // El pipeline manda: se refresca solo y al volver a la pestaña para reflejar movimientos manuales de etapa
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 45000);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);
  useEffect(() => { setSel(new Set()); }, [view, channel]);
  useEffect(() => {
    if (!drawer) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setDrawer(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);

  const everyone = useMemo(() => (data?.rows || []).map((r) => ({ ...r, sit: situation(r) })), [data]);
  const execs = useMemo(() => [...new Set(everyone.flatMap((r) => r.created_by_names || []))].sort((a, b) => a.localeCompare(b)), [everyone]);
  // Las fichas y los totales respetan el filtro de ejecutivo
  const all = useMemo(() => everyone.filter((r) => exec === 'todos' || (r.created_by_names || []).includes(exec)), [everyone, exec]);
  const counts = useMemo(() => Object.fromEntries(BUCKETS.map(([k]) => [k, all.filter((r) => r.sit.bucket === k).length])), [all]);
  // Primero lo que requiere una persona (respondieron), luego lo que toca hoy; dentro de cada grupo, más días en la etapa arriba
  const rows = useMemo(() => {
    const t = search.trim().toLowerCase();
    return all
      .filter((r) => bucket === 'todos' || r.sit.bucket === bucket)
      .filter((r) => !t || `${r.number} ${r.razon_social} ${r.contact} ${r.email} ${(r.created_by_names || []).join(' ')}`.toLowerCase().includes(t))
      .sort((a, b) => RANK[a.sit.bucket] - RANK[b.sit.bucket] || b.days_in_state - a.days_in_state);
  }, [all, bucket, search]);
  const allSel = rows.length > 0 && rows.every((r) => sel.has(r.lead_id));
  const toggle = (id) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ids = [...sel];
  const byId = (id) => all.find((r) => r.lead_id === id);

  const fail = (e) => setError(e.message);
  const openConfirm = async (list = ids) => {
    setError(''); setMsg('');
    try {
      // Los seleccionados pueden estar en distintas etapas: una vista previa por cada paso distinto
      const chosen = list.map(byId).filter(Boolean);
      const groups = [];
      for (const st of STAGES) {
        const inStage = chosen.filter((r) => r.state_name === st);
        if (inStage.length) groups.push({ state: st, count: inStage.length, preview: await api.get(`/api/followups/preview/${inStage[0].lead_id}`) });
      }
      setConfirm({ groups, ids: list });
    } catch (e) { fail(e); }
  };
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/followups/send', { lead_ids: confirm.ids });
      setConfirm(null); setDrawer(null); setResults(r); setSel(new Set()); await load();
    } catch (e) { fail(e); setConfirm(null); } finally { setBusy(false); }
  };
  const openSched = (list = ids) => {
    const d = new Date(Date.now() + 86400000); d.setHours(9, 0, 0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    setSched({ ids: list, at: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` });
  };
  const doSched = async () => {
    setBusy(true); setError('');
    try {
      const r = await api.post('/api/followups/schedule', { lead_ids: sched.ids, at: new Date(sched.at).toISOString() });
      setSched(null); setDrawer(null); setSel(new Set()); setResults({ sent: r.scheduled, failed: r.failed, results: r.results, scheduled: true }); await load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const unsched = async (list = ids) => {
    setError(''); setMsg('');
    try { await api.post('/api/followups/unschedule', { lead_ids: list }); setMsg('Programación cancelada.'); setSel(new Set()); setDrawer(null); await load(); } catch (e) { fail(e); }
  };
  const setMode = async (mode, list = ids) => {
    setError(''); setMsg('');
    try { await api.post('/api/followups/mode', { lead_ids: list, mode }); setMsg(`${list.length} cliente(s) en modo ${MODE[mode][0].toLowerCase()}.`); setSel(new Set()); setDrawer(null); await load(); } catch (e) { fail(e); }
  };
  const doArchive = async () => {
    setBusy(true); setError(''); setMsg('');
    try {
      const r = await api.post('/api/followups/archive', { lead_ids: archAsk });
      setMsg(`Archivadas: ${r.archived}${r.failed ? ` · con problemas: ${r.failed}` : ''}.`);
      setArchAsk(null); setDrawer(null); setSel(new Set()); await load();
    } catch (e) { fail(e); setArchAsk(null); } finally { setBusy(false); }
  };
  // Responder: abre el hilo en Gmail (si se conoce) o un correo nuevo al cliente
  const replyHref = (r, rp) => (rp?.thread_id && rp?.account
    ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(rp.account)}#all/${rp.thread_id}`
    : `mailto:${r.email || ''}?subject=${encodeURIComponent(`Re: Cotización N° ${r.number}`)}`);
  const checkReplies = async () => {
    setError(''); setMsg(''); setBusy(true);
    try { const r = await api.post('/api/followups/check-replies'); setMsg(r.count ? `Clientes que respondieron (pausados): ${r.replied.map((x) => 'N° ' + x.number).join(', ')}.` : 'Nadie ha respondido todavía.'); await load(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const runAuto = async () => {
    setError(''); setMsg(''); setBusy(true);
    try { const r = await api.post('/api/followups/run-auto'); setMsg(`Seguimientos automáticos enviados ahora: ${r.sent}.`); await load(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const openDrawer = async (r) => {
    setDrawer({ row: r, detail: null, reply: null });
    const [d, rp] = await Promise.all([
      api.get(`/api/followups/detail/${r.lead_id}`).catch((e) => { fail(e); return null; }),
      r.reply ? api.get(`/api/followups/reply/${r.lead_id}`).catch(() => null) : Promise.resolve(null),
    ]);
    setDrawer((cur) => (cur && cur.row.lead_id === r.lead_id ? { row: r, detail: d, reply: rp } : cur));
  };

  // Acción principal de la fila según su situación
  const primary = (r) => {
    const one = [r.lead_id];
    switch (r.sit.bucket) {
      case 'respuesta': return <button className="btn primary small" onClick={() => openDrawer(r)}>Ver respuesta</button>;
      case 'problema': return r.follow_mode === 'pausado' && !r.problems.includes('sin correo válido')
        ? <button className="btn small" onClick={() => setMode('manual', one)}>Retomar</button>
        : <button className="btn small" onClick={() => openDrawer(r)}>Revisar</button>;
      case 'auto': return r.follow_sched_at ? <button className="btn small" onClick={() => unsched(one)}>Cancelar prog.</button> : <button className="btn small" onClick={() => openConfirm(one)}>Enviar ahora</button>;
      case 'hoy': return <button className="btn primary small" onClick={() => openConfirm(one)}>{r.state_name === 'Seguimiento 2' ? 'Archivar' : `Enviar ${r.next_label}`}</button>;
      default: return <button className="btn small" onClick={() => openConfirm(one)}>Enviar ahora</button>;
    }
  };
  const menu = (r) => {
    const one = [r.lead_id];
    const close = (e) => e.currentTarget.closest('details').removeAttribute('open');
    const item = (label, fn) => <button type="button" onClick={(e) => { close(e); fn(); }}>{label}</button>;
    return (
      <details className="rowmenu">
        <summary aria-label="Más acciones">⋯</summary>
        <div className="rowmenu-body">
          {item('Ver detalle y línea de tiempo', () => openDrawer(r))}
          {item('Programar envío…', () => openSched(one))}
          {r.follow_sched_at && item('Cancelar programación', () => unsched(one))}
          {r.follow_mode !== 'auto' && item('Activar automático', () => setMode('auto', one))}
          {r.follow_mode !== 'pausado' && item('Pausar seguimiento', () => setMode('pausado', one))}
          {r.follow_mode !== 'manual' && item('Volver a manual', () => setMode('manual', one))}
          {item('Archivar ahora…', () => setArchAsk(one))}
          <Link to="/pipeline">Abrir el pipeline</Link>
        </div>
      </details>
    );
  };

  return (
    <div>
      <div className="toolbar">
        <h2>Seguimiento de cotizaciones</h2>
        <select value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Origen">
          <option value="all">Todas las cotizaciones</option>
          <option value="ia">Solo cotizaciones del bot (IA)</option>
        </select>
        <details className="rowmenu" style={{ marginLeft: 'auto' }}>
          <summary className="btn small" aria-label="Herramientas">⚙ Herramientas</summary>
          <div className="rowmenu-body right">
            {data?.provider === 'Gmail' && <button type="button" disabled={busy} onClick={checkReplies} title="Revisa en Gmail si los clientes respondieron y pausa esas cotizaciones">Revisar respuestas ahora</button>}
            <button type="button" disabled={busy} onClick={runAuto} title="Envía ahora los automáticos que ya cumplieron los días">Ejecutar automáticos ahora</button>
          </div>
        </details>
      </div>
      {data && !data.configured && <Alert>El envío de correos aún no está configurado. Ve a <Link to="/admin">Admin → Integraciones (claves) → Correo de seguimiento</Link> y carga la clave del servicio.</Alert>}
      <Alert>{error}</Alert>
      <Alert kind="ok">{msg}</Alert>
      {data?.hidden_without_quote > 0 && <p className="muted small">Hay {data.hidden_without_quote} leads en etapas de cotización sin N° de cotización (derivaciones del chat sin cotizar): no se incluyen aquí.</p>}
      {data && <p className="muted small">Correos enviados hoy: <strong>{data.sent_today}</strong>{data.daily_limit ? ` de ${data.daily_limit} permitidos` : ''} · Servicio: {data.provider}</p>}

      <div className="row" style={{ marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
        <div className="seg">
          <button className={view === 'lista' ? 'on' : ''} onClick={() => setView('lista')}>Clientes en seguimiento ({data?.rows?.length ?? 0})</button>
          <button className={view === 'historial' ? 'on' : ''} onClick={() => setView('historial')}>Historial de envíos</button>
        </div>
      </div>

      {view === 'lista' && (
        <>
          <div className="fu-tiles">
            <button className={`fu-tile ${bucket === 'todos' ? 'on' : ''}`} onClick={() => setBucket('todos')}><strong>{all.length}</strong><span>Todos</span></button>
            {BUCKETS.map(([k, label, color, hint]) => (
              <button key={k} className={`fu-tile ${bucket === k ? 'on' : ''} ${k === 'respuesta' && counts[k] ? 'alert' : ''}`} style={{ '--c': color }} onClick={() => setBucket(bucket === k ? 'todos' : k)} title={hint}>
                <strong>{counts[k] ?? 0}</strong><span>{label}</span>
              </button>
            ))}
          </div>
          <div className="row" style={{ marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
            <input className="search" placeholder="Buscar por N°, cliente, contacto o creador…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 340 }} />
            <select value={exec} onChange={(e) => { setExec(e.target.value); setSel(new Set()); }} aria-label="Ejecutivo" style={{ width: "auto", minWidth: 200 }} title="Filtrar por el ejecutivo que creó la cotización">
              <option value="todos">Todos los ejecutivos</option>
              {execs.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            {!ids.length && counts.hoy > 0 && <button className="btn small" onClick={() => setSel(new Set(all.filter((r) => r.sit.bucket === 'hoy').map((r) => r.lead_id)))}>Seleccionar los {counts.hoy} que tocan hoy</button>}
          </div>
          {ids.length > 0 && (
            <div className="fu-bulk">
              <strong>{ids.length} seleccionado(s)</strong>
              <button className="btn primary small" disabled={busy} onClick={() => openConfirm()} title="Cada cliente recibe el paso que le corresponde y avanza en el pipeline">Enviar siguiente paso</button>
              <button className="btn small" disabled={busy} onClick={() => openSched()}>Programar…</button>
              <button className="btn small" onClick={() => setMode('pausado')}>Pausar</button>
              <details className="rowmenu"><summary className="btn small">Más ▾</summary>
                <div className="rowmenu-body">
                  <button type="button" onClick={() => setMode('auto')}>Activar automático</button>
                  <button type="button" onClick={() => setMode('manual')}>Volver a manual</button>
                  <button type="button" onClick={() => unsched()}>Cancelar programación</button>
                  <button type="button" onClick={() => setArchAsk(ids)}>Archivar ahora…</button>
                </div>
              </details>
              <button className="btn small" onClick={() => setSel(new Set())}>Limpiar</button>
            </div>
          )}
          <div className="table-wrap">
            <table>
              <thead><tr>
                <th><input type="checkbox" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(rows.map((r) => r.lead_id)))} aria-label="Seleccionar todas" /></th>
                <th>N°</th><th>Cliente</th><th className="num">Total c/IVA</th><th>Situación</th><th>Acción</th><th></th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.lead_id} className={r.sit.bucket === 'respuesta' ? 'fu-alert' : ''}>
                    <td><input type="checkbox" checked={sel.has(r.lead_id)} onChange={() => toggle(r.lead_id)} aria-label={`Seleccionar ${r.number}`} /></td>
                    <td><a href="#detalle" className="fu-link" onClick={(e) => { e.preventDefault(); openDrawer(r); }}><strong>{r.number}</strong></a><div className="muted small">{r.quote_date ? fmtDate(r.quote_date) : ''}</div>{r.quote_count > 1 && <Badge color="#0ea5e9">{r.quote_count} cotizaciones</Badge>}</td>
                    <td>
                      <a href="#detalle" className="fu-link" onClick={(e) => { e.preventDefault(); openDrawer(r); }}>{r.razon_social}</a>
                      <div className="muted small">{[r.contact, r.email].filter(Boolean).join(' · ') || '—'}</div>
                      <div className="muted small">{r.created_by_names?.length ? `Creada por ${r.created_by_names.join(', ')}` : ''}</div>
                    </td>
                    <td className="num">{r.total > 0 ? clp(r.total) : '—'}</td>
                    <td>
                      <div style={{ color: r.sit.color, fontWeight: 600 }}>{r.sit.title}</div>
                      <div className="muted small fu-sub">{r.sit.sub}</div>
                      <div className="small" style={{ marginTop: 3 }}><Badge color={STAGE_COLOR[r.state_name]}>{r.state_name}</Badge> <Badge color={MODE[r.follow_mode]?.[1]}>{MODE[r.follow_mode]?.[0] || r.follow_mode}</Badge></div>
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>{primary(r)}</td>
                    <td>{menu(r)}</td>
                  </tr>
                ))}
                {data && !rows.length && <tr><td colSpan="7" className="muted">{search || bucket !== 'todos' ? 'Sin resultados con este filtro.' : 'No hay clientes en seguimiento.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {view === 'historial' && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Fecha</th><th>Cotización</th><th>Paso</th><th>Para</th><th>Asunto</th><th>Resultado</th><th>Origen</th></tr></thead>
            <tbody>
              {log.map((l) => (
                <tr key={l.id}>
                  <td>{fmtDT(l.created_at)}</td>
                  <td>{l.number ? `N° ${l.number}` : '—'}<div className="muted small">{l.razon_social}</div></td>
                  <td>{l.from_state} → {l.to_state}</td>
                  <td>{l.to_email || '—'}</td>
                  <td className="small">{l.subject}</td>
                  <td><Badge color={l.status === 'enviado' ? '#16a34a' : l.status === 'error' ? '#dc2626' : '#64748b'}>{l.status}</Badge>{l.error && <div className="small" style={{ color: '#dc2626' }}>{l.error}</div>}</td>
                  <td className="small">{l.trigger === 'auto' ? 'Automático' : l.trigger === 'bot' ? 'Bot (al cotizar)' : l.trigger === 'programado' ? 'Programado' : l.sent_by_name || 'Manual'}</td>
                </tr>
              ))}
              {!log.length && <tr><td colSpan="7" className="muted">Aún no hay envíos.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {drawer && (
        <>
          <div className="fu-overlay" onClick={() => setDrawer(null)} />
          <aside className="fu-drawer" role="dialog" aria-label="Detalle del cliente">
            <div className="fu-drawer-head">
              <div>
                <h3 style={{ margin: 0 }}>{drawer.row.razon_social}</h3>
                <div className="muted small">N° {drawer.row.number} · {[drawer.row.contact, drawer.row.email].filter(Boolean).join(' · ')}</div>
              </div>
              <button className="btn small" onClick={() => setDrawer(null)} aria-label="Cerrar">✕</button>
            </div>
            <div className="panel" style={{ borderLeft: `4px solid ${drawer.row.sit.color}` }}>
              <div style={{ color: drawer.row.sit.color, fontWeight: 700 }}>{drawer.row.sit.title}</div>
              {!drawer.row.reply && <div className="small">{drawer.row.sit.sub}</div>}
              <div className="small" style={{ marginTop: 4 }}><Badge color={STAGE_COLOR[drawer.row.state_name]}>{drawer.row.state_name}</Badge> {drawer.row.days_in_state} d en la etapa · Total {drawer.row.total > 0 ? clp(drawer.row.total) : '—'}</div>
            </div>
            {drawer.row.reply && (
              <div className="panel" style={{ background: '#fef2f2' }}>
                <div className="small muted">Correo del cliente{drawer.reply?.live === false ? ' (extracto guardado)' : ''}</div>
                {(drawer.reply?.messages?.length ? drawer.reply.messages : [{ text: drawer.row.reply.text, date: drawer.row.reply.at, from: '' }]).map((m, i) => (
                  <div key={i} className="fu-mail">
                    <div className="small muted">{[m.from, m.date ? fmtDT(m.date) : ''].filter(Boolean).join(' · ')}{m.subject ? ` · ${m.subject}` : ''}</div>
                    <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{m.text || '(sin texto)'}</div>
                  </div>
                ))}
                {!drawer.reply && <div className="small muted">Cargando el correo completo…</div>}
                {drawer.reply?.error && <div className="small" style={{ color: '#b45309' }}>{drawer.reply.error}</div>}
                <div className="small muted" style={{ marginTop: 6 }}>Respóndele desde tu correo. Cuando lo hayas atendido, pulsa «Retomar seguimiento».</div>
              </div>
            )}
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '10px 0' }}>
              {drawer.row.follow_mode === 'pausado' && <button className="btn primary small" onClick={() => setMode('manual', [drawer.row.lead_id])}>Retomar seguimiento</button>}
              {drawer.row.follow_mode !== 'pausado' && !drawer.row.problems.includes('sin correo válido') && <button className="btn primary small" onClick={() => openConfirm([drawer.row.lead_id])}>{drawer.row.state_name === 'Seguimiento 2' ? 'Archivar' : `Enviar ${drawer.row.next_label}`}</button>}
              <button className="btn small" onClick={() => openSched([drawer.row.lead_id])}>Programar…</button>
              {drawer.row.follow_sched_at && <button className="btn small" onClick={() => unsched([drawer.row.lead_id])}>Cancelar programación</button>}
              {drawer.row.follow_mode !== 'pausado' && <button className="btn small" onClick={() => setMode('pausado', [drawer.row.lead_id])}>Pausar</button>}
              <a className="btn small" href={replyHref(drawer.row, drawer.reply)} target="_blank" rel="noreferrer" title="Abre el hilo en Gmail (o un correo nuevo) para responderle">Responder</a>
              <button className="btn small danger" onClick={() => setArchAsk([drawer.row.lead_id])} title="Pasa la cotización a Archivado sin enviar correo">Archivar ahora</button>
              <Link className="btn small" to="/pipeline">Abrir el pipeline</Link>
            </div>
            {!drawer.detail && <p className="muted">Cargando…</p>}
            {drawer.detail && (
              <>
                <h4>Cotizaciones ({drawer.detail.quotes.length})</h4>
                <ul className="stack" style={{ paddingLeft: 18, margin: 0 }}>
                  {drawer.detail.quotes.map((q) => <li key={`${q.lead_id}-${q.number}`}>N° {q.number}{q.date ? ` · ${fmtDate(q.date)}` : ''}{Number(q.total) > 0 ? ` · ${clp(q.total)}` : ''}{q.creator ? <span className="muted"> · {q.creator}</span> : null}</li>)}
                </ul>
                <h4>Línea de tiempo</h4>
                <ol className="fu-timeline">
                  {drawer.detail.events.map((ev, i) => (
                    <li key={i} className={ev.kind}>
                      <div className="small muted">{ev.at ? (String(ev.at).length > 10 ? fmtDT(ev.at) : fmtDate(ev.at)) : ''}{ev.by ? ` · ${ev.by}` : ''}</div>
                      <div><strong>{ev.label}</strong></div>
                      {ev.text && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{ev.kind === 'respuesta' ? `“${ev.text}”` : ev.text}</div>}
                    </li>
                  ))}
                  {!drawer.detail.events.length && <li className="muted">Sin actividad registrada.</li>}
                </ol>
                {drawer.detail.comments && <><h4>Notas del pipeline</h4><div className="small" style={{ whiteSpace: 'pre-wrap' }}>{drawer.detail.comments}</div></>}
              </>
            )}
          </aside>
        </>
      )}

      {confirm && (
        <Modal title={`Enviar siguiente paso: ${confirm.ids.length} cliente(s)`} onClose={() => setConfirm(null)} wide>
          <p>Cada cliente recibe el paso que le corresponde según su estado y avanza en el pipeline:</p>
          {confirm.groups.map((g) => (
            <div key={g.state} className="panel" style={{ background: '#f8fafc' }}>
              <p style={{ margin: 0 }}><Badge color={STAGE_COLOR[g.state]}>{g.state}</Badge> → <strong>{g.preview.to_state || '—'}</strong> · {g.count} cliente(s){g.preview.error ? '' : g.preview.sends_mail ? ', con correo y PDF adjunto' : ' (se archiva sin enviar correo; puedes activar el aviso en Admin)'}</p>
              {g.preview.error ? <p className="err">{g.preview.error}</p> : g.preview.sends_mail && (
                <>
                  <div className="muted small" style={{ marginTop: 6 }}>Vista previa con la cotización N° {g.preview.number} · Para: {g.preview.to || '—'} · Adjunto: {g.preview.attachment || 'sin adjunto (cotización antigua sin PDF registrado)'}</div>
                  <div style={{ margin: '6px 0' }}><strong>{g.preview.subject}</strong></div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{g.preview.text}</div>
                </>
              )}
            </div>
          ))}
          <p className="muted small">Las plantillas se editan en Admin → Empresa y cotizador. Un paso ya enviado nunca se repite.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirm(null)}>Cancelar</button>
            <button className="btn primary" disabled={busy} onClick={send}>{busy ? 'Enviando…' : `Confirmar (${confirm.ids.length})`}</button>
          </div>
        </Modal>
      )}
      {archAsk && (
        <Modal title={`Archivar ${archAsk.length} cliente(s)`} onClose={() => setArchAsk(null)}>
          <p>Pasarán a <strong>Archivado</strong> en el pipeline <strong>sin enviar ningún correo</strong> (incluye todas las cotizaciones agrupadas de cada cliente), saldrán del seguimiento y se cancelan sus envíos programados.</p>
          <p className="muted small">Si más adelante se necesita, se puede mover de vuelta desde el pipeline.</p>
          <div className="modal-actions"><button className="btn" onClick={() => setArchAsk(null)}>Cancelar</button><button className="btn primary" disabled={busy} onClick={doArchive}>{busy ? 'Archivando…' : 'Archivar'}</button></div>
        </Modal>
      )}
      {sched && (
        <Modal title={`Programar envío (${sched.ids.length})`} onClose={() => setSched(null)}>
          <p>Se enviará a esa hora el siguiente paso de cada cliente seleccionado (según su estado), con su PDF, y avanzará de etapa automáticamente.</p>
          <label className="field"><span>Fecha y hora</span><input type="datetime-local" value={sched.at} onChange={(e) => setSched({ ...sched, at: e.target.value })} /></label>
          <p className="muted small">El envío sale dentro de ~15 min de la hora elegida y solo si el servidor está activo. Se cancela si cambias la etapa o pausas la cotización; respeta el límite diario.</p>
          <div className="modal-actions"><button className="btn" onClick={() => setSched(null)}>Cancelar</button><button className="btn primary" disabled={busy || !sched.at} onClick={doSched}>Programar</button></div>
        </Modal>
      )}
      {results && (
        <Modal title={`${results.scheduled ? 'Programadas' : 'Resultado'}: ${results.sent} ${results.scheduled ? '' : 'listas'}, ${results.failed} con problemas`} onClose={() => setResults(null)}>
          <ul className="stack" style={{ paddingLeft: 18 }}>
            {results.results.map((r) => <li key={r.lead_id} style={{ color: r.ok ? '#166534' : '#b91c1c' }}>N° {r.number}: {r.message}</li>)}
          </ul>
          <div className="modal-actions"><button className="btn primary" onClick={() => setResults(null)}>Cerrar</button></div>
        </Modal>
      )}
    </div>
  );
}
