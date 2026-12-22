import pg from 'pg';

// Montos (CLP) e ids son INTEGER (int4) para que pg y PGlite devuelvan números JS.
// Fechas: se consultan con ::text para evitar problemas de zona horaria.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pipeline_states (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#64748b',
  is_initial BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS leads (
  id SERIAL PRIMARY KEY,
  import_key TEXT UNIQUE,
  client_name TEXT NOT NULL DEFAULT '',
  rut TEXT NOT NULL DEFAULT '',
  razon_social TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  state_id INTEGER REFERENCES pipeline_states(id),
  state_date DATE,
  lead_date DATE,
  quote_number INTEGER,
  client_quote_number TEXT NOT NULL DEFAULT '',
  invoice_number TEXT NOT NULL DEFAULT '',
  products_text TEXT NOT NULL DEFAULT '',
  subtotal INTEGER NOT NULL DEFAULT 0,
  iva INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  requires_supplier_quote BOOLEAN NOT NULL DEFAULT FALSE,
  comments TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS leads_state_idx ON leads(state_id);
CREATE INDEX IF NOT EXISTS leads_rut_idx ON leads(rut);

CREATE TABLE IF NOT EXISTS quotes (
  id SERIAL PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  quote_date DATE NOT NULL DEFAULT CURRENT_DATE,
  validity_days INTEGER NOT NULL DEFAULT 15,
  rut TEXT NOT NULL DEFAULT '',
  razon_social TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  iva_rate INTEGER NOT NULL DEFAULT 19,
  subtotal INTEGER NOT NULL DEFAULT 0,
  iva INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  tipo INTEGER NOT NULL,
  folio TEXT NOT NULL,
  fecha DATE NOT NULL,
  rut TEXT NOT NULL DEFAULT '',
  razon TEXT NOT NULL DEFAULT '',
  neto INTEGER NOT NULL DEFAULT 0,
  exento INTEGER NOT NULL DEFAULT 0,
  iva INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
  match TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  uploaded_by INTEGER,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tipo, folio)
);
CREATE INDEX IF NOT EXISTS invoices_fecha_idx ON invoices(fecha);
CREATE INDEX IF NOT EXISTS invoices_rut_idx ON invoices(rut);

CREATE TABLE IF NOT EXISTS suppliers (
  id SERIAL PRIMARY KEY,
  rut TEXT NOT NULL,
  rut_key TEXT NOT NULL UNIQUE,
  razon_social TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  payment_terms TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id SERIAL PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  po_date DATE NOT NULL,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  rut TEXT NOT NULL DEFAULT '',
  razon_social TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Emitida',
  delivery_date DATE,
  delivery_address TEXT NOT NULL DEFAULT '',
  payment_terms TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  iva_rate INTEGER NOT NULL DEFAULT 19,
  subtotal INTEGER NOT NULL DEFAULT 0,
  iva INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id SERIAL PRIMARY KEY,
  po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  sku TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 1,
  unit_cost INTEGER NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quote_items (
  id SERIAL PRIMARY KEY,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  sku TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL DEFAULT 0
);
`;

const DEFAULT_SETTINGS = {
  company_name: 'QUOT Marketplace Logístico SpA',
  company_rut: '',
  company_address: '',
  company_email: '',
  company_phone: '',
  company_web: 'www.quot.cl',
  iva_rate: '19',
  chatbot_enabled: '1',
  chatbot_whatsapp: '',
  spam_detection: '1',
  bot_default_margin: '25',
  bot_price_source: 'woocommerce',
  bot_quote_handoff_clp: '5000000',
  woo_cart_plugin: '0',
  followup_s1_subject: 'Seguimiento cotización N° {numero} – {empresa}',
  followup_s1_body: 'Hola {contacto},\n\nJunto con saludar, te escribo para saber si pudiste revisar la cotización N° {numero} (adjunta), por un total de {total} IVA incluido, enviada el {fecha}.\n\nSi tienes dudas, necesitas ajustar cantidades o prefieres ver otra alternativa, responde este correo y te ayudamos de inmediato.\n\nSaludos cordiales,\nEquipo Quot.cl\ncontacto@quot.cl',
  followup_s2_subject: 'Recordatorio: cotización N° {numero} vigente hasta el {vence}',
  followup_s2_body: 'Hola {contacto},\n\nTe escribo nuevamente por la cotización N° {numero} ({total} IVA incluido), que sigue vigente hasta el {vence}. Dejo el PDF adjunto por si te sirve tenerlo a mano.\n\nSi ya no la necesitas o cambió el requerimiento, avísanos y la actualizamos o la damos de baja.\n\nSaludos cordiales,\nEquipo Quot.cl\ncontacto@quot.cl',
  followup_close_subject: 'Cierre de cotización N° {numero}',
  followup_close_body: 'Hola {contacto},\n\nComo no hemos recibido respuesta, daremos por cerrada la cotización N° {numero}. Si más adelante la necesitas, escríbenos y la reactivamos con gusto.\n\nSaludos cordiales,\nEquipo Quot.cl\ncontacto@quot.cl',
  followup_send_on_archive: '0',
  followup_days_s1: '3',
  followup_days_s2: '4',
  followup_days_close: '5',
  followup_daily_limit: '40',
  followup_business_hours: '1',
  quote_mail_enabled: '1',
  quote_mail_subject: 'Tu cotización N° {numero} – Quot.cl',
  quote_mail_body: 'Hola {contacto},\n\nGracias por cotizar con Quot. Adjuntamos tu cotización N° {numero} por {total} IVA incluido, válida hasta el {vence}.\n\nEl PDF incluye los datos para pagar por transferencia. Si necesitas ajustar cantidades o tienes dudas, responde este correo y un ejecutivo te ayudará.\n\nSaludos cordiales,\nEquipo Quot.cl\ncontacto@quot.cl',
  conversion_window_days: '120',
  followup_group_days: '30',
  followup_auto_archive: '1',
  alert_enabled: '1',
  alert_email: 'contacto@quot.cl',
  alert_minutes: '3',
  bank_holder: 'Quot Marketplace Logístico SPA',
  bank_rut: '77372977-8',
  bank_name: 'Mercado Pago',
  bank_account_type: 'Cuenta Vista',
  bank_account_number: '1035865570',
  bank_email: 'contacto@quot.cl',
  quote_next_number: '1',
  po_next_number: '65',
  usd_spread: '5',
  web_margin: '25',
  web_includes_iva: 'true',
  web_price_auto: 'false',
  usd_manual_rate: '',
  po_terms: '',
  quote_validity_days: '15',
  quote_terms:
    'Valores netos en pesos chilenos (CLP), más IVA.\nForma de pago: según acuerdo comercial.\nDisponibilidad y plazos de entrega sujetos a stock al momento de la orden de compra.',
};

const DEFAULT_STATES = [
  ['Cotizado', '#2563eb', true],
  ['Seguimiento 1', '#ca8a04', false],
  ['Seguimiento 2', '#ea580c', false],
  ['Aceptado', '#16a34a', false],
  ['OC Enviada', '#92400e', false],
  ['Facturado', '#475569', false],
  ['Pagado', '#7c3aed', false],
  ['Archivado', '#9ca3af', false],
];

let impl;

export async function initDb() {
  if (process.env.DATABASE_URL) {
    pg.types.setTypeParser(20, (v) => parseInt(v, 10));
    pg.types.setTypeParser(1700, (v) => parseFloat(v));
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.PGSSL === 'require' ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
    });
    // Si Postgres se reinicia, los clientes inactivos emiten 'error'; sin este manejador el proceso caería.
    pool.on('error', (e) => console.error('[db] error en conexión inactiva:', e.message));
    impl = {
      query: (t, p) => pool.query(t, p),
      exec: (sql) => pool.query(sql),
      tx: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const r = await fn({ query: (t, p) => c.query(t, p) });
          await c.query('COMMIT');
          return r;
        } catch (e) {
          await c.query('ROLLBACK');
          throw e;
        } finally {
          c.release();
        }
      },
    };
  } else {
    // Desarrollo local / tests: Postgres embebido (PGlite). En producción usar DATABASE_URL.
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(process.env.PGLITE_DIR || './data/pglite');
    impl = {
      query: (t, p) => db.query(t, p),
      exec: (sql) => db.exec(sql),
      tx: (fn) => db.transaction((tx) => fn({ query: (t, p) => tx.query(t, p) })),
    };
  }

  await impl.exec(SCHEMA);

  // Migración: la maestra guarda COSTO (columna `price`); el precio de venta se calcula en cada cotización
  // con el margen que indica el vendedor: precio = costo / (1 - margen). El costo y el margen son internos.
  await impl.exec(`
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS margin_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS cost INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'Cotizador';
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS conversation_id INTEGER;
    ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS margin_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'CLP';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS price_usd NUMERIC(12,2);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS can_purchase_orders BOOLEAN NOT NULL DEFAULT FALSE;
  `);

  // Orden manual dentro de cada etapa (sort_order ascendente; los leads nuevos entran con 0 = arriba).
  // Una sola vez: numera los leads existentes con el orden que ya tenían (fecha más reciente primero).
  const flag = await impl.query("SELECT 1 FROM settings WHERE key='leads_order_initialized'");
  if (!flag.rows.length) {
    await impl.exec(`
      UPDATE leads l SET sort_order = r.rn
      FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY state_id ORDER BY COALESCE(state_date, lead_date) DESC NULLS LAST, id DESC)::int AS rn FROM leads) r
      WHERE r.id = l.id;
    `);
    await impl.query("INSERT INTO settings(key,value) VALUES('leads_order_initialized','1') ON CONFLICT (key) DO NOTHING");
  }

  // Una sola vez: las cotizaciones del bot que hoy están en la etapa inicial pasan al primer lugar (la más reciente arriba).
  const topFlag = await impl.query("SELECT 1 FROM settings WHERE key='bot_quotes_top_initialized'");
  if (!topFlag.rows.length) {
    await impl.exec(`
      UPDATE leads l SET sort_order = r.rn - (r.k + 1)
      FROM (SELECT ld.id, ROW_NUMBER() OVER (ORDER BY ld.quote_number DESC NULLS LAST, ld.id DESC)::int AS rn, COUNT(*) OVER ()::int AS k
              FROM leads ld JOIN pipeline_states s ON s.id = ld.state_id
             WHERE s.is_initial AND ld.channel = 'Chatbot' AND ld.quote_number IS NOT NULL) r
      WHERE r.id = l.id;
    `);
    await impl.query("INSERT INTO settings(key,value) VALUES('bot_quotes_top_initialized','1') ON CONFLICT (key) DO NOTHING");
  }

  await impl.exec(`
    CREATE TABLE IF NOT EXISTS catalog_products (
      id SERIAL PRIMARY KEY,
      wc_id INTEGER UNIQUE,
      sku TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      short_description TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL DEFAULT 0,
      regular_price INTEGER NOT NULL DEFAULT 0,
      stock_status TEXT NOT NULL DEFAULT 'instock',
      stock_quantity INTEGER,
      permalink TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      categories TEXT NOT NULL DEFAULT '',
      attributes TEXT NOT NULL DEFAULT '',
      product_type TEXT NOT NULL DEFAULT 'simple',
      search_text TEXT NOT NULL DEFAULT '',
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS catalog_sku_idx ON catalog_products(sku);
    CREATE TABLE IF NOT EXISTS purchases (
      id SERIAL PRIMARY KEY,
      tipo INTEGER NOT NULL,
      folio TEXT NOT NULL,
      fecha DATE NOT NULL,
      rut TEXT NOT NULL DEFAULT '',
      razon TEXT NOT NULL DEFAULT '',
      neto INTEGER NOT NULL DEFAULT 0,
      exento INTEGER NOT NULL DEFAULT 0,
      iva INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      category TEXT,
      cat_source TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      uploaded_by INTEGER,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (rut, tipo, folio)
    );
    CREATE INDEX IF NOT EXISTS purchases_fecha_idx ON purchases(fecha);
    CREATE TABLE IF NOT EXISTS supplier_rules (
      rut TEXT PRIMARY KEY,
      razon TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS manual_entries (
      id SERIAL PRIMARY KEY,
      period TEXT NOT NULL,
      concept TEXT NOT NULL,
      grp TEXT NOT NULL,
      amount INTEGER NOT NULL,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS period_closes (
      period TEXT PRIMARY KEY,
      closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      closed_by INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      snapshot TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS bot_docs (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'ficha',
      sku TEXT,
      content TEXT NOT NULL,
      source_name TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      uploaded_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS bot_doc_chunks (
      id SERIAL PRIMARY KEY,
      doc_id INTEGER NOT NULL REFERENCES bot_docs(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      text TEXT NOT NULL,
      search_text TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS bot_chunks_doc_idx ON bot_doc_chunks(doc_id);

    CREATE TABLE IF NOT EXISTS integration_values (
      key TEXT PRIMARY KEY,
      value_enc TEXT NOT NULL,
      is_secret BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by INTEGER,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'bot' CHECK (status IN ('bot','handoff')),
      fail_count INTEGER NOT NULL DEFAULT 0,
      user_messages INTEGER NOT NULL DEFAULT 0,
      customer_name TEXT NOT NULL DEFAULT '',
      customer_email TEXT NOT NULL DEFAULT '',
      customer_phone TEXT NOT NULL DEFAULT '',
      customer_rut TEXT NOT NULL DEFAULT '',
      conversation_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id SERIAL PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user','assistant','agent','system')),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS chat_messages_session_idx ON chat_messages(session_id, id);
    CREATE TABLE IF NOT EXISTS chat_tool_calls (
      id SERIAL PRIMARY KEY,
      session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      args TEXT NOT NULL DEFAULT '',
      result TEXT NOT NULL DEFAULT '',
      ok BOOLEAN NOT NULL DEFAULT TRUE,
      ms INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id SERIAL PRIMARY KEY,
      chatwoot_id INTEGER UNIQUE,
      session_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','open','resolved','snoozed')),
      assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      channel TEXT NOT NULL DEFAULT 'Chatbot',
      contact_name TEXT NOT NULL DEFAULT '',
      contact_email TEXT NOT NULL DEFAULT '',
      contact_phone TEXT NOT NULL DEFAULT '',
      contact_rut TEXT NOT NULL DEFAULT '',
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      labels TEXT NOT NULL DEFAULT '',
      handoff_reason TEXT NOT NULL DEFAULT '',
      unread_count INTEGER NOT NULL DEFAULT 0,
      last_message_at TIMESTAMPTZ,
      last_message_preview TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS conversations_assignee_idx ON conversations(assignee_id);
    CREATE TABLE IF NOT EXISTS conversation_messages (
      id SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      chatwoot_message_id INTEGER UNIQUE,
      direction TEXT NOT NULL CHECK (direction IN ('in','out')),
      sender_type TEXT NOT NULL CHECK (sender_type IN ('contact','bot','agent','system')),
      sender_name TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      is_private BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS carts (
      id SERIAL PRIMARY KEY,
      session_id TEXT NOT NULL,
      conversation_id INTEGER,
      items TEXT NOT NULL DEFAULT '[]',
      subtotal INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      quote_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS carts_session_idx ON carts(session_id, id);
    CREATE INDEX IF NOT EXISTS conv_messages_conv_idx ON conversation_messages(conversation_id, id);

    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS customer_company TEXT NOT NULL DEFAULT '';
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS contact_company TEXT NOT NULL DEFAULT '';
    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS interest TEXT NOT NULL DEFAULT '';
    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS data_asks INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS handoff_at TIMESTAMPTZ;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ;
    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS pending_at TIMESTAMPTZ;
    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS order_fails INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS pending_alerted_at TIMESTAMPTZ;
    ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS pending_handoff TEXT NOT NULL DEFAULT '';
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS follow_mode TEXT NOT NULL DEFAULT 'manual';
    CREATE TABLE IF NOT EXISTS followup_emails (
      id SERIAL PRIMARY KEY,
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      lead_id INTEGER,
      step TEXT NOT NULL,
      to_email TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'enviado',
      error TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL DEFAULT '',
      trigger TEXT NOT NULL DEFAULT 'manual',
      from_state TEXT NOT NULL DEFAULT '',
      to_state TEXT NOT NULL DEFAULT '',
      sent_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE followup_emails ADD COLUMN IF NOT EXISTS thread_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE followup_emails ADD COLUMN IF NOT EXISTS batch TEXT NOT NULL DEFAULT '';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS state_changed_at TIMESTAMPTZ;
    UPDATE leads SET state_changed_at = COALESCE(state_date::timestamptz, now()) WHERE state_changed_at IS NULL;
    ALTER TABLE followup_emails ALTER COLUMN quote_id DROP NOT NULL;
    ALTER TABLE followup_emails ADD COLUMN IF NOT EXISTS quote_number TEXT NOT NULL DEFAULT '';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS follow_mode TEXT NOT NULL DEFAULT 'manual';
    UPDATE leads SET follow_mode = q.follow_mode FROM quotes q WHERE q.lead_id = leads.id AND q.follow_mode <> 'manual' AND leads.follow_mode = 'manual';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS follow_sched_at TIMESTAMPTZ;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS follow_sched_step TEXT NOT NULL DEFAULT '';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS follow_sched_by INTEGER;
    CREATE INDEX IF NOT EXISTS followup_lead_idx ON followup_emails(lead_id, id);
    CREATE INDEX IF NOT EXISTS followup_quote_idx ON followup_emails(quote_id, id);
  `);

  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await impl.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
  await (await import('./secrets.js')).loadOverrides();
  const { rows } = await impl.query('SELECT COUNT(*)::int AS n FROM pipeline_states');
  if (rows[0].n === 0) {
    for (let i = 0; i < DEFAULT_STATES.length; i++) {
      const [name, color, initial] = DEFAULT_STATES[i];
      await impl.query(
        'INSERT INTO pipeline_states(name, position, color, is_initial) VALUES($1,$2,$3,$4)',
        [name, i, color, initial]
      );
    }
  }
}

export const query = (t, p) => impl.query(t, p);
export const tx = (fn) => impl.tx(fn);

export async function getSettings(q = query) {
  const { rows } = await q('SELECT key, value FROM settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
