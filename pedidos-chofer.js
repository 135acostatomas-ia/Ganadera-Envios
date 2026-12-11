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

  function tarjeta(pedido) {
    var estado = pedido.entregado ? 'Entregado' : 'Pendiente';
    var card = crear('article', 'po-card' + (pedido.entregado ? ' entregado' : ''));

    var cabeza = crear('div', 'po-head');
    cabeza.appendChild(crear('h2', '', pedido.cliente || 'Sin nombre'));
    cabeza.appendChild(crear('span', 'po-estado' + (pedido.entregado ? ' ok' : ''), estado));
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

    var pago = crear('div', 'po-pago');
    pago.appendChild(crear('span', '', pedido.pago || 'Pago sin cargar'));
    if (pedido.importe) pago.appendChild(crear('b', '', pedido.importe));
    card.appendChild(pago);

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
    return card;
  }

  function fechaLarga(iso) {
    var partes = iso.split('-').map(Number);
    var texto = new Date(partes[0], partes[1] - 1, partes[2]).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }

  function dibujar() {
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

    var visibles = datos.pedidos.filter(function (p) { return elegido === 'Todos' || localesDe(p).indexOf(elegido) !== -1; });
    var entregados = visibles.filter(function (p) { return p.entregado; }).length;
    var pendientes = visibles.length - entregados;
    $('po-resumen').textContent = pendientes + (pendientes === 1 ? ' pendiente · ' : ' pendientes · ') + entregados + (entregados === 1 ? ' entregado' : ' entregados') + ' · actualizado ' + datos.actualizado;

    visibles.forEach(function (p) { lista.appendChild(tarjeta(p)); });
    if (!visibles.length) lista.appendChild(crear('p', 'po-vacio', elegido === 'Todos' ? 'No hay pedidos cargados para este día.' : 'No hay pedidos para retirar en ' + elegido + ' este día.'));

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

  function cargar() {
    if (!clave) { pedirClave(); return; }
    var numero = ++pedidoActual;
    var control = new AbortController();
    var corte = setTimeout(function () { control.abort(); }, 20000);
    $('po-ingreso').hidden = true;
    $('po-contenido').hidden = false;
    $('po-actualizar').disabled = true;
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
        dibujar();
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

  // Sin ruta armada a mano, la pestaña muestra el mapa y el orden recomendado de los pedidos de la planilla.
  var marco = null;
  function ajustarMarco() {
    var cuerpo = marco && marco.contentDocument && marco.contentDocument.body;
    if (cuerpo && cuerpo.offsetHeight) marco.style.height = cuerpo.offsetHeight + 'px';
  }
  function mapaDelReparto() {
    var rutaVisible = $('tab-ruta').classList.contains('activo');
    var sinRutaAMano = $('driver-active-content').style.display !== 'block';
    $('route-app').classList.toggle('con-mapa', sinRutaAMano);
    if (marco) marco.hidden = !sinRutaAMano;
    if (marco || !rutaVisible || !sinRutaAMano) return;
    marco = document.createElement('iframe');
    marco.className = 'mapa-reparto';
    marco.title = 'Mapa del reparto';
    marco.addEventListener('load', function () {
      if (window.ResizeObserver && marco.contentDocument) new ResizeObserver(ajustarMarco).observe(marco.contentDocument.body);
      ajustarMarco();
    });
    marco.src = 'generar-pedido.html?chofer=1';
    $('route-app').appendChild(marco);
  }

  function verPestana(nombre) {
    var enPedidos = nombre !== 'ruta';
    $('orders-app').hidden = !enPedidos;
    $('route-app').hidden = enPedidos;
    $('tab-pedidos').classList.toggle('activo', enPedidos);
    $('tab-ruta').classList.toggle('activo', !enPedidos);
    $('tab-pedidos').setAttribute('aria-pressed', String(enPedidos));
    $('tab-ruta').setAttribute('aria-pressed', String(!enPedidos));
    $('order-id-label').textContent = enPedidos ? 'pedidos' : 'ruta de hoy';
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

  // Marca la pestaña de ruta cuando administración habilita una para hoy.
  var activa = $('driver-active-content');
  function marcarRuta() {
    $('tab-ruta').classList.toggle('con-ruta', activa.style.display === 'block');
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

  $('po-actualizar').addEventListener('click', cargar);

  // Se actualiza cada vez que alguien entra: al abrir la app y al volver a ella.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && clave && !$('orders-app').hidden) cargar();
  });

  verPestana(leer('ganadera-pestana'));
  cargar();
})();
