/**
 * EL DIAMANTE · Firebase (fase 1: la app abre al instante)
 * Este archivo va APARTE de Code.gs (no lo reemplaces). Apps Script sigue siendo el que guarda y calcula;
 * este archivo copia a Firebase lo que ve cada usuario (inicio y ruta) para que la app lo muestre al momento
 * y se actualice sola en todos los celulares.
 *
 * Instalación (una sola vez): ejecuta fbInstalar() desde el editor y crea una Nueva versión de la implementación.
 */

const FB = {
  apiKey: 'AIzaSyAkjBAsFMWVPUYKpEcrsgYMTdgI1UUMEGQ',
  projectId: 'eldiamante-91926',
  dominio: 'eldiamante-91926.app',   // los correos de las cuentas internas (no son correos reales)
  servidor: 'servidor',
  horaDesde: 6, horaHasta: 22,        // el refresco automático solo corre en este horario
};

// ----------------------- cuentas -----------------------
function fbEmail_(nombre) {
  const s = String(nombre || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  return (s || 'usuario') + '@' + FB.dominio;
}
function fbIdentity_(ruta, cuerpo) {
  const r = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/' + ruta + '?key=' + FB.apiKey, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true,
  });
  let j = {}; try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (r.getResponseCode() >= 300) throw new Error('Firebase: ' + ((j.error && j.error.message) || r.getResponseCode()));
  return j;
}
/** Crea (una vez) la cuenta de Firebase de un usuario y guarda su contraseña en las propiedades del script. */
function fbCuenta_(nombre) {
  const email = fbEmail_(nombre);
  const props = PropertiesService.getScriptProperties();
  const k = 'fbpass_' + email;
  let pass = props.getProperty(k);
  if (pass) return { email: email, pass: pass };
  pass = Utilities.getUuid().replace(/-/g, '') + 'Aa1';
  try {
    fbIdentity_('accounts:signUp', { email: email, password: pass, returnSecureToken: true });
  } catch (e) {
    if (/EMAIL_EXISTS/.test(e.message)) throw new Error('La cuenta ' + email + ' ya existe en Firebase. Bórrala en Firebase → Authentication → Usuarios y vuelve a ejecutar fbInstalar().');
    if (/OPERATION_NOT_ALLOWED|CONFIGURATION_NOT_FOUND/.test(e.message)) throw new Error('Activa "Correo electrónico/contraseña" en Firebase → Authentication → Método de acceso.');
    throw e;
  }
  props.setProperty(k, pass);
  return { email: email, pass: pass };
}
/** Token del "servidor" (Apps Script) para escribir en Firestore. Dura 1 hora; se guarda 50 min. */
function fbToken_() {
  const cache = CacheService.getScriptCache();
  const t = cache.get('fbtok');
  if (t) return t;
  const c = fbCuenta_(FB.servidor);
  const j = fbIdentity_('accounts:signInWithPassword', { email: c.email, password: c.pass, returnSecureToken: true });
  cache.put('fbtok', j.idToken, 3000);
  return j.idToken;
}

// ----------------------- Firestore -----------------------
function fbCampos_(o) {
  const f = {};
  Object.keys(o).forEach(k => {
    const v = o[k];
    if (v === null || v === undefined) f[k] = { nullValue: null };
    else if (typeof v === 'boolean') f[k] = { booleanValue: v };
    else if (typeof v === 'number') f[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else f[k] = { stringValue: String(v) };
  });
  return f;
}
function fbUrl_(ruta) { return 'https://firestore.googleapis.com/v1/projects/' + FB.projectId + '/databases/(default)/documents/' + ruta; }
function fbGuardar_(ruta, datos) {
  const r = UrlFetchApp.fetch(fbUrl_(ruta), {
    method: 'patch', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + fbToken_() }, payload: JSON.stringify({ fields: fbCampos_(datos) }),
  });
  if (r.getResponseCode() >= 300) {
    if (r.getResponseCode() === 403 || r.getResponseCode() === 401) CacheService.getScriptCache().remove('fbtok');
    throw new Error('Firestore ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  }
}
function fbBorrar_(ruta) {
  UrlFetchApp.fetch(fbUrl_(ruta), { method: 'delete', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + fbToken_() } });
}
/** Comprime el JSON para que quepa holgado en un documento (máx. 1 MB). */
function fbZip_(obj) {
  const blob = Utilities.newBlob(JSON.stringify(obj), 'application/json');
  return Utilities.base64Encode(Utilities.gzip(blob).getBytes());
}

// ----------------------- vistas -----------------------
function fbUsuariosActivos_() {
  return leer_('USUARIOS_APP')
    .filter(x => norm_(x.NOMBRE) && up_(x.ACTIVO) !== 'NO')
    .map(x => ({ nombre: norm_(x.NOMBRE), rol: up_(x.ROL) || 'RUTA' }));
}
/** Lee cada hoja una sola vez mientras se calculan las vistas de todos (mucho más rápido). */
function fbConLecturaUnica_(fn) {
  const orig = leer_;
  const memo = {};
  leer_ = function (nombre) {
    if (!memo[nombre]) memo[nombre] = orig(nombre);
    return memo[nombre].map(o => Object.assign({}, o));
  };
  try { return fn(); } finally { leer_ = orig; }
}
/** Calcula y sube a Firebase el inicio de cada usuario activo y la ruta de hoy. Regresa el inicio de `para`. */
function fbRefrescar_(para) {
  return conLockFb_(() => fbConLecturaUnica_(() => {
    const props = PropertiesService.getScriptProperties();
    const ahora = Date.now();
    const hoy = hoyKey_();
    let propio = null;
    fbUsuariosActivos_().forEach(u => {
      if (u.rol === 'CONTADOR') return;
      const tok = 'fbint_' + fbEmail_(u.nombre);
      try {
        // sesión interna de 15 min para calcular lo que ve ese usuario (con su idTrabajador de USUARIOS_APP)
        const fila = leer_('USUARIOS_APP').find(x => norm_(x.NOMBRE) === u.nombre);
        props.setProperty('t_' + tok, JSON.stringify({ u: { nombre: u.nombre, rol: u.rol, idTrabajador: norm_(fila && fila.ID_TRABAJADOR) }, exp: ahora + 15 * 60000 }));
        const ini = apiInicio(tok);
        fbGuardar_('vistas/' + fbEmail_(u.nombre), { z: fbZip_(ini), at: ahora, dia: hoy, nombre: u.nombre, rol: u.rol });
        fbGuardar_('usuarios/' + fbEmail_(u.nombre), { nombre: u.nombre, rol: u.rol, at: ahora });
        if (para && u.nombre === para) propio = ini;
      } finally { props.deleteProperty('t_' + tok); }
    });
    // quien está dado de baja deja de ver datos en Firebase
    leer_('USUARIOS_APP').filter(x => norm_(x.NOMBRE) && up_(x.ACTIVO) === 'NO').forEach(x => {
      try { fbBorrar_('usuarios/' + fbEmail_(x.NOMBRE)); fbBorrar_('vistas/' + fbEmail_(x.NOMBRE)); } catch (e) {}
    });
    try {
      let manual = { orden: [], por: '', at: '' };
      try { const raw = props.getProperty(claveRutaManual_()); if (raw) manual = JSON.parse(raw); } catch (e) {}
      fbGuardar_('vistas/ruta', { z: fbZip_({ ruta: calcularRuta_(hoy), manual: manual }), at: Date.now(), dia: hoy });
    } catch (e) { console.warn('ruta: ' + e.message); }
    props.setProperty('fb_ultimo', String(Date.now()));
    return propio;
  }));
}
/* IMPORTANTE: NO usa el candado del script (LockService). Ese candado lo usan las ventas, salidas y cobros
   para guardar; si el refresco lo ocupaba, las ventas esperaban y fallaban. Aquí basta una marca en caché. */
function conLockFb_(fn) {
  const cache = CacheService.getScriptCache();
  if (cache.get('fb_corriendo')) return null; // ya hay un refresco corriendo
  cache.put('fb_corriendo', '1', 120);
  try { return fn(); } finally { cache.remove('fb_corriendo'); }
}

// ----------------------- lo que llama la app -----------------------
/** Al entrar: la app pide su cuenta de Firebase (se crea la primera vez). */
function apiFbLogin(token) {
  const u = sesion_(token, 'FACTURAS_O_TODOS');
  if (u.rol === 'CONTADOR') return null;
  const c = fbCuenta_(u.nombre);
  fbGuardar_('usuarios/' + c.email, { nombre: u.nombre, rol: u.rol, at: Date.now() });
  return { email: c.email, pass: c.pass, config: { apiKey: FB.apiKey, projectId: FB.projectId, authDomain: FB.projectId + '.firebaseapp.com' } };
}
/** Después de guardar algo: recalcula las vistas de todos y regresa el inicio fresco de quien lo pidió.
    Si hubo un refresco hace menos de 30 s, solo regresa el inicio propio (no satura al servidor). */
function apiFbRefrescar2(token) {
  const u = sesion_(token, 'FACTURAS_O_TODOS');
  if (u.rol === 'CONTADOR') return null;
  const ult = Number(PropertiesService.getScriptProperties().getProperty('fb_ultimo') || 0);
  if (Date.now() - ult < 30000) return apiInicio(token);
  const r = fbRefrescar_(u.nombre);
  return r || apiInicio(token); // si otro refresco estaba corriendo, regresa el inicio directo
}
function apiFbRefrescar(token) { return apiFbRefrescar2(token); }

// ----------------------- automático -----------------------
function fbCadaRato() {
  const h = Number(Utilities.formatDate(new Date(), CONFIG.ZONA, 'H'));
  if (h < FB.horaDesde || h >= FB.horaHasta) return;
  const ult = Number(PropertiesService.getScriptProperties().getProperty('fb_ultimo') || 0);
  if (Date.now() - ult < 9 * 60000) return; // alguien acaba de refrescar
  fbRefrescar_(null);
}

/** EJECUTA ESTA FUNCIÓN UNA VEZ desde el editor. */
function fbInstalar() {
  fbCuenta_(FB.servidor);
  fbToken_();
  fbUsuariosActivos_().forEach(u => fbCuenta_(u.nombre));
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'fbCadaRato').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('fbCadaRato').timeBased().everyMinutes(15).create();
  fbRefrescar_(null);
  // quitar vistas de usuarios dados de baja
  leer_('USUARIOS_APP').filter(x => up_(x.ACTIVO) === 'NO').forEach(x => { fbBorrar_('vistas/' + fbEmail_(x.NOMBRE)); fbBorrar_('usuarios/' + fbEmail_(x.NOMBRE)); });
  Logger.log('Listo: Firebase conectado. Ahora crea una Nueva versión de la implementación.');
}
