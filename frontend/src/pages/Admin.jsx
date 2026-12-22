import BotDocs from './BotDocs.jsx';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Alert, Badge, Field, Modal } from '../ui.jsx';

export default function Admin() {
  const [tab, setTab] = useState('states');
  return (
    <div>
      <div className="toolbar">
        <h2>Administración</h2>
        <div className="seg">
          <button className={tab === 'states' ? 'on' : ''} onClick={() => setTab('states')}>Estados del pipeline</button>
          <button className={tab === 'users' ? 'on' : ''} onClick={() => setTab('users')}>Usuarios</button>
          <button className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>Empresa y cotizador</button>
          <button className={tab === 'integrations' ? 'on' : ''} onClick={() => setTab('integrations')}>Integraciones (claves)</button>
          <button className={tab === 'chatbot' ? 'on' : ''} onClick={() => setTab('chatbot')}>Chatbot y catálogo</button>
          <button className={tab === 'botdocs' ? 'on' : ''} onClick={() => setTab('botdocs')}>Conocimiento del bot</button>
        </div>
      </div>
      {tab === 'states' && <States />}
      {tab === 'users' && <Users />}
      {tab === 'settings' && <Settings />}
      {tab === 'integrations' && <Integrations />}
      {tab === 'chatbot' && <Chatbot />}
      {tab === 'botdocs' && <BotDocs />}
    </div>
  );
}

function States() {
  const [rows, setRows] = useState([]);
  const [name, setName] = useState('');
  const [color, setColor] = useState('#0ea5e9');
  const [error, setError] = useState('');
  const [dragIdx, setDragIdx] = useState(null);

  const load = useCallback(() => api.get('/api/states').then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const wrap = async (fn) => {
    setError('');
    try { await fn(); await load(); } catch (e) { setError(e.message); }
  };

  const drop = (to) => {
    if (dragIdx === null || dragIdx === to) return;
    const next = [...rows];
    const [m] = next.splice(dragIdx, 1);
    next.splice(to, 0, m);
    setRows(next);
    setDragIdx(null);
    wrap(() => api.put('/api/states/reorder', { ids: next.map((s) => s.id) }));
  };

  const remove = (s) => wrap(async () => {
    if (s.leads > 0) {
      const target = prompt(`Hay ${s.leads} leads en "${s.name}". Escribe el nombre del estado al que moverlos:`);
      const dest = rows.find((r) => r.id !== s.id && r.name.toLowerCase() === (target || '').trim().toLowerCase());
      if (!dest) throw new Error('Estado de destino no encontrado; no se eliminó nada.');
      await api.del(`/api/states/${s.id}?moveTo=${dest.id}`);
    } else if (confirm(`¿Eliminar el estado "${s.name}"?`)) {
      await api.del(`/api/states/${s.id}`);
    }
  });

  return (
    <div className="panel stack">
      <p className="muted">Arrastra para reordenar las columnas del tablero. El estado <strong>inicial</strong> es el que reciben los leads nuevos creados por el cotizador.</p>
      <Alert>{error}</Alert>
      <ul className="plain sortable">
        {rows.map((s, i) => (
          <li key={s.id} draggable onDragStart={() => setDragIdx(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => drop(i)} className="row between">
            <div className="row">
              <span className="grip">⠿</span>
              <input type="color" value={s.color} onChange={(e) => wrap(() => api.patch(`/api/states/${s.id}`, { color: e.target.value }))} />
              <input defaultValue={s.name} onBlur={(e) => e.target.value !== s.name && wrap(() => api.patch(`/api/states/${s.id}`, { name: e.target.value }))} />
              {s.is_initial && <Badge color="#2563eb">Inicial</Badge>}
              <span className="muted small">{s.leads} leads</span>
            </div>
            <div className="row">
              {!s.is_initial && <button className="btn small" onClick={() => wrap(() => api.patch(`/api/states/${s.id}`, { is_initial: true }))}>Hacer inicial</button>}
              {!s.is_initial && <button className="btn small danger" onClick={() => remove(s)}>Eliminar</button>}
            </div>
          </li>
        ))}
      </ul>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; wrap(async () => { await api.post('/api/states', { name, color }); setName(''); }); }}>
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        <input placeholder="Nuevo estado (ej. Negociación)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Agregar estado</button>
      </form>
    </div>
  );
}

function Users() {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [resetFor, setResetFor] = useState(null);
  const load = useCallback(() => api.get('/api/users').then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const patch = async (id, body) => {
    setError('');
    try { await api.patch(`/api/users/${id}`, body); await load(); } catch (e) { setError(e.message); }
  };

  return (
    <div className="panel stack">
      <div className="row between">
        <p className="muted">Administrador: todo, incluida la maestra de productos, estados, usuarios e importación. Estándar: pipeline y cotizador; consulta productos. Órdenes de compra: siempre para administradores; para los demás se habilita por usuario.</p>
        <button className="btn primary" onClick={() => setCreating(true)}>+ Nuevo usuario</button>
      </div>
      <Alert>{error}</Alert>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Órdenes de compra</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>
                  <select value={u.role} onChange={(e) => patch(u.id, { role: e.target.value })}>
                    <option value="admin">Administrador</option>
                    <option value="user">Estándar</option>
                  </select>
                </td>
                <td>{u.role === 'admin' ? <span className="muted">Siempre</span> : <label className="check"><input type="checkbox" checked={!!u.can_purchase_orders} onChange={(e) => patch(u.id, { can_purchase_orders: e.target.checked })} /> Habilitado</label>}</td>
                <td>{u.active ? <Badge color="#16a34a">Activo</Badge> : <Badge color="#9ca3af">Desactivado</Badge>}</td>
                <td className="row">
                  <button className="btn small" onClick={() => setResetFor(u)}>Restablecer clave</button>
                  <button className="btn small" onClick={() => patch(u.id, { active: !u.active })}>{u.active ? 'Desactivar' : 'Activar'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {creating && <NewUser onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load(); }} />}
      {resetFor && <ResetPw user={resetFor} onClose={() => setResetFor(null)} />}
    </div>
  );
}

function NewUser({ onClose, onSaved }) {
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'user' });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    try { await api.post('/api/users', f); onSaved(); } catch (e) { setError(e.message); }
  };
  return (
    <Modal title="Nuevo usuario" onClose={onClose}>
      <Alert>{error}</Alert>
      <Field label="Nombre"><input value={f.name} onChange={set('name')} /></Field>
      <Field label="Correo"><input type="email" value={f.email} onChange={set('email')} /></Field>
      <Field label="Contraseña inicial" hint="Mínimo 8 caracteres"><input type="text" value={f.password} onChange={set('password')} /></Field>
      <Field label="Rol">
        <select value={f.role} onChange={set('role')}><option value="user">Estándar</option><option value="admin">Administrador</option></select>
      </Field>
      <div className="row modal-actions" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <button className="btn primary" onClick={save}>Crear usuario</button>
      </div>
    </Modal>
  );
}

function ResetPw({ user, onClose }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState(false);
  const save = async () => {
    try { await api.patch(`/api/users/${user.id}`, { password: pw }); setOk(true); } catch (e) { setError(e.message); }
  };
  return (
    <Modal title={`Restablecer clave · ${user.name}`} onClose={onClose}>
      <Alert>{error}</Alert>
      <Alert kind="ok">{ok ? 'Contraseña actualizada.' : ''}</Alert>
      {!ok && <Field label="Nueva contraseña" hint="Mínimo 8 caracteres"><input type="text" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>}
      <div className="row modal-actions" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>{ok ? 'Cerrar' : 'Cancelar'}</button>
        {!ok && <button className="btn primary" onClick={save}>Guardar</button>}
      </div>
    </Modal>
  );
}

function Settings() {
  const [s, setS] = useState(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState(false);
  useEffect(() => { api.get('/api/settings').then(setS).catch((e) => setError(e.message)); }, []);
  if (!s) return <Alert>{error}</Alert>;
  const set = (k) => (e) => { setOk(false); setS({ ...s, [k]: e.target.value }); };
  const save = async () => {
    setError('');
    try { setS(await api.put('/api/settings', s)); setOk(true); } catch (e) { setError(e.message); }
  };
  return (
    <div className="panel stack">
      <p className="muted">Estos datos aparecen en el encabezado de los PDF de cotización.</p>
      <Alert>{error}</Alert>
      <Alert kind="ok">{ok ? 'Configuración guardada.' : ''}</Alert>
      <div className="grid2">
        <Field label="Razón social de la empresa"><input value={s.company_name} onChange={set('company_name')} /></Field>
        <Field label="RUT de la empresa"><input value={s.company_rut} onChange={set('company_rut')} /></Field>
        <Field label="Dirección"><input value={s.company_address} onChange={set('company_address')} /></Field>
        <Field label="Sitio web"><input value={s.company_web} onChange={set('company_web')} /></Field>
        <Field label="Correo"><input value={s.company_email} onChange={set('company_email')} /></Field>
        <Field label="Teléfono"><input value={s.company_phone} onChange={set('company_phone')} /></Field>
        <Field label="IVA (%)"><input type="number" value={s.iva_rate} onChange={set('iva_rate')} /></Field>
        <Field label="Validez por defecto (días)"><input type="number" value={s.quote_validity_days} onChange={set('quote_validity_days')} /></Field>
        <Field label="Próximo N° de cotización" hint="Correlativo: la siguiente cotización usará este número"><input type="number" min="1" value={s.quote_next_number} onChange={set('quote_next_number')} /></Field>
      </div>
      <h3 style={{ marginTop: 8 }}>Datos para transferencia (aparecen en el PDF)</h3>
      <div className="grid3">
        <Field label="Nombre / titular"><input value={s.bank_holder || ''} onChange={set('bank_holder')} /></Field>
        <Field label="RUT"><input value={s.bank_rut || ''} onChange={set('bank_rut')} /></Field>
        <Field label="Banco"><input value={s.bank_name || ''} onChange={set('bank_name')} /></Field>
        <Field label="Tipo de cuenta"><input value={s.bank_account_type || ''} onChange={set('bank_account_type')} /></Field>
        <Field label="N° de cuenta"><input value={s.bank_account_number || ''} onChange={set('bank_account_number')} /></Field>
        <Field label="Correo"><input value={s.bank_email || ''} onChange={set('bank_email')} /></Field>
      </div>
      <Field label="Condiciones comerciales (pie del PDF)"><textarea rows={5} value={s.quote_terms} onChange={set('quote_terms')} /></Field>
      <Field label="Condiciones de las órdenes de compra (pie del PDF)"><textarea rows={3} value={s.po_terms || ''} onChange={set('po_terms')} /></Field>
      <h3>Cotizaciones del chatbot: envío automático por correo</h3>
      <p className="muted small">Al generar una cotización el bot, se envía al correo del cliente con el PDF adjunto. Variables: {'{contacto} {empresa} {numero} {total} {fecha} {vence}'}. Usa el servicio de correo de Integraciones.</p>
      <label className="check"><input type="checkbox" checked={s.quote_mail_enabled !== '0'} onChange={(e) => { setOk(false); setS({ ...s, quote_mail_enabled: e.target.checked ? '1' : '0' }); }} /> Enviar automáticamente la cotización al correo del cliente</label>
      <Field label="Asunto"><input value={s.quote_mail_subject || ''} onChange={set('quote_mail_subject')} /></Field>
      <Field label="Mensaje"><textarea rows={7} value={s.quote_mail_body || ''} onChange={set('quote_mail_body')} /></Field>
      <h3>Alertas de conversaciones por correo</h3>
      <p className="muted small">Si una conversación derivada (o una tarea pendiente del bot) pasa varios minutos sin que un ejecutivo responda, se envía un aviso por correo. Usa el servicio de correo de Integraciones.</p>
      <label className="check"><input type="checkbox" checked={s.alert_enabled !== '0'} onChange={(e) => { setOk(false); setS({ ...s, alert_enabled: e.target.checked ? '1' : '0' }); }} /> Enviar alertas de conversaciones sin atender</label>
      <div className="grid2">
        <Field label="Correo que recibe las alertas"><input type="email" value={s.alert_email || ''} onChange={set('alert_email')} /></Field>
        <Field label="Minutos de espera antes de alertar" hint="Recomendado: 2 a 3."><input value={s.alert_minutes || ''} onChange={set('alert_minutes')} inputMode="numeric" /></Field>
        <Field label="Ventana de conversión (días)" hint="Una factura se asocia a una cotización del mismo RUT hecha hasta estos días antes. Por defecto 120."><input value={s.conversion_window_days || ''} onChange={set('conversion_window_days')} inputMode="numeric" /></Field>
      </div>
      <h3>Seguimiento de cotizaciones por correo</h3>
      <p className="muted small">Variables disponibles: {'{contacto} {empresa} {numero} {total} {fecha} {vence}'}. Al final de cada correo se agrega automáticamente la línea para dejar de recibir seguimientos. El servicio de correo se configura en Integraciones.</p>
      <div className="grid2">
        <Field label="Días en «Cotizado» antes del Seguimiento 1" hint="Solo para los envíos automáticos."><input value={s.followup_days_s1} onChange={set('followup_days_s1')} inputMode="numeric" /></Field>
        <Field label="Días en «Seguimiento 1» antes del Seguimiento 2"><input value={s.followup_days_s2} onChange={set('followup_days_s2')} inputMode="numeric" /></Field>
        <Field label="Días en «Seguimiento 2» antes de archivar"><input value={s.followup_days_close} onChange={set('followup_days_close')} inputMode="numeric" /></Field>
        <Field label="Agrupar cotizaciones del mismo cliente (días)" hint="Cotizaciones del mismo cliente en la misma etapa y con menos de estos días entre sí se siguen juntas: un solo correo y un solo movimiento. 0 = no agrupar."><input value={s.followup_group_days ?? ''} onChange={set('followup_group_days')} inputMode="numeric" /></Field>
        <Field label="Máximo de correos por día" hint="0 = sin límite. Protege la reputación del dominio."><input value={s.followup_daily_limit} onChange={set('followup_daily_limit')} inputMode="numeric" /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={s.followup_business_hours !== '0'} onChange={(e) => { setOk(false); setS({ ...s, followup_business_hours: e.target.checked ? '1' : '0' }); }} /> Enviar los automáticos solo en horario hábil (lun–vie, 9:00–18:00 hora de Chile)</label>
      <label className="check"><input type="checkbox" checked={s.followup_send_on_archive === '1'} onChange={(e) => { setOk(false); setS({ ...s, followup_send_on_archive: e.target.checked ? '1' : '0' }); }} /> Enviar un correo de cierre al archivar (si no, se archiva sin avisar)</label>
      <label className="check"><input type="checkbox" checked={s.followup_auto_archive !== '0'} onChange={(e) => { setOk(false); setS({ ...s, followup_auto_archive: e.target.checked ? '1' : '0' }); }} /> Si el cliente responde pidiendo dar de baja la cotización, archivarla sola en el pipeline (requiere Gmail; si no, solo se pausa)</label>
      {[['s1', 'Seguimiento 1'], ['s2', 'Seguimiento 2'], ['close', 'Cierre (al archivar)']].map(([k, t]) => (
        <fieldset key={k} className="panel stack"><legend>{t}</legend>
          <Field label="Asunto"><input value={s[`followup_${k}_subject`]} onChange={set(`followup_${k}_subject`)} /></Field>
          <Field label="Mensaje"><textarea rows={7} value={s[`followup_${k}_body`]} onChange={set(`followup_${k}_body`)} /></Field>
        </fieldset>
      ))}
      <div><button className="btn primary" onClick={save}>Guardar configuración</button></div>
    </div>
  );
}

function Chatbot() {
  const [status, setStatus] = useState(null);
  const [enabled, setEnabled] = useState(true);
  const [spam, setSpam] = useState(true);
  const [bq, setBq] = useState({ bot_default_margin: '25', bot_price_source: 'woocommerce', bot_quote_handoff_clp: '5000000', woo_cart_plugin: '0', chatbot_whatsapp: '' });
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [st, s] = await Promise.all([api.get('/api/catalog/status'), api.get('/api/settings')]);
      setStatus(st);
      setEnabled(s.chatbot_enabled !== '0');
      setSpam(s.spam_detection !== '0');
      setBq((b) => Object.fromEntries(Object.keys(b).map((k) => [k, s[k] ?? b[k]])));
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const toggle = async (v) => {
    setError('');
    try { await api.put('/api/settings', { chatbot_enabled: v ? '1' : '0' }); setEnabled(v); } catch (e) { setError(e.message); }
  };
  const toggleSpam = async (v) => {
    setError('');
    try { await api.put('/api/settings', { spam_detection: v ? '1' : '0' }); setSpam(v); } catch (e) { setError(e.message); }
  };
  const saveBq = async () => {
    setError(''); setMsg('');
    try {
      const m = Number(String(bq.bot_default_margin).replace(',', '.'));
      if (!(m >= 0 && m < 100)) throw new Error('El margen por defecto debe estar entre 0 y 99,99');
      if (!(Number(bq.bot_quote_handoff_clp) >= 0)) throw new Error('El umbral de derivación debe ser un monto en pesos (0 = nunca derivar por monto)');
      await api.put('/api/settings', { ...bq, bot_default_margin: String(m), bot_quote_handoff_clp: String(Math.round(Number(bq.bot_quote_handoff_clp))) });
      setMsg('Ajustes de cotizaciones del bot guardados.');
    } catch (e) { setError(e.message); }
  };
  const sync = async () => {
    setError(''); setMsg('');
    try { await api.post('/api/catalog/sync'); setMsg('Sincronización iniciada. Actualiza en unos segundos.'); setTimeout(load, 4000); } catch (e) { setError(e.message); }
  };
  const last = status?.last_sync;
  return (
    <div className="panel stack">
      <Alert>{error}</Alert>
      <Alert kind="ok">{msg}</Alert>
      <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => toggle(e.target.checked)} /> Chatbot activo en el sitio (si lo apagas, el widget deja de crear conversaciones nuevas)</label>
      <label className="check"><input type="checkbox" checked={spam} onChange={(e) => toggleSpam(e.target.checked)} /> Detectar spam y derivarlo a un ejecutivo (enlaces masivos, textos de casino/cripto, mensajes repetidos, texto sin sentido, ráfagas). Queda con la etiqueta «posible_spam», sin asignar y sin crear lead.</label>
      <h3>Cotizaciones y carritos del bot</h3>
      <Field label="WhatsApp de atención" hint="Número al que el bot invita a escribir si el cliente prefiere hablar con una persona (junto con resolver dudas por el chat o generar una cotización). Ej.: +56 9 1234 5678. Vacío = el bot ofrece que un ejecutivo lo contacte.">
        <input value={bq.chatbot_whatsapp} onChange={(e) => setBq({ ...bq, chatbot_whatsapp: e.target.value })} placeholder="+56 9 1234 5678" inputMode="tel" />
      </Field>
      <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        <Field label="Precio de las cotizaciones del bot" hint="«Precio de la tienda»: usa el precio en vivo de WooCommerce (lo mismo que el bot le dijo al cliente). «Costo + margen»: costo de la maestra de productos / (1 − margen) cuando el SKU existe en la maestra.">
          <select value={bq.bot_price_source} onChange={(e) => setBq({ ...bq, bot_price_source: e.target.value })}>
            <option value="woocommerce">Precio de la tienda (WooCommerce)</option>
            <option value="margen">Costo de la maestra + margen por defecto</option>
          </select>
        </Field>
        <Field label="Margen por defecto del bot (%)" hint="Sobre la venta. Se usa en modo «Costo + margen» y para estimar el costo de SKU que no están en la maestra. El bot no negocia descuentos.">
          <input value={bq.bot_default_margin} onChange={(e) => setBq({ ...bq, bot_default_margin: e.target.value })} inputMode="decimal" />
        </Field>
        <Field label="Derivar a ejecutivo si la cotización supera (CLP, con IVA)" hint="La cotización se genera igual y además se deriva para seguimiento. 0 = no derivar por monto.">
          <input value={bq.bot_quote_handoff_clp} onChange={(e) => setBq({ ...bq, bot_quote_handoff_clp: e.target.value })} inputMode="numeric" />
        </Field>
      </div>
      <label className="check"><input type="checkbox" checked={bq.woo_cart_plugin === '1'} onChange={(e) => setBq({ ...bq, woo_cart_plugin: e.target.checked ? '1' : '0' })} /> Ya instalé en WordPress el fragmento «Carrito Quot» (permite un solo enlace de pago con varios productos; ver docs/INTEGRACIONES.md)</label>
      <div><button className="btn" onClick={saveBq}>Guardar ajustes de cotizaciones</button></div>
      <h3>Catálogo WooCommerce</h3>
      {status && (
        <p>
          <strong>{status.products}</strong> productos sincronizados · WooCommerce {status.woocommerce_configured ? <Badge color="#16a34a">configurado</Badge> : <Badge color="#dc2626">sin configurar (faltan variables WC_*)</Badge>}
          <br />
          <span className="muted small">
            {last ? `Última sincronización: ${new Date(last.at).toLocaleString('es-CL')} (${last.reason}) · ${last.ok ? `${last.count} productos, ${last.removed || 0} retirados` : `falló: ${last.error}`}` : 'Aún no se ha sincronizado.'}
          </span>
        </p>
      )}
      <div><button className="btn" onClick={sync} disabled={!status?.woocommerce_configured}>Sincronizar catálogo ahora</button></div>
    </div>
  );
}


const randomSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');

function Integrations() {
  const [data, setData] = useState(null);
  const [edits, setEdits] = useState({});
  const [clears, setClears] = useState({});
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [tests, setTests] = useState({});
  const load = useCallback(async () => {
    try { setData(await api.get('/api/integrations')); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const dirty = Object.keys(edits).filter((k) => edits[k] !== '').length + Object.keys(clears).filter((k) => clears[k]).length;
  const save = async () => {
    setError(''); setMsg(''); setBusy('save');
    try {
      const values = Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== ''));
      const clear = Object.keys(clears).filter((k) => clears[k]);
      const r = await api.put('/api/integrations', { values, clear });
      setData((d) => ({ ...d, groups: r.groups }));
      setEdits({}); setClears({}); setMsg('Guardado. Los cambios ya están activos, no hace falta reiniciar nada.');
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  const test = async (id) => {
    setBusy(id); setTests((t) => ({ ...t, [id]: null }));
    try { const r = await api.post(`/api/integrations/test/${id}`); setTests((t) => ({ ...t, [id]: r })); }
    catch (e) { setTests((t) => ({ ...t, [id]: { ok: false, message: e.message } })); }
    finally { setBusy(''); }
  };
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => setMsg('Copiado al portapapeles.'));

  if (!data) return <div className="panel"><Alert>{error}</Alert>Cargando…</div>;
  return (
    <div className="panel stack">
      <Alert>{error}</Alert>
      <Alert kind="ok">{msg}</Alert>
      <p className="muted">
        Aquí cargas las claves de las integraciones. Se guardan <strong>cifradas</strong> en la base de datos y no vuelven a mostrarse (solo ves si están configuradas y los últimos 4 caracteres).
        Lo que guardes aquí tiene prioridad sobre las variables de entorno de Render. Para cambiar una clave, escribe la nueva y guarda; para dejarla igual, no toques el campo.
      </p>
      {data.groups.map((g) => (
        <fieldset key={g.id} className="panel stack" style={{ border: '1px solid var(--border, #e5e7eb)', borderRadius: 8, padding: 14 }}>
          <legend><strong>{g.title}</strong></legend>
          {g.help && <p className="muted small">{g.help}</p>}
          {g.fields.map((f) => {
            const cleared = !!clears[f.key];
            const val = edits[f.key] ?? (f.secret ? '' : f.value || '');
            return (
              <div key={f.key} className="field">
                <label>
                  {f.label}{' '}
                  {f.configured && !cleared
                    ? <Badge color="#16a34a">{f.source === 'crm' ? 'configurado en el CRM' : 'configurado en Render'}{f.hint ? ` ${f.hint}` : ''}</Badge>
                    : <Badge color={cleared ? '#d97706' : '#dc2626'}>{cleared ? 'se borrará al guardar' : 'sin configurar'}</Badge>}
                </label>
                <div className="row" style={{ display: 'flex', gap: 8 }}>
                  {f.type === 'select' ? (
                    <select
                      value={clears[f.key] ? '' : edits[f.key] ?? f.value ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        const { [f.key]: _drop, ...rest } = edits;
                        if (v === '') { setEdits(rest); setClears({ ...clears, [f.key]: f.source === 'crm' }); } else { setEdits({ ...rest, [f.key]: v }); setClears({ ...clears, [f.key]: false }); }
                      }}
                    >
                      {f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  ) : f.type === 'bool' ? (
                    <select value={val} onChange={(e) => setEdits({ ...edits, [f.key]: e.target.value })}>
                      <option value="">{f.configured ? '(sin cambios)' : 'No (por defecto)'}</option>
                      <option value="false">No, son netos</option>
                      <option value="true">Sí, incluyen IVA</option>
                    </select>
                  ) : (
                    <input
                      type={f.secret ? 'password' : 'text'}
                      autoComplete="off"
                      spellCheck={false}
                      value={val}
                      placeholder={f.secret && f.configured ? 'Escribe para reemplazar' : f.placeholder}
                      onChange={(e) => setEdits({ ...edits, [f.key]: e.target.value })}
                      style={{ flex: 1 }}
                    />
                  )}
                  {f.generate && <button type="button" className="btn small" onClick={() => setEdits({ ...edits, [f.key]: randomSecret() })}>Generar</button>}
                  {f.generate && edits[f.key] && <button type="button" className="btn small" onClick={() => copy(edits[f.key])}>Copiar</button>}
                  {f.source === 'crm' && <button type="button" className="btn small" onClick={() => setClears({ ...clears, [f.key]: !cleared })}>{cleared ? 'Deshacer' : 'Quitar'}</button>}
                </div>
                {f.help && <div className="muted small">{f.help}</div>}
                {f.generate && edits[f.key] && <div className="muted small">Copia este secreto ahora (no se podrá ver después) y pégalo en {g.id === 'woocommerce' ? 'WooCommerce' : 'Chatwoot'}; luego guarda.</div>}
              </div>
            );
          })}
          {g.webhook && (
            <div className="small">
              <strong>Webhook que debes crear en {g.webhook === 'woo' ? 'WooCommerce' : 'Chatwoot'}:</strong>
              <div><code>{data.webhooks[g.webhook].url}</code> <button type="button" className="btn small" onClick={() => copy(data.webhooks[g.webhook].url)}>Copiar URL</button></div>
              <div className="muted">{(data.webhooks[g.webhook].topics || data.webhooks[g.webhook].events).join(', ')}</div>
              <div className="muted">{data.webhooks[g.webhook].note}</div>
            </div>
          )}
          {g.test && (
            <div>
              <button type="button" className="btn small" disabled={!!busy || dirty > 0} onClick={() => test(g.id)} title={dirty ? 'Guarda primero los cambios' : ''}>{busy === g.id ? 'Probando…' : 'Probar conexión'}</button>
              {tests[g.id] && <span style={{ marginLeft: 10, color: tests[g.id].ok ? '#16a34a' : '#dc2626' }}>{tests[g.id].ok ? '✔ ' : '✖ '}{tests[g.id].message}</span>}
            </div>
          )}
        </fieldset>
      ))}
      <div className="panel stack">
        <strong>Código para el sitio quot.cl (widget del chat)</strong>
        <code style={{ wordBreak: 'break-all' }}>{data.webhooks.widget}</code>
        <div><button type="button" className="btn small" onClick={() => copy(data.webhooks.widget)}>Copiar código</button></div>
      </div>
      <div><button className="btn primary" onClick={save} disabled={!dirty || busy === 'save'}>{busy === 'save' ? 'Guardando…' : `Guardar cambios${dirty ? ` (${dirty})` : ''}`}</button></div>
    </div>
  );
}
