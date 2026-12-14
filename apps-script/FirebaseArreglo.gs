/* ARREGLO de FirebaseSync (dic 2026). Va en su propio archivo, DEBAJO de FirebaseSync.gs.
   Reemplaza las funciones viejas: el refresco ya no usa el candado de las ventas. */
function conLockFb_(fn) {
  const cache = CacheService.getScriptCache();
  if (cache.get('fb_corriendo')) return null;
  cache.put('fb_corriendo', '1', 120);
  try { return fn(); } finally { cache.remove('fb_corriendo'); }
}
function apiFbRefrescar2(token) {
  const u = sesion_(token, 'FACTURAS_O_TODOS');
  if (u.rol === 'CONTADOR') return null;
  const ult = Number(PropertiesService.getScriptProperties().getProperty('fb_ultimo') || 0);
  if (Date.now() - ult < 30000) return apiInicio(token);
  const r = fbRefrescar_(u.nombre);
  return r || apiInicio(token);
}
function apiFbRefrescar(token) { return apiFbRefrescar2(token); }
function fbCadaRato() {
  const h = Number(Utilities.formatDate(new Date(), CONFIG.ZONA, 'H'));
  if (h < FB.horaDesde || h >= FB.horaHasta) return;
  const ult = Number(PropertiesService.getScriptProperties().getProperty('fb_ultimo') || 0);
  if (Date.now() - ult < 9 * 60000) return;
  fbRefrescar_(null);
}
function fbInstalar2() {
  fbToken_();
  fbUsuariosActivos_().forEach(u => fbCuenta_(u.nombre));
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'fbCadaRato').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('fbCadaRato').timeBased().everyMinutes(15).create();
  fbRefrescar_(null);
  leer_('USUARIOS_APP').filter(x => up_(x.ACTIVO) === 'NO').forEach(x => { fbBorrar_('vistas/' + fbEmail_(x.NOMBRE)); fbBorrar_('usuarios/' + fbEmail_(x.NOMBRE)); });
  return 'Listo: Firebase actualizado cada 15 min sin bloquear ventas.';
}
