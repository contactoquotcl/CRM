import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Alert, Badge, Field, Modal } from '../ui.jsx';
import { clp, matchProduct } from '../util.js';
import CsvMapper from '../CsvMapper.jsx';

const PRODUCT_FIELDS = [
  { key: 'sku', label: 'Código SKU', required: true, aliases: ['sku', 'codigo', 'code', 'part number', 'pn'] },
  { key: 'name', label: 'Nombre', required: true, aliases: ['nombre', 'producto', 'name', 'titulo'] },
  { key: 'description', label: 'Descripción', aliases: ['descripcion', 'description', 'detalle'] },
  { key: 'price_usd', label: 'Costo neto (USD)', aliases: ['usd', 'costo usd', 'precio usd', 'dolares', 'dólares'] },
  { key: 'price', label: 'Costo neto (CLP)', aliases: ['costo', 'costo neto', 'precio costo', 'precio', 'price', 'precio neto', 'valor'] },
];

export default function Products() {
  const { isAdmin } = useAuth();
  const [items, setItems] = useState([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [edit, setEdit] = useState(null);
  const [importing, setImporting] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [fx, setFx] = useState(null);
  const loadFx = useCallback(async (refresh) => { try { setFx(await api.get('/api/products/fx' + (refresh ? '?refresh=1' : ''))); } catch { /* sin dato */ } }, []);

  const load = useCallback(async () => {
    try {
      setItems(await api.get('/api/products' + (q ? `?q=${encodeURIComponent(q)}` : '')));
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [q]);

  useEffect(() => { loadFx(); }, [loadFx]);
  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  return (
    <div>
      <div className="toolbar">
        <h2>Maestra de productos</h2>
        <input className="search" placeholder="Buscar por SKU, nombre o descripción…" value={q} onChange={(e) => setQ(e.target.value)} />
        {isAdmin && (
          <>
            <button className="btn" onClick={() => setWebOpen(true)}>Precios web</button>
            <button className="btn" onClick={() => setImporting(true)}>Importar CSV</button>
            <button className="btn primary" onClick={() => setEdit({ sku: '', name: '', description: '', price: 0, currency: 'CLP', price_usd: '', active: true })}>+ Nuevo producto</button>
          </>
        )}
      </div>
      <Alert>{error}</Alert>
      {fx && (
        <p className="muted small">
          Dólar observado: <strong>{fx.observed ? `$${fx.observed.toLocaleString('es-CL')}` : 'sin dato'}</strong>{fx.date && ` (${fx.date})`}
          {' '}+ ${fx.spread} = <strong>${fx.effective.toLocaleString('es-CL')}</strong> por USD para los productos en dólares
          {fx.manual ? ' · valor manual activo' : fx.source ? ` · ${fx.source}` : ''}.
          {fx.error && <span style={{ color: '#b45309' }}> Última actualización falló: se usa el último valor conocido.</span>}
          {isAdmin && <button className="btn small" style={{ marginLeft: 8 }} onClick={async () => { await loadFx(true); load(); }}>Actualizar ahora</button>}
        </p>
      )}
      {!isAdmin && <p className="muted small">Solo los administradores pueden modificar la maestra de productos.</p>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>SKU</th><th>Nombre</th><th>Descripción</th><th className="num">Costo neto</th><th>Estado</th></tr></thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id} className={isAdmin ? 'clickable' : ''} onClick={() => isAdmin && setEdit(p)}>
                <td><code>{p.sku}</code></td>
                <td>{p.name}</td>
                <td className="muted">{p.description}</td>
                <td className="num">{clp(p.price)}{p.currency === 'USD' && <div className="muted small">US$ {Number(p.price_usd).toLocaleString('es-CL', { minimumFractionDigits: 2 })} <Badge color="#2563eb">USD</Badge></div>}</td>
                <td>{p.active ? <Badge color="#16a34a">Activo</Badge> : <Badge color="#9ca3af">Inactivo</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!items.length && <div className="empty">No hay productos{q ? ' que coincidan' : ' todavía'}.</div>}
      </div>

      {edit && <ProductModal product={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {webOpen && (
        <Modal title="Precios de la tienda web (WooCommerce)" onClose={() => setWebOpen(false)} wide>
          <WebPrices />
        </Modal>
      )}
      {importing && (
        <Modal title="Importar productos desde CSV" onClose={() => setImporting(false)} wide>
          <ImportProducts onDone={() => { setImporting(false); load(); }} />
        </Modal>
      )}
    </div>
  );
}

function ImportProducts({ onDone }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const run = async (rows) => {
    setBusy(true);
    setError('');
    try {
      setRes(await api.post('/api/products/import', { rows }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (res) {
    return (
      <div className="stack">
        <Alert kind="ok">Listo: {res.created} creados, {res.updated} actualizados, {res.skipped} omitidos (sin SKU o nombre).</Alert>
        <button className="btn primary" onClick={onDone}>Cerrar</button>
      </div>
    );
  }
  return (
    <div className="stack">
      <p className="muted small">Los productos con un SKU ya existente se actualizan (nombre, descripción y precio).</p>
      <Alert>{error}</Alert>
      <CsvMapper fields={PRODUCT_FIELDS} onRows={run} busy={busy} />
    </div>
  );
}

function ProductModal({ product, onClose, onSaved }) {
  const isNew = !product.id;
  const [f, setF] = useState(product);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const [fx, setFx] = useState(null);
  useEffect(() => { api.get('/api/products/fx').then(setFx).catch(() => {}); }, []);
  const usd = f.currency === 'USD';
  const preview = usd && fx?.effective > 0 && f.price_usd !== '' && f.price_usd != null ? Math.round(Number(String(f.price_usd).replace(',', '.')) * fx.effective) : null;
  const save = async () => {
    setError('');
    try {
      const body = { sku: f.sku, name: f.name, description: f.description, currency: f.currency || 'CLP', active: f.active };
      if (usd) body.price_usd = f.price_usd; else body.price = f.price;
      if (isNew) await api.post('/api/products', body);
      else await api.patch(`/api/products/${product.id}`, body);
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };
  const remove = async () => {
    if (!confirm('¿Eliminar este producto? Las cotizaciones ya emitidas conservan su detalle.')) return;
    try {
      await api.del(`/api/products/${product.id}`);
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <Modal title={isNew ? 'Nuevo producto' : 'Editar producto'} onClose={onClose}>
      <Alert>{error}</Alert>
      <div className="grid2">
        <Field label="Código SKU"><input value={f.sku} onChange={set('sku')} /></Field>
        <Field label="Moneda del costo">
          <select value={f.currency || 'CLP'} onChange={set('currency')}>
            <option value="CLP">Pesos (CLP)</option>
            <option value="USD">Dólares (USD)</option>
          </select>
        </Field>
      </div>
      {usd ? (
        <Field label="Costo neto (USD)" hint={fx?.effective ? `Se convierte al cotizar: dólar observado $${fx.observed.toLocaleString('es-CL')} + $${fx.spread} = $${fx.effective.toLocaleString('es-CL')}${preview !== null ? ` → ${clp(preview)} CLP` : ''}` : 'No pude obtener el dólar observado todavía'}>
          <input type="number" min="0" step="0.01" value={f.price_usd ?? ''} onChange={set('price_usd')} />
        </Field>
      ) : (
        <Field label="Costo neto (CLP)" hint="El precio de venta se calcula en el cotizador con el margen"><input type="number" min="0" value={f.price} onChange={set('price')} /></Field>
      )}
      <Field label="Nombre"><input value={f.name} onChange={set('name')} /></Field>
      <Field label="Descripción"><textarea rows={3} value={f.description} onChange={set('description')} /></Field>
      <label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> Activo (disponible en el cotizador)</label>
      <div className="row between modal-actions">
        <div>{!isNew && <button className="btn danger" onClick={remove}>Eliminar</button>}</div>
        <div className="row">
          <button className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn primary" onClick={save}>Guardar</button>
        </div>
      </div>
    </Modal>
  );
}

function WebPrices() {
  const [plan, setPlan] = useState(null);
  const [auto, setAuto] = useState(false);
  const [margin, setMargin] = useState('25');
  const [fq, setFq] = useState('');
  const [picked, setPicked] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [p, s] = await Promise.all([api.get('/api/catalog/web-prices'), api.get('/api/settings')]);
      setPlan(p); setAuto(s.web_price_auto === 'true'); setMargin(String(s.web_margin || '25'));
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const saveSettings = async (patch) => { try { await api.put('/api/settings', patch); await load(); } catch (e) { setError(e.message); } };
  const publish = async (skus) => {
    setBusy(true); setError(''); setMsg(null);
    try {
      const r = await api.post('/api/catalog/web-prices/apply', skus ? { skus } : {});
      setMsg(r); await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (!plan) return <div className="stack"><Alert>{error}</Alert><p className="muted">Cargando…</p></div>;
  const changes = plan.items.filter((i) => i.change && !i.skip);
  const toPublish = changes.filter((i) => i.match === 'sku' || picked[i.sku]);
  return (
    <div className="stack">
      <Alert>{error}</Alert>
      {msg && <Alert kind={msg.failed.length ? undefined : 'ok'}>{msg.updated} precio(s) publicados{msg.failed.length ? `; ${msg.failed.length} con error: ${msg.failed[0].error}` : ''}.</Alert>}
      {!plan.enabled && <Alert>WooCommerce no está configurado en el servidor.</Alert>}
      <p className="muted small">Precio web = (costo del CRM ÷ (1 − margen)){plan.includes_tax ? ' × 1,19 (IVA incluido)' : ', neto'}. Primero se cruza por SKU; si el SKU no existe en la tienda, se busca por nombre y descripción (modelo y medidas deben coincidir) y esas coincidencias hay que confirmarlas a mano con el casillero. Los productos con oferta mantienen su precio de oferta.</p>
      <div className="row">
        <label className="small">Margen web (%) <input type="number" min="0" max="90" style={{ width: 70 }} value={margin} onChange={(e) => setMargin(e.target.value)} onBlur={() => saveSettings({ web_margin: margin })} /></label>
        <label className="check"><input type="checkbox" checked={auto} onChange={(e) => saveSettings({ web_price_auto: String(e.target.checked) })} /> Publicar automáticamente cuando cambie el dólar</label>
      </div>
      <input className="search" placeholder="Buscar por SKU, nombre o descripción…" value={fq} onChange={(e) => setFq(e.target.value)} />
      <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
        <table>
          <thead><tr><th></th><th>SKU</th><th>Nombre / producto en la tienda</th><th className="num">Costo</th><th className="num">Precio en tienda</th><th className="num">Nuevo precio</th></tr></thead>
          <tbody>
            {plan.items.filter((i) => (i.change || i.skip) && matchProduct(i, fq)).map((i) => (
              <tr key={i.sku}>
                <td>{i.match === 'nombre' && !i.skip && <input type="checkbox" title="Confirmo que es el mismo producto" checked={!!picked[i.sku]} onChange={(e) => setPicked({ ...picked, [i.sku]: e.target.checked })} />}</td>
                <td><code>{i.sku}</code></td>
                <td>{i.name}{i.match === 'nombre' && <div className="small" style={{ color: '#b45309' }}>Coincide por nombre con: {i.wc_name}{i.wc_sku ? ` (SKU ${i.wc_sku})` : ' (sin SKU)'} — revísalo y márcalo para publicar</div>}</td>
                <td className="num">{clp(i.cost)}</td><td className="num">{clp(i.current)}</td>
                <td className="num">{i.skip ? <span className="muted small">{i.skip}</span> : <strong>{clp(i.target)}</strong>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!changes.length && <div className="empty">Los precios de la tienda ya están al día.</div>}
      </div>
      <div className="row between">
        <span className="muted small">{plan.items.length} producto(s) encontrados en la tienda ({plan.items.filter((i) => i.match === 'nombre').length} por nombre) · {changes.length} con cambio de precio{plan.unmatched ? ` · ${plan.unmatched} sin equivalente en la tienda` : ''}</span>
        <button className="btn primary" disabled={busy || !toPublish.length || !plan.enabled} onClick={() => publish(toPublish.map((i) => i.sku))}>{busy ? 'Publicando…' : `Publicar ${toPublish.length} precio(s) en la web`}</button>
      </div>
    </div>
  );
}
