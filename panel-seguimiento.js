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
  // Orden que dejó el chofer antes de empezar. Va aparte de la ruta (y sin "fecha") para que ni el GPS,
  // ni el informe, ni "Armar ruta a mano" lo tomen como una ruta armada.
  function rutaDelOrden(fecha) { return 'rutas/orden-' + fecha; }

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
    if (otra) throw new Error('Ya hay una ruta de ese día hecha en "Armar ruta a mano".');
    if (datos.iniciar && ruta && ruta.estadoRuta === 'en_curso' && ruta.tomadaPor && ruta.tomadaPor !== datos.iniciar) {
      throw new Error('El recorrido ya lo empezó otro celular.');
    }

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
      // El chofer ya salió: se respeta el orden guardado y lo nuevo va al final, también cuando publica su celular
      // para sumar un pedido (su mapa puede haber quedado con un orden viejo). Solo al volver a empezar manda el suyo.
      var agregadas = nuevas.filter(function (n) { return !esta(previas, n.pedidoId); });
      finales = datos.iniciar && estado === 'completada'
        ? previas.filter(function (s) { return !esta(nuevas, s.pedidoId); }).concat(nuevas)
        : previas.concat(agregadas);
      datos.entregados.forEach(function (p) {
        var id = ids[llave(p)];
        if (id && esta(previas, id)) cambios['pedidos/' + id + '/estado'] = 'entregado';
      });
      if (estado === 'completada' && agregadas.length) {
        cambios['rutas/' + rutaId + '/estadoRuta'] = 'disponible';
        cambios['rutas/' + rutaId + '/tomadaPor'] = null;
      }
    } else if (!datos.iniciar) {
      finales = nuevas.concat(previas.filter(function (s) { return !esta(nuevas, s.pedidoId); }));
      if (!ruta) cambios['rutas/' + rutaId + '/estadoRuta'] = 'disponible';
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
    if (datos.camioneta) cambios[r + 'vehiculoId'] = datos.camioneta; // solo la pone el chofer
    cambios[r + 'pedidos'] = finales;
    cambios[r + 'ids'] = ids;
    cambios[r + 'publicadaChofer'] = true;
    cambios[r + 'actualizada'] = ahora;
    if (datos.iniciar) {
      cambios[r + 'estadoRuta'] = 'en_curso';
      cambios[r + 'tomadaPor'] = datos.iniciar;
      cambios[r + 'iniciadaEn'] = (ruta && ruta.iniciadaEn) || ahora;
    }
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

  async function leerRuta(fecha) {
    var ruta = (await base().ref('rutas/' + idRuta(fecha)).once('value')).val();
    if (!ruta) return null;
    var paradas = lista(ruta.pedidos).sort(function (a, b) { return (a.orden || 0) - (b.orden || 0); });
    var ids = ruta.ids || {}, claves = Object.keys(ids);
    var estados = await Promise.all(claves.map(function (k) { return base().ref('pedidos/' + ids[k]).once('value'); }));
    var porLlave = {};
    claves.forEach(function (k, i) {
      var parada = paradas.filter(function (s) { return s.pedidoId === ids[k]; })[0];
      var ped = estados[i].val() || {};
      porLlave[k] = { id: ids[k], entregado: ped.estado === 'entregado', cancelado: ped.estado === 'cancelado', horaCancelado: (ped.cancelacion && ped.cancelacion.hora) || 0, horaEntrega: (ped.entrega && ped.entrega.hora) || 0,
        problema: ped.problema && ped.problema.motivo ? { motivo: ped.problema.motivo, hora: Number(ped.problema.hora) || 0 } : null,
        enRecorrido: !!parada, destino: parada && parada.destino };
    });
    return { id: idRuta(fecha), estadoRuta: ruta.estadoRuta, tomadaPor: ruta.tomadaPor, vehiculoId: ruta.vehiculoId || '', camionetas: ruta.camionetas || {}, pedidos: porLlave, paradas: paradas };
  }

  // Avisa cada vez que cambia la ruta del día o el orden que el chofer dejó antes de empezar:
  // avisar(ruta, ordenPrevio). Devuelve la función para dejar de escuchar.
  function observar(fecha, avisar) {
    var ref = base().ref('rutas/' + idRuta(fecha)), refOrden = base().ref(rutaDelOrden(fecha) + '/llaves');
    var activo = true, lectura = 0, ordenPrevio = [];
    function alCambiar() {
      var esta = ++lectura; // si llegan dos cambios juntos, la lectura vieja no pisa a la nueva
      leerRuta(fecha).then(function (r) { if (activo && esta === lectura) avisar(r, ordenPrevio); }).catch(function () {});
    }
    function alCambiarOrden(snap) { ordenPrevio = lista(snap.val()); alCambiar(); }
    ref.on('value', alCambiar);
    refOrden.on('value', alCambiarOrden);
    return function () { activo = false; ref.off('value', alCambiar); refOrden.off('value', alCambiarOrden); };
  }


  // Aviso entre dispositivos: "cambió algo en la planilla de este día". Quien lo escucha vuelve a leer los pedidos
  // en el momento. Va aparte de la ruta, igual que el orden previo. Lo que mandó esta misma pantalla se ignora.
  var estaPantalla = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function rutaDeCambios(fecha) { return 'rutas/cambios-' + fecha; }
  async function avisarCambio(fecha) {
    await base().ref(rutaDeCambios(fecha)).set({ t: Date.now(), de: estaPantalla });
  }
  function observarCambios(fecha, avisar) {
    var ref = base().ref(rutaDeCambios(fecha)), primero = true;
    function alCambiar(snap) {
      var v = snap.val();
      if (primero) { primero = false; return; } // lo que ya estaba al abrir no es una novedad
      if (v && v.de !== estaPantalla) avisar();
    }
    ref.on('value', alCambiar);
    return function () { ref.off('value', alCambiar); };
  }

  // El chofer movió las tarjetas. Con el recorrido empezado cambia la ruta y devuelve las paradas como quedaron;
  // si todavía no empezó, guarda el orden aparte para que lo vean el panel y los otros celulares.
  async function reordenar(fecha, llaves) {
    var ruta = await leerRuta(fecha);
    if (!ruta || ruta.estadoRuta !== 'en_curso') {
      await base().ref(rutaDelOrden(fecha)).set({ llaves: llaves, actualizada: Date.now() });
      return null;
    }
    var datos = {}, entregada = {};
    Object.keys(ruta.pedidos).forEach(function (k) {
      var p = ruta.pedidos[k];
      datos[p.id] = llaves.indexOf(k);
      entregada[p.id] = p.entregado;
    });
    function puesto(s) { return entregada[s.pedidoId] ? -1 : (datos[s.pedidoId] >= 0 ? datos[s.pedidoId] : 100000); }
    var finales = ruta.paradas.slice().sort(function (a, b) { return puesto(a) - puesto(b); });
    var cambios = {};
    finales.forEach(function (s, i) { s.orden = i + 1; cambios['pedidos/' + s.pedidoId + '/orden'] = s.orden; });
    cambios['rutas/' + ruta.id + '/pedidos'] = finales;
    cambios['rutas/' + ruta.id + '/actualizada'] = Date.now();
    await base().ref().update(cambios);
    return finales;
  }

  // Número de pedido para firmar. Si no está en el recorrido (dirección que no aparece
  // en el mapa, pedido recién cargado) se crea en el momento, así nadie queda sin firma.
  // La entrega se confirma con un toque del chofer, sin firma del cliente.
  async function marcarEntregado(fecha, pedido) {
    var id = await prepararFirma(fecha, pedido), ahora = Date.now();
    var resultado = await base().ref('pedidos/' + id).transaction(function (actual) {
      // Firebase llama primero con null cuando todavía no leyó el pedido; devolver undefined ahí cancela todo
      // (la tarjeta quedaba verde pero nada se guardaba). Con null se devuelve null y vuelve a preguntar con el dato real.
      if (actual === null) return actual;
      if (actual.estado === 'entregado' || actual.estado === 'cancelado' || (actual.entrega && actual.entrega.confirmado)) return;
      actual.estado = 'entregado';
      actual.entrega = { confirmado: true, hora: ahora, sinFirma: true, ubicacion: actual.posicion || null };
      return actual;
    }, undefined, false);
    var guardado = resultado.snapshot && resultado.snapshot.val();
    // si no se guardó y tampoco figura entregado, es un error: que el chofer lo vea y vuelva a tocar
    if (!(guardado && guardado.estado === 'entregado')) throw new Error('La entrega no se guardó');
    await base().ref('rutas/' + idRuta(fecha) + '/actualizada').set(ahora);
    return { id: id, confirmado: !!resultado.committed };
  }

  // Desde el panel: el pedido no se pudo entregar (motivo elegido de una lista) o vuelve a estar en camino (motivo vacío).
  // Queda en pedidos/<ENV>/problema y se avisa a quien escucha la ruta.
  async function marcarProblema(fecha, pedido, motivo) {
    var id = await prepararFirma(fecha, pedido), ahora = Date.now(), cambios = {};
    cambios['pedidos/' + id + '/problema'] = motivo ? { motivo: String(motivo).slice(0, 60), hora: ahora, por: 'panel' } : null;
    cambios['rutas/' + idRuta(fecha) + '/actualizada'] = ahora;
    await base().ref().update(cambios);
    var guardado = (await base().ref('pedidos/' + id + '/problema/motivo').once('value')).val();
    if ((guardado || '') !== (motivo || '')) throw new Error('No se pudo guardar');
    return id;
  }

  // Cancelar un pedido (o reactivarlo): no se borra, queda con estado 'cancelado' y la hora. Un pedido ya entregado no se cancela.
  // Lo leen el panel, el celular del chofer, el GPS (no avisa a un pedido cancelado) y el informe.
  async function cancelarPedido(fecha, pedido, cancelar) {
    var id = await prepararFirma(fecha, pedido), ahora = Date.now();
    var resultado = await base().ref('pedidos/' + id).transaction(function (actual) {
      if (actual === null) return actual;
      if (cancelar) {
        if (actual.estado === 'entregado' || actual.estado === 'cancelado') return;
        actual.estado = 'cancelado';
        actual.cancelacion = { hora: ahora, por: 'panel' };
      } else {
        if (actual.estado !== 'cancelado') return;
        actual.estado = 'pendiente';
        delete actual.cancelacion;
      }
      return actual;
    }, undefined, false);
    var guardado = resultado.snapshot && resultado.snapshot.val();
    if (guardado && guardado.estado === 'entregado' && cancelar) throw new Error('Ese pedido ya se entregó, no se puede cancelar.');
    if (!guardado || (guardado.estado === 'cancelado') !== !!cancelar) throw new Error('No se pudo guardar');
    await base().ref('rutas/' + idRuta(fecha) + '/actualizada').set(ahora);
    return id;
  }

  async function prepararFirma(fecha, pedido) {
    var ruta = 'rutas/' + idRuta(fecha), k = llave(pedido);
    var id = (await base().ref(ruta + '/ids/' + k).once('value')).val();
    if (id) return id;
    id = await reservarNumero();
    var cambios = {};
    cambios['pedidos/' + id] = { cliente: pedido.cliente || 'Cliente', telefono: pedido.telefono || '', rutaId: idRuta(fecha), creado: Date.now(), estado: 'pendiente', whatsappOptIn: false };
    cambios[ruta + '/ids/' + k] = id;
    cambios[ruta + '/actualizada'] = Date.now();
    await base().ref().update(cambios);
    return id;
  }


  // Cada pedido lo lleva la camioneta de la ruta, salvo los que otro chofer tomó: ahí se anota su patente
  // (rutas/<ruta>/camionetas/<pedido>). Lo leen los celulares, el panel, el GPS y el informe, así no hay dos versiones.
  // Los ya entregados no se pueden tomar. Devuelve {tomados, entregados} con los números de pedido.
  async function tomarPedidos(fecha, patente, pedidos) {
    var r = 'rutas/' + idRuta(fecha), ahora = Date.now();
    var cambios = {}, tomados = [], entregados = [], anteriores = {};
    var rutaActual = (await base().ref(r).once('value')).val() || {};
    for (var i = 0; i < pedidos.length; i++) {
      var id = await prepararFirma(fecha, pedidos[i]);
      var estado = (await base().ref('pedidos/' + id + '/estado').once('value')).val();
      if (estado === 'entregado') { entregados.push(id); continue; }
      anteriores[id] = (rutaActual.camionetas && rutaActual.camionetas[id]) || rutaActual.vehiculoId || '';
      cambios[r + '/camionetas/' + id] = patente;
      tomados.push(id);
    }
    if (!tomados.length) return { tomados: tomados, entregados: entregados };
    cambios[r + '/tomas/t' + ahora] = { t: ahora, a: patente, pedidos: tomados, de: anteriores };
    cambios[r + '/actualizada'] = ahora;
    await base().ref().update(cambios);
    return { tomados: tomados, entregados: entregados };
  }

  // ---------- Ubicaciones corregidas, compartidas entre la oficina y el celular del chofer ----------
  // Se guardan en "contadores/ubicaciones" (una de las rutas que la base ya permite escribir).

  function llaveUbicacion(clave) { return String(clave).replace(/[.#$\[\]\/]/g, '_').slice(0, 200); }

  async function leerUbicaciones() {
    return (await base().ref('contadores/ubicaciones').once('value')).val() || {};
  }

  // Guarda la corrección para todos y, si el pedido ya está en la ruta del día, mueve también su destino
  // (así el chofer lo ve sin tener que volver a empezar). modo 'quitar' borra la corrección compartida.
  async function guardarUbicacion(fecha, pedido, clave, punto, modo) {
    var cambios = {}, ahora = Date.now();
    cambios['contadores/ubicaciones/' + llaveUbicacion(clave)] = modo === 'quitar' || !punto ? null : { lat: punto.lat, lng: punto.lng, actualizada: ahora };
    if (punto) {
      var rutaId = idRuta(fecha);
      var ruta = (await base().ref('rutas/' + rutaId).once('value')).val();
      var id = ruta && ruta.ids && ruta.ids[llave(pedido)];
      if (id) {
        cambios['pedidos/' + id + '/destino/lat'] = punto.lat;
        cambios['pedidos/' + id + '/destino/lng'] = punto.lng;
        Object.keys(ruta.pedidos || {}).forEach(function (i) {
          var parada = ruta.pedidos[i];
          if (parada && parada.pedidoId === id) {
            cambios['rutas/' + rutaId + '/pedidos/' + i + '/destino/lat'] = punto.lat;
            cambios['rutas/' + rutaId + '/pedidos/' + i + '/destino/lng'] = punto.lng;
          }
        });
        cambios['rutas/' + rutaId + '/actualizada'] = ahora;
      }
    }
    await base().ref().update(cambios);
  }

  // Si se cambia la dirección de un pedido que ya está en la ruta del día, sigue siendo el mismo pedido
  // (mismo número, misma entrega): solo se actualiza con qué datos se lo reconoce.
  async function renombrarPedido(fecha, antes, despues) {
    var k1 = llave(antes), k2 = llave(despues);
    if (k1 === k2) return;
    var refOrden = base().ref(rutaDelOrden(fecha) + '/llaves');
    var previo = lista((await refOrden.once('value')).val());
    if (previo.indexOf(k1) >= 0) await refOrden.set(previo.map(function (k) { return k === k1 ? k2 : k; }));
    var ref = base().ref('rutas/' + idRuta(fecha) + '/ids');
    var ids = (await ref.once('value')).val() || {};
    if (!ids[k1] || ids[k2]) return;
    var cambios = {};
    cambios[k1] = null;
    cambios[k2] = ids[k1];
    await ref.update(cambios);
  }

  // Registro de llegada: el proceso del GPS anota, minuto a minuto, cuando la camioneta está a 300 m o menos de la puerta.
  // Devuelve, por pedido (llave), la lista ordenada de {t, m} (hora en milisegundos y metros).
  async function leerCerca(fecha) {
    var ruta = (await base().ref('rutas/' + idRuta(fecha)).once('value')).val();
    var ids = (ruta && ruta.ids) || {}, claves = Object.keys(ids);
    var lecturas = await Promise.all(claves.map(function (k) { return base().ref('pedidos/' + ids[k] + '/cerca').once('value'); }));
    var salida = {};
    claves.forEach(function (k, i) {
      var v = lecturas[i].val();
      var puntos = Object.keys(v || {}).map(function (h) { return { t: Number(v[h].t), m: Number(v[h].m) }; }).sort(function (a, b) { return a.t - b.t; });
      if (puntos.length) salida[k] = puntos;
    });
    return salida;
  }

  global.GanaderaSeguimiento = {
    leerCerca: leerCerca, tomarPedidos: tomarPedidos, marcarProblema: marcarProblema, cancelarPedido: cancelarPedido,
    renombrarPedido: renombrarPedido,
    llave: llave, publicar: publicar, cambiarCamioneta: cambiarCamioneta,
    avisarCambio: avisarCambio, observarCambios: observarCambios,
    observar: observar, reordenar: reordenar, prepararFirma: prepararFirma, marcarEntregado: marcarEntregado,
    llaveUbicacion: llaveUbicacion, leerUbicaciones: leerUbicaciones, guardarUbicacion: guardarUbicacion
  };
})(window);
