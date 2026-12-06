import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Alert, Badge, Field, Modal } from '../ui.jsx';

const KIND = { ficha: ['Ficha técnica', '#2563eb'], guia: ['Guía', '#7c3aed'] };

const readB64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(new Error('No pude leer el archivo'));
  r.readAsDataURL(file);
});

export default function BotDocs() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState(null);
  const [adding, setAdding] = useState(false);
  const [test, setTest] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api.get('/api/bot-docs')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const toggle = async (d) => { try { await api.patch(`/api/bot-docs/${d.id}`, { active: !d.active }); load(); } catch (e) { setError(e.message); } };
  const open = async (d) => { try { setEdit(await api.get(`/api/bot-docs/${d.id}`)); } catch (e) { setError(e.message); } };

  return (
    <div className="stack">
      <div className="toolbar">
        <h3 style={{ margin: 0 }}>Conocimiento del chatbot</h3>
        <button className="btn" onClick={() => setTest(true)}>Probar búsqueda</button>
        <button className="btn primary" onClick={() => setAdding(true)}>+ Agregar documento</button>
      </div>
      <p className="muted small">
        <strong>Fichas técnicas</strong>: el bot las consulta cuando le hacen una pregunta técnica (puedes asociarlas a un SKU). <strong>Guías</strong>: instrucciones de qué hacer en cada situación; el bot las lee siempre, por eso conviene que sean breves
        {data && ` (uso: ${data.guide_chars.toLocaleString('es-CL')} de ${data.guide_budget.toLocaleString('es-CL')} caracteres)`}.
        Los documentos no pueden cambiar las reglas de precios, stock ni plazos: esos datos salen solo de la tienda en vivo.
      </p>
      <Alert>{error}</Alert>
      {data && data.guide_chars > data.guide_budget && <Alert>Las guías activas superan el presupuesto: las últimas quedarán fuera del prompt. Acorta o desactiva alguna.</Alert>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Título</th><th>Tipo</th><th>SKU</th><th className="num">Tamaño</th><th>Archivo</th><th>Estado</th></tr></thead>
          <tbody>
            {(data?.items || []).map((d) => (
              <tr key={d.id} className="clickable" onClick={() => open(d)}>
                <td>{d.title}</td>
                <td><Badge color={KIND[d.kind]?.[1]}>{KIND[d.kind]?.[0] || d.kind}</Badge></td>
                <td>{d.sku ? <code>{d.sku}</code> : <span className="muted">—</span>}</td>
                <td className="num">{d.chars.toLocaleString('es-CL')} car. · {d.chunks} frag.</td>
                <td className="muted small">{d.source_name || 'texto pegado'}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <label className="check"><input type="checkbox" checked={d.active} onChange={() => toggle(d)} /> {d.active ? 'Activo' : 'Inactivo'}</label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.items.length && <div className="empty">Aún no hay documentos. Sube una ficha técnica o una guía para dar contexto al bot.</div>}
      </div>
      {adding && <AddDoc onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
      {edit && <EditDoc doc={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {test && <TestSearch onClose={() => setTest(false)} />}
    </div>
  );
}

function AddDoc({ onClose, onSaved }) {
  const [f, setF] = useState({ title: '', kind: 'ficha', sku: '', text: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setError('');
    try {
      const body = { title: f.title, kind: f.kind, sku: f.sku };
      if (file) { body.name = file.name; body.data = await readB64(file); } else body.text = f.text;
      await api.post('/api/bot-docs', body);
      onSaved();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Agregar documento" onClose={onClose} wide>
      <Alert>{error}</Alert>
      <div className="grid2">
        <Field label="Título" hint="Si subes un archivo y lo dejas vacío, se usa el nombre del archivo"><input value={f.title} onChange={set('title')} /></Field>
        <Field label="Tipo">
          <select value={f.kind} onChange={set('kind')}>
            <option value="ficha">Ficha técnica (se consulta cuando hace falta)</option>
            <option value="guia">Guía de situaciones (el bot la lee siempre)</option>
          </select>
        </Field>
      </div>
      {f.kind === 'ficha' && <Field label="SKU del producto (opcional)" hint="Prioriza esta ficha cuando preguntan por ese producto"><input value={f.sku} onChange={set('sku')} /></Field>}
      <Field label="Archivo (PDF, Word .docx, TXT, MD o CSV · máx. 12 MB)">
        <input type="file" accept=".pdf,.docx,.txt,.md,.csv,.json,.html" onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </Field>
      {!file && <Field label="…o pega el texto"><textarea rows={8} value={f.text} onChange={set('text')} /></Field>}
      <div className="row modal-actions" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <button className="btn primary" disabled={busy || (!file && !f.text.trim()) || (!file && !f.title.trim())} onClick={save}>{busy ? 'Procesando…' : 'Guardar'}</button>
      </div>
    </Modal>
  );
}

function EditDoc({ doc, onClose, onSaved }) {
  const [f, setF] = useState({ ...doc, sku: doc.sku || '' });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    try { await api.patch(`/api/bot-docs/${doc.id}`, { title: f.title, kind: f.kind, sku: f.sku, content: f.content }); onSaved(); } catch (e) { setError(e.message); }
  };
  const remove = async () => {
    if (!confirm('¿Eliminar este documento? El bot dejará de usarlo.')) return;
    try { await api.del(`/api/bot-docs/${doc.id}`); onSaved(); } catch (e) { setError(e.message); }
  };
  return (
    <Modal title="Editar documento" onClose={onClose} wide>
      <Alert>{error}</Alert>
      <div className="grid2">
        <Field label="Título"><input value={f.title} onChange={set('title')} /></Field>
        <Field label="Tipo">
          <select value={f.kind} onChange={set('kind')}><option value="ficha">Ficha técnica</option><option value="guia">Guía de situaciones</option></select>
        </Field>
      </div>
      <Field label="SKU (opcional)"><input value={f.sku} onChange={set('sku')} /></Field>
      <Field label="Texto que usa el bot" hint="Puedes corregir el texto extraído del archivo"><textarea rows={14} value={f.content} onChange={set('content')} /></Field>
      <div className="row between modal-actions">
        <button className="btn danger" onClick={remove}>Eliminar</button>
        <div className="row"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={save}>Guardar</button></div>
      </div>
    </Modal>
  );
}

function TestSearch({ onClose }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const run = async () => { try { setRes(await api.post('/api/bot-docs/test', { q })); setError(''); } catch (e) { setError(e.message); } };
  return (
    <Modal title="Probar qué encuentra el bot" onClose={onClose} wide>
      <p className="muted small">Escribe una pregunta como la haría un cliente y mira qué fragmentos recibiría el bot.</p>
      <Alert>{error}</Alert>
      <div className="row"><input className="search" value={q} placeholder="¿Qué ribbon usa la ZD421?" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} /><button className="btn primary" onClick={run}>Buscar</button></div>
      {res && !res.length && <div className="empty">No hay fragmentos relevantes: el bot diría que no tiene esa información y ofrecería derivar.</div>}
      {res?.map((r, i) => (
        <div key={i} style={{ marginTop: 8, padding: 10, border: "1px solid var(--border, #e5e7eb)", borderRadius: 8 }}>
          <div className="small muted">{r.title}{r.sku ? ` · ${r.sku}` : ''}</div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{r.text}</div>
        </div>
      ))}
    </Modal>
  );
}
