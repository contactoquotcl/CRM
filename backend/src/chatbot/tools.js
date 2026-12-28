import { query } from '../db.js';
import { searchCatalog, priceInfo, wcToRow, catalogCategories } from '../catalog.js';
import { wcEnabled, wcGetProduct, wcFindBySku, wcVariations, wcOrderStatus } from '../woo.js';
import { formatRut, validRut } from '../util.js';
import { armarCarrito, generarCotizacion } from './commerce.js';
import { searchKnowledge, hasFicha } from '../knowledge.js';
import { wcConfig } from '../config.js';
import { searchCrmProducts, getCrmBySku, botMargin, crmPrice } from './crmcatalog.js';

export const TOOLS = [
  {
    name: 'buscar_productos',
    description: 'Busca productos en el catálogo de Quot (tienda online y catálogo interno del CRM) por texto libre (nombre, tipo, marca, medida, SKU). No devuelve precios ni stock: para eso usa ver_producto.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Texto de búsqueda, ej. "etiquetas térmicas 100x150 zebra"' },
        categoria: { type: 'string', description: 'Filtro opcional por categoría' },
        solo_con_stock: { type: 'boolean', description: 'Si es true, solo productos que el catálogo marca con stock' },
        precio_min: { type: 'integer', description: 'Precio mínimo en CLP (referencial)' },
        precio_max: { type: 'integer', description: 'Precio máximo en CLP (referencial)' },
        limite: { type: 'integer', description: 'Cantidad de resultados (1 a 8, por defecto 5)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'consultar_conocimiento',
    description: 'Busca en las fichas técnicas y guías internas de Quot (especificaciones, compatibilidad, instalación, uso, garantía, procedimientos). Úsala para preguntas técnicas o de cómo proceder. Devuelve fragmentos de los documentos; responde solo con lo que digan.',
    input_schema: {
      type: 'object',
      properties: {
        consulta: { type: 'string', description: 'Pregunta o palabras clave, ej. "compatibilidad ribbon ZD421" o "cómo cargar etiquetas"' },
        sku: { type: 'string', description: 'SKU del producto si la pregunta es sobre uno en particular (prioriza su ficha)' },
      },
      required: ['consulta'],
    },
  },
  {
    name: 'ver_producto',
    description: 'Ficha de un producto con precio, stock y variantes consultados EN VIVO en la tienda. Indica el id o el sku (de buscar_productos).',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'ID del producto' },
        sku: { type: 'string', description: 'SKU del producto' },
      },
    },
  },
  {
    name: 'derivar_ejecutivo',
    description: 'Deriva la conversación a un ejecutivo humano de Quot. Úsala cuando el cliente lo pida, quiera cotizar/comprar, tenga un reclamo o no puedas resolver su consulta.',
    input_schema: {
      type: 'object',
      properties: {
        motivo: { type: 'string', enum: ['cliente_solicita', 'cotizacion', 'reclamo', 'consulta_tecnica', 'otro'] },
        resumen: { type: 'string', description: 'Resumen breve de lo que necesita el cliente (productos, cantidades, contexto)' },
        razon_social: { type: 'string', description: 'Razón social de la empresa del cliente si la entregó' },
        nombre: { type: 'string', description: 'Nombre de la persona de contacto si lo entregó' },
        correo: { type: 'string', description: 'Correo del cliente si lo entregó' },
        telefono: { type: 'string', description: 'Teléfono del cliente si lo entregó' },
        rut: { type: 'string', description: 'RUT de la empresa del cliente si lo entregó' },
        productos: {
          type: 'array',
          description: 'Productos o servicios que el cliente quiere cotizar/comprar (para que el ejecutivo y el pipeline los registren)',
          items: { type: 'object', properties: { sku: { type: 'string' }, descripcion: { type: 'string' }, cantidad: { type: 'integer' } }, required: ['descripcion'] },
        },
      },
      required: ['motivo', 'resumen'],
    },
  },
  {
    name: 'consultar_pedido',
    description: 'Consulta el estado de un pedido ya hecho en la tienda online (quot.cl). Requiere el número de pedido y el correo con el que se compró: sin ambos no se puede consultar. Devuelve estado, fecha, productos, envío y seguimiento si existe.',
    input_schema: {
      type: 'object',
      properties: {
        numero: { type: 'string', description: 'Número del pedido (ej: 1234)' },
        correo: { type: 'string', description: 'Correo de facturación con el que se hizo el pedido' },
      },
      required: ['numero', 'correo'],
    },
  },
  {
    name: 'armar_carrito',
    description: 'Arma el carrito del cliente con productos y cantidades (verifica precio y stock en vivo) y entrega el enlace de checkout de la tienda para que pague en línea. Los totales los calcula el sistema.',
    input_schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'Productos del carrito',
          items: { type: 'object', properties: { sku: { type: 'string' }, id: { type: 'integer' }, cantidad: { type: 'integer', description: 'Unidades (entero ≥ 1)' } }, required: ['cantidad'] },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'generar_cotizacion',
    description: 'Genera una cotización formal (con número, PDF y datos de transferencia) para una empresa. Solo úsala cuando ya tengas los 5 datos del cliente (RUT de la empresa, razón social, nombre de contacto, correo y teléfono) y el cliente haya confirmado productos y cantidades. No hay descuentos ni márgenes que negociar.',
    input_schema: {
      type: 'object',
      properties: {
        cliente: {
          type: 'object',
          properties: { rut: { type: 'string', description: 'RUT de la empresa' }, razon_social: { type: 'string' }, nombre: { type: 'string', description: 'Nombre de la persona de contacto' }, correo: { type: 'string' }, telefono: { type: 'string' } },
          required: ['rut', 'razon_social', 'nombre', 'correo', 'telefono'],
        },
        items: {
          type: 'array',
          items: { type: 'object', properties: { sku: { type: 'string' }, id: { type: 'integer' }, cantidad: { type: 'integer' } }, required: ['cantidad'] },
        },
        notas: { type: 'string', description: 'Observación opcional del cliente para la cotización (máx. 300 caracteres)' },
      },
      required: ['cliente', 'items'],
    },
  },
];

const MOTIVOS = ['cliente_solicita', 'cotizacion', 'reclamo', 'consulta_tecnica', 'otro'];
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const optInt = (v) => (v === undefined || v === null ? undefined : Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^[+\d][\d\s().-]{6,19}$/;

/** Validación estricta de los argumentos que propone el modelo. */
export function validateArgs(name, input) {
  const a = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (name === 'buscar_productos') {
    const q = str(a.query, 200);
    if (!q) return { ok: false, error: 'query es obligatorio' };
    const pmin = optInt(a.precio_min), pmax = optInt(a.precio_max), lim = optInt(a.limite);
    if (Number.isNaN(pmin) || Number.isNaN(pmax) || Number.isNaN(lim)) return { ok: false, error: 'precio_min, precio_max y limite deben ser enteros' };
    return { ok: true, args: { query: q, category: str(a.categoria, 80) || undefined, in_stock_only: a.solo_con_stock === true, min_price: pmin, max_price: pmax, limit: lim ?? 5 } };
  }
  if (name === 'consultar_conocimiento') {
    const c = str(a.consulta, 300);
    if (!c) return { ok: false, error: 'consulta es obligatoria' };
    return { ok: true, args: { consulta: c, sku: str(a.sku, 80) || undefined } };
  }
  if (name === 'ver_producto') {
    const id = optInt(a.id);
    const sku = str(a.sku, 80);
    if ((id === undefined || Number.isNaN(id) || id <= 0) && !sku) return { ok: false, error: 'Indica id (entero) o sku' };
    return { ok: true, args: { id: id > 0 ? id : undefined, sku: sku || undefined } };
  }
  if (name === 'consultar_pedido') {
    const numero = str(a.numero, 20).replace(/^#/, '').replace(/\D/g, '');
    const correo = str(a.correo, 254);
    if (!numero) return { ok: false, error: 'Falta el número de pedido: pídeselo al cliente (está en el correo de confirmación de la compra)' };
    if (!EMAIL.test(correo)) return { ok: false, error: 'Falta un correo válido: pide el correo con el que se hizo el pedido' };
    return { ok: true, args: { numero, correo } };
  }
  if (name === 'derivar_ejecutivo') {
    if (!MOTIVOS.includes(a.motivo)) return { ok: false, error: `motivo debe ser uno de: ${MOTIVOS.join(', ')}` };
    const out = { motivo: a.motivo, resumen: str(a.resumen, 1200) };
    if (!out.resumen) return { ok: false, error: 'resumen es obligatorio' };
    const correo = str(a.correo, 254);
    if (correo && !EMAIL.test(correo)) return { ok: false, error: 'El correo no es válido: pídeselo de nuevo al cliente (o no lo incluyas)' };
    const tel = str(a.telefono, 20);
    if (tel && !PHONE.test(tel)) return { ok: false, error: 'El teléfono no es válido: pídeselo de nuevo al cliente (o no lo incluyas)' };
    const rut = str(a.rut, 14);
    if (rut && !validRut(rut)) return { ok: false, error: 'El RUT no es válido (dígito verificador): pídeselo de nuevo al cliente (o no lo incluyas)' };
    out.productos = (Array.isArray(a.productos) ? a.productos.slice(0, 30) : []).map((p) => {
      const o = p && typeof p === 'object' ? p : {};
      const q = Number(o.cantidad);
      return { sku: str(o.sku, 80), descripcion: str(o.descripcion, 200), cantidad: Number.isInteger(q) && q > 0 && q < 1000000 ? q : 1 };
    }).filter((p) => p.descripcion || p.sku);
    Object.assign(out, { razon_social: str(a.razon_social, 160), nombre: str(a.nombre, 120), correo, telefono: tel, rut: rut ? formatRut(rut) : '' });
    return { ok: true, args: out };
  }
  if (name === 'armar_carrito' || name === 'generar_cotizacion') {
    const rawItems = Array.isArray(a.items) ? a.items.slice(0, 50) : [];
    const items = [];
    for (const it of rawItems) {
      const o = it && typeof it === 'object' ? it : {};
      const cantidad = optInt(o.cantidad);
      const sku = str(o.sku, 80);
      const id = optInt(o.id);
      if (Number.isNaN(cantidad) || cantidad === undefined) return { ok: false, error: 'Cada producto necesita una cantidad entera' };
      if (!sku && !(id > 0)) return { ok: false, error: 'Cada producto necesita sku o id (los entrega buscar_productos)' };
      items.push({ sku: sku || undefined, id: id > 0 ? id : undefined, cantidad });
    }
    if (!items.length) return { ok: false, error: 'Indica al menos un producto' };
    if (name === 'armar_carrito') return { ok: true, args: { items } };
    const c = a.cliente && typeof a.cliente === 'object' ? a.cliente : {};
    const correo = str(c.correo, 254);
    if (correo && !EMAIL.test(correo)) return { ok: false, error: 'El correo no es válido: pídeselo de nuevo al cliente' };
    const tel = str(c.telefono, 20);
    if (tel && !PHONE.test(tel)) return { ok: false, error: 'El teléfono no es válido: pídeselo de nuevo al cliente' };
    const rut = str(c.rut, 14);
    if (rut && !validRut(rut)) return { ok: false, error: 'El RUT no es válido (dígito verificador): pídeselo de nuevo al cliente' };
    return { ok: true, args: { items, notas: str(a.notas, 300), cliente: { rut: rut ? formatRut(rut) : '', razon_social: str(c.razon_social, 160), nombre: str(c.nombre, 120), correo, telefono: tel } } };
  }
  return { ok: false, error: `Herramienta desconocida: ${name}` };
}

const disponibilidad = (s) => (s === 'instock' ? 'en stock' : s === 'onbackorder' ? 'disponible por pedido' : 'sin stock');
const short = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

/** Ficha de un producto que existe solo en el catálogo maestro del CRM (sin tienda online): precio con el margen del bot, solo cotización. */
async function crmCard(sku) {
  const p = await getCrmBySku(sku);
  if (!p) return null;
  const pr = crmPrice(p.price, await botMargin());
  const ficha = await hasFicha(p.sku).catch(() => false);
  return {
    ok: true,
    sku: p.sku,
    nombre: p.name,
    descripcion: short(p.description, 600),
    origen: 'catalogo_crm',
    disponibilidad: 'Sin stock publicado: lo confirma un ejecutivo al cotizar',
    moneda: 'CLP',
    ...(pr ? { ...pr, nota_precio: 'Valores unitarios; el IVA es 19%' } : { precio: 'No disponible: consultar con un ejecutivo' }),
    instruccion: 'Este producto no se vende en la tienda online: no armes carrito ni des link de compra. Ofrece generar una cotización (generar_cotizacion) y no prometas stock ni plazos de entrega.',
    ...(ficha ? { ficha_tecnica: 'Hay una ficha técnica de este producto: consúltala con consultar_conocimiento (sku) si preguntan por características.' } : {}),
  };
}

function productCard(p, variants) {
  const row = wcToRow(p);
  const pr = row.price > 0 ? priceInfo(row.price) : null;
  const card = {
    id: row.wc_id,
    sku: row.sku,
    nombre: row.name,
    categorias: row.categories,
    descripcion: short(row.short_description || row.description, 600),
    ficha_tecnica: short(row.attributes, 500),
    disponibilidad: disponibilidad(row.stock_status),
    ...(row.stock_quantity != null ? { unidades_en_stock: row.stock_quantity } : {}),
    link: row.permalink,
    moneda: 'CLP',
  };
  if (pr) Object.assign(card, { precio_neto: pr.precio_neto, precio_con_iva: pr.precio_con_iva, nota_precio: 'Valores unitarios; el IVA es 19%' });
  else card.precio = 'No disponible: consultar con un ejecutivo';
  if (variants?.length) {
    card.variantes = variants.slice(0, 10).map((v) => {
      const vp = Number(v.price) > 0 ? priceInfo(Math.round(Number(v.price))) : null;
      return { sku: v.sku, atributos: (v.attributes || []).map((x) => `${x.name}: ${x.option}`).join(', '), disponibilidad: disponibilidad(v.stock_status), ...(vp || { precio: 'consultar' }) };
    });
  }
  return card;
}

/**
 * Ejecuta una herramienta ya validada. ctx = { session, handoff(args) }.
 * Devuelve siempre un objeto serializable; los errores van como { ok:false, error }.
 */
export async function runTool(name, args, ctx) {
  if (name === 'consultar_conocimiento') {
    const rows = await searchKnowledge(String(args.consulta || ''), { sku: args.sku, limit: 4 });
    return {
      ok: true,
      total: rows.length,
      fragmentos: rows.map((r) => ({ documento: r.title, tipo: r.kind, sku: r.sku || undefined, texto: r.text })),
      nota: rows.length ? 'Responde solo con lo que dicen estos fragmentos. No los uses para precios, stock ni plazos.' : 'No hay documentos sobre esto. No inventes: dilo con honestidad y ofrece derivar a un ejecutivo.',
    };
  }
  if (name === 'buscar_productos') {
    const lim = Math.min(Math.max(Number(args.limite) || 5, 1), 8);
    let rows = await searchCatalog(args);
    // Catálogo maestro del CRM: lo que ya está en la tienda se muestra como producto de tienda; lo que existe solo en el CRM, aparte
    let crmOnly = [];
    if (args.query && !args.categoria && !args.solo_con_stock) {
      let crm = await searchCrmProducts(args.query, 12);
      const m = await botMargin();
      const inc = wcConfig().pricesIncludeTax;
      crm = crm.filter((p) => {
        const pr = crmPrice(p.price, m);
        const v = pr ? (inc ? pr.precio_con_iva : pr.precio_neto) : 0;
        if (args.precio_min != null && !(v >= args.precio_min)) return false;
        if (args.precio_max != null && !(v > 0 && v <= args.precio_max)) return false;
        return true;
      });
      if (crm.length) {
        const known = (await query('SELECT * FROM catalog_products WHERE lower(sku) = ANY($1)', [crm.map((p) => String(p.sku).toLowerCase())])).rows;
        const knownSkus = new Set(known.map((k) => String(k.sku).toLowerCase()));
        const have = new Set(rows.map((r) => r.wc_id));
        for (const k of known) if (!have.has(k.wc_id)) rows.push(k);
        crmOnly = crm.filter((p) => !knownSkus.has(String(p.sku).toLowerCase()));
      }
    }
    // Hace espacio a los del CRM (hasta 3) sin dejar fuera lo de la tienda
    const keepCrm = Math.min(crmOnly.length, Math.max(3, lim - rows.length));
    rows = rows.slice(0, Math.max(lim - keepCrm, 0));
    crmOnly = crmOnly.slice(0, lim - rows.length);
    const resultados = [
      ...rows.map((r) => ({ id: r.wc_id, sku: r.sku, nombre: r.name, categorias: r.categories, resumen: short(r.short_description, 200), link: r.permalink })),
      ...crmOnly.map((p) => ({ sku: p.sku, nombre: p.name, resumen: short(p.description, 200), origen: 'catalogo_crm' })),
    ];
    return {
      ok: true,
      total: resultados.length,
      resultados,
      ...(resultados.length ? {} : { categorias_disponibles: await catalogCategories().catch(() => []) }),
      nota: resultados.length
        ? `Para precio y stock llama a ver_producto.${crmOnly.length ? " Los de origen 'catalogo_crm' no están en la tienda online: se ofrecen solo por cotización (generar_cotizacion), no con armar_carrito." : ''}`
        : 'Sin resultados. Antes de rendirte prueba con un sinónimo o con la categoría (mira categorias_disponibles). Si sigue sin resultados di "no lo encontré en el catálogo" (nunca "no ofrecemos") y ofrece derivar a un ejecutivo.',
    };
  }
  if (name === 'ver_producto') {
    if (!args.id && args.sku) {
      const inStore = (await query('SELECT 1 FROM catalog_products WHERE lower(sku)=lower($1) LIMIT 1', [args.sku])).rows.length > 0;
      if (!inStore) { const c = await crmCard(args.sku); if (c) return c; }
    }
    if (!wcEnabled()) return { ok: false, error: 'No puedo consultar precio y stock en vivo en este momento. No des precios; ofrece derivar a un ejecutivo.' };
    let wcId = args.id;
    if (!wcId && args.sku) {
      const r = await query('SELECT wc_id FROM catalog_products WHERE lower(sku)=lower($1) LIMIT 1', [args.sku]);
      wcId = r.rows[0]?.wc_id;
    }
    let p = null;
    try {
      p = wcId ? await wcGetProduct(wcId) : await wcFindBySku(args.sku);
    } catch (e) {
      return { ok: false, error: 'La tienda no respondió. No des precios; ofrece derivar a un ejecutivo.' , detalle: e.message.slice(0, 120) };
    }
    if (!p && args.sku) { const c = await crmCard(args.sku); if (c) return c; }
    if (!p || (p.status && p.status !== 'publish')) return { ok: false, error: 'Producto no encontrado o no disponible.' };
    let variants = [];
    if (p.type === 'variable') variants = await wcVariations(p.id).catch(() => []);
    const ficha = await hasFicha(p.sku).catch(() => false);
    return { ok: true, ...productCard(p, variants), ...(ficha ? { ficha_tecnica: 'Hay una ficha técnica de este producto: consúltala con consultar_conocimiento (sku) si preguntan por características.' } : {}) };
  }
  if (name === 'consultar_pedido') {
    if (!wcEnabled()) return { ok: false, error: 'No puedo consultar pedidos en este momento. Ofrece derivar a un ejecutivo.' };
    const sess = ctx.session;
    if ((sess.order_fails || 0) >= 5) return { ok: false, error: 'Se superó el máximo de intentos de consulta de pedidos en esta conversación. No sigas consultando: ofrece derivar a un ejecutivo.' };
    let r = null;
    try { r = await wcOrderStatus(args.numero, args.correo); } catch (e) {
      return { ok: false, error: 'La tienda no respondió al consultar el pedido. No inventes el estado; ofrece derivar a un ejecutivo.', detalle: e.message.slice(0, 120) };
    }
    if (!r) {
      sess.order_fails = (sess.order_fails || 0) + 1;
      await query('UPDATE chat_sessions SET order_fails=order_fails+1 WHERE id=$1', [sess.id]);
      return { ok: false, error: 'No encontré un pedido con ese número y correo. Pide al cliente que revise ambos datos (el correo debe ser el de la compra). Si no coinciden, ofrece derivar a un ejecutivo.' };
    }
    return { ok: true, ...r, nota: 'Informa solo estos datos. No inventes plazos de entrega ni fechas.' };
  }
  if (name === 'armar_carrito') return armarCarrito(args, ctx);
  if (name === 'generar_cotizacion') return generarCotizacion(args, ctx);
  if (name === 'derivar_ejecutivo') {
    const r = await ctx.handoff(args);
    if (r && r.ok === false) return r;
    return { ok: true, derivado: true, instruccion: 'Informa al cliente, en una o dos frases, que un ejecutivo de Quot se contactará con él por correo o WhatsApp (no prometas respuesta inmediata ni por este chat).', asignado: !!r.assignee };
  }
  return { ok: false, error: 'Herramienta desconocida' };
}
