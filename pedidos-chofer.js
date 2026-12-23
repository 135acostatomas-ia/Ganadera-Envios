// Tarjetas de pedidos del día para el chofer.
// Lee de n8n (solo lectura). La clave la escribe el chofer y queda en su celular:
// nunca se guarda en el código porque el repositorio es público.
(function () {
  'use strict';

  if (!window.permanentDriverMode) return;

  var API = 'https://n8n.marcostudio.link/webhook/ganadera-envios-pedidos';
  var LOCALES = ['Talar', 'Brown', 'Pacheco', 'Bosch'];
  var RETIROS = ['Talar', 'Brown']; // puntos donde retira el chofer: siempre visibles en el filtro

  function leer(clave) { try { return localStorage.getItem(clave) || ''; } catch (e) { return ''; } }
  function guardar(clave, valor) { try { localStorage.setItem(clave, valor); } catch (e) {} }

  var clave = leer('ganadera-clave-pedidos');
  var modo = 'hoy'; // 'hoy', 'manana' u 'otra' (elegida en el calendario)
  var otraFecha = '';
  var local = 'Todos'; // no se recuerda: un filtro olvidado escondería pedidos
  var datos = null;
  var pedidoActual = 0;
  var abiertos = {}; // pedidos que el chofer dejó desplegados
  var ampliadas = {}; // tarjetas que el chofer abrió
  var presionadoEn = 0, soltadoEn = 0; // para no abrir la tarjeta al terminar de arrastrarla

  var $ = function (id) { return document.getElementById(id); };

  // Fechas como texto AAAA-MM-DD, siempre con el calendario de Buenos Aires.
  function hoyISO() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function sumarDias(iso, dias) {
    var d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
  }
  // Se puede mirar desde el lunes de esta semana hasta 7 días adelante (n8n aplica el mismo límite).
  function limites() {
    var hoy = hoyISO();
    var desdeLunes = (new Date(hoy + 'T12:00:00Z').getUTCDay() + 6) % 7;
    return { desde: sumarDias(hoy, -desdeLunes), hasta: sumarDias(hoy, 7) };
  }
  function fechaPedida() {
    if (modo === 'otra') return otraFecha;
    return modo === 'manana' ? sumarDias(hoyISO(), 1) : hoyISO();
  }

  function crear(etiqueta, clase, texto) {
    var nodo = document.createElement(etiqueta);
    if (clase) nodo.className = clase;
    if (texto != null) nodo.textContent = texto;
    return nodo;
  }

  function enlace(clase, texto, href, externo) {
    var a = crear('a', clase, texto);
    a.href = href;
    if (externo) { a.target = '_blank'; a.rel = 'noopener'; }
    return a;
  }

  var CAMIONETAS = ['AD916CR', 'AD878VB'];
  var ruta = null; // la ruta guardada del día que se está mirando
  var rutaDe = '';
  var rutaLeida = ''; // fecha de la ruta que ya respondió la base
  var ordenPrevio = []; // orden compartido de antes de empezar, el mismo que ve el panel
  var ordenPendiente = null; // {fecha, llaves}: último cambio de orden que todavía se está guardando
  var dejarDeEscuchar = null;

  function llave(p) { return GanaderaSeguimiento.llave(p); }

  function ordenes() { try { return JSON.parse(leer('ganadera-orden')) || {}; } catch (e) { return {}; } }
  function guardarOrden(fecha, llaves) {
    var todas = ordenes();
    todas[fecha] = llaves;
    Object.keys(todas).forEach(function (f) { if (f < sumarDias(hoyISO(), -7)) delete todas[f]; });
    guardar('ganadera-orden', JSON.stringify(todas));
  }

  function enRuta(p) { return ruta && rutaDe === datos.fecha ? ruta.pedidos[llave(p)] : null; }
  // Lo que se canceló desde el panel desaparece de la lista del chofer.
  function estaCancelado(p) { var r = enRuta(p); return !!(r && r.cancelado); }
  function estaEntregado(p) { var r = enRuta(p); return p.entregado || !!(r && r.entregado); }
  function recorridoIniciado() { return !!ruta && rutaDe === datos.fecha && datos.fecha === hoyISO() && ruta.estadoRuta === 'en_curso'; }

  // Quién lleva cada pedido: la camioneta de la ruta, salvo que otro chofer lo haya tomado (ruta.camionetas).
  function camionetaDe(p) {
    var r = enRuta(p);
    return (r && ruta.camionetas && ruta.camionetas[r.id]) || (ruta && rutaDe === datos.fecha && ruta.vehiculoId) || '';
  }
  // Con el recorrido en marcha, "mi camioneta" es la de la ruta si este celular la inició, o la que eligió este chofer.
  function miCamioneta() {
    if (!recorridoIniciado()) return '';
    if (ruta.tomadaPor === window.driverDeviceId && ruta.vehiculoId) return ruta.vehiculoId;
    return camionetaElegida();
  }
  function esMio(p) {
    var yo = miCamioneta();
    if (!yo) return true;
    var otra = camionetaDe(p);
    return !otra || otra === yo;
  }
  function deOtraCamioneta() {
    if (!miCamioneta()) return [];
    return enSuOrden(datos.pedidos.filter(function (p) { return !esMio(p) && !estaEntregado(p) && !estaCancelado(p); }));
  }

  // Primero lo pendiente, como lo dejó el chofer; lo que él no movió queda en el orden de la planilla.
  function enSuOrden(pedidos) {
    var pendiente = ordenPendiente && ordenPendiente.fecha === datos.fecha ? ordenPendiente.llaves : null;
    var compartido = rutaDe === datos.fecha && ordenPrevio.length && !recorridoIniciado() ? ordenPrevio : null;
    var suyo = pendiente || compartido || ordenes()[datos.fecha] || [];
    // Con el recorrido en marcha manda el orden guardado en la ruta, el mismo para todos los celulares y paneles.
    var enLaRuta = {};
    // Mientras se guarda un cambio vale ese cambio: si no, el siguiente se armaría sobre el orden viejo y lo perdería.
    if (recorridoIniciado() && !pendiente) (ruta.paradas || []).forEach(function (s, i) { enLaRuta[s.pedidoId] = i; });
    function puesto(p, i) {
      var n = suyo.indexOf(llave(p)), r = enRuta(p);
      var base = r && enLaRuta[r.id] != null ? enLaRuta[r.id] : 10000 + (n >= 0 ? n : 1000 + i);
      return (estaEntregado(p) ? 1000000 : 0) + base;
    }
    return pedidos.map(function (p, i) { return { p: p, n: puesto(p, i) }; })
      .sort(function (a, b) { return a.n - b.n; })
      .map(function (x) { return x.p; });
  }

  function visiblesElegidos() {
    return enSuOrden(datos.pedidos.filter(function (p) { return esMio(p) && !estaCancelado(p) && (local === 'Todos' || localesDe(p).indexOf(local) !== -1); }));
  }

  // Guarda el orden de las tarjetas que están a la vista sin tocar las que oculta el filtro.
  function aplicarOrden(visibles) {
    var todas = enSuOrden(datos.pedidos).map(llave);
    var cola = visibles.slice();
    var final = todas.map(function (k) { return visibles.indexOf(k) >= 0 ? cola.shift() : k; });
    guardarOrden(datos.fecha, final);
    var cambio = ordenPendiente = { fecha: datos.fecha, llaves: final };
    dibujar();
    enCola(function () {
      if (ordenPendiente !== cambio) return; // hubo otro cambio después: se guarda solo el último
      return GanaderaSeguimiento.reordenar(cambio.fecha, final).then(function (paradas) {
        if (rutaDe !== cambio.fecha) return;
        if (!paradas) ordenPrevio = final;
        else if (ruta) ruta.paradas = paradas;
      }).catch(function () { aviso('No se pudo guardar el nuevo orden. Revisá la señal.'); }).then(function () {
        if (ordenPendiente === cambio) { ordenPendiente = null; if (datos) dibujar(); }
      });
    });
  }

  // Lo que escribe la ruta va de a uno, en orden, para que un guardado no pise a otro.
  var cola = Promise.resolve();
  function enCola(tarea) {
    var hecho = cola.then(tarea);
    cola = hecho.catch(function () {});
    return hecho;
  }

  function llavesEnPantalla() {
    return Array.prototype.map.call($('po-lista').querySelectorAll('.po-card[data-llave]'), function (c) { return c.getAttribute('data-llave'); });
  }

  function mover(k, paso) {
    var lista = llavesEnPantalla(), i = lista.indexOf(k), j = i + paso;
    if (i < 0 || j < 0 || j >= lista.length) return;
    lista.splice(j, 0, lista.splice(i, 1)[0]);
    aplicarOrden(lista);
  }

  function flechas(pedido, numero, total) {
    var caja = crear('div', 'po-flechas');
    [['▲', -1, 'Subir'], ['▼', 1, 'Bajar']].forEach(function (x) {
      var b = crear('button', 'po-flecha', x[0]);
      b.type = 'button';
      b.setAttribute('aria-label', x[2] + ' el pedido de ' + (pedido.cliente || 'sin nombre'));
      b.disabled = x[1] < 0 ? numero === 1 : numero === total;
      b.addEventListener('click', function () { mover(llave(pedido), x[1]); });
      caja.appendChild(b);
    });
    return caja;
  }

  // La tarjeta cerrada: lo justo para ordenar el recorrido. Al tocarla se abre.
  function envolver(card, pedido, numero, total) {
    var id = datos.fecha + '|' + llave(pedido);
    var hecho = estaEntregado(pedido);
    var cuerpo = crear('div', 'po-cuerpo');
    while (card.firstChild) cuerpo.appendChild(card.firstChild);

    var fila = crear('div', 'po-fila');
    var abrir = crear('button', 'po-abrir');
    abrir.type = 'button';
    abrir.appendChild(crear('b', 'po-numero', hecho ? '✓' : String(numero)));
    var texto = crear('span', 'po-corta');
    texto.appendChild(crear('strong', '', pedido.cliente || 'Sin nombre'));
    texto.appendChild(crear('span', pedido.direccion ? '' : 'falta', (pedido.direccion || 'Falta la dirección').replace(/\s+/g, ' ')));
    texto.appendChild(crear('small', '', [hecho ? 'Entregado' : '', pedido.saleDe ? localesDe(pedido).join(' y ') : 'Sin retiro', pedido.franja].filter(Boolean).join(' · ')));
    abrir.appendChild(texto);
    fila.appendChild(abrir);
    if (!hecho) fila.appendChild(flechas(pedido, numero, total));

    function mostrar() {
      cuerpo.hidden = !ampliadas[id];
      card.classList.toggle('abierta', !!ampliadas[id]);
      abrir.setAttribute('aria-expanded', String(!!ampliadas[id]));
    }
    abrir.addEventListener('pointerdown', function () { presionadoEn = Date.now(); });
    abrir.addEventListener('click', function (e) {
      var teclado = e.detail === 0;
      if (!teclado && (Date.now() - presionadoEn > 450 || Date.now() - soltadoEn < 400)) return;
      ampliadas[id] = !ampliadas[id];
      mostrar();
    });
    card.appendChild(fila);
    card.appendChild(cuerpo);
    mostrar();
  }

  // Un toque pide confirmar y el segundo marca la entrega; sin firma del cliente.
  function entregar(pedido, boton) {
    if (!boton.dataset.confirmar) {
      boton.dataset.confirmar = '1';
      boton.textContent = 'Tocá otra vez para confirmar';
      setTimeout(function () { if (boton.isConnected && !boton.disabled) { delete boton.dataset.confirmar; boton.textContent = 'Marcar entregado'; } }, 4000);
      return;
    }
    boton.disabled = true;
    boton.textContent = 'Guardando…';
    GanaderaSeguimiento.marcarEntregado(datos.fecha, pedido).then(function () {
      pedido.entregado = true;
      dibujar();
      mapaDelReparto();
    }).catch(function () {
      boton.disabled = false;
      delete boton.dataset.confirmar;
      boton.textContent = 'Marcar entregado';
      aviso('No se pudo marcar la entrega. Revisá la señal.');
    });
  }

  function accionesDeEntrega(card, pedido) {
    if (estaEntregado(pedido) || datos.fecha !== hoyISO()) return;
    if (!recorridoIniciado()) {
      card.appendChild(crear('p', 'po-nota', 'Para marcar la entrega, empezá el recorrido en Ruta armada.'));
      return;
    }
    var b = crear('button', 'po-entregar', 'Marcar entregado');
    b.type = 'button';
    b.addEventListener('click', function () { entregar(pedido, b); });
    card.appendChild(b);
  }

  function localesDe(pedido) {
    var texto = pedido.saleDe.toLowerCase();
    var lista = LOCALES.filter(function (l) { return texto.indexOf(l.toLowerCase()) !== -1; });
    if (lista.length) return lista;
    return [pedido.saleDe.trim() || 'Sin cargar'];
  }

  function direccionParaMapa(pedido) {
    var calle = pedido.direccion
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(entre|esquina|esq\.?)\b[^,]*/gi, ' ')
      .replace(/,?\s*\b(piso|depto|dpto|dto|torre|lote|pb)\b[^,]*/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/(\s*,)+/g, ',')
      .replace(/[\s,]+$/, '')
      .trim();
    if (!calle) calle = pedido.direccion;
    var lugar = pedido.localidad || (/^zona/i.test(pedido.zona) ? '' : pedido.zona);
    if (/^(caba|capital( federal)?)$/i.test(lugar)) return calle + ', Ciudad Autónoma de Buenos Aires, Argentina';
    if (lugar && calle.toLowerCase().indexOf(lugar.toLowerCase()) === -1) calle += ', ' + lugar;
    return calle + ', Buenos Aires, Argentina';
  }

  // Del pago, al chofer solo le importa si cobra en efectivo. Lo demás lo ve la oficina en el panel.
  function cobraEnEfectivo(pedido) {
    var limpio = function (s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); };
    return /efectivo|efvo|paga al recibir/.test(limpio(pedido.pago)) ||
      /(paga|abona)\w* (en )?(efectivo|efvo)/.test(limpio(pedido.observaciones));
  }

  function tarjeta(pedido) {
    var hecho = estaEntregado(pedido);
    var estado = hecho ? 'Entregado' : 'Pendiente';
    var card = crear('article', 'po-card' + (hecho ? ' entregado' : ''));

    var cabeza = crear('div', 'po-head');
    cabeza.appendChild(crear('h2', '', pedido.cliente || 'Sin nombre'));
    cabeza.appendChild(crear('span', 'po-estado' + (hecho ? ' ok' : ''), estado));
    card.appendChild(cabeza);

    var retiro = crear('p', 'po-retiro' + (pedido.saleDe ? '' : ' falta'));
    if (pedido.saleDe) {
      retiro.appendChild(document.createTextNode('Retirar en '));
      retiro.appendChild(crear('b', '', localesDe(pedido).join(' y ')));
    } else {
      retiro.textContent = 'Falta cargar dónde se retira';
    }
    card.appendChild(retiro);
    card.appendChild(crear('p', 'po-franja' + (pedido.franja ? '' : ' vacio'), pedido.franja || 'Sin horario cargado'));
    card.appendChild(crear('p', 'po-direccion' + (pedido.direccion ? '' : ' falta'), pedido.direccion || 'Falta la dirección'));

    var lugar = [pedido.zona, pedido.localidad].filter(Boolean);
    if (lugar.length === 2 && lugar[0].toLowerCase() === lugar[1].toLowerCase()) lugar.pop();
    if (lugar.length) card.appendChild(crear('p', 'po-zona', lugar.join(' · ')));

    if (pedido.direccionDeBase) {
      card.appendChild(crear('p', 'po-base', 'Dirección tomada de la base de clientes. Confirmala.'));
    } else if (pedido.datoBase) {
      card.appendChild(crear('p', 'po-base', (pedido.coincide ? 'En la base: ' : 'Ojo, en la base figura otra dirección: ') + pedido.datoBase));
    }

    if (pedido.observaciones) card.appendChild(crear('p', 'po-obs', pedido.observaciones));

    var lineas = pedido.detalle.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    if (lineas.length) {
      var lista = crear('ul', 'po-detalle');
      lineas.forEach(function (l) { lista.appendChild(crear('li', '', l)); });
      var ver = crear('details', 'po-ver');
      var id = datos.fecha + '|' + pedido.fila + '|' + pedido.cliente;
      ver.open = !!abiertos[id];
      ver.addEventListener('toggle', function () { abiertos[id] = ver.open; });
      ver.appendChild(crear('summary', '', 'Ver pedido'));
      ver.appendChild(lista);
      card.appendChild(ver);
    }

    if (cobraEnEfectivo(pedido)) {
      var pago = crear('div', 'po-pago cobrar');
      pago.appendChild(crear('span', 'po-pago-texto', 'Cobrar en efectivo'));
      if (pedido.importe) pago.appendChild(crear('b', '', pedido.importe));
      card.appendChild(pago);
    }

    if (pedido.ticket) card.appendChild(crear('p', 'po-pie', 'Ticket ' + pedido.ticket.replace(/\s+/g, ' / ')));

    var acciones = crear('div', 'po-acciones');
    if (pedido.telefono) {
      acciones.appendChild(enlace('', 'Llamar', 'tel:+549' + pedido.telefono));
      acciones.appendChild(enlace('', 'WhatsApp', 'https://wa.me/549' + pedido.telefono, true));
    }
    if (pedido.direccion) {
      acciones.appendChild(enlace('principal', 'Navegar', 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(direccionParaMapa(pedido)), true));
    }
    if (acciones.childNodes.length) card.appendChild(acciones);
    accionesDeEntrega(card, pedido);
    return card;
  }

  function fechaLarga(iso) {
    var partes = iso.split('-').map(Number);
    var texto = new Date(partes[0], partes[1] - 1, partes[2]).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }

  // Elegir la camioneta (cuando otro celular ya empezó la ruta) y tomar los pedidos que va a repartir este chofer.
  function dibujarCamioneta() {
    var caja = $('po-camioneta');
    if (!caja) {
      caja = crear('div', 'po-camioneta');
      caja.id = 'po-camioneta';
      $('po-lista').parentNode.insertBefore(caja, $('po-lista'));
    }
    caja.textContent = '';
    caja.hidden = !(datos && datos.fecha === hoyISO() && recorridoIniciado());
    if (caja.hidden) return;
    if (ruta.tomadaPor === window.driverDeviceId) {
      caja.appendChild(crear('p', 'po-cam-titulo', 'Tu camioneta: ' + (ruta.vehiculoId || 'sin elegir')));
      return;
    }
    var elegida = camionetaElegida();
    caja.appendChild(crear('p', 'po-cam-titulo', elegida ? 'Tu camioneta: ' + elegida : '¿En qué camioneta vas? Elegila para tomar los pedidos que vas a repartir.'));
    var fila = crear('div', 'po-cam-fila');
    CAMIONETAS.forEach(function (patente) {
      var b = crear('button', 'po-chip' + (patente === elegida ? ' activo' : ''), patente);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(patente === elegida));
      b.addEventListener('click', function () { elegirCamioneta(patente); dibujar(); mapaDelReparto(); });
      fila.appendChild(b);
    });
    caja.appendChild(fila);
  }

  // Un toque pide confirmar y el segundo toma el pedido: se le saca a la otra camioneta en todos los celulares y en el panel.
  function tomar(pedidos, boton, texto) {
    var yo = miCamioneta();
    if (!yo || !pedidos.length) return;
    if (!boton.dataset.confirmar) {
      boton.dataset.confirmar = '1';
      boton.textContent = 'Tocá otra vez para confirmar';
      setTimeout(function () { if (boton.isConnected && !boton.disabled) { delete boton.dataset.confirmar; boton.textContent = texto; } }, 4000);
      return;
    }
    boton.disabled = true;
    boton.textContent = 'Tomando…';
    GanaderaSeguimiento.tomarPedidos(datos.fecha, yo, pedidos).then(function (r) {
      aviso(r.entregados.length ? r.entregados.length + (r.entregados.length === 1 ? ' pedido ya estaba entregado y no se tomó.' : ' pedidos ya estaban entregados y no se tomaron.') : '');
    }).catch(function () {
      boton.disabled = false;
      delete boton.dataset.confirmar;
      boton.textContent = texto;
      aviso('No se pudo tomar. Revisá la señal e intentá de nuevo.');
    });
  }

  function seccionDeOtraCamioneta(lista) {
    var otros = deOtraCamioneta();
    if (!otros.length) return;
    var seccion = crear('section', 'po-ajenos');
    seccion.appendChild(crear('h3', '', 'De otra camioneta (' + otros.length + ')'));
    seccion.appendChild(crear('p', 'po-ajenos-ayuda', 'Tomá los que vas a repartir vos: se le sacan a la otra camioneta.'));
    var todos = crear('button', 'po-tomar po-tomar-todos', 'Tomar los ' + otros.length);
    todos.type = 'button';
    todos.addEventListener('click', function () { tomar(otros, todos, 'Tomar los ' + otros.length); });
    seccion.appendChild(todos);
    otros.forEach(function (p) {
      var fila = crear('div', 'po-ajeno');
      var texto = crear('div', 'po-ajeno-texto');
      texto.appendChild(crear('strong', '', p.cliente || 'Sin nombre'));
      texto.appendChild(crear('span', '', (p.direccion || 'Falta la dirección').replace(/\s+/g, ' ')));
      texto.appendChild(crear('small', '', [camionetaDe(p) ? 'Lo lleva ' + camionetaDe(p) : '', p.franja].filter(Boolean).join(' · ')));
      fila.appendChild(texto);
      var b = crear('button', 'po-tomar', 'Tomar');
      b.type = 'button';
      b.addEventListener('click', function () { tomar([p], b, 'Tomar'); });
      fila.appendChild(b);
      seccion.appendChild(fila);
    });
    lista.appendChild(seccion);
  }

  // Mientras el chofer arrastra una tarjeta no se redibuja la lista: se le cortaría el movimiento.
  var arrastrando = false, faltaDibujar = false;

  // Recuerda empezar el recorrido: sin eso no hay seguimiento para el cliente ni aviso de cercanía.
  // Espera a leer la ruta guardada, para no aparecer un instante con el recorrido ya empezado.
  function dibujarRecordatorio() {
    var aMano = $('driver-active-content').style.display === 'block';
    var falta = !!datos && datos.fecha === hoyISO() && rutaLeida === datos.fecha && !aMano
      && !(ruta && (ruta.estadoRuta === 'en_curso' || ruta.estadoRuta === 'completada'))
      && datos.pedidos.some(function (p) { return !estaEntregado(p) && !estaCancelado(p); });
    $('po-empezar').hidden = !falta;
  }

  function dibujar() {
    if (arrastrando) { faltaDibujar = true; return; }
    var lista = $('po-lista');
    var filtros = $('po-filtros');
    lista.textContent = '';
    filtros.textContent = '';
    $('po-sin-fecha').hidden = true;
    if (!datos) return;

    $('po-titulo').textContent = modo === 'hoy' ? 'Pedidos de hoy' : (modo === 'manana' ? 'Pedidos de mañana' : 'Pedidos');
    $('po-fecha').textContent = fechaLarga(datos.fecha);

    var opciones = ['Todos'].concat(RETIROS);
    datos.pedidos.forEach(function (p) {
      localesDe(p).forEach(function (l) { if (opciones.indexOf(l) === -1) opciones.push(l); });
    });
    var elegido = opciones.indexOf(local) === -1 ? 'Todos' : local;
    filtros.appendChild(crear('span', 'po-rotulo', 'Retiro:'));
    opciones.forEach(function (opcion) {
      var cuantos = datos.pedidos.filter(function (p) { return opcion === 'Todos' || localesDe(p).indexOf(opcion) !== -1; }).length;
      var b = crear('button', 'po-chip' + (opcion === elegido ? ' activo' : ''), opcion + ' (' + cuantos + ')');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(opcion === elegido));
      b.addEventListener('click', function () { local = opcion; dibujar(); });
      filtros.appendChild(b);
    });

    local = elegido;
    var visibles = visiblesElegidos();
    var entregados = visibles.filter(estaEntregado).length;
    var pendientes = visibles.length - entregados;
    $('po-resumen').textContent = pendientes + (pendientes === 1 ? ' pendiente · ' : ' pendientes · ') + entregados + (entregados === 1 ? ' entregado' : ' entregados') + ' · actualizado ' + datos.actualizado;

    var numero = 0;
    $('po-ayuda').hidden = pendientes < 2;
    visibles.forEach(function (p) {
      var card = tarjeta(p);
      var hecho = estaEntregado(p);
      if (!hecho) card.setAttribute('data-llave', llave(p));
      envolver(card, p, hecho ? 0 : ++numero, pendientes);
      lista.appendChild(card);
    });
    if (!visibles.length) lista.appendChild(crear('p', 'po-vacio', elegido === 'Todos' && !deOtraCamioneta().length ? 'No hay pedidos cargados para este día.' : (elegido === 'Todos' ? 'No tenés pedidos todavía.' : 'No hay pedidos para retirar en ' + elegido + ' este día.')));
    seccionDeOtraCamioneta(lista);
    dibujarCamioneta();
    dibujarRecordatorio();

    if (datos.sinFecha) {
      $('po-sin-fecha').textContent = datos.sinFecha === 1
        ? 'Hay 1 pedido en la planilla sin fecha de entrega: no aparece acá.'
        : 'Hay ' + datos.sinFecha + ' pedidos en la planilla sin fecha de entrega: no aparecen acá.';
      $('po-sin-fecha').hidden = false;
    }
  }

  function aviso(texto) {
    $('po-aviso').textContent = texto || '';
    $('po-aviso').hidden = !texto;
  }

  function pedirClave(mensaje) {
    clave = '';
    datos = null;
    guardar('ganadera-clave-pedidos', '');
    dibujar();
    aviso('');
    $('po-contenido').hidden = true;
    $('po-ingreso').hidden = false;
    $('po-error').textContent = mensaje || '';
  }

  // deFondo: se actualiza sola, sin apagar el botón.
  function cargar(deFondo) {
    if (!clave) { pedirClave(); return; }
    var numero = ++pedidoActual;
    var control = new AbortController();
    var corte = setTimeout(function () { control.abort(); }, 20000);
    $('po-ingreso').hidden = true;
    $('po-contenido').hidden = false;
    if (!deFondo) $('po-actualizar').disabled = true;
    if (!datos) $('po-resumen').textContent = 'Buscando pedidos…';

    fetch(API + '?fecha=' + fechaPedida(), { headers: { 'x-clave-chofer': clave }, cache: 'no-store', signal: control.signal })
      .then(function (r) {
        if (r.status === 401) return { clave: true };
        if (!r.ok) throw new Error('respuesta ' + r.status);
        return r.json();
      })
      .then(function (respuesta) {
        if (numero !== pedidoActual) return;
        if (respuesta.clave) { pedirClave('Esa clave no es correcta.'); return; }
        if (!respuesta.ok) { aviso(respuesta.error || 'No se pudieron leer los pedidos.'); return; }
        datos = respuesta;
        guardar('ganadera-clave-pedidos', clave);
        aviso('');
        escucharRuta();
        escucharCambios();
        dibujar();
        mapaDelReparto();
      })
      .catch(function () {
        if (numero !== pedidoActual) return;
        aviso(datos ? 'Sin conexión: estás viendo lo de las ' + datos.actualizado + '.' : 'No se pudieron cargar los pedidos. Revisá la señal y tocá Actualizar.');
        if (!datos) $('po-resumen').textContent = '';
      })
      .then(function () {
        clearTimeout(corte);
        if (numero === pedidoActual) $('po-actualizar').disabled = false;
      });
  }

  // La oficina cambió algo en la planilla (pago, dirección, de dónde sale): se vuelve a leer en el momento.
  var dejarDeEscucharCambios = null, cambiosDe = '';
  function escucharCambios() {
    if (cambiosDe === datos.fecha) return;
    if (dejarDeEscucharCambios) dejarDeEscucharCambios();
    dejarDeEscucharCambios = null;
    cambiosDe = datos.fecha;
    try { dejarDeEscucharCambios = GanaderaSeguimiento.observarCambios(datos.fecha, function () { if (!document.hidden && clave) cargar(true); }); } catch (e) { cambiosDe = ''; }
  }

  function escucharRuta() {
    if (rutaDe === datos.fecha) return;
    if (dejarDeEscuchar) dejarDeEscuchar();
    ruta = null;
    rutaLeida = '';
    ordenPrevio = [];
    rutaDe = datos.fecha;
    try {
      dejarDeEscuchar = GanaderaSeguimiento.observar(datos.fecha, function (nueva, previo) {
        ruta = nueva;
        rutaLeida = rutaDe;
        ordenPrevio = previo;
        if (!datos || datos.fecha !== rutaDe) return;
        dibujar();
        mapaDelReparto();
      });
    } catch (e) { dejarDeEscuchar = null; }
  }

  // ---------- Ruta armada: el mapa con las tarjetas del día elegido y un botón ----------

  var marco = null;
  var firmaDelMapa = '';
  var mapaListo = null; // respuesta del mapa cuando terminó de dibujarse
  var panelRuta = null;

  function ajustarMarco() {
    var cuerpo = marco && marco.contentDocument && marco.contentDocument.body;
    if (cuerpo && cuerpo.offsetHeight) marco.style.height = cuerpo.offsetHeight + 'px';
  }

  function armarPanelRuta() {
    panelRuta = crear('div', 'rec');
    ['titulo', 'mapa', 'aviso', 'camionetas', 'empezar', 'navegar', 'nota'].forEach(function (nombre) {
      var etiqueta = nombre === 'empezar' ? 'button' : nombre === 'navegar' ? 'a' : 'div';
      panelRuta[nombre] = crear(etiqueta, 'rec-' + nombre);
      panelRuta.appendChild(panelRuta[nombre]);
    });
    panelRuta.empezar.type = 'button';
    panelRuta.empezar.className += ' primary';
    panelRuta.empezar.addEventListener('click', function () { empezar(); });
    panelRuta.navegar.target = '_blank';
    panelRuta.navegar.rel = 'noopener';
    panelRuta.navegar.textContent = 'Navegar a la próxima entrega';
    panelRuta.camionetas.appendChild(crear('p', '', '¿En qué camioneta vas?'));
    CAMIONETAS.forEach(function (patente) {
      var b = crear('button', 'po-chip', patente);
      b.type = 'button';
      b.setAttribute('data-patente', patente);
      b.addEventListener('click', function () { elegirCamioneta(patente); dibujarBoton(); });
      panelRuta.camionetas.appendChild(b);
    });
    $('route-app').appendChild(panelRuta);
  }

  // Se elige cada día; si la oficina ya la cargó en el panel, aparece marcada.
  function camionetaElegida() {
    var suya = null;
    try { suya = JSON.parse(leer('ganadera-camioneta-dia')); } catch (e) {}
    if (suya && suya.fecha === datos.fecha) return suya.patente;
    return (ruta && rutaDe === datos.fecha && ruta.vehiculoId) || '';
  }
  function elegirCamioneta(patente) { guardar('ganadera-camioneta-dia', JSON.stringify({ fecha: datos.fecha, patente: patente })); }

  function dibujarBoton() {
    if (!panelRuta || !datos) return;
    var iniciado = recorridoIniciado();
    var mio = iniciado && ruta.tomadaPor === window.driverDeviceId;
    var hoy = datos.fecha === hoyISO();
    panelRuta.titulo.textContent = fechaLarga(datos.fecha) + (local === 'Todos' ? '' : ' · ' + local);
    var sinUbicar = mapaListo && mapaListo.sinUbicar.length ? 'No encontré en el mapa: ' + mapaListo.sinUbicar.join(', ') + '.' : '';
    panelRuta.aviso.textContent = sinUbicar;
    panelRuta.aviso.hidden = !sinUbicar;
    var elegida = camionetaElegida();
    panelRuta.camionetas.hidden = !hoy || iniciado;
    Array.prototype.forEach.call(panelRuta.camionetas.querySelectorAll('button'), function (b) {
      var activa = b.getAttribute('data-patente') === elegida;
      b.classList.toggle('activo', activa);
      b.setAttribute('aria-pressed', String(activa));
    });
    panelRuta.empezar.hidden = mio;
    panelRuta.empezar.disabled = !hoy || iniciado || !elegida || !mapaListo || !mapaListo.cuantas;
    panelRuta.empezar.textContent = !hoy ? 'Se empieza el mismo día' : iniciado ? 'En curso en otro celular' : 'Empezar recorrido';

    var proxima = null;
    if (mio || (iniciado && miCamioneta())) {
      visiblesElegidos().some(function (p) {
        var r = enRuta(p);
        if (r && !estaEntregado(p) && r.destino) proxima = r.destino;
        return !!proxima;
      });
    }
    panelRuta.navegar.hidden = !proxima;
    if (proxima) panelRuta.navegar.href = 'https://www.google.com/maps/dir/?api=1&destination=' + proxima.lat + ',' + proxima.lng;

    var nota = panelRuta.nota;
    nota.textContent = '';
    if (mio) nota.appendChild(crear('p', '', 'Recorrido iniciado. Cada entrega se marca en Pedidos.'));
    var patente = iniciado && ruta.vehiculoId;
    if (patente) {
      var linea = crear('p', '', 'Camioneta ' + patente + ' · ');
      var cambiar = crear('button', 'rec-cambiar', 'cambiar');
      cambiar.type = 'button';
      cambiar.addEventListener('click', function () {
        var otra = CAMIONETAS[(CAMIONETAS.indexOf(patente) + 1) % CAMIONETAS.length];
        elegirCamioneta(otra);
        GanaderaSeguimiento.cambiarCamioneta(datos.fecha, otra).catch(function () { aviso('No se pudo cambiar la camioneta.'); });
      });
      linea.appendChild(cambiar);
      nota.appendChild(linea);
    }
  }

  async function empezar() {
    var camioneta = (recorridoIniciado() && ruta.vehiculoId) || camionetaElegida();
    if (!camioneta) return;
    var panel = marco && marco.contentWindow && marco.contentWindow.GanaderaPanel;
    if (!panel) return;
    panelRuta.empezar.hidden = false;
    panelRuta.empezar.disabled = true;
    panelRuta.empezar.textContent = 'Empezando…';
    try {
      var recorrido = panel.datosDeRuta();
      recorrido.camioneta = camioneta;
      recorrido.iniciar = window.driverDeviceId;
      recorrido.salida = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
      await enCola(function () { return GanaderaSeguimiento.publicar(recorrido); });
    } catch (e) {
      dibujarBoton();
      panelRuta.aviso.textContent = e.message || 'No se pudo empezar. Revisá la señal.';
      panelRuta.aviso.hidden = false;
    }
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== window.location.origin || !e.data || e.data.tipo !== 'mapa-listo') return;
    if (!marco || e.source !== marco.contentWindow || !datos || e.data.fecha !== datos.fecha) return;
    mapaListo = e.data;
    ajustarMarco();
    dibujarBoton();
    // Entró un pedido con el chofer ya en la calle: se suma solo al recorrido.
    // Se mira pedido por pedido: contar no alcanza, porque el mapa puede tener todavía uno que ya se entregó.
    var falta = visiblesElegidos().some(function (p) { var r = enRuta(p); return !estaEntregado(p) && !(r && r.enRecorrido) && (e.data.llaves || []).indexOf(llave(p)) >= 0; });
    if (recorridoIniciado() && ruta.tomadaPor === window.driverDeviceId && falta) empezar();
  });

  function mapaDelReparto() {
    var rutaVisible = $('tab-ruta').classList.contains('activo');
    // Las rutas hechas en "Armar ruta a mano" se siguen viendo como antes, solo el día de hoy.
    var aMano = $('driver-active-content').style.display === 'block' && (!datos || datos.fecha === hoyISO());
    $('route-app').classList.toggle('con-mapa', !aMano);
    if (panelRuta) panelRuta.hidden = aMano || !datos;
    if (aMano || !rutaVisible || !datos) return;
    if (!panelRuta) armarPanelRuta();

    var llaves = visiblesElegidos().filter(function (p) { return !estaEntregado(p); }).map(llave);
    var firma = datos.fecha + '|' + llaves.join('~');
    if (firma !== firmaDelMapa) {
      firmaDelMapa = firma;
      mapaListo = null;
      guardar('ganadera-ruta-chofer', JSON.stringify({ fecha: datos.fecha, llaves: llaves }));
      if (marco) marco.remove();
      marco = document.createElement('iframe');
      marco.className = 'mapa-reparto';
      marco.title = 'Mapa del recorrido';
      marco.addEventListener('load', function () {
        if (window.ResizeObserver && this.contentDocument) new ResizeObserver(ajustarMarco).observe(this.contentDocument.body);
        ajustarMarco();
      });
      marco.src = 'generar-pedido.html?chofer=1&fecha=' + datos.fecha;
      panelRuta.mapa.appendChild(marco);
    }
    dibujarBoton();
  }

  function verPestana(nombre) {
    var enPedidos = nombre !== 'ruta';
    $('orders-app').hidden = !enPedidos;
    $('route-app').hidden = enPedidos;
    $('tab-pedidos').classList.toggle('activo', enPedidos);
    $('tab-ruta').classList.toggle('activo', !enPedidos);
    $('tab-pedidos').setAttribute('aria-pressed', String(enPedidos));
    $('tab-ruta').setAttribute('aria-pressed', String(!enPedidos));
    $('order-id-label').textContent = enPedidos ? 'pedidos' : 'ruta';
    guardar('ganadera-pestana', enPedidos ? 'pedidos' : 'ruta');
    mapaDelReparto();
    // El mapa de la ruta se dibuja mal si estaba oculto: se vuelve a medir al mostrarlo.
    if (!enPedidos && window.driverMap) {
      window.driverMap.invalidateSize();
      window.driverRenderMap();
    }
  }

  $('driver-tabs').hidden = false;
  $('tab-pedidos').addEventListener('click', function () { verPestana('pedidos'); });
  $('tab-ruta').addEventListener('click', function () { verPestana('ruta'); });
  $('po-ir-a-empezar').addEventListener('click', function () { verPestana('ruta'); window.scrollTo(0, 0); });

  // Marca la pestaña de ruta cuando administración habilita una para hoy.
  var activa = $('driver-active-content');
  function marcarRuta() {
    $('tab-ruta').classList.toggle('con-ruta', activa.style.display === 'block');
    dibujarRecordatorio();
    mapaDelReparto();
  }
  new MutationObserver(marcarRuta).observe(activa, { attributes: true, attributeFilter: ['style'] });
  marcarRuta();

  $('po-ingreso').addEventListener('submit', function (evento) {
    evento.preventDefault();
    clave = $('po-clave').value.trim();
    $('po-clave').value = '';
    $('po-error').textContent = '';
    if (clave) cargar();
  });

  function elegirDia(nuevo) {
    modo = nuevo;
    datos = null;
    ['hoy', 'manana'].forEach(function (o) {
      $('po-dia-' + o).classList.toggle('activo', o === modo);
      $('po-dia-' + o).setAttribute('aria-pressed', String(o === modo));
    });
    $('po-cal').classList.toggle('activo', modo === 'otra');
    var corta = '';
    if (modo === 'otra') {
      corta = new Date(otraFecha + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '');
      corta = corta.charAt(0).toUpperCase() + corta.slice(1) + ' ' + otraFecha.slice(8) + '/' + otraFecha.slice(5, 7);
    }
    $('po-cal-texto').textContent = '📅 ' + (corta || 'Otra fecha');
    if (modo !== 'otra') $('po-calendario').value = '';
    aviso('');
    dibujar();
    cargar();
  }

  ['hoy', 'manana'].forEach(function (opcion) {
    $('po-dia-' + opcion).addEventListener('click', function () { elegirDia(opcion); });
  });

  var calendario = $('po-calendario');
  function ponerLimites() {
    var l = limites();
    calendario.min = l.desde;
    calendario.max = l.hasta;
  }
  calendario.addEventListener('pointerdown', ponerLimites);
  calendario.addEventListener('focus', ponerLimites);
  calendario.addEventListener('click', function () {
    ponerLimites();
    try { calendario.showPicker(); } catch (e) {}
  });
  calendario.addEventListener('change', function () {
    var valor = calendario.value;
    if (!valor) return;
    var l = limites();
    if (valor < l.desde || valor > l.hasta) {
      calendario.value = '';
      aviso('Se puede ver desde el lunes de esta semana hasta 7 días adelante.');
      return;
    }
    otraFecha = valor;
    elegirDia('otra');
  });
  ponerLimites();

  $('po-actualizar').addEventListener('click', function () { cargar(); });

  // Con el dedo: mantener apretada la tarjeta medio segundo y arrastrar, como un ícono del celular.
  if (window.Sortable) {
    Sortable.create($('po-lista'), {
      draggable: '.po-card[data-llave]', filter: '.po-flechas, .po-cuerpo a, .po-cuerpo summary, .po-entregar', preventOnFilter: false,
      delay: 500, delayOnTouchOnly: true, touchStartThreshold: 8,
      forceFallback: true, fallbackTolerance: 4, animation: 180,
      chosenClass: 'po-elegida', ghostClass: 'po-hueco',
      scroll: true, forceAutoScrollFallback: true, scrollSensitivity: 90, scrollSpeed: 14,
      onStart: function () { arrastrando = true; },
      onChoose: function () { if (navigator.vibrate) navigator.vibrate(40); },
      onEnd: function (e) {
        soltadoEn = Date.now();
        arrastrando = false;
        if (e.oldIndex !== e.newIndex) aplicarOrden(llavesEnPantalla());
        else if (faltaDibujar) dibujar();
        faltaDibujar = false;
      }
    });
    $('po-lista').addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  // Se actualiza cada vez que alguien entra: al abrir la app y al volver a ella.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && clave) cargar(true);
  });
  window.addEventListener('online', function () { if (!document.hidden && clave) cargar(true); });
  // Y mientras está abierta, cada tanto, para ver los cambios que hace la oficina (por ejemplo, un pago).
  setInterval(function () { if (!document.hidden && clave) cargar(true); }, 60000);

  verPestana(leer('ganadera-pestana'));
  cargar();
})();
