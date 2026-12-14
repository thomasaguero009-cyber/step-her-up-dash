// Funnel completo: del gasto en anuncios al cobro y la entrega. Solo lectura.
// Datos en vivo: pestañas Ads, Tracker, Ventas y Shows del Tracker (por el Apps Script).
// Datos de una foto (no se actualizan solos): GHL, ClickFunnels, números de anuncio de Meta y cuotas de la hoja Oficial.
// La foto vive en el servidor, detrás de la contraseña del dashboard (no en este repositorio, que es público).
(function () {
  'use strict';

  const VISTAS = [
    ['embudo', 'Embudo'], ['anuncio', 'Por anuncio'], ['pagina', 'Por página'], ['setters', 'Setters'], ['closers', 'Closers'],
    ['crm', 'Alertas del CRM'], ['cobros', 'Cobros'], ['entrega', 'Entrega'], ['control', 'Control de datos'],
  ];
  const SETTERS_ACTIVAS = ['Paula', 'Camila'];
  const CLOSERS_ACTIVAS = ['Gianie', 'Paula'];
  const PIPE_LEADS = ['cf', 'dm'];               // Lead = oportunidad nueva de ClickFunnels o DM
  const PIPE_VENTAS = ['cf', 'dm', 'web'];
  const PIPE_NOMBRE = { cf: 'ClickFunnels', dm: "DMs de Gianie", web: 'Webinar', high: 'Entrega 2.0', low: 'Fulfillment', psi: 'Psicóloga' };
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  let cfg = null, raiz = null, datos = null, cargando = null;
  const estado = { vista: 'embudo', mes: '', desde: '', hasta: '' };

  // ---------- utilidades ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();
  const corto = (s) => { const p = norm(s).split(' ').filter(Boolean); return p.length > 1 ? p[0] + ' ' + p[p.length - 1][0] : (p[0] || ''); };
  const hoyPR = () => new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  const isoDe = (t) => { const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(t || '')); return m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : ''; };
  const corta = (iso) => (iso ? +iso.slice(8, 10) + '-' + MESES[+iso.slice(5, 7) - 1].slice(0, 3) : '—');
  const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  // "$1.250,00", "3.572", "$34,16" y "1250.5" → número
  function num(v) {
    let t = String(v == null ? '' : v).replace(/[^0-9.,\-]/g, '');
    if (!t) return 0;
    if (t.indexOf(',') > -1 && t.lastIndexOf(',') > t.lastIndexOf('.')) t = t.replace(/\./g, '').replace(',', '.');
    else if (t.indexOf(',') > -1) t = t.replace(/,/g, '');
    else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    const n = parseFloat(t);
    return isNaN(n) ? 0 : n;
  }
  const nf = (n) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));
  const usd = (n, dec) => (n == null ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 }));
  const pct = (a, b, sufijo) => (a == null || !b ? '—' : (100 * a / b).toFixed(a / b < 0.1 ? 1 : 0) + '%' + (sufijo || ''));
  const veces = (a, b) => (a == null || !b ? '—' : (a / b).toFixed(1) + 'x');
  const suma = (xs, f) => xs.reduce((t, x) => t + (f(x) || 0), 0);

  function leerCSV(texto) {
    const filas = []; let fila = [], cur = '', q = false;
    for (let i = 0; i < texto.length; i++) {
      const c = texto[i];
      if (q) { if (c === '"') { if (texto[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === ',') { fila.push(cur); cur = ''; }
      else if (c === '\n') { fila.push(cur); filas.push(fila); fila = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    if (cur !== '' || fila.length) { fila.push(cur); filas.push(fila); }
    return filas;
  }

  // ---------- carga ----------
  async function pedir(url, opciones) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(url, Object.assign({ signal: ctrl.signal, cache: 'no-store' }, opciones || {}));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } finally { clearTimeout(t); }
  }
  async function hojaCSV(nombre) {
    const t = await pedir(cfg.appsUrl + '?action=csv&hoja=' + nombre);
    if (/^\s*[{<]/.test(t) || /^ERROR:/.test(t)) throw new Error('respuesta inesperada');
    return leerCSV(t);
  }
  async function leerAds() {
    const f = await hojaCSV('Ads');
    return f.slice(1).filter((r) => isoDe(r[0])).map((r) => ({
      fecha: isoDe(r[0]), campana: r[1] || '', anuncio: (r[3] || '').trim() || 'Sin detalle', gasto: num(r[4]), leads: num(r[7]),
    }));
  }
  async function leerTracker() {
    const f = await hojaCSV('Tracker');
    const cab = f[0].map((h) => h.trim().toLowerCase());
    const col = (...o) => { for (const x of o) { const i = cab.indexOf(x); if (i > -1) return i; } return -1; };
    const ix = { fecha: col('fecha'), setter: col('setter'), llamadas: col('llamadas', 'leads'), agendas: col('agendadas', 'agendas'), noAt: col('no atendieron'), noResp: col('no respondió', 'no respondio') };
    return f.slice(1).filter((r) => isoDe(r[ix.fecha])).map((r) => ({
      fecha: isoDe(r[ix.fecha]), setter: (r[ix.setter] || '').trim(), llamadas: num(r[ix.llamadas]), agendas: num(r[ix.agendas]),
      noAtendieron: num(r[ix.noAt]) + (ix.noResp > -1 ? num(r[ix.noResp]) : 0),
    }));
  }
  async function leerPorMes(accion, campo) {
    const meses = []; let [a, m] = [2026, 10]; const fin = hoyPR().slice(0, 7);
    for (;;) {
      const k = a + '-' + String(m).padStart(2, '0');
      if (k > fin) break;
      meses.push(k); m++; if (m > 12) { m = 1; a++; }
    }
    const partes = await Promise.all(meses.map(async (k) => {
      const d = JSON.parse(await pedir(cfg.appsUrl + '?action=' + accion + '&mes=' + k));
      if (d.status && d.status !== 'ok') throw new Error(d.message || 'error');
      return d[campo] || [];
    }));
    return partes.flat().map((x) => Object.assign({}, x, { fecha: isoDe(x.fecha) }));
  }
  async function leerFoto() {
    const t = await pedir(cfg.workerUrl + '/recursos/funnel-datos', { headers: { 'X-Site-Key': cfg.clave() } });
    return JSON.parse(t);
  }

  async function cargar() {
    const nombres = ['ads', 'tracker', 'ventas', 'shows', 'foto'];
    const res = await Promise.allSettled([leerAds(), leerTracker(), leerPorMes('ventasDesglose', 'ventas'), leerPorMes('showsDesglose', 'shows'), leerFoto()]);
    const d = { fallos: [] };
    res.forEach((r, i) => { if (r.status === 'fulfilled') d[nombres[i]] = r.value; else { d[nombres[i]] = null; d.fallos.push(nombres[i]); } });
    if (d.foto) preparar(d.foto);
    return d;
  }
  // Une cada oportunidad con las etiquetas de su contacto (por nombre completo: la pestaña GHL no trae un identificador común).
  function preparar(foto) {
    const porNombre = new Map();
    (foto.ghl.contactos || []).forEach((c) => { if (!porNombre.has(c.nn)) porNombre.set(c.nn, c); });
    foto.ghl.ops.forEach((o) => { o.tags = porNombre.get(o.nn) || null; });
  }

  // ---------- reglas de etapa (mismas que el resto del dashboard; la autoagenda cuenta como agenda) ----------
  const et = (o) => o.e.toLowerCase().trim();
  const esCierre = (o) => /^closed/.test(et(o)) || o.s === 'ganada';
  const esShow = (o) => esCierre(o) || et(o) === 'follow up' || et(o) === 'already purchased';
  const esAgenda = (o) => esShow(o) || ['appointment set', 'auto booked', 'no show'].indexOf(et(o)) > -1;
  const esContactado = (o) => (esAgenda(o) && et(o) !== 'auto booked') || /^called/.test(et(o)) || et(o) === 'not qualified';

  const enRango = (f) => !!f && f >= estado.desde && f <= estado.hasta;

  // ---------- números del período ----------
  function periodo() {
    const d = datos, r = {};
    const ads = d.ads && d.ads.filter((x) => enRango(x.fecha));
    r.gasto = ads ? suma(ads, (x) => x.gasto) : null;
    r.leadsMeta = ads ? suma(ads, (x) => x.leads) : null;
    const f = d.foto;
    if (f) {
      const dias = Object.keys(f.cf.dias).filter(enRango);
      const iEntrada = f.cf.pasos.map((p, i) => (/^(landing|vsl dorado)/i.test(p) ? i : -1)).filter((i) => i > -1);
      r.visitas = dias.length ? suma(dias, (k) => suma(iEntrada, (i) => f.cf.dias[k][i][1])) : null;
      r.registros = dias.length ? suma(dias, (k) => suma(iEntrada, (i) => f.cf.dias[k][i][2])) : null;
      const hayGhl = estado.desde <= f.ghl.foto;
      const leads = f.ghl.ops.filter((o) => PIPE_LEADS.indexOf(o.p) > -1 && enRango(o.c));
      r.leads = hayGhl ? leads.length : null;
      r.leadsCF = hayGhl ? leads.filter((o) => o.p === 'cf').length : null;
      r.leadsDM = hayGhl ? leads.filter((o) => o.p === 'dm').length : null;
      r.contactados = hayGhl ? leads.filter(esContactado).length : null;
      r.agendas = hayGhl ? leads.filter(esAgenda).length : null;
      const cierres = f.ghl.ops.filter((o) => PIPE_VENTAS.indexOf(o.p) > -1 && esCierre(o) && enRango(o.ce));
      r.cierresGhl = hayGhl ? cierres.length : null;
      // Una sola oportunidad por persona (la de mayor valor): GHL a veces tiene la misma clienta en dos pipelines (ej.: Vilmaris, webinar y ClickFunnels, dic 2026).
      const porPersona = new Map();
      cierres.forEach((o) => { const k = o.nn || o; if (!porPersona.has(k) || (o.v || 0) > (porPersona.get(k).v || 0)) porPersona.set(k, o); });
      r.contratoGhl = hayGhl ? suma([...porPersona.values()], (o) => o.v) : null;
    } else {
      ['visitas', 'registros', 'leads', 'leadsCF', 'leadsDM', 'contactados', 'agendas', 'cierresGhl', 'contratoGhl'].forEach((k) => { r[k] = null; });
    }
    const shows = d.shows && d.shows.filter((x) => enRango(x.fecha));
    r.shows = shows ? shows.length : null;
    r.cierresShows = shows ? shows.filter((x) => /^cierre/i.test(x.resultado)).length : null;
    const ventas = d.ventas && d.ventas.filter((x) => enRango(x.fecha));
    r.cobrado = ventas ? suma(ventas, (x) => x.cash) : null;
    // ROAS de anuncios: solo los cobros con fuente Ads desde el primer día con gasto del período. Lo cobrado antes viene de anuncios anteriores.
    const conGasto = ads ? ads.filter((x) => x.gasto > 0).map((x) => x.fecha).sort() : [];
    const desde = conGasto.length ? conGasto[0] : null;
    const deAds = ventas ? ventas.filter((x) => /ads/i.test(x.source)) : null;
    r.cobradoAds = deAds ? suma(deAds.filter((x) => !desde || x.fecha >= desde), (x) => x.cash) : null;
    r.cobradoAdsAntes = deAds && desde ? suma(deAds.filter((x) => x.fecha < desde), (x) => x.cash) : 0;
    r.primerGasto = desde;
    // Cierres = ventas nuevas de la pestaña Ventas: sin cuotas, talleres ni upgrades (mismo criterio que la tarjeta Cierres del Resumen).
    r.cierresVentas = ventas ? ventas.filter((x) => !/cuota|upgrade/i.test(x.pago || '') && !/taller/i.test(x.producto || '')).length : null;
    r.cobros = ventas ? ventas.length : null;
    const tr = d.tracker && d.tracker.filter((x) => enRango(x.fecha));
    r.agendasTracker = tr ? suma(tr, (x) => x.agendas) : null;
    return r;
  }

  // ---------- piezas de pantalla ----------
  const sinDato = (motivo) => '<span class="fn-sin" title="' + esc(motivo) + '">sin datos</span>';
  const nota = (t) => '<p class="fn-nota">' + t + '</p>';
  const aviso = (t) => '<div class="fn-aviso">' + t + '</div>';
  const tarjeta = (titulo, valor, sub) => '<div class="fn-card"><div class="fn-card-t">' + esc(titulo) + '</div><div class="fn-card-v">' + valor + '</div>' + (sub ? '<div class="fn-card-s">' + sub + '</div>' : '') + '</div>';
  function tabla(cabezas, filas, vacio) {
    if (!filas.length) return nota(vacio || 'No hay datos en este período.');
    return '<div class="fn-scroll"><table class="fn-tabla"><thead><tr>' + cabezas.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' +
      filas.map((f) => '<tr' + (f.clase ? ' class="' + f.clase + '"' : '') + '>' + (f.c || f).map((v) => '<td>' + v + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  const titulo = (t) => '<h3 class="fn-h">' + t + '</h3>';
  const faltan = (items) => titulo('Lo que todavía no se puede medir') + '<ul class="fn-faltan">' + items.map((i) => '<li>' + i + '</li>').join('') + '</ul>';
  const fotoTxt = () => (datos.foto ? corta(datos.foto.ghl.foto) : '—');
  function avisoFoto() {
    if (!datos.foto) return aviso('No se pudo leer la foto de GHL y ClickFunnels. Esas columnas salen como “—”. Probá cerrar sesión y volver a entrar.');
    const cf = datos.foto.cf.hasta;
    const sinCf = cf ? '' : ' Las visitas y registros de ClickFunnels todavía no están cargados.';
    if (estado.hasta > datos.foto.ghl.foto || (cf && estado.hasta > cf)) return aviso('GHL y ClickFunnels son una foto: GHL al ' + fotoTxt() + (cf ? ' y ClickFunnels hasta el ' + corta(cf) : '') + '. Lo que pasó después no está.' + sinCf);
    return sinCf ? aviso(sinCf.trim()) : '';
  }

  // ---------- 1. Embudo ----------
  function vEmbudo() {
    const r = periodo();
    const costo = (n) => (r.gasto == null || !n ? '—' : usd(r.gasto / n, true));
    const filas = [
      ['Gasto en anuncios', usd(r.gasto, true), '—', '—', 'Pestaña Ads'],
      ['Visitas únicas', nf(r.visitas), '—', costo(r.visitas), 'ClickFunnels (landing y VSL Dorado)'],
      ['Registros', nf(r.registros), pct(r.registros, r.visitas, ' de las visitas'), costo(r.registros), 'ClickFunnels'],
      ['Leads en el CRM', nf(r.leads) + (r.leads == null ? '' : '<div class="fn-mini">' + r.leadsCF + ' ClickFunnels · ' + r.leadsDM + ' DMs</div>'), '—', costo(r.leads), 'GHL, por fecha de creación'],
      ['Contactados', nf(r.contactados), pct(r.contactados, r.leads, ' de los leads'), costo(r.contactados), 'GHL, etapa actual de esos leads'],
      ['Agendas', nf(r.agendas), pct(r.agendas, r.leads, ' de los leads'), costo(r.agendas), 'GHL, etapa actual de esos leads'],
      ['Confirmadas', sinDato('No hay ningún lugar donde se registre si la cita se confirmó'), '—', '—', 'No se registra'],
      ['Shows', nf(r.shows), pct(r.shows, r.agendas, ' de las agendas'), costo(r.shows), 'Pestaña Shows'],
      ['Cierres', nf(r.cierresVentas), pct(r.cierresVentas, r.shows, ' de los shows'), costo(r.cierresVentas), 'Pestaña Ventas (ventas nuevas, sin cuotas, talleres ni upgrades)'],
      ['Cobrado', usd(r.cobrado), '—', '—', 'Pestaña Ventas'],
    ];
    return avisoFoto() +
      '<div class="fn-cards">' +
      tarjeta('ROAS cobrado', veces(r.cobrado, r.gasto), 'Todo lo cobrado ÷ gasto') +
      tarjeta('ROAS cobrado solo de anuncios', veces(r.cobradoAds, r.gasto), usd(r.cobradoAds) + ' con fuente “Ads” en Ventas' + (r.cobradoAdsAntes ? ' · no cuenta ' + usd(r.cobradoAdsAntes) + ' cobrados antes del ' + corta(r.primerGasto) + ', el primer día con gasto' : '')) +
      tarjeta('ROAS de contrato', veces(r.contratoGhl, r.gasto), usd(r.contratoGhl) + ' en contratos cerrados según GHL (una por persona)') +
      '</div>' +
      tabla(['Etapa', 'Cantidad', 'Paso desde antes', 'Costo por cada una', 'Fuente'], filas) +
      nota('Leads, contactados y agendas siguen a las personas que entraron en el período. Shows, cierres y cobrado son lo que pasó en el período, aunque la persona haya entrado antes. Como la foto de GHL solo guarda la etapa actual, contactados y agendas pueden estar contados de menos.') +
      (r.cobrado != null && r.cobrado > 0 && !r.gasto ? nota('No hay gasto cargado en estas fechas.') : '');
  }

  // ---------- 2. Por anuncio ----------
  function vAnuncio() {
    const d = datos;
    if (!d.ads) return aviso('No se pudo leer la pestaña Ads.');
    const filas = new Map();
    const fila = (n) => { const k = norm(n); if (!filas.has(k)) filas.set(k, { n, gasto: 0, meta: 0, leads: 0, agendas: 0, shows: 0, cierres: 0, cobrado: 0, ligado: false }); return filas.get(k); };
    d.ads.filter((x) => enRango(x.fecha)).forEach((x) => { const f = fila(x.anuncio); f.gasto += x.gasto; f.meta += x.leads; });
    const sinId = { ids: new Set(), leads: 0, agendas: 0, shows: 0, cierres: 0, cobrado: 0 };
    if (d.foto) {
      const nombres = d.foto.anuncios || {};
      // Los números de anuncio de GHL (etiqueta cont-) solo se pueden ligar a un gasto si se conoce el nombre de ese anuncio.
      const ligados = new Set(Object.values(nombres).map(norm));
      Object.keys(nombres).forEach((id) => { const f = filas.get(norm(nombres[id])); if (f) f.ligado = true; });
      const contactos = d.foto.ghl.contactos.filter((c) => /^\d{6,}$/.test(c.ad || ''));
      const opsDe = new Map();
      d.foto.ghl.ops.filter((o) => PIPE_VENTAS.indexOf(o.p) > -1).forEach((o) => { if (!opsDe.has(o.nn)) opsDe.set(o.nn, []); opsDe.get(o.nn).push(o); });
      const destino = (id) => (nombres[id] ? fila(nombres[id]) : sinId);
      contactos.filter((c) => enRango(c.a)).forEach((c) => {
        const f = destino(c.ad); if (!nombres[c.ad]) sinId.ids.add(c.ad);
        f.leads++; if (nombres[c.ad]) f.ligado = true;
        const ops = opsDe.get(c.nn) || [];
        if (ops.some(esAgenda)) f.agendas++;
        if (ops.some(esCierre)) f.cierres++;
      });
      // Shows y cobros del período, unidos por nombre y primera letra del apellido.
      const anuncioDe = new Map(contactos.map((c) => [corto(c.nn), c.ad]));
      (d.shows || []).filter((x) => enRango(x.fecha)).forEach((x) => { const id = anuncioDe.get(corto(x.lead)); if (id) destino(id).shows++; });
      (d.ventas || []).filter((x) => enRango(x.fecha)).forEach((x) => { const id = anuncioDe.get(corto(x.clienta)); if (id) destino(id).cobrado += x.cash; });
    }
    const lista = [...filas.values()].filter((f) => f.gasto || f.leads || f.cobrado || f.shows).sort((a, b) => b.gasto - a.gasto || b.leads - a.leads);
    const celda = (f, v) => (d.foto && f.ligado ? nf(v) : '<span class="fn-mini">—</span>');
    const cuerpo = lista.map((f) => [esc(f.n), usd(f.gasto, true), nf(f.meta), celda(f, f.leads), celda(f, f.agendas), celda(f, f.shows), celda(f, f.cierres), d.foto && f.ligado ? usd(f.cobrado) : '<span class="fn-mini">—</span>', d.foto && f.ligado && f.gasto ? veces(f.cobrado, f.gasto) : '—']);
    const ligadas = lista.filter((f) => f.ligado);
    cuerpo.push({ clase: 'fn-total', c: ['Total de anuncios con nombre', usd(suma(lista, (f) => f.gasto), true), nf(suma(lista, (f) => f.meta)), d.foto ? nf(suma(ligadas, (f) => f.leads)) : '—', d.foto ? nf(suma(ligadas, (f) => f.agendas)) : '—', d.foto ? nf(suma(ligadas, (f) => f.shows)) : '—', d.foto ? nf(suma(ligadas, (f) => f.cierres)) : '—', d.foto ? usd(suma(ligadas, (f) => f.cobrado)) : '—', '—'] });
    if (!lista.length && !sinId.leads) return avisoFoto() + nota('No hay gasto ni leads de anuncios en este período.');
    if (sinId.leads) cuerpo.push({ clase: 'fn-hist', c: ['Anuncios sin nombre en la lista (' + sinId.ids.size + ' números)', '—', '—', nf(sinId.leads), nf(sinId.agendas), nf(sinId.shows), nf(sinId.cierres), usd(sinId.cobrado), '—'] });
    return avisoFoto() +
      tabla(['Anuncio', 'Gasto', 'Leads según Meta', 'Leads en GHL', 'Agendas', 'Shows', 'Cierres', 'Cobrado', 'ROAS'], cuerpo) +
      nota('Los leads de GHL traen el número del anuncio en la etiqueta cont-. Para ligarlos a un gasto hay que saber el nombre de cada número: donde no se conoce sale “—”, y esos leads van juntos en la última fila. Shows y cobrado se cruzan por nombre, así que pueden faltar los que se anotaron distinto. Parte del gasto de octubre y noviembre está cargado sin nombre de anuncio.');
  }

  // ---------- 3. Por página ----------
  function vPagina() {
    const f = datos.foto;
    if (!f) return avisoFoto();
    const dias = Object.keys(f.cf.dias).filter(enRango);
    const lpDe = (p) => (/^landing/i.test(p) ? ['vsl-viejo'] : /^vsl dorado/i.test(p) ? ['vsl-dorado'] : []);
    const contactos = f.ghl.contactos.filter((c) => c.lp && enRango(c.a));
    const opsDe = new Map();
    f.ghl.ops.filter((o) => PIPE_VENTAS.indexOf(o.p) > -1).forEach((o) => { if (!opsDe.has(o.nn)) opsDe.set(o.nn, []); opsDe.get(o.nn).push(o); });
    const leadsDe = (lps) => contactos.filter((c) => lps.some((l) => c.lp === l || c.lp === l + '-agendo'));
    const filas = f.cf.pasos.map((p, i) => {
      const vis = suma(dias, (k) => f.cf.dias[k][i][1]), reg = suma(dias, (k) => f.cf.dias[k][i][2]);
      const lps = lpDe(p), leads = lps.length ? leadsDe(lps) : null;
      const ag = leads ? leads.filter((c) => (opsDe.get(c.nn) || []).some(esAgenda)).length : null;
      return [esc(p), dias.length ? nf(vis) : '—', lps.length && dias.length ? nf(reg) : '—', lps.length && dias.length ? pct(reg, vis) : '—', leads ? nf(leads.length) : '—', leads ? nf(ag) : '—', leads ? pct(ag, leads.length) : '—'];
    });
    const otras = {};
    contactos.filter((c) => !/^vsl-(viejo|dorado)(-agendo)?$/.test(c.lp)).forEach((c) => { otras[c.lp] = (otras[c.lp] || 0) + 1; });
    return avisoFoto() +
      tabla(['Página', 'Visitas únicas', 'Registros', 'Conversión', 'Leads en GHL', 'Agendas', 'Agendas por lead'], filas) +
      (Object.keys(otras).length ? nota('Otras etiquetas de página en GHL en el período: ' + Object.entries(otras).map(([k, n]) => esc('lp-' + k) + ' (' + n + ')').join(', ') + '.') : '') +
      nota('ClickFunnels no registra conversiones en las páginas de video, formulario y calendario: la agenda solo se ve en GHL. El reparto 50/50 entre las dos páginas de entrada empezó hace pocos días, así que la comparación todavía es una muestra chica.');
  }

  // ---------- 4. Setters ----------
  function vSetters() {
    const d = datos;
    const tr = (d.tracker || []).filter((x) => enRango(x.fecha));
    const sh = (d.shows || []).filter((x) => enRango(x.fecha));
    const ve = (d.ventas || []).filter((x) => enRango(x.fecha));
    const es = (a, n) => norm(a).split(' ')[0] === norm(n);
    const otras = [...new Set(tr.map((x) => x.setter).concat(sh.map((x) => x.agendo), ve.map((x) => x.setter)).filter(Boolean).map((s) => s.trim()))]
      .filter((n) => !SETTERS_ACTIVAS.some((a) => es(n, a)));
    const filas = SETTERS_ACTIVAS.concat(otras).map((n) => {
      const t = tr.filter((x) => es(x.setter, n)), s = sh.filter((x) => es(x.agendo, n)), v = ve.filter((x) => es(x.setter, n));
      const ll = suma(t, (x) => x.llamadas), conect = Math.max(0, ll - suma(t, (x) => x.noAtendieron)), ag = suma(t, (x) => x.agendas);
      const hist = !SETTERS_ACTIVAS.includes(n);
      return { clase: hist ? 'fn-hist' : '', c: [
        esc(n) + (hist ? ' <span class="fn-mini">histórico</span>' : ''),
        d.tracker ? nf(ll) : '—', d.tracker ? pct(conect, ll) : '—', d.tracker ? nf(ag) : '—', d.tracker ? pct(ag, conect) : '—',
        d.shows ? nf(s.length) : '—', d.shows ? nf(s.filter((x) => /^cierre/i.test(x.resultado)).length) : '—', d.ventas ? usd(suma(v, (x) => x.cash)) : '—',
        sinDato('No se registra a qué hora fue el primer contacto'), sinDato('La foto de GHL no trae quién es la dueña de cada lead'), sinDato('La foto de GHL no trae quién es la dueña de cada lead'),
      ] };
    });
    const sinSetter = sh.filter((x) => !x.agendo).length;
    return tabla(['Setter', 'Llamadas', 'Atendidas', 'Agendas', 'Agendas por atendida', 'Shows de sus agendas', 'Cierres', 'Cobrado', 'Minutos al primer contacto', 'Leads abiertos', 'Sin tocar +7 días'], filas) +
      nota('Llamadas y agendas: lo que cada una carga en Métricas. Shows y cierres: pestaña Shows. Cobrado: pestaña Ventas, columna Setter.' +
        (sinSetter ? ' Hay ' + sinSetter + ' shows del período sin setter anotada.' : '')) +
      faltan(['Minutos al primer contacto: no se registra en ningún lado.', 'Leads abiertos asignados y leads sin tocar hace más de 7 días, por setter: falta la dueña de cada lead en la pestaña GHL.']);
  }

  // ---------- 5. Closers ----------
  function vClosers() {
    const d = datos;
    if (!d.shows) return aviso('No se pudo leer la pestaña Shows.');
    const sh = d.shows.filter((x) => enRango(x.fecha));
    const ve = (d.ventas || []).filter((x) => enRango(x.fecha));
    const quien = (n) => norm(n).split(' ')[0];
    const otras = [...new Set(sh.map((x) => x.cerro).concat(ve.map((x) => x.closer)).filter(Boolean).map((s) => s.trim()))]
      .filter((n) => !CLOSERS_ACTIVAS.some((a) => quien(n) === quien(a)));
    const filaDe = (n, s, v, clase) => {
      const c = s.filter((x) => /^cierre/i.test(x.resultado));
      const conCash = c.filter((x) => x.cash > 0);
      return { clase, c: [n, nf(s.length), nf(c.length), pct(c.length, s.length), conCash.length ? usd(suma(conCash, (x) => x.cash) / conCash.length) : '—', d.ventas ? usd(suma(v, (x) => x.cash)) : '—'] };
    };
    const filas = CLOSERS_ACTIVAS.concat(otras).map((n) => filaDe(esc(n) + (CLOSERS_ACTIVAS.includes(n) ? '' : ' <span class="fn-mini">histórico</span>'),
      sh.filter((x) => quien(x.cerro) === quien(n)), ve.filter((x) => quien(x.closer) === quien(n)), CLOSERS_ACTIVAS.includes(n) ? '' : 'fn-hist'));
    const sinS = sh.filter((x) => !x.cerro), sinV = ve.filter((x) => !x.closer);
    if (sinS.length || sinV.length) filas.push(filaDe('Sin closer anotada', sinS, sinV, 'fn-hist'));
    return tabla(['Closer', 'Shows', 'Cierres', '% de cierre', 'Ticket cobrado en la llamada', 'Cobrado'], filas) +
      nota('Shows, cierres y ticket: pestaña Shows. Cobrado: pestaña Ventas, columna Closer, incluye cuotas.');
  }

  // ---------- 6. Alertas del CRM ----------
  function vCrm() {
    const f = datos.foto;
    if (!f) return avisoFoto();
    const hoy = f.ghl.foto;
    const abiertas = f.ghl.ops.filter((o) => PIPE_VENTAS.indexOf(o.p) > -1 && o.s === 'abierta');
    const terminada = (o) => esCierre(o) || et(o) === 'not qualified';
    const quietas = abiertas.filter((o) => !terminada(o) && diasEntre(o.ce || o.c, hoy) > 7);
    const grupos = new Map();
    abiertas.filter((o) => !terminada(o)).forEach((o) => {
      const k = o.p + '|' + o.e; const g = grupos.get(k) || { p: o.p, e: o.e, n: 0, q: 0, q14: 0 };
      const dd = diasEntre(o.ce || o.c, hoy); g.n++; if (dd > 7) g.q++; if (dd > 14) g.q14++; grupos.set(k, g);
    });
    const filas = [...grupos.values()].sort((a, b) => PIPE_VENTAS.indexOf(a.p) - PIPE_VENTAS.indexOf(b.p) || b.q - a.q).map((g) => [PIPE_NOMBRE[g.p], esc(g.e), nf(g.n), g.q ? '<b class="fn-rojo">' + g.q + '</b>' : '0', nf(g.q14)]);
    const noShow = abiertas.filter((o) => et(o) === 'no show');
    const closed = abiertas.filter((o) => /^closed/.test(et(o)));
    const porNombre = new Map();
    f.ghl.ops.filter((o) => PIPE_VENTAS.indexOf(o.p) > -1 && o.nn.indexOf(' ') > -1).forEach((o) => { if (!porNombre.has(o.nn)) porNombre.set(o.nn, []); porNombre.get(o.nn).push(o); });
    const dup = [...porNombre.values()].filter((l) => l.length > 1).sort((a, b) => b.filter(esAgenda).length - a.filter(esAgenda).length || b.length - a.length);
    return aviso('Estado del CRM según la foto del ' + fotoTxt() + '. Esta vista no usa el filtro de fechas.') +
      '<div class="fn-cards">' +
      tarjeta('Sin moverse hace +7 días', nf(quietas.length), nf(quietas.filter((o) => o.p !== 'web').length) + ' sin contar el webinar') +
      tarjeta('No-shows todavía en No Show', nf(noShow.length), noShow.filter((o) => diasEntre(o.ce || o.c, hoy) > 1).length + ' hace más de 1 día') +
      tarjeta('En Closed sin marcar ganada', nf(closed.length), usd(suma(closed, (o) => o.v)) + ' en contratos' + (closed.some((o) => o.p === 'web') ? ' · ' + closed.filter((o) => o.p === 'web').length + ' es del webinar' : '')) +
      tarjeta('Nombres repetidos', nf(dup.length), 'más de una oportunidad') +
      tarjeta('Leads sin dueña', sinDato('La foto de GHL no trae la dueña'), '') +
      '</div>' +
      titulo('Quietas por pipeline y etapa') + tabla(['Pipeline', 'Etapa', 'Abiertas', '+7 días sin moverse', '+14 días'], filas) +
      titulo('Closed sin marcar ganada') + tabla(['Persona', 'Pipeline', 'Valor', 'En Closed desde'], closed.sort((a, b) => b.v - a.v).map((o) => [esc(o.n), PIPE_NOMBRE[o.p], usd(o.v), corta(o.ce)]), 'No hay ninguna.') +
      titulo('No-shows para rescatar (los más nuevos primero)') + tabla(['Persona', 'Pipeline', 'En No Show desde', 'Días'], noShow.sort((a, b) => String(b.ce).localeCompare(String(a.ce))).map((o) => [esc(o.n), PIPE_NOMBRE[o.p], corta(o.ce), nf(diasEntre(o.ce || o.c, hoy))]), 'No hay ninguno.') +
      '<details class="fn-det"><summary>Ver nombres repetidos (' + dup.length + ')</summary>' + tabla(['Persona', 'Dónde está'], dup.slice(0, 80).map((l) => [esc(l[0].n), l.map((o) => esc(PIPE_NOMBRE[o.p] + ' · ' + o.e + (o.v ? ' · ' + usd(o.v) : ''))).join('<br>')])) + (dup.length > 80 ? nota('Se muestran 80.') : '') + '</details>' +
      faltan(['Leads sin dueña: la pestaña GHL no trae la dueña.', 'No-shows sin nueva cita en 24 horas: la pestaña GHL no trae las citas del calendario. Acá se ven los que siguen en la etapa No Show.']);
  }

  // ---------- 7. Cobros ----------
  function vCobros() {
    const d = datos, f = d.foto;
    const ve = d.ventas ? d.ventas.filter((x) => enRango(x.fecha)) : null;
    let html = '';
    const cuotas = f ? f.cobros.cuotas : [];
    const delPeriodo = cuotas.filter((c) => c.fecha && enRango(c.fecha));
    const porCobrar = suma(cuotas, (c) => c.monto);
    html += '<div class="fn-cards">' +
      tarjeta('Cobrado en el período', ve ? usd(suma(ve, (x) => x.cash)) : '—', ve ? ve.length + (ve.length === 1 ? ' cobro' : ' cobros') + ' en Ventas' : '') +
      tarjeta('Cuotas con fecha en el período', f ? usd(suma(delPeriodo, (c) => c.monto)) : '—', 'solo las que tienen fecha en la hoja') +
      tarjeta('Por cobrar en total', f ? usd(porCobrar) : '—', f ? cuotas.length + ' saldos según la hoja Oficial' : '') +
      tarjeta('Pagos fallidos', f ? usd(suma(cuotas.filter((c) => c.estado === 'Fallida'), (c) => c.monto)) : '—', 'anotados en la hoja') +
      '</div>';
    if (!f) return html + avisoFoto();
    html += aviso('Cuotas y saldos: foto de la hoja Oficial (' + esc(f.cobros.fuente) + ') leída el ' + corta(f.cobros.leido) + '. La hoja no tiene pestaña de diciembre, así que no se sabe si lo que vencía este mes se cobró.');
    const orden = cuotas.slice().sort((a, b) => (a.estado === 'Fallida' ? 0 : 1) - (b.estado === 'Fallida' ? 0 : 1) || String(a.fecha || '9999').localeCompare(String(b.fecha || '9999')) || b.monto - a.monto);
    html += titulo('Calendario de cuotas') + tabla(['Clienta', 'Monto pendiente', 'Fecha', 'Estado', 'Qué dice la hoja'], orden.map((c) => [
      esc(c.clienta), usd(c.monto), c.fecha ? corta(c.fecha) : '<span class="fn-sin">sin fecha</span>', c.estado === 'Fallida' ? '<b class="fn-rojo">Fallida</b>' : esc(c.estado), '<span class="fn-mini">' + esc(c.nota || '') + '</span>']));
    if (ve) html += titulo('Cobros del período (pestaña Ventas)') + tabla(['Fecha', 'Clienta', 'Producto', 'Tipo de pago', 'Monto'], ve.slice().sort((a, b) => b.fecha.localeCompare(a.fecha)).map((x) => [corta(x.fecha), esc(x.clienta), esc(x.producto), esc(x.pago), usd(x.cash)]));
    return html + faltan(['Qué cuotas se pagaron de verdad en diciembre: lo dice Stripe y Klarna, que no están conectados al dashboard.', 'Fecha de la próxima cuota de los saldos que en la hoja no la tienen.']);
  }

  // ---------- 8. Entrega ----------
  function vEntrega() {
    const f = datos.foto;
    if (!f) return avisoFoto();
    const hoy = f.ghl.foto;
    const ops = f.ghl.ops.filter((o) => ['high', 'low', 'psi'].indexOf(o.p) > -1 && o.s === 'abierta');
    const clientas = new Map();
    ops.forEach((o) => { const c = clientas.get(o.nn) || { n: o.n }; const k = o.p; if (!c[k] || c[k].c < o.c) c[k] = o; clientas.set(o.nn, c); });
    const onboarding = /enviar contrato|contrato firmado|accesos|diagn[oó]stico|1ra llamada/i;   // etapas de arranque (la psicóloga tiene su propia tarjeta)
    const dias = (o) => diasEntre(o.ce || o.c, hoy);
    const atrasada = (o) => o && o.p !== 'psi' && onboarding.test(o.e) && dias(o) > 3;
    const celda = (o) => (o ? esc(o.e) + '<div class="fn-mini' + (atrasada(o) ? ' fn-rojo' : '') + '">' + dias(o) + ' días en esta etapa' + (atrasada(o) ? ' ⚠' : '') + '</div>' : '—');
    const sesion = (o) => { if (!o) return '—'; const m = /sesi[oó]n (\d)/i.exec(o.e); const usadas = m ? +m[1] : /done|vencido/i.test(o.e) ? null : 0; return (usadas == null ? '' : '<b>' + usadas + ' de 4</b> · ') + celda(o); };
    const lista = [...clientas.values()].map((c) => {
      const prim = [c.high, c.low, c.psi].filter(Boolean);
      return { c, compra: prim.map((o) => o.c).sort()[0], alerta: prim.some(atrasada), max: Math.max(...prim.filter(atrasada).map(dias), 0) };
    }).sort((a, b) => (b.alerta ? 1 : 0) - (a.alerta ? 1 : 0) || String(b.compra).localeCompare(String(a.compra)));
    const cuenta = (p, re) => ops.filter((o) => o.p === p && re.test(o.e)).length;
    return aviso('Estado de la entrega según la foto de GHL del ' + fotoTxt() + '. Esta vista no usa el filtro de fechas. Para el detalle en vivo está la sección Fulfillment.') +
      '<div class="fn-cards">' +
      tarjeta('Clientas en entrega', nf(lista.length), '') +
      tarjeta('Con alguna etapa atrasada', nf(lista.filter((x) => x.alerta).length), 'más de 3 días en una etapa de arranque') +
      tarjeta('Contratos sin enviar', nf(cuenta('high', /enviar contrato/i)), '') +
      tarjeta('Psicóloga: por agendar', nf(cuenta('psi', /por agendar/i)), cuenta('psi', /vencido/i) + ' vencidas') +
      '</div>' +
      tabla(['Clienta', 'Desde que entró', 'Entrega 2.0', 'Fulfillment', 'Psicóloga (sesiones usadas)'], lista.map((x) => [esc(x.c.n), corta(x.compra) + '<div class="fn-mini">' + diasEntre(x.compra, hoy) + ' días</div>', celda(x.c.high), celda(x.c.low), sesion(x.c.psi)])) +
      faltan(['Cuántos días tardó cada paso (contrato firmado, accesos, diagnóstico, primera 1:1): GHL solo guarda la etapa actual y desde cuándo está ahí.', 'Diagnóstico 360°: las respuestas todavía no se cruzan con cada clienta.']);
  }

  // ---------- 9. Control de datos ----------
  function vControl() {
    const d = datos, r = periodo();
    const sh = d.ventas ? d.ventas.filter((x) => enRango(x.fecha) && !/cuota|upgrade/i.test(x.pago || '') && !/taller/i.test(x.producto || '')) : null;
    const luz = (vals) => {
      const v = vals.filter((x) => x != null);
      if (v.length < 2) return '<span class="fn-luz gris"></span> Falta un dato';
      const max = Math.max(...v), min = Math.min(...v), dif = max ? (max - min) / max : 0;
      return dif <= 0.1 ? '<span class="fn-luz verde"></span> Coinciden' : dif <= 0.3 ? '<span class="fn-luz amarillo"></span> Difieren un poco' : '<span class="fn-luz rojo"></span> No cuadran';
    };
    const comp = (que, pares) => [que, pares.map(([n, v]) => '<span class="fn-par">' + n + ': <b>' + nf(v) + '</b></span>').join(' '), luz(pares.map((p) => p[1]))];
    const filas = [
      comp('Agendas', [['Setters (Métricas)', r.agendasTracker], ['GHL', r.agendas]]),
      comp('Cierres', [['Pestaña Shows', r.cierresShows], ['GHL', r.cierresGhl], ['Ventas nuevas', sh ? sh.length : null]]),
      comp('Leads', [['Meta', r.leadsMeta], ['ClickFunnels', r.registros], ['GHL (ClickFunnels)', r.leadsCF]]),
    ];
    const max = (xs) => (xs && xs.length ? xs.map((x) => x.fecha).sort().pop() : null);
    const hoy = hoyPR();
    const fuente = (n, fecha, como, tolera) => {
      if (!fecha) return [n, '—', como, '<span class="fn-luz rojo"></span> No se pudo leer'];
      const dd = diasEntre(fecha, hoy);
      return [n, corta(fecha), como, dd <= tolera ? '<span class="fn-luz verde"></span> Al día' : dd <= tolera + 5 ? '<span class="fn-luz amarillo"></span> Hace ' + dd + ' días' : '<span class="fn-luz rojo"></span> Hace ' + dd + ' días'];
    };
    const fuentes = [
      fuente('Pestaña Ads (último día con gasto)', max(d.ads), 'En vivo', 2),
      fuente('Métricas de setters (último día cargado)', max(d.tracker), 'En vivo', 2),
      fuente('Pestaña Ventas (último cobro)', max(d.ventas), 'En vivo', 4),
      fuente('Pestaña Shows (último show)', max(d.shows), 'En vivo', 4),
      fuente('GHL', d.foto && d.foto.ghl.foto, 'Foto manual', 1),
      fuente('ClickFunnels', d.foto && d.foto.cf.hasta, 'Foto manual', 1),
      fuente('Hoja Oficial (cuotas)', d.foto && d.foto.cobros.leido, 'Foto manual', 3),
    ];
    return avisoFoto() + titulo('¿Las fuentes dicen lo mismo?') + tabla(['Qué', 'Cada fuente en el período', 'Semáforo'], filas) +
      titulo('Hasta cuándo llega cada fuente') + tabla(['Fuente', 'Hasta', 'Cómo se actualiza', 'Estado'], fuentes) +
      nota('Verde: difieren 10% o menos. Amarillo: hasta 30%. Rojo: más de 30%.');
  }

  const PINTORES = { embudo: vEmbudo, anuncio: vAnuncio, pagina: vPagina, setters: vSetters, closers: vClosers, crm: vCrm, cobros: vCobros, entrega: vEntrega, control: vControl };

  // ---------- armado ----------
  const CSS = '' +
    '.fn{margin-top:6px}.fn-barra{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin:0 0 14px}' +
    '.fn-barra label{display:flex;flex-direction:column;font-size:11px;color:var(--text-dim);gap:3px}' +
    '.fn-barra select,.fn-barra input{background:#3d0f1f;color:var(--cream);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font:inherit;font-size:13.5px;color-scheme:dark}' +
    '.fn-vistas{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}' +
    '.fn-vistas button{background:var(--card);border:1px solid var(--border);color:var(--text-dim);border-radius:999px;padding:7px 14px;font:inherit;font-size:13px;cursor:pointer}' +
    '.fn-vistas button.on{background:rgba(240,168,190,0.16);border-color:var(--blush-2);color:var(--cream);font-weight:600}' +
    '.fn-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:0 0 16px}' +
    '.fn-card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:12px 14px}' +
    '.fn-card-t{font-size:12px;color:var(--text-dim)}.fn-card-v{font-size:26px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.25;margin-top:2px}.fn-card-s{font-size:12px;color:var(--text-dim)}' +
    '.fn-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:12px;background:var(--card);margin:0 0 10px}' +
    '.fn-tabla{width:100%;border-collapse:collapse;font-size:13.5px;font-variant-numeric:tabular-nums}' +
    '.fn-tabla th{text-align:left;font-size:11.5px;font-weight:600;color:var(--text-dim);padding:9px 12px;border-bottom:1px solid var(--border);vertical-align:bottom}' +
    '.fn-tabla td{padding:9px 12px;border-bottom:1px solid rgba(255,255,255,0.07);vertical-align:top}.fn-tabla tr:last-child td{border-bottom:0}' +
    '.fn-tabla tr.fn-total td{font-weight:700;border-top:1px solid var(--border)}.fn-tabla tr.fn-hist td{color:var(--text-dim)}' +
    '.fn-h{font-size:14px;margin:18px 0 8px}.fn-nota{font-size:12.5px;color:var(--text-dim);margin:6px 0 12px;max-width:80ch}' +
    '.fn-aviso{border:1px solid rgba(244,184,96,0.45);background:rgba(244,184,96,0.10);border-radius:10px;padding:9px 13px;font-size:13px;margin:0 0 12px}' +
    '.fn-sin{display:inline-block;border:1px dashed rgba(247,236,233,0.35);border-radius:6px;padding:0 6px;font-size:11.5px;font-weight:400;color:var(--text-dim);white-space:nowrap}' +
    '.fn-card-v .fn-sin{font-size:13px}.fn-mini{font-size:11.5px;color:var(--text-dim)}.fn-rojo,.fn-mini.fn-rojo{color:#ff9b9b}' +
    '.fn-faltan{font-size:13px;color:var(--text-dim);margin:0 0 12px;padding-left:18px}.fn-det{margin:14px 0}.fn-det summary{cursor:pointer;font-size:13.5px;margin-bottom:8px}' +
    '.fn-luz{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px}.fn-luz.verde{background:#5fd39a}.fn-luz.amarillo{background:#f4b860}.fn-luz.rojo{background:#ff7b7b}.fn-luz.gris{background:#8d7f86}' +
    '.fn-par{display:inline-block;margin-right:14px;white-space:nowrap}';

  function opcionesMes() {
    const fin = hoyPR().slice(0, 7); const o = []; let [a, m] = [2026, 10];
    while (a + '-' + String(m).padStart(2, '0') <= fin) { o.unshift([a + '-' + String(m).padStart(2, '0'), MESES[m - 1] + ' ' + a]); m++; if (m > 12) { m = 1; a++; } }
    o.push(['todo', 'Todo desde octubre'], ['', 'Fechas elegidas']);
    return o;
  }
  function elegirMes(m) {
    estado.mes = m;
    if (m === 'todo') { estado.desde = '2026-10-01'; estado.hasta = hoyPR(); }
    else if (m) { const [a, n] = m.split('-').map(Number); estado.desde = m + '-01'; estado.hasta = m + '-' + String(new Date(Date.UTC(a, n, 0)).getUTCDate()).padStart(2, '0'); }
  }
  function pintar() {
    const cuerpo = raiz.querySelector('#fnCuerpo');
    raiz.querySelectorAll('.fn-vistas button').forEach((b) => b.classList.toggle('on', b.dataset.vista === estado.vista));
    raiz.querySelector('#fnMes').value = estado.mes;
    raiz.querySelector('#fnDesde').value = estado.desde;
    raiz.querySelector('#fnHasta').value = estado.hasta;
    if (!datos) { cuerpo.innerHTML = nota('Cargando… puede tardar unos segundos.'); return; }
    const nombres = { ads: 'la pestaña Ads', tracker: 'las métricas de setters', ventas: 'la pestaña Ventas', shows: 'la pestaña Shows' };
    const fallos = datos.fallos.filter((x) => nombres[x]);
    try {
      cuerpo.innerHTML = (fallos.length ? aviso('No se pudo leer ' + fallos.map((x) => nombres[x]).join(', ') + '. Esos números salen como “—”.') : '') + PINTORES[estado.vista]();
    } catch (e) {
      console.error(e);
      cuerpo.innerHTML = aviso('No se pudo armar esta vista.');
    }
  }
  function actualizar(forzar) {
    if (cargando && !forzar) return cargando;
    datos = null; pintar();
    cargando = cargar().then((d) => { datos = d; pintar(); });
    return cargando;
  }

  function montar(elemento, opciones) {
    cfg = opciones;
    if (raiz === elemento) { return; }
    raiz = elemento;
    if (!document.getElementById('fnCss')) { const s = document.createElement('style'); s.id = 'fnCss'; s.textContent = CSS; document.head.appendChild(s); }
    elegirMes(hoyPR().slice(0, 7));
    raiz.innerHTML = '<div class="fn"><div class="fn-barra">' +
      '<label>Mes<select id="fnMes">' + opcionesMes().map(([v, t]) => '<option value="' + v + '">' + t.charAt(0).toUpperCase() + t.slice(1) + '</option>').join('') + '</select></label>' +
      '<label>Desde<input type="date" id="fnDesde" min="2026-10-01"></label><label>Hasta<input type="date" id="fnHasta" min="2026-10-01"></label>' +
      '<button type="button" id="fnAct" class="ghost-link-btn" title="Volver a leer las hojas">↻ Actualizar</button></div>' +
      '<div class="fn-vistas">' + VISTAS.map(([k, t]) => '<button type="button" data-vista="' + k + '">' + t + '</button>').join('') + '</div><div id="fnCuerpo"></div></div>';
    raiz.querySelector('#fnAct').addEventListener('click', () => actualizar(true));
    raiz.querySelector('#fnMes').addEventListener('change', (e) => { elegirMes(e.target.value); pintar(); });
    ['fnDesde', 'fnHasta'].forEach((id) => raiz.querySelector('#' + id).addEventListener('change', () => {
      const a = raiz.querySelector('#fnDesde').value, b = raiz.querySelector('#fnHasta').value;
      if (a && b) { estado.desde = a < b ? a : b; estado.hasta = a < b ? b : a; estado.mes = ''; pintar(); }
    }));
    raiz.querySelector('.fn-vistas').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { estado.vista = b.dataset.vista; pintar(); } });
    actualizar();
  }

  window.SHUFunnel = { montar, actualizar: () => raiz && actualizar(true) };
})();
