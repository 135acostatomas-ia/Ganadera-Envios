// Seguimiento para el cliente desde el panel: pasa los pedidos del día a la ruta del chofer
// (la misma estructura que usa "Armar ruta a mano") y devuelve el número de cada pedido.
(function (global) {
  'use strict';

  var CONFIG = {
    apiKey: 'AIzaSyCbI1PcP5f1jeqZSQRsNME2uEk_IK0yWqQ',
    authDomain: 'ganadera-envios.firebaseapp.com',
    databaseURL: 'https://ganadera-envios-default-rtdb.firebaseio.com',
    projectId: 'ganadera-envios',
    storageBucket: 'ganadera-envios.firebasestorage.app',
    messagingSenderId: '876135437382',
    appId: '1:876135437382:web:bbc0d1b874fef3f1ca6647'
  };
  var db = null;

  function base() {
    if (!db) {
      if (!global.firebase) throw new Error('No se pudo conectar. Recargá la página.');
      if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(CONFIG);
      db = firebase.database();
    }
    return db;
  }

  function idRuta(fecha) { return 'ruta-' + fecha + '-panel'; }

  // Identifica el mismo pedido de la planilla aunque cambie de fila.
  function llave(p) {
    return (p.cliente + '|' + p.telefono + '|' + p.direccion).toLowerCase().replace(/\s+/g, ' ')
      .replace(/[.#$\[\]\/]/g, '_').slice(0, 200);
  }

  function reservarNumero() {
    return new Promise(function (resolve, reject) {
      base().ref('contadores/envios').transaction(
        function (actual) { return (Number(actual) || 0) + 1; },
        function (error, hecho, snap) {
          if (error || !hecho) reject(error || new Error('No se pudo crear el número de pedido.'));
          else resolve('ENV-' + String(snap.val()).padStart(6, '0'));
        },
        false
      );
    });
  }

  function lista(x) { return (Array.isArray(x) ? x : Object.values(x || {})).filter(Boolean); }

  // datos: {fecha, camioneta, salida, minutos, origen, paradas:[{pedido, destino, ...}], entregados:[pedido]}
  async function publicar(datos) {
    var rutaId = idRuta(datos.fecha);
    var snap = await base().ref('rutas').orderByChild('fecha').equalTo(datos.fecha).once('value');
    var ruta = null, otra = false;
    snap.forEach(function (hijo) {
      var v = hijo.val() || {};
      if (hijo.key === rutaId) ruta = v;
      else if ((v.publicadaChofer === true || v.estadoRuta === 'en_curso') && v.estadoRuta !== 'completada') otra = true;
    });
    if (otra) throw new Error('Ya hay una ruta de ese día hecha en "Armar ruta a mano". Compartí el link desde ahí.');

    var ids = Object.assign({}, ruta && ruta.ids);
    var previas = ruta ? lista(ruta.pedidos).sort(function (a, b) { return (a.orden || 0) - (b.orden || 0); }) : [];
    var cambios = {}, nuevas = [], ahora = Date.now();

    for (var i = 0; i < datos.paradas.length; i++) {
      var parada = datos.paradas[i];
      var k = llave(parada.pedido);
      var esNuevo = !ids[k];
      if (esNuevo) ids[k] = await reservarNumero();
      var ruta_ = 'pedidos/' + ids[k] + '/';
      cambios[ruta_ + 'destino'] = parada.destino;
      cambios[ruta_ + 'cliente'] = parada.pedido.cliente || 'Cliente';
      cambios[ruta_ + 'telefono'] = parada.pedido.telefono || '';
      cambios[ruta_ + 'horarioDesde'] = parada.horarioDesde;
      cambios[ruta_ + 'horarioHasta'] = parada.horarioHasta;
      cambios[ruta_ + 'comentarios'] = parada.comentarios || null;
      cambios[ruta_ + 'rutaId'] = rutaId;
      cambios[ruta_ + 'tiempoServicioMinutos'] = datos.minutos;
      if (esNuevo) {
        cambios[ruta_ + 'creado'] = ahora;
        cambios[ruta_ + 'estado'] = 'pendiente';
        cambios[ruta_ + 'whatsappOptIn'] = false;
      }
      nuevas.push({ pedidoId: ids[k], estimadoLlegada: parada.eta, destino: parada.destino });
    }

    var estado = ruta && ruta.estadoRuta;
    var finales = nuevas;
    function esta(grupo, id) { return grupo.some(function (s) { return s.pedidoId === id; }); }
    if (estado === 'en_curso' || estado === 'completada') {
      // El chofer ya salió: se respeta su orden y lo nuevo va al final.
      var agregadas = nuevas.filter(function (n) { return !esta(previas, n.pedidoId); });
      finales = previas.concat(agregadas);
      datos.entregados.forEach(function (p) {
        var id = ids[llave(p)];
        if (id && esta(previas, id)) cambios['pedidos/' + id + '/estado'] = 'entregado';
      });
      if (estado === 'completada' && agregadas.length) {
        cambios['rutas/' + rutaId + '/estadoRuta'] = 'disponible';
        cambios['rutas/' + rutaId + '/tomadaPor'] = null;
      }
    } else {
      previas.forEach(function (s) {
        if (esta(nuevas, s.pedidoId)) return;
        ['rutaId', 'orden', 'estimadoLlegada'].forEach(function (campo) { cambios['pedidos/' + s.pedidoId + '/' + campo] = null; });
      });
      if (!ruta) cambios['rutas/' + rutaId + '/estadoRuta'] = 'disponible';
    }

    finales.forEach(function (s, indice) {
      s.orden = indice + 1;
      cambios['pedidos/' + s.pedidoId + '/orden'] = s.orden;
      cambios['pedidos/' + s.pedidoId + '/estimadoLlegada'] = s.estimadoLlegada || null;
    });
    var r = 'rutas/' + rutaId + '/';
    cambios[r + 'fecha'] = datos.fecha;
    cambios[r + 'vehiculoId'] = datos.camioneta;
    cambios[r + 'pedidos'] = finales;
    cambios[r + 'ids'] = ids;
    cambios[r + 'publicadaChofer'] = true;
    cambios[r + 'actualizada'] = ahora;
    if (estado !== 'en_curso') {
      cambios[r + 'horaSalida'] = datos.salida;
      cambios[r + 'origen'] = datos.origen;
      cambios[r + 'tiempoServicioMinutos'] = datos.minutos;
    }
    await base().ref().update(cambios);
    return function (pedido) { return ids[llave(pedido)]; };
  }

  async function cambiarCamioneta(fecha, camioneta) {
    var ref = base().ref('rutas/' + idRuta(fecha));
    var snap = await ref.once('value');
    if (snap.val()) await ref.update({ vehiculoId: camioneta, actualizada: Date.now() });
  }

  global.GanaderaSeguimiento = { publicar: publicar, cambiarCamioneta: cambiarCamioneta };
})(window);
