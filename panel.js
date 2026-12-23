// Panel de reparto: lee los pedidos de la planilla (vía n8n), los ubica en el mapa
// y recomienda el orden de entrega y el punto de retiro. No modifica la planilla.
(function () {
  'use strict';

  var API = 'https://n8n.marcostudio.link/webhook/ganadera-envios-pedidos';
  var API_EDITAR = 'https://n8n.marcostudio.link/webhook/ganadera-envios-editar';
  var API_CAMIONETAS = 'https://n8n.marcostudio.link/webhook/ganadera-envios-camionetas';
  var ZONA_HORARIA = 'America/Argentina/Buenos_Aires';
  var RETIROS = {
    talar: { nombre: 'Talar', marca: 'T', direccion: 'Yrigoyen 1815, El Talar', lat: -34.46729, lng: -58.64765 },
    brown: { nombre: 'Brown', marca: 'B', direccion: 'Alte. Brown 2905, Villa Ballester', lat: -34.55087, lng: -58.55666 }
  };
  var MIN_RETIRO = 10;
  var MARGEN_MAPA = { paddingTopLeft: [50, 44], paddingBottomRight: [50, 30] }; // lugar para el cartel de la camioneta

  var estado = { clave: leer('ganadera-clave-pedidos'), modo: 'hoy', fecha: '', filtro: 'todos', datos: null, plan: null };
  var ubicaciones = leerJSON('ganadera-ubicaciones') || {};
  var turnoCarga = 0, turnoPlan = 0; // van separados: redibujar no tiene que descartar una lectura de la planilla
  var esChofer = /(^| )chofer( |$)/.test(document.documentElement.className);
  var mapa = null;
  var capa = null;
  var capaCamionetas = null;
  var capaVista = null;
  var camionetas = [];
  var errorGPS = false;
  var consultandoGPS = false;
  var pendienteRedibujar = false;

  function $(id) { return document.getElementById(id); }
  function leer(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sin almacenamiento */ } }
  function leerJSON(k) { try { return JSON.parse(leer(k)); } catch (e) { return null; } }
  function crear(tag, clase, texto) {
    var el = document.createElement(tag);
    if (clase) el.className = clase;
    if (texto != null) el.textContent = texto;
    return el;
  }
  function enlace(clase, texto, url) {
    var a = crear('a', clase, texto);
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }
  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function fechaISO(dias) {
    var hoy = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA }).format(new Date());
    var d = new Date(hoy + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
  }
  function lunesDeLaSemana() {
    var dia = new Date(fechaISO(0) + 'T12:00:00Z').getUTCDay();
    return fechaISO(-((dia + 6) % 7));
  }
  function hhmm(min) {
    var m = Math.round(min);
    return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }
  function km(metros) { return Math.round(metros / 1000); }

  // ---------- Interpretación de los datos de la planilla ----------

  function puntosDeSalida(saleDe) {
    var s = norm(saleDe);
    var lista = [];
    if (s.indexOf('talar') >= 0) lista.push('talar');
    if (s.indexOf('brown') >= 0) lista.push('brown');
    // Un error de tipeo (BOWN, BROWM, TALR) se entiende igual.
    s.split(' ').forEach(function (palabra) {
      if (palabra.length < 3) return;
      if (lista.indexOf('talar') < 0 && distancia(palabra, 'talar') <= 1) lista.push('talar');
      if (lista.indexOf('brown') < 0 && distancia(palabra, 'brown') <= 1) lista.push('brown');
    });
    return lista;
  }

  function distancia(a, b) {
    var fila = [];
    for (var j = 0; j <= b.length; j++) fila.push(j);
    for (var i = 1; i <= a.length; i++) {
      var anterior = fila[0];
      fila[0] = i;
      for (var k = 1; k <= b.length; k++) {
        var temp = fila[k];
        fila[k] = Math.min(fila[k] + 1, fila[k - 1] + 1, anterior + (a[i - 1] === b[k - 1] ? 0 : 1));
        anterior = temp;
      }
    }
    return fila[b.length];
  }

  function franjaHoraria(pedido) {
    var s = norm(pedido.franja + ' . ' + pedido.observaciones);
    var H = '(\\d{1,2})(?:[:.](\\d{2}))?';
    function min(h, m) {
      h = Number(h);
      if (h < 7) h += 12;
      return h > 23 ? null : h * 60 + Number(m || 0);
    }
    var desde = null, hasta = null, r;
    r = s.match(new RegExp('\\bde (?:las )?' + H + ' (?:hs? )?a (?:las )?' + H)) || norm(pedido.franja).match(new RegExp('^' + H + ' a ' + H));
    if (r) { desde = min(r[1], r[2]); hasta = min(r[3], r[4]); }
    if (hasta == null) {
      r = s.match(new RegExp('(?:hasta|antes de|a mas tardar)(?: las| la)? ' + H)) || s.match(new RegExp(H + ' ?(?:hrs?|hs?)? o antes'));
      if (r) hasta = min(r[1], r[2]);
    }
    if (desde == null) {
      r = s.match(new RegExp('(?:a partir|despues|desde)(?: de)?(?: las| la)? ' + H));
      if (r) desde = min(r[1], r[2]);
    }
    if (desde == null && hasta == null) {
      var f = norm(pedido.franja);
      if (/a la manana|por la manana|temprano/.test(f)) hasta = 13 * 60;
      else if (/a la tarde|por la tarde/.test(f)) desde = 14 * 60;
    }
    return { desde: desde, hasta: hasta };
  }

  function formaDePago(pedido) {
    var p = norm(pedido.pago);
    var o = norm(pedido.observaciones);
    if (/efectivo|efvo|paga al recibir/.test(p) || /(paga|abona)\w* (en )?(efectivo|efvo)/.test(o)) return 'efectivo';
    if (!p) return 'falta';
    if (/cta|cuenta corriente/.test(p)) return 'ctacte';
    if (p === 'regalo') return 'regalo';
    return 'medio';
  }

  // Métodos que se eligen en el panel. Dicen cómo se paga; que ya pagó se confirma aparte.
  var METODOS = [
    { texto: 'Transferencia', valor: 'TRANSFERENCIA' },
    { texto: 'Crédito', valor: 'CRÉDITO' },
    { texto: 'Débito', valor: 'DÉBITO' },
    { texto: 'Efectivo', valor: 'EFECTIVO' },
    { texto: 'QR', valor: 'QR' },
    { texto: 'Link de pago', valor: 'LINK DE PAGO' },
    { texto: 'Cuenta corriente', valor: 'CTA CTE' },
    { texto: 'Regalo', valor: 'REGALO' }
  ];

  // "PAGO POR TRANSFERENCIA" → "TRANSFERENCIA", para que no se lea "pagó".
  function sinPagoPor(texto) {
    return String(texto || '').trim().replace(/^pag(?:o|ó|a)\s+(?:por|con|x|en)\s+/i, '');
  }

  // El método de la lista que corresponde a lo escrito en la planilla, o null si es otra cosa.
  function metodoDe(texto) {
    var m = norm(sinPagoPor(texto)).replace(/\.$/, '');
    if (m === 'link') m = 'link de pago';
    else if (/^(abona en )?efvo$/.test(m)) m = 'efectivo';
    else if (/^(cta\.? ?cte|cuenta corriente)$/.test(m)) m = 'cta cte';
    return METODOS.filter(function (x) { return norm(x.valor) === m; })[0] || null;
  }

  // Hasta que n8n mande el dato (columna "Cobro confirmado"), no se ofrece confirmar.
  function sePuedeConfirmar(pedido) { return pedido.pagoConfirmado !== undefined && formaDePago(pedido) === 'medio'; }
  function pagoConfirmado(pedido) { return formaDePago(pedido) === 'medio' && /^si\b/.test(norm(pedido.pagoConfirmado)); }

  // Si cambia el método, la confirmación anterior ya no vale.
  function conConfirmacion(pedido, cambios) {
    if (cambios.pago === undefined || !pedido.pagoConfirmado) return cambios;
    var antes = metodoDe(pedido.pago), ahora = metodoDe(cambios.pago);
    if (antes && ahora ? antes !== ahora : norm(pedido.pago) !== norm(cambios.pago)) cambios.pagoConfirmado = '';
    return cambios;
  }

  function importe(texto) {
    var s = String(texto || '').replace(/[^0-9.,]/g, '');
    if (!s) return 0;
    var m = s.match(/[.,](\d{1,2})$/);
    var entero = (m ? s.slice(0, m.index) : s).replace(/[.,]/g, '');
    return Number(entero + (m ? '.' + m[1] : '')) || 0;
  }
  function pesos(n) { return '$ ' + Math.round(n).toLocaleString('es-AR'); }

  // ---------- Ubicación en el mapa ----------

  function calleYAltura(direccion) {
    var s = String(direccion || '').replace(/\s+/g, ' ').replace(/\([^)]*\)/g, ' ').trim();
    [['sgo', 'Santiago'], ['pje', 'Pasaje'], ['av', 'Avenida'], ['tte', 'Teniente'], ['cnel', 'Coronel'], ['gral', 'General']]
      .forEach(function (par) { s = s.replace(new RegExp('\\b' + par[0] + '\\b\\.?', 'i'), par[1]); });
    var m = s.match(/^(calle \d+\D{0,4}\d{1,5}|.*?[a-záéíóúñ.]\s*\d{1,5})\b(.*)$/i);
    if (!m) return { calle: s, resto: '' };
    var resto = m[2].replace(/\b(entre|esq|esquina|e\/|piso|depto|dpto|dto|pb|torre|lote|timbre|casa|local|y )\b.*$/i, '')
      .replace(/\d+\s*[°º].*$/, '').replace(/[^a-záéíóúñ ]/gi, ' ').replace(/\s+/g, ' ').trim();
    return { calle: m[1], resto: resto.length >= 4 ? resto : '' };
  }

  function localidadDe(pedido, resto) {
    if (pedido.localidad) return pedido.localidad;
    var m = String(pedido.observaciones || '').match(/localidad:\s*([^.,\n]+)/i);
    if (m) return m[1].trim();
    if (resto) return resto;
    var zona = String(pedido.zona || '').trim();
    return /^zona|^retira/i.test(zona) ? '' : zona;
  }

  function claveUbicacion(pedido) { return norm(pedido.direccion + '|' + pedido.localidad + '|' + pedido.zona); }

  // Ningún pedido a internet queda colgado: pasado ese tiempo se corta y se sigue.
  function conLimite(ms) { var c = new AbortController(); setTimeout(function () { c.abort(); }, ms); return c.signal; }

  function esperar(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // Con "lugar" solo se acepta un resultado que esté en esa localidad o partido (así "Libertad 310, Escobar"
  // no cae en una calle llamada Escobar de otro partido).
  function estaEnLugar(resultado, lugar) {
    var a = resultado.address || {};
    var buscado = norm(lugar).replace(/^(partido de|ciudad de) /, '');
    return ['city', 'town', 'village', 'suburb', 'neighbourhood', 'city_district', 'quarter', 'hamlet', 'municipality', 'county', 'state_district']
      .some(function (k) { return a[k] && norm(a[k]).indexOf(buscado) >= 0; });
  }

  function buscarEnMapa(consulta, lugar) {
    var url = 'https://nominatim.openstreetmap.org/search?format=json&limit=' + (lugar ? 4 : 1) + '&countrycodes=ar&bounded=1' +
      (lugar ? '&addressdetails=1' : '') + '&viewbox=-59.35,-33.95,-57.80,-35.15&q=' + encodeURIComponent(consulta);
    return fetch(url, { headers: { 'Accept-Language': 'es' }, signal: conLimite(8000) })
      .then(function (r) { if (!r.ok) throw new Error('mapa'); return r.json(); })
      .then(function (lista) {
        var r = lugar ? lista.filter(function (x) { return estaEnLugar(x, lugar); })[0] : lista[0];
        return r ? { lat: Number(r.lat), lng: Number(r.lon) } : null;
      });
  }

  // "Pje. Tte. Coronel Casimiro Recuero" no aparece así en el mapa: se prueba también sin los títulos.
  function sinTitulos(calle) {
    return calle.replace(/\b(pasaje|pje|avenida|av|teniente|tte|coronel|cnel|general|gral|doctor|dr|capit[aá]n|almirante|alte|sargento|sgto|presidente|pres|ingeniero|ing|brigadier|brig)\b\.?/gi, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  // Buscador oficial de direcciones argentinas: tolera nombres mal escritos.
  function buscarEnGeoref(calle, localidad) {
    var caba = /^(caba|capital( federal)?|ciudad aut[oó]noma de buenos aires)$/i.test(localidad);
    var url = 'https://apis.datos.gob.ar/georef/api/direcciones?max=1&direccion=' + encodeURIComponent(calle) +
      (caba ? '&provincia=02' : '&provincia=06&localidad=' + encodeURIComponent(localidad));
    return fetch(url, { signal: conLimite(8000) })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var u = d && d.direcciones && d.direcciones[0] && d.direcciones[0].ubicacion;
        if (!u || !(u.lat > -35.15 && u.lat < -33.95 && u.lon > -59.35 && u.lon < -57.80)) return null;
        return { lat: u.lat, lng: u.lon };
      })
      .catch(function () { return null; });
  }

  // Barrios de la Ciudad de Buenos Aires. Varios nombres se repiten en el Gran Buenos Aires
  // (por ejemplo "Villa Urquiza" también es un barrio de Monte Chingolo, en Lanús).
  // Si la zona del pedido es uno de estos barrios, se busca solo dentro de la Ciudad.
  var BARRIOS_CABA = ['agronomia', 'almagro', 'balvanera', 'barracas', 'belgrano', 'boca', 'la boca', 'boedo', 'caballito', 'chacarita', 'coghlan', 'colegiales', 'constitucion', 'flores', 'floresta', 'la paternal', 'paternal', 'liniers', 'mataderos', 'monte castro', 'montserrat', 'nueva pompeya', 'pompeya', 'nunez', 'palermo', 'parque avellaneda', 'parque chacabuco', 'parque chas', 'parque patricios', 'puerto madero', 'recoleta', 'retiro', 'saavedra', 'san cristobal', 'san nicolas', 'san telmo', 'velez sarsfield', 'versalles', 'villa crespo', 'villa del parque', 'villa devoto', 'villa general mitre', 'villa lugano', 'villa luro', 'villa ortuzar', 'villa pueyrredon', 'villa real', 'villa riachuelo', 'villa santa rita', 'villa soldati', 'villa urquiza', 'capital', 'capital federal', 'caba', 'ciudad autonoma de buenos aires'];
  function esCaba(localidad) { return BARRIOS_CABA.indexOf(norm(localidad)) >= 0; }
  function enCaba(p) { return !!p && p.lat > -34.706 && p.lat < -34.526 && p.lng > -58.531 && p.lng < -58.335; }
  // Una sola vez: se descartan las ubicaciones que el buscador había guardado antes de esta corrección
  // (algunas caían en otro barrio o partido con el mismo nombre). Las que se marcaron a mano en el mapa se conservan.
  if (leer('ganadera-ubicaciones-version') !== '3') {
    Object.keys(ubicaciones).forEach(function (k) { if ('aprox' in ubicaciones[k]) delete ubicaciones[k]; });
    guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
    guardar('ganadera-ubicaciones-version', '3');
  }

  async function buscarDireccion(calle, localidad) {
    if (/^caba$/i.test(localidad)) localidad = 'Ciudad Autónoma de Buenos Aires';
    if (esCaba(localidad)) {
      var variantesCaba = [calle];
      var cortaCaba = sinTitulos(calle);
      if (cortaCaba !== calle && /[a-záéíóúñ]{3}/i.test(cortaCaba)) variantesCaba.push(cortaCaba);
      var puntoCaba = null;
      for (var c = 0; c < variantesCaba.length && !puntoCaba; c++) {
        await esperar(1100);
        puntoCaba = await buscarEnMapa(variantesCaba[c] + ', Ciudad Autónoma de Buenos Aires');
        if (!enCaba(puntoCaba)) puntoCaba = null;
      }
      for (var d = variantesCaba.length - 1; d >= 0 && !puntoCaba; d--) {
        puntoCaba = await buscarEnGeoref(variantesCaba[d], 'CABA');
        if (!enCaba(puntoCaba)) puntoCaba = null;
      }
      if (puntoCaba) { puntoCaba.aprox = false; return puntoCaba; }
      localidad = ''; // no se arriesga con otro barrio del mismo nombre: queda "verificá la ubicación"
    }
    var corta = sinTitulos(calle);
    var variantes = [calle];
    if (corta !== calle && /[a-záéíóúñ]{3}/i.test(corta)) variantes.push(corta);
    var punto = null;
    async function enMapa(consulta, lugar) {
      await esperar(1100); // el buscador de mapas admite una consulta por segundo
      return buscarEnMapa(consulta, lugar);
    }
    if (localidad) {
      for (var i = 0; i < variantes.length && !punto; i++) punto = await enMapa(variantes[i] + ', ' + localidad, localidad);
      for (var j = variantes.length - 1; j >= 0 && !punto; j--) punto = await buscarEnGeoref(variantes[j], localidad);
      if (punto) { punto.aprox = false; return punto; }
    }
    for (var k = 0; k < variantes.length && !punto; k++) punto = await enMapa(variantes[k]);
    // Calles con el mismo nombre hay en la Ciudad y en el Gran Buenos Aires: si el pedido es de una localidad
    // del Gran Buenos Aires, no se da por buena una calle de la Ciudad (queda "no encuentro", para corregirla).
    if (punto && localidad && !esCaba(localidad) && enCaba(punto)) punto = null;
    if (punto) punto.aprox = true;
    return punto;
  }

  async function ubicar(pedido) {
    var clave = claveUbicacion(pedido);
    if (ubicaciones[clave]) return ubicaciones[clave];
    var partes = calleYAltura(pedido.direccion);
    var punto = await buscarDireccion(partes.calle, localidadDe(pedido, partes.resto));
    if (punto) {
      ubicaciones[clave] = punto;
      guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
    }
    return punto;
  }

  // ---------- Distancias y orden recomendado ----------

  function lineaRecta(a, b) {
    var rad = Math.PI / 180;
    var x = Math.sin((b.lat - a.lat) * rad / 2);
    var y = Math.sin((b.lng - a.lng) * rad / 2);
    return 12742000 * Math.asin(Math.sqrt(x * x + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * y * y));
  }

  async function matriz(puntos) {
    try {
      var coords = puntos.map(function (p) { return p.lng + ',' + p.lat; }).join(';');
      var r = await fetch('https://router.project-osrm.org/table/v1/driving/' + coords + '?annotations=duration,distance', { signal: conLimite(8000) });
      var d = await r.json();
      if (d.code !== 'Ok') throw new Error('rutas');
      return { min: d.durations.map(function (f) { return f.map(function (s) { return s / 60; }); }), m: d.distances, estimada: false };
    } catch (e) {
      var m = puntos.map(function (a) { return puntos.map(function (b) { return lineaRecta(a, b) * 1.35; }); });
      return { min: m.map(function (f) { return f.map(function (v) { return v / 25000 * 60; }); }), m: m, estimada: true };
    }
  }

  // paradas: {tipo:'retiro'|'entrega', nodo, necesita:[claves], franja}
  function recorrer(orden, tabla, salida, minEntrega) {
    var reloj = salida, previo = null, tarde = 0, metros = 0, retirados = {}, horas = [];
    for (var i = 0; i < orden.length; i++) {
      var p = orden[i];
      if (p.tipo === 'entrega' && p.necesita.some(function (n) { return !retirados[n]; })) return null;
      if (previo) { reloj += tabla.min[previo.nodo][p.nodo]; metros += tabla.m[previo.nodo][p.nodo]; }
      var llegada = reloj;
      if (p.franja && p.franja.desde != null && llegada < p.franja.desde) llegada = p.franja.desde;
      if (p.franja && p.franja.hasta != null && llegada > p.franja.hasta) tarde += llegada - p.franja.hasta;
      horas.push(llegada);
      reloj = llegada + (p.tipo === 'retiro' ? MIN_RETIRO : minEntrega);
      if (p.tipo === 'retiro') retirados[p.punto] = true;
      previo = p;
    }
    return { horas: horas, fin: reloj, metros: metros, costo: reloj + tarde * 20 + metros / 2000 };
  }

  function mejorOrden(retiros, entregas, tabla, salida, minEntrega) {
    var orden = retiros.slice();
    var pendientes = entregas.slice().sort(function (a, b) {
      return (a.franja.hasta == null ? 9999 : a.franja.hasta) - (b.franja.hasta == null ? 9999 : b.franja.hasta);
    });
    pendientes.forEach(function (entrega) {
      var mejor = null;
      for (var i = 0; i <= orden.length; i++) {
        var prueba = orden.slice(0, i).concat([entrega], orden.slice(i));
        var r = recorrer(prueba, tabla, salida, minEntrega);
        if (r && (!mejor || r.costo < mejor.costo)) mejor = { orden: prueba, costo: r.costo };
      }
      orden = mejor.orden;
    });
    var actual = recorrer(orden, tabla, salida, minEntrega);
    var mejoro = true;
    while (mejoro && actual) {
      mejoro = false;
      for (var a = 0; a < orden.length; a++) {
        for (var b = 0; b < orden.length; b++) {
          if (a === b) continue;
          var prueba = orden.slice();
          prueba.splice(b, 0, prueba.splice(a, 1)[0]);
          var r = recorrer(prueba, tabla, salida, minEntrega);
          if (r && r.costo < actual.costo - 0.01) { orden = prueba; actual = r; mejoro = true; }
        }
      }
    }
    return { orden: orden, resultado: actual };
  }

  async function planificar(pedidos) {
    // Lo que el chofer ya entregó (o se dio por entregado desde la oficina) figura así también en este panel.
    if (!esChofer && ordenDelChofer && estado.datos && ordenDelChofer.fecha === estado.datos.fecha) {
      pedidos.forEach(function (p) { if (ordenDelChofer.entregados[GanaderaSeguimiento.llave(p)]) p.entregado = true; });
    }
    // Lo cancelado desde el panel no entra en la ruta ni en las cuentas; se sigue viendo, en gris.
    pedidos.forEach(function (p) { p.cancelado = !p.entregado && !esChofer && !!(ordenDelChofer && estado.datos && ordenDelChofer.fecha === estado.datos.fecha && ordenDelChofer.cancelados[GanaderaSeguimiento.llave(p)]); });
    var claves = ['talar', 'brown'];
    var puntos = claves.map(function (c) { return RETIROS[c]; });
    var items = pedidos.map(function (pedido) {
      var item = { pedido: pedido, punto: ubicaciones[claveUbicacion(pedido)] || null, necesita: puntosDeSalida(pedido.saleDe), franja: franjaHoraria(pedido), nodo: null };
      if (item.punto) { item.nodo = puntos.length; puntos.push(item.punto); }
      return item;
    });
    var tabla = await matriz(puntos);
    // De dónde sale cada pedido lo decide la planilla (según el stock), nunca la distancia:
    // si falta "Sale de", el pedido no se asigna a ningún retiro y se marca para completar.
    items.forEach(function (item) {
      item.sinSalida = !item.necesita.length;
      item.salida = item.necesita;
    });

    // En el celular del chofer el recorrido son sus tarjetas, en el orden en que las dejó.
    var suyas = esChofer ? listaDelChofer() : null;
    var visibles = suyas
      ? items.filter(function (i) { return suyas.indexOf(GanaderaSeguimiento.llave(i.pedido)) >= 0; })
        .sort(function (a, b) { return suyas.indexOf(GanaderaSeguimiento.llave(a.pedido)) - suyas.indexOf(GanaderaSeguimiento.llave(b.pedido)); })
      : items.filter(function (i) { return estado.filtro === 'todos' || i.salida.indexOf(estado.filtro) >= 0; });
    var entregas = visibles.filter(function (i) { return !i.pedido.entregado && !i.pedido.cancelado && i.nodo != null; }).map(function (i) {
      var necesita = estado.filtro === 'todos' ? i.salida : [estado.filtro];
      return { tipo: 'entrega', item: i, nodo: i.nodo, necesita: necesita, franja: i.franja };
    });
    // En la oficina, si el chofer ya armó o cambió su recorrido, se muestra ese mismo orden.
    var delChofer = !esChofer && ordenDelChofer && ordenDelChofer.fecha === (estado.datos && estado.datos.fecha) && Object.keys(ordenDelChofer.orden).length ? ordenDelChofer.orden : null;
    if (delChofer) {
      var sinPuesto = function (e) { var n = delChofer[GanaderaSeguimiento.llave(e.item.pedido)]; return n >= 0 ? n : 100000; };
      entregas.sort(function (a, b) { return sinPuesto(a) - sinPuesto(b); });
    }
    var usados = {};
    entregas.forEach(function (e) { e.necesita.forEach(function (n) { usados[n] = true; }); });
    var retiros = claves.filter(function (c) { return usados[c]; }).map(function (c) {
      return { tipo: 'retiro', punto: c, nodo: claves.indexOf(c) };
    });
    var h = ($('salida').value || '09:00').split(':');
    var salida = Number(h[0]) * 60 + Number(h[1]);
    var minEntrega = Math.min(60, Math.max(1, Number($('minutos').value) || 10));
    var mejor;
    if (suyas || delChofer) {
      var enOrden = [], pasados = {};
      entregas.forEach(function (e) {
        e.necesita.forEach(function (n) {
          if (!pasados[n]) { pasados[n] = true; enOrden.push({ tipo: 'retiro', punto: n, nodo: claves.indexOf(n) }); }
        });
        enOrden.push(e);
      });
      mejor = { orden: enOrden, resultado: recorrer(enOrden, tabla, salida, minEntrega) };
    } else mejor = mejorOrden(retiros, entregas, tabla, salida, minEntrega);

    var numero = 0;
    var paradas = mejor.orden.map(function (p, i) {
      var parada = { tipo: p.tipo, punto: p.punto, item: p.item, hora: mejor.resultado.horas[i] };
      if (p.tipo === 'entrega') {
        parada.numero = ++numero;
        p.item.numero = parada.numero;
        p.item.llegada = parada.hora;
        p.item.tarde = p.item.franja.hasta != null && parada.hora > p.item.franja.hasta;
      }
      return parada;
    });
    return { delChofer: !!delChofer && ordenDelChofer.deChofer, items: visibles, paradas: paradas, metros: mejor.resultado.metros, salida: salida, fin: mejor.resultado.fin, estimada: tabla.estimada };
  }

  // Orden de la ruta del día tal como la tiene el chofer (se actualiza solo cuando él mueve las tarjetas).
  var ordenDelChofer = null, dejarDeEscucharRuta = null, rutaEscuchada = '';
  function escucharOrdenDelChofer(fecha) {
    if (esChofer || rutaEscuchada === fecha) return;
    if (dejarDeEscucharRuta) { dejarDeEscucharRuta(); dejarDeEscucharRuta = null; }
    rutaEscuchada = fecha;
    ordenDelChofer = null;
    try {
      dejarDeEscucharRuta = GanaderaSeguimiento.observar(fecha, function (ruta, ordenPrevio) {
        var empezada = !!ruta && (ruta.estadoRuta === 'en_curso' || ruta.estadoRuta === 'completada');
        var deChofer = empezada || ordenPrevio.length > 0;
        var orden = {}, entregados = {}, camionetas = {}, horas = {}, problemas = {}, cancelados = {}, enCurso = false;
        if (ruta) {
          enCurso = ruta.estadoRuta === 'en_curso';
          Object.keys(ruta.pedidos).forEach(function (k) {
            if (ruta.pedidos[k].horaEntrega) horas[k] = ruta.pedidos[k].horaEntrega;
            if (ruta.pedidos[k].problema) problemas[k] = ruta.pedidos[k].problema;
            if (ruta.pedidos[k].cancelado) cancelados[k] = ruta.pedidos[k].horaCancelado || 1;
          });
          Object.keys(ruta.pedidos).forEach(function (k) { if (ruta.pedidos[k].entregado) entregados[k] = true; });
          var puesto = {};
          ruta.paradas.forEach(function (s, i) { puesto[s.pedidoId] = i; });
          Object.keys(ruta.pedidos).forEach(function (k) { if (puesto[ruta.pedidos[k].id] >= 0) orden[k] = puesto[ruta.pedidos[k].id]; });
          // Qué camioneta lleva cada pedido: la de la ruta, salvo los que otro chofer tomó.
          Object.keys(ruta.pedidos).forEach(function (k) { camionetas[k] = (ruta.camionetas || {})[ruta.pedidos[k].id] || ruta.vehiculoId || ''; });
        }
        // Antes de empezar vale el orden que el chofer va dejando en su celular; después, el de la ruta.
        if (!empezada && ordenPrevio.length) {
          orden = {};
          ordenPrevio.forEach(function (k, i) { orden[k] = i; });
        }
        var antes = JSON.stringify(ordenDelChofer && [ordenDelChofer.orden, ordenDelChofer.entregados, ordenDelChofer.camionetas, ordenDelChofer.horas, ordenDelChofer.problemas, ordenDelChofer.enCurso, ordenDelChofer.cancelados, ordenDelChofer.deChofer]), ahora = JSON.stringify([orden, entregados, camionetas, horas, problemas, enCurso, cancelados, deChofer]);
        ordenDelChofer = { fecha: fecha, orden: orden, entregados: entregados, camionetas: camionetas, horas: horas, problemas: problemas, enCurso: enCurso, cancelados: cancelados, deChofer: deChofer };
        if (antes !== ahora && estado.datos && estado.datos.fecha === fecha) recalcular();
      });
    } catch (e) { dejarDeEscucharRuta = null; rutaEscuchada = ''; }
    setTimeout(actualizarLlegadas, 2000);
  }

  // Cuándo estuvo la camioneta en la puerta de cada pedido (lo anota el proceso del GPS). Solo tiene sentido hoy.
  var llegadas = { fecha: '', porLlave: {} };
  function actualizarLlegadas() {
    if (esChofer || !estado.datos || estado.datos.fecha !== fechaISO(0) || document.hidden) return;
    var fecha = estado.datos.fecha;
    try {
      GanaderaSeguimiento.leerCerca(fecha).then(function (porLlave) {
        var antes = JSON.stringify(llegadas.porLlave);
        llegadas = { fecha: fecha, porLlave: porLlave };
        if (antes !== JSON.stringify(porLlave) && estado.datos && estado.datos.fecha === fecha) recalcular();
      }).catch(function () {});
    } catch (e) {}
  }
  setInterval(actualizarLlegadas, 60000);

  // "Camioneta en la puerta 10:12 a 10:19 (más cerca: 35 m)" o "pasó a 180 m a las 10:12".
  function horaCorta(t) {
    return new Date(t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' });
  }

  var MOTIVOS_PROBLEMA = ['No estaba el cliente', 'Dirección mal', 'Reprogramar para otro día', 'Rechazó el pedido', 'Faltó mercadería'];

  // Estado que se ve arriba a la derecha de la tarjeta: Pendiente, En camino, Cerca, Entregado o Problema.
  function estadoDe(p) {
    var datos = estado.datos;
    if (!datos) return null;
    var k = GanaderaSeguimiento.llave(p);
    var o = ordenDelChofer && ordenDelChofer.fecha === datos.fecha ? ordenDelChofer : null;
    if (p.cancelado) return { clase: 'can', texto: 'Cancelado' };
    if (p.entregado) { var h = o && o.horas[k]; return { clase: 'ent', texto: 'Entregado' + (h ? ' · ' + horaCorta(h) : '') }; }
    if (o && o.problemas[k]) return { clase: 'pro', texto: 'Problema' };
    var puntos = llegadas.fecha === datos.fecha ? (llegadas.porLlave[k] || []).filter(function (x) { return x.m <= 100; }) : [];
    if (puntos.length) return { clase: 'cer', texto: 'Cerca · ' + horaCorta(puntos[0].t) };
    if (datos.fecha < fechaISO(0)) return null;
    if (o && o.enCurso) return { clase: 'cam', texto: 'En camino' };
    return { clase: 'pen', texto: 'Pendiente' };
  }

  function textoLlegada(pedido) {
    if (llegadas.fecha !== (estado.datos && estado.datos.fecha)) return '';
    var puntos = llegadas.porLlave[GanaderaSeguimiento.llave(pedido)];
    if (!puntos || !puntos.length) return '';
    var hora = function (t) { return new Date(t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' }); };
    var cerca = puntos.filter(function (x) { return x.m <= 100; });
    var mejor = puntos.reduce(function (a, b) { return b.m < a.m ? b : a; });
    if (!cerca.length) return 'La camioneta pasó a ' + mejor.m + ' m a las ' + hora(mejor.t) + ' (no llegó a la puerta).';
    var desde = hora(cerca[0].t), hasta = hora(cerca[cerca.length - 1].t);
    return 'La camioneta estuvo en la puerta ' + (desde === hasta ? 'a las ' + desde : 'de ' + desde + ' a ' + hasta) + ' (más cerca: ' + mejor.m + ' m).';
  }

  function listaDelChofer() {
    var guardada = leerJSON('ganadera-ruta-chofer');
    return guardada && estado.datos && guardada.fecha === estado.datos.fecha ? guardada.llaves : [];
  }

  // Lo que se guarda como ruta del día, a partir de lo que se ve en el mapa.
  function datosDeRuta() {
    var plan = estado.plan;
    var entregas = plan.paradas.filter(function (x) { return x.tipo === 'entrega'; });
    var retiro = plan.paradas.filter(function (x) { return x.tipo === 'retiro'; })[0];
    var punto = RETIROS[retiro ? retiro.punto : 'talar'];
    var fecha = fechaElegida();
    return {
      fecha: fecha,
      salida: $('salida').value || '09:00',
      minutos: Number($('minutos').value) || 10,
      origen: { lat: punto.lat, lng: punto.lng, direccion: punto.direccion },
      entregados: plan.items.filter(function (i) { return i.pedido.entregado; }).map(function (i) { return i.pedido; }),
      paradas: entregas.map(function (x) {
        var q = x.item.pedido;
        return {
          pedido: q,
          destino: { lat: x.item.punto.lat, lng: x.item.punto.lng, direccion: q.direccion.replace(/\s+/g, ' ') + (q.localidad ? ', ' + q.localidad : '') },
          horarioDesde: reloj(x.item.franja.desde),
          horarioHasta: reloj(x.item.franja.hasta),
          comentarios: [q.franja, q.observaciones].filter(Boolean).join('. '),
          eta: new Date(fecha + 'T00:00:00').getTime() + Math.round(x.hora) * 60000
        };
      })
    };
  }

  if (esChofer) window.GanaderaPanel = { datosDeRuta: datosDeRuta };

  function avisarMapaListo(plan) {
    if (!esChofer || window.parent === window) return;
    window.parent.postMessage({
      tipo: 'mapa-listo',
      fecha: estado.datos.fecha,
      cuantas: plan.paradas.filter(function (x) { return x.tipo === 'entrega'; }).length,
      llaves: plan.paradas.filter(function (x) { return x.tipo === 'entrega'; }).map(function (x) { return GanaderaSeguimiento.llave(x.item.pedido); }),
      sinUbicar: plan.items.filter(function (i) { return i.nodo == null; }).map(function (i) { return i.pedido.cliente || i.pedido.direccion || 'Sin nombre'; })
    }, window.location.origin);
  }

  // ---------- Pantalla ----------

  function colorDe(item) { return item.salida[0] || 'sin'; }

  function mostrarAviso(texto) {
    $('aviso').textContent = texto || '';
    $('aviso').hidden = !texto;
  }

  function dibujarResumen(plan) {
    var pedidos = plan.items.map(function (i) { return i.pedido; });
    var porPunto = { talar: 0, brown: 0 };
    var sinRetiro = 0;
    plan.items.forEach(function (i) { if (i.sinSalida) sinRetiro++; i.salida.forEach(function (s) { porPunto[s]++; }); });
    var conArmado = pedidos.filter(function (p) { return p.armado; });
    var armados = conArmado.filter(function (p) { return p.armado.total && p.armado.listos >= p.armado.total; }).length;
    var efectivo = pedidos.filter(function (p) { return !p.entregado && !p.cancelado && formaDePago(p) === 'efectivo'; });
    var total = efectivo.reduce(function (s, p) { return s + importe(p.importe); }, 0);
    var entregados = pedidos.filter(function (p) { return p.entregado; }).length;
    var avisos = armarAvisos(plan);
    var tarjetas = [
      ['Pedidos', String(pedidos.length), porPunto.talar + ' Talar · ' + porPunto.brown + ' Brown' + (sinRetiro ? ' · ' + sinRetiro + ' sin definir' : '') + (entregados ? ' · ' + entregados + ' entregados' : '')],
      ['Armados', conArmado.length ? armados + ' de ' + conArmado.length : '—', conArmado.length ? 'según la pestaña Armado' : 'la pestaña Armado muestra otro día'],
      ['Recorrido', plan.paradas.length ? '≈ ' + km(plan.metros) + ' km' : '—', plan.paradas.length ? 'sale ' + hhmm(plan.salida) + ' · termina ' + hhmm(plan.fin) : 'sin entregas pendientes'],
      ['Cobrar en efectivo', efectivo.length ? (total ? pesos(total) : 'sin importe') : '$ 0', efectivo.length + (efectivo.length === 1 ? ' pedido' : ' pedidos')],
      ['Para revisar', String(avisos.length), avisos.length ? 'antes de salir' : 'todo en orden']
    ];
    $('resumen').textContent = '';
    tarjetas.forEach(function (t) {
      var caja = crear('div', 'caja');
      caja.appendChild(crear('div', 'kpi-nombre', t[0]));
      caja.appendChild(crear('div', 'kpi-valor' + (t[0] === 'Para revisar' && avisos.length ? ' alerta' : ''), t[1]));
      caja.appendChild(crear('div', 'kpi-nota', t[2]));
      $('resumen').appendChild(caja);
    });

    $('retiros').textContent = '';
    Object.keys(RETIROS).forEach(function (c) {
      if (estado.filtro !== 'todos' && estado.filtro !== c) return;
      var delPunto = plan.items.filter(function (i) { return i.salida.indexOf(c) >= 0; });
      var marcados = delPunto.filter(function (i) { return i.pedido.armado; });
      var listos = marcados.filter(function (i) { return i.pedido.armado.total && i.pedido.armado.listos >= i.pedido.armado.total; }).length;
      var parada = plan.paradas.filter(function (p) { return p.punto === c; })[0];
      var texto = delPunto.length + (delPunto.length === 1 ? ' pedido' : ' pedidos');
      if (marcados.length) texto += ' · ' + listos + ' de ' + marcados.length + (marcados.length === 1 ? ' armado' : ' armados');
      if (parada) texto += ' · pasar ' + hhmm(parada.hora);
      var caja = crear('div', 'retiro ' + c);
      caja.appendChild(crear('b', '', 'Retiro ' + RETIROS[c].nombre));
      caja.appendChild(crear('span', '', RETIROS[c].direccion));
      caja.appendChild(crear('strong', '', texto));
      $('retiros').appendChild(caja);
    });
  }

  function armarAvisos(plan) {
    var avisos = [];
    function agregar(orden, item, titulo, texto, buscar) {
      avisos.push({ orden: orden, item: item, titulo: (item.pedido.cliente || 'Sin nombre') + ': ' + titulo, texto: texto, buscar: buscar });
    }
    plan.items.forEach(function (i) {
      var p = i.pedido;
      if (p.entregado || p.cancelado) return;
      if (!p.direccion) agregar(1, i, 'falta la dirección', 'Cargala en la planilla. No entra en la ruta.');
      else if (!i.punto) agregar(1, i, 'no encuentro la dirección', p.direccion + '. No entra en la ruta.', true);
      if (i.tarde) agregar(2, i, 'llegaría tarde', 'Llegada ' + hhmm(i.llegada) + ', pide hasta ' + hhmm(i.franja.hasta) + '. Probá salir antes.');
      if (i.sinSalida) agregar(3, i, 'falta de dónde sale', 'Elegilo en la hoja Armado (celda amarilla "Sale de") o en Pedidos. Hasta entonces no entra en ningún retiro de la ruta.');
      if (formaDePago(p) === 'falta') agregar(5, i, 'falta el pago', 'El chofer no sabe si tiene que cobrar.');
      if (i.punto && i.punto.aprox) agregar(6, i, 'verificá la ubicación', 'Se ubicó sin la localidad. Miralo en el mapa.', true);
      if (p.armado && p.armado.listos < p.armado.total) agregar(7, i, 'falta armar', p.armado.listos + ' de ' + p.armado.total + ' productos tildados.');
      if (p.facturaA) agregar(8, i, 'pide Factura A', 'Que salga con la factura: ' + p.facturaA);
    });
    return avisos.sort(function (a, b) { return a.orden - b.orden; });
  }

  function enlaceFila(pedido) {
    var base = estado.datos && estado.datos.planilla;
    return base ? enlace('boton mini', 'Ver fila', base + '&range=A' + Number(pedido.fila)) : null;
  }

  function dibujarAvisos(plan) {
    var caja = $('avisos');
    var avisos = armarAvisos(plan);
    caja.textContent = '';
    if (!avisos.length) caja.appendChild(crear('p', 'sub', 'Nada para revisar.'));
    avisos.forEach(function (a) {
      var fila = crear('div', 'aviso-item');
      var texto = crear('div');
      texto.appendChild(crear('b', '', a.titulo));
      texto.appendChild(crear('span', '', a.texto));
      if (a.buscar) texto.appendChild(editorUbicacion(a.item.pedido));
      fila.appendChild(texto);
      var ver = enlaceFila(a.item.pedido);
      if (ver) fila.appendChild(ver);
      caja.appendChild(fila);
    });
  }

  // Posibles ubicaciones de una dirección, para elegir la correcta (como el buscador del panel anterior).
  async function buscarOpciones(calle, localidad) {
    var caba = esCaba(localidad);
    var consulta = calle + (caba ? ', Ciudad Autónoma de Buenos Aires' : (localidad ? ', ' + localidad : ''));
    var opciones = [];
    function agregar(lat, lng, texto, enLugar) {
      if (!(lat > -35.15 && lat < -33.95 && lng > -59.35 && lng < -57.80)) return;
      if (opciones.some(function (o) { return Math.abs(o.lat - lat) < 0.0004 && Math.abs(o.lng - lng) < 0.0004; })) return;
      opciones.push({ lat: lat, lng: lng, texto: texto, enLugar: enLugar });
    }
    try {
      var r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=6&addressdetails=1&countrycodes=ar&bounded=1' +
        '&viewbox=-59.35,-33.95,-57.80,-35.15&q=' + encodeURIComponent(consulta), { headers: { 'Accept-Language': 'es' } });
      (await r.json()).forEach(function (x) {
        var texto = String(x.display_name || '').replace(/, Argentina$/, '').replace(/, [A-Z]?\d{4}[A-Z]{0,3}$/, '');
        var lat = Number(x.lat), lng = Number(x.lon);
        agregar(lat, lng, texto, caba ? enCaba({ lat: lat, lng: lng }) : (localidad ? estaEnLugar(x, localidad) : false));
      });
    } catch (e) { /* sigue con la otra fuente */ }
    try {
      var url = 'https://apis.datos.gob.ar/georef/api/direcciones?max=3&direccion=' + encodeURIComponent(calle) +
        (caba ? '&provincia=02' : '&provincia=06' + (localidad ? '&localidad=' + encodeURIComponent(localidad) : ''));
      var g = await (await fetch(url)).json();
      (g.direcciones || []).forEach(function (d) {
        if (d.ubicacion) agregar(d.ubicacion.lat, d.ubicacion.lon, d.nomenclatura || calle, true);
      });
    } catch (e) { /* sin esta fuente */ }
    return opciones.sort(function (a, b) { return Number(b.enLugar) - Number(a.enLugar); }).slice(0, 6);
  }

  // La corrección se guarda también en la base compartida: así la ven el panel de la oficina y el celular del
  // chofer, y si el pedido ya está en la ruta del día se mueve su destino.
  function compartirUbicacion(pedido, punto, modo) {
    if (!window.GanaderaSeguimiento || !estado.datos) return Promise.resolve();
    return GanaderaSeguimiento.guardarUbicacion(estado.datos.fecha, pedido, claveUbicacion(pedido), punto, modo)
      .then(function () { mostrarAviso('Ubicación guardada: ahora también la ve el chofer.'); })
      .catch(function () { mostrarAviso('Se guardó en este equipo, pero no se pudo compartir con el chofer. Revisá la señal.'); });
  }

  // Trae las ubicaciones corregidas por otros (oficina o chofer). Devuelve true si cambió alguna.
  async function traerUbicacionesCompartidas(pedidos) {
    if (!window.GanaderaSeguimiento || !pedidos) return false;
    var cambio = false;
    try {
      var compartidas = await GanaderaSeguimiento.leerUbicaciones();
      pedidos.forEach(function (p) {
        var clave = claveUbicacion(p);
        var c = compartidas[GanaderaSeguimiento.llaveUbicacion(clave)];
        if (!c || typeof c.lat !== 'number' || typeof c.lng !== 'number') return;
        var actual = ubicaciones[clave];
        if (actual && Math.abs(actual.lat - c.lat) < 1e-6 && Math.abs(actual.lng - c.lng) < 1e-6) return;
        ubicaciones[clave] = { lat: c.lat, lng: c.lng };
        cambio = true;
      });
      if (cambio) guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
    } catch (e) { /* sin conexión: se sigue con lo que hay */ }
    return cambio;
  }

  function guardarUbicacion(pedido, punto) {
    ubicaciones[claveUbicacion(pedido)] = { lat: punto.lat, lng: punto.lng };
    guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
    compartirUbicacion(pedido, { lat: punto.lat, lng: punto.lng }, 'guardar');
    recalcular();
  }

  function vistaPrevia(punto) {
    if (!mapa || !capaVista) return;
    capaVista.clearLayers();
    if (!punto) return;
    L.circleMarker([punto.lat, punto.lng], { radius: 14, color: '#1a56db', weight: 4, fillColor: '#1a56db', fillOpacity: 0.25 }).addTo(capaVista);
    mapa.panTo([punto.lat, punto.lng]);
  }

  function editorUbicacion(pedido) {
    var form = crear('form', 'editor-ubic');
    var partes = calleYAltura(pedido.direccion);
    var campoDir = crear('input', 'mini');
    campoDir.value = partes.calle;
    campoDir.placeholder = 'Calle y altura';
    campoDir.setAttribute('aria-label', 'Calle y altura');
    var campoLoc = crear('input', 'mini');
    campoLoc.value = localidadDe(pedido, partes.resto);
    campoLoc.placeholder = 'Barrio o localidad';
    campoLoc.setAttribute('aria-label', 'Barrio o localidad');
    var boton = crear('button', 'mini', 'Buscar opciones');
    var marcar = crear('button', 'mini', 'Marcar en el mapa');
    marcar.type = 'button';
    var lista = crear('div', 'opciones');
    var ayuda = crear('p', 'nota-ubic', 'Cambiá la calle o el barrio y buscá, elegí una opción, o marcá el lugar en el mapa. Esto no cambia la dirección de la planilla: solo dónde se ubica en el mapa.');
    marcar.addEventListener('click', function () {
      if (!mapa) return;
      mapa.off('click');
      marcar.textContent = 'Ahora tocá el mapa';
      $('mapa').scrollIntoView({ behavior: 'smooth', block: 'center' });
      mapa.once('click', function (e) { guardarUbicacion(pedido, { lat: e.latlng.lat, lng: e.latlng.lng }); });
    });
    form.appendChild(campoDir);
    form.appendChild(campoLoc);
    form.appendChild(boton);
    form.appendChild(marcar);
    var automatica = crear('button', 'mini', 'Volver a la ubicación automática');
    automatica.type = 'button';
    automatica.addEventListener('click', function () {
      automatica.disabled = true;
      automatica.textContent = 'Buscando…';
      delete ubicaciones[claveUbicacion(pedido)];
      guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
      ubicar(pedido).catch(function () { return null; })
        .then(function (punto) { return compartirUbicacion(pedido, punto ? { lat: punto.lat, lng: punto.lng } : null, 'quitar'); })
        .then(recalcular);
    });
    form.appendChild(automatica);
    form.appendChild(lista);
    form.appendChild(ayuda);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      boton.disabled = true;
      boton.textContent = 'Buscando…';
      lista.textContent = '';
      buscarOpciones(campoDir.value.trim(), campoLoc.value.trim()).then(function (opciones) {
        boton.disabled = false;
        boton.textContent = 'Buscar opciones';
        if (!opciones.length) { lista.appendChild(crear('p', 'nota-ubic', 'No encontré esa dirección. Probá con otro barrio o marcala en el mapa.')); return; }
        opciones.forEach(function (o) {
          var b = crear('button', 'opcion' + (o.enLugar ? '' : ' dudosa'), o.texto);
          b.type = 'button';
          b.addEventListener('mouseenter', function () { vistaPrevia(o); });
          b.addEventListener('focus', function () { vistaPrevia(o); });
          b.addEventListener('click', function () { guardarUbicacion(pedido, o); });
          lista.appendChild(b);
        });
        lista.appendChild(crear('p', 'nota-ubic', 'Pasá el cursor por una opción para verla en el mapa y tocala para usarla.'));
      }).catch(function () { boton.disabled = false; boton.textContent = 'Buscar opciones'; lista.appendChild(crear('p', 'nota-ubic', 'Sin conexión.')); });
    });
    return form;
  }

  function dibujarParadas(plan) {
    var caja = $('paradas');
    caja.textContent = '';
    var entregas = plan.paradas.filter(function (p) { return p.tipo === 'entrega'; });
    plan.paradas.forEach(function (parada) {
      var fila = crear('div', 'parada');
      fila.appendChild(crear('div', 'hora', hhmm(parada.hora)));
      var cuerpo = crear('div', 'cuerpo');
      if (parada.tipo === 'retiro') {
        fila.appendChild(crear('div', 'pin retiro-pin ' + parada.punto, RETIROS[parada.punto].marca));
        cuerpo.appendChild(crear('b', '', 'Retirar en ' + RETIROS[parada.punto].nombre));
        var nums = entregas.filter(function (e) { return e.item.salida.indexOf(parada.punto) >= 0; }).map(function (e) { return e.numero; });
        cuerpo.appendChild(crear('p', '', (nums.length === 1 ? 'Entrega ' : 'Entregas ') + nums.join(', ')));
      } else {
        fila.appendChild(crear('div', 'pin ' + colorDe(parada.item), String(parada.numero)));
        detalleEntrega(cuerpo, parada.item);
      }
      fila.appendChild(cuerpo);
      caja.appendChild(fila);
    });
    var fuera = plan.items.filter(function (i) { return i.pedido.entregado || i.pedido.cancelado || i.nodo == null; });
    fuera.forEach(function (item) {
      var fila = crear('div', 'parada');
      fila.appendChild(crear('div', 'hora', item.pedido.entregado ? '✓' : (item.pedido.cancelado ? '✕' : '—')));
      var cuerpo = crear('div', 'cuerpo');
      detalleEntrega(cuerpo, item);
      fila.appendChild(cuerpo);
      caja.appendChild(fila);
    });
    if (!plan.items.length) caja.appendChild(crear('p', 'sub', 'No hay envíos cargados para este día.'));

    var enlaces = $('enlaces-mapa');
    enlaces.textContent = '';
    var destinos = plan.paradas.map(function (p) {
      var pt = p.tipo === 'retiro' ? RETIROS[p.punto] : p.item.punto;
      return pt.lat + ',' + pt.lng;
    });
    // Google Maps admite pocas paradas por enlace: se parte en tramos.
    for (var i = 0; i < destinos.length - 1; i += 4) {
      var tramo = destinos.slice(i, i + 5);
      var url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=' + tramo[0] + '&destination=' + tramo[tramo.length - 1];
      if (tramo.length > 2) url += '&waypoints=' + encodeURIComponent(tramo.slice(1, -1).join('|'));
      var nombre = destinos.length <= 5 ? 'Abrir recorrido en Google Maps' : 'Maps: tramo ' + (i / 4 + 1);
      enlaces.appendChild(enlace('boton principal', nombre, url));
    }
  }

  // ---------- Tarjeta de la oficina: se toca lo que se quiere cambiar ----------

  function hayFormulario() { return !!document.querySelector('.form-edicion'); }

  function cerrarFormulario(form) {
    form.remove();
    if (pendienteRedibujar && !hayFormulario()) { pendienteRedibujar = false; recalcular(); }
  }

  function cerrarMenus() {
    document.querySelectorAll('.menu-tarjeta').forEach(function (m) { m.remove(); });
  }
  document.addEventListener('click', function (e) {
    document.querySelectorAll('.menu-tarjeta').forEach(function (m) { if (!m.parentNode.contains(e.target)) m.remove(); });
  });

  // Menú chico que aparece pegado al botón que se tocó. opciones: [{texto, accion} o {texto, url}]
  function menuDe(caja, opciones, derecha) {
    var m = crear('div', 'menu-tarjeta' + (derecha ? ' derecha' : ''));
    m.setAttribute('role', 'menu');
    opciones.forEach(function (o) {
      if (o.titulo) { m.appendChild(crear('div', 'menu-tit', o.titulo)); return; }
      if (o.separador) { m.appendChild(crear('div', 'menu-sep')); return; }
      var b = o.url ? enlace('menu-op' + (o.peligro ? ' peligro' : ''), o.texto, o.url) : crear('button', 'menu-op' + (o.peligro ? ' peligro' : ''), o.texto);
      if (!o.url) b.type = 'button';
      b.addEventListener('click', function () { m.remove(); if (o.accion) o.accion(); });
      m.appendChild(b);
    });
    caja.appendChild(m);
    return m;
  }

  function avisoTemporal(cuerpo, texto) {
    var p = nota(cuerpo, texto);
    clearTimeout(p.espera);
    p.espera = setTimeout(function () { p.remove(); }, 4000);
  }

  function copiarConAviso(texto, listo, cuerpo) {
    return copiar(texto, crear('button'), listo, cuerpo).then(function (ok) { if (ok) avisoTemporal(cuerpo, listo); });
  }

  function seguimientoDesdeMenu(pedido, cuerpo) {
    var falso = crear('button');
    nota(cuerpo, 'Preparando el seguimiento…');
    compartir(pedido, falso, cuerpo).then(function () {
      if (falso.classList.contains('copiado')) avisoTemporal(cuerpo, '✓ Seguimiento copiado');
    });
  }

  // Manda el cambio a la planilla (n8n verifica que la fila siga siendo ese cliente).
  async function guardarEnPlanilla(pedido, cambios) {
    var r = null;
    try { r = await fetch(API_EDITAR, {
      method: 'POST',
      headers: { 'x-clave-chofer': estado.clave, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fila: pedido.fila, cliente: pedido.cliente, quien: 'Panel de reparto', cambios: cambios }),
      cache: 'no-store', signal: conLimite(30000)
    }); } catch (e) { throw new Error('Sin conexión. Probá de nuevo.'); }
    if (r.status === 401) throw new Error('La clave ya no sirve. Actualizá la página y entrá de nuevo.');
    var datos = await r.json();
    if (!datos.ok) throw new Error(datos.error || 'No se pudo guardar.');
    return datos.cambios || [];
  }

  var listasCreadas = 0;
  function campoForm(etiqueta, valor, tipo, lista) {
    var caja = crear('label', 'campo-form');
    caja.appendChild(crear('span', '', etiqueta));
    var input;
    if (tipo === 'area') { input = crear('textarea'); input.rows = 3; }
    else if (tipo === 'select') {
      input = crear('select');
      (lista || []).forEach(function (o) { var op = crear('option', '', o || 'Sin definir'); op.value = o; input.appendChild(op); });
    } else {
      input = crear('input');
      input.type = 'text';
      if (lista && lista.length) {
        var dl = crear('datalist');
        dl.id = 'lista-form-' + (++listasCreadas);
        lista.forEach(function (o) { var op = crear('option'); op.value = o; dl.appendChild(op); });
        input.setAttribute('list', dl.id);
        caja.appendChild(dl);
      }
    }
    input.value = valor || '';
    caja.appendChild(input);
    return { caja: caja, input: input };
  }

  // Formulario chico dentro de la tarjeta. Solo se manda lo que cambió.
  function formularioEdicion(pedido, titulo, campos, alCerrar) {
    var form = crear('form', 'form-edicion');
    form.appendChild(crear('b', 'form-titulo', titulo));
    var refs = campos.map(function (c) {
      var r = campoForm(c.etiqueta, c.valor, c.tipo, c.lista);
      r.clave = c.clave;
      r.inicial = String(c.valor || '').trim();
      form.appendChild(r.caja);
      return r;
    });
    var msg = crear('p', 'msg-form');
    var barra = crear('div', 'barra-form');
    var botonGuardar = crear('button', 'principal mini', 'Guardar');
    botonGuardar.type = 'submit';
    var cancelar = crear('button', 'mini', 'Cancelar');
    cancelar.type = 'button';
    cancelar.addEventListener('click', function () { cerrarFormulario(form); alCerrar(); });
    barra.appendChild(botonGuardar);
    barra.appendChild(cancelar);
    form.appendChild(msg);
    form.appendChild(barra);
    form.appendChild(crear('p', 'nota-form', 'Se guarda en la planilla.'));
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var cambios = {};
      refs.forEach(function (r) { var v = r.input.value.trim(); if (v !== r.inicial) cambios[r.clave] = v; });
      if (!Object.keys(cambios).length) { msg.textContent = 'No cambiaste nada.'; return; }
      conConfirmacion(pedido, cambios);
      botonGuardar.disabled = true;
      cancelar.disabled = true;
      botonGuardar.textContent = 'Guardando…';
      msg.textContent = '';
      try {
        await guardarEnPlanilla(pedido, cambios);
        cerrarFormulario(form);
        alCerrar();
        trasGuardar(pedido, cambios);
      } catch (err) {
        msg.textContent = err && err.message && !/fetch|network/i.test(err.message) ? err.message : 'Sin conexión. Probá de nuevo.';
        botonGuardar.disabled = false;
        cancelar.disabled = false;
        botonGuardar.textContent = 'Guardar';
      }
    });
    setTimeout(function () { var primero = form.querySelector('input,textarea,select'); if (primero) primero.focus(); }, 0);
    return form;
  }

  // Un solo lugar para la dirección: el texto de la planilla y dónde cae en el mapa.
  function formularioDireccion(item, alCerrar) {
    var p = item.pedido;
    var elegido = null; // null: sin cambio de ubicación · {lat, lng}: la elegida · 'auto': volver a la automática
    var form = crear('form', 'form-edicion');
    form.appendChild(crear('b', 'form-titulo', 'Cambiar dirección'));
    var cDir = campoForm('Dirección (calle y altura)', p.direccion);
    var cLoc = campoForm('Localidad o barrio', p.localidad);
    form.appendChild(cDir.caja);
    form.appendChild(cLoc.caja);
    var sugerida = function () { return cLoc.input.value.trim() || localidadDe(p, calleYAltura(cDir.input.value).resto); };

    var barraUbic = crear('div', 'barra-form');
    var buscar = crear('button', 'mini', 'Buscar opciones');
    buscar.type = 'button';
    var marcar = crear('button', 'mini', 'Marcar en el mapa');
    marcar.type = 'button';
    barraUbic.appendChild(buscar);
    barraUbic.appendChild(marcar);
    var auto = null;
    if (item.punto) {
      auto = crear('button', 'mini', 'Ubicación automática');
      auto.type = 'button';
      barraUbic.appendChild(auto);
    }
    form.appendChild(barraUbic);
    var lista = crear('div', 'opciones');
    form.appendChild(lista);
    var estadoUbic = crear('p', 'nota-form', item.punto || !p.direccion ? '' : 'No encontré esta dirección en el mapa. Probá buscar opciones o marcala en el mapa.');
    form.appendChild(estadoUbic);

    function elegir(valor, texto) {
      elegido = valor;
      estadoUbic.textContent = texto;
      vistaPrevia(valor && valor !== 'auto' ? valor : null);
    }
    buscar.addEventListener('click', function () {
      var calle = calleYAltura(cDir.input.value.trim()).calle;
      if (!calle) { estadoUbic.textContent = 'Escribí la calle y la altura para buscar.'; return; }
      buscar.disabled = true;
      buscar.textContent = 'Buscando…';
      lista.textContent = '';
      buscarOpciones(calle, sugerida()).then(function (opciones) {
        buscar.disabled = false;
        buscar.textContent = 'Buscar opciones';
        if (!opciones.length) { lista.appendChild(crear('p', 'nota-form', 'No encontré esa dirección. Probá con otro barrio o marcala en el mapa.')); return; }
        opciones.forEach(function (o) {
          var b = crear('button', 'opcion' + (o.enLugar ? '' : ' dudosa'), o.texto);
          b.type = 'button';
          b.addEventListener('mouseenter', function () { vistaPrevia(o); });
          b.addEventListener('focus', function () { vistaPrevia(o); });
          b.addEventListener('click', function () { elegir({ lat: o.lat, lng: o.lng }, 'Ubicación elegida: ' + o.texto + '. Se aplica al guardar.'); });
          lista.appendChild(b);
        });
        lista.appendChild(crear('p', 'nota-form', 'Pasá el cursor por una opción para verla en el mapa y tocala para elegirla.'));
      }).catch(function () { buscar.disabled = false; buscar.textContent = 'Buscar opciones'; lista.appendChild(crear('p', 'nota-form', 'Sin conexión.')); });
    });
    marcar.addEventListener('click', function () {
      if (!mapa) return;
      mapa.off('click');
      marcar.textContent = 'Ahora tocá el mapa';
      $('mapa').scrollIntoView({ behavior: 'smooth', block: 'center' });
      mapa.once('click', function (e) {
        marcar.textContent = 'Marcar en el mapa';
        elegir({ lat: e.latlng.lat, lng: e.latlng.lng }, 'Ubicación marcada en el mapa. Se aplica al guardar.');
      });
    });
    if (auto) auto.addEventListener('click', function () { elegir('auto', 'Al guardar se vuelve a buscar la ubicación automática.'); });

    var msg = crear('p', 'msg-form');
    var barra = crear('div', 'barra-form');
    var botonGuardar = crear('button', 'principal mini', 'Guardar');
    botonGuardar.type = 'submit';
    var cancelar = crear('button', 'mini', 'Cancelar');
    cancelar.type = 'button';
    form.cerrar = function () {
      vistaPrevia(null);
      if (mapa) mapa.off('click');
      cerrarFormulario(form);
      alCerrar();
    };
    cancelar.addEventListener('click', form.cerrar);
    barra.appendChild(botonGuardar);
    barra.appendChild(cancelar);
    form.appendChild(msg);
    form.appendChild(barra);
    form.appendChild(crear('p', 'nota-form', 'La dirección se guarda en la planilla.'));
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var dir = cDir.input.value.trim();
      var loc = cLoc.input.value.trim();
      var cambios = {};
      if (dir !== String(p.direccion || '').trim()) cambios.direccion = dir;
      if (loc !== String(p.localidad || '').trim()) cambios.localidad = loc;
      if (!Object.keys(cambios).length && !elegido) { msg.textContent = 'No cambiaste nada.'; return; }
      if ('direccion' in cambios && !dir) { msg.textContent = 'La dirección no puede quedar vacía.'; return; }
      botonGuardar.disabled = true;
      cancelar.disabled = true;
      botonGuardar.textContent = 'Guardando…';
      msg.textContent = '';
      try {
        if (Object.keys(cambios).length) await guardarEnPlanilla(p, cambios);
        var nuevo = Object.assign({}, p, { direccion: dir, localidad: loc });
        if ('direccion' in cambios && window.GanaderaSeguimiento && estado.datos) {
          try { await GanaderaSeguimiento.renombrarPedido(estado.datos.fecha, p, nuevo); } catch (e) { /* la ruta se rearma al publicar */ }
        }
        if (elegido === 'auto') {
          delete ubicaciones[claveUbicacion(nuevo)];
          guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
          compartirUbicacion(nuevo, null, 'quitar');
        } else if (elegido) {
          ubicaciones[claveUbicacion(nuevo)] = { lat: elegido.lat, lng: elegido.lng };
          guardar('ganadera-ubicaciones', JSON.stringify(ubicaciones));
          compartirUbicacion(nuevo, { lat: elegido.lat, lng: elegido.lng }, 'guardar');
        }
        form.cerrar();
        trasGuardar(p, cambios);
      } catch (err) {
        msg.textContent = err && err.message && !/fetch|network/i.test(err.message) ? err.message : 'Sin conexión. Probá de nuevo.';
        botonGuardar.disabled = false;
        cancelar.disabled = false;
        botonGuardar.textContent = 'Guardar';
      }
    });
    setTimeout(function () { cDir.input.focus(); }, 0);
    return form;
  }

  function tarjetaOficina(cuerpo, item) {
    var p = item.pedido;
    var lugar = p.localidad || (/^zona/i.test(p.zona) ? '' : p.zona);
    if (p.cancelado) cuerpo.classList.add('cancelado');

    // Nombre y menú de tres puntitos (lo que se usa poco).
    var cab = crear('div', 'tarjeta-cab');
    cab.appendChild(crear('b', '', (p.cliente || 'Sin nombre') + (lugar ? ' · ' + lugar : '')));
    var est = estadoDe(p);
    if (est) { var pildora = crear('span', 'est est-' + est.clase); pildora.appendChild(crear('i')); pildora.appendChild(document.createTextNode(est.texto)); cab.appendChild(pildora); }
    var masCaja = crear('div', 'menu-caja');
    async function cambiarProblema(motivo) {
      try {
        await GanaderaSeguimiento.marcarProblema(estado.datos.fecha, p, motivo);
        avisoTemporal(cuerpo, motivo ? '✓ Marcado: ' + motivo : '✓ Vuelve a estar en camino');
      } catch (err) {
        avisoTemporal(cuerpo, 'No se pudo guardar. Probá de nuevo.');
      }
    }
    async function cambiarCancelado(cancelar) {
      try {
        await GanaderaSeguimiento.cancelarPedido(estado.datos.fecha, p, cancelar);
        avisoTemporal(cuerpo, cancelar ? '✓ Pedido cancelado' : '✓ Pedido reactivado');
      } catch (err) {
        avisoTemporal(cuerpo, err && err.message && /entreg/.test(err.message) ? err.message : 'No se pudo guardar. Probá de nuevo.');
      }
    }
    // Cancelar pide confirmación: el botón de abajo es "Volver", para que no se toque sin querer.
    function pedirCancelar() {
      var previa = cuerpo.querySelector('.confirmar-caja');
      if (previa) { previa.remove(); return; }
      var camioneta = ordenDelChofer && estado.datos && ordenDelChofer.fecha === estado.datos.fecha ? ordenDelChofer.camionetas[GanaderaSeguimiento.llave(p)] : '';
      var caja = crear('div', 'confirmar-caja');
      caja.appendChild(crear('b', '', '¿Cancelar el pedido de ' + (p.cliente || 'este cliente') + '?'));
      caja.appendChild(crear('span', '', 'Se saca de la ruta y desaparece del celular del chofer' + (camioneta ? ' (' + camioneta + ')' : '') + '. No se borra: queda marcado como cancelado.'));
      var botones = crear('div', 'confirmar-botones');
      var volver = crear('button', 'mini', 'Volver');
      var si = crear('button', 'mini peligro', 'Sí, cancelar');
      volver.type = 'button'; si.type = 'button';
      volver.addEventListener('click', function () { caja.remove(); });
      si.addEventListener('click', function () { si.disabled = true; volver.disabled = true; si.textContent = 'Cancelando…'; cambiarCancelado(true); });
      botones.appendChild(volver);
      botones.appendChild(si);
      caja.appendChild(botones);
      cuerpo.insertBefore(caja, cab.nextSibling);
    }
    var mas = crear('button', 'mas', '⋯');
    mas.type = 'button';
    mas.setAttribute('aria-label', 'Más opciones');
    mas.setAttribute('aria-haspopup', 'menu');
    mas.addEventListener('click', function () {
      var abierto = masCaja.querySelector('.menu-tarjeta');
      cerrarMenus();
      if (abierto) return;
      var ops = [];
      var base = estado.datos && estado.datos.planilla;
      if (base) ops.push({ texto: 'Ver fila en la planilla', url: base + '&range=A' + Number(p.fila) });
      if (p.cancelado) ops.push({ texto: 'Reactivar pedido', accion: function () { cambiarCancelado(false); } });
      else if (!p.entregado) {
        ops.push({ titulo: 'MARCAR PROBLEMA' });
        MOTIVOS_PROBLEMA.forEach(function (m) { ops.push({ texto: m, accion: function () { cambiarProblema(m); } }); });
        ops.push({ separador: true });
        ops.push({ texto: 'Cancelar pedido', peligro: true, accion: pedirCancelar });
      }
      menuDe(masCaja, ops, true);
    });
    masCaja.appendChild(mas);
    cab.appendChild(masCaja);
    cuerpo.appendChild(cab);

    // Dirección: se toca y ofrece qué hacer con ella.
    var dirCaja = crear('div', 'menu-caja');
    var dir = crear('button', 'dir-tocable' + (p.direccion ? '' : ' falta'));
    dir.type = 'button';
    dir.setAttribute('aria-haspopup', 'menu');
    dir.appendChild(document.createTextNode(p.direccion || 'Sin dirección · tocá para cargarla'));
    dir.appendChild(crear('span', 'chev', ' ▾'));
    var formDir = null;
    function abrirDireccion() {
      if (formDir && formDir.isConnected) { formDir.cerrar(); return; }
      formDir = formularioDireccion(item, function () {});
      cuerpo.insertBefore(formDir, dirFila.nextSibling);
    }
    dir.addEventListener('click', function () {
      var abierto = dirCaja.querySelector('.menu-tarjeta');
      cerrarMenus();
      if (abierto) return;
      var ops = [{ texto: 'Cambiar dirección', accion: abrirDireccion }];
      if (p.direccion) ops.push({ texto: 'Copiar dirección', accion: function () { copiarConAviso(p.direccion, '✓ Dirección copiada', cuerpo); } });
      menuDe(dirCaja, ops, false);
    });
    dirCaja.appendChild(dir);
    var dirFila = crear('div', 'dir-fila');
    dirFila.appendChild(dirCaja);
    cuerpo.appendChild(dirFila);

    // Teléfono: un toque copia el número (en la computadora no se abre WhatsApp); al lado, el seguimiento a la vista.
    var puedeSeguimiento = !p.entregado && !p.cancelado && item.nodo != null && fechaElegida() >= fechaISO(0);
    if (p.telefono || puedeSeguimiento) {
      var telFila = crear('div', 'tel-fila');
      if (p.telefono) {
        var tel = crear('button', 'dir-tocable', p.telefono);
        tel.type = 'button';
        tel.title = 'Copiar número de WhatsApp';
        tel.addEventListener('click', function () { copiar('+549' + p.telefono, tel, '✓ Número copiado', cuerpo); });
        telFila.appendChild(tel);
      }
      if (puedeSeguimiento) {
        var seg = crear('button', 'mini', 'Copiar seguimiento');
        seg.type = 'button';
        seg.addEventListener('click', function () { compartir(p, seg, cuerpo); });
        telFila.appendChild(seg);
      }
      cuerpo.appendChild(telFila);
    }

    cuerpo.appendChild(crear('p', '', (p.franja ? 'Franja: ' + p.franja : 'Sin franja') + (p.observaciones ? '\n' + p.observaciones : '')));
    var llego = textoLlegada(p);
    if (llego) cuerpo.appendChild(crear('p', 'llegada-camioneta', llego));
    var datosRuta = ordenDelChofer && estado.datos && ordenDelChofer.fecha === estado.datos.fecha ? ordenDelChofer : null;
    var lleva = datosRuta ? datosRuta.camionetas[GanaderaSeguimiento.llave(p)] : '';
    var problema = datosRuta && !p.entregado && !p.cancelado ? datosRuta.problemas[GanaderaSeguimiento.llave(p)] : null;
    if (problema) {
      var cajaProblema = crear('div', 'problema-caja');
      cajaProblema.appendChild(crear('b', '', problema.motivo + (problema.hora ? ' · ' + horaCorta(problema.hora) : '')));
      cajaProblema.appendChild(crear('span', '', 'Sigue en la ruta.'));
      var volver = crear('button', 'mini', 'Volver a ponerlo en camino');
      volver.type = 'button';
      volver.addEventListener('click', function () { volver.disabled = true; cambiarProblema('').then(function () { volver.disabled = false; }); });
      cajaProblema.appendChild(volver);
      cuerpo.appendChild(cajaProblema);
    }
    var chipsOficina = chipsDe(item, function (cajaPago, botonPago) {
      botonPago.addEventListener('click', function () {
        var abierto = cajaPago.querySelector('.menu-tarjeta');
        cerrarMenus();
        if (abierto) return;
        var actual = String(p.pago || '').trim();
        var elegido = metodoDe(actual);
        var ops = [];
        if (sePuedeConfirmar(p)) {
          ops.push(pagoConfirmado(p)
            ? { texto: 'Sacar la confirmación del pago', accion: function () { guardarPago({ pagoConfirmado: '' }); } }
            : { texto: 'Confirmar que ya pagó', accion: function () { guardarPago({ pagoConfirmado: 'SI ' + new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '') }); } });
          ops.push({ separador: true });
        }
        ops.push({ titulo: 'Método de pago' });
        if (actual && !elegido) ops.push({ texto: '✓ ' + sinPagoPor(actual), accion: function () {} });
        METODOS.forEach(function (f) {
          ops.push({ texto: (f === elegido ? '✓ ' : '') + f.texto, accion: function () { if (f !== elegido) guardarPago({ pago: f.valor }); } });
        });
        if (actual) ops.push({ texto: 'Sacar el pago (queda sin cargar)', accion: function () { guardarPago({ pago: '' }); } });
        menuDe(cajaPago, ops, false);
      });
      async function guardarPago(cambios) {
        conConfirmacion(p, cambios);
        botonPago.disabled = true;
        botonPago.textContent = 'Guardando…';
        try {
          await guardarEnPlanilla(p, cambios);
          trasGuardar(p, cambios);
        } catch (err) {
          botonPago.disabled = false;
          botonPago.textContent = 'No se pudo guardar';
          avisoTemporal(cuerpo, err && err.message && !/fetch|network/i.test(err.message) ? err.message : 'Sin conexión. Probá de nuevo.');
        }
      }
    }, true);
    if (lleva) {
      var chipCamioneta = crear('span', 'chip chip-cam', lleva);
      chipsOficina.insertBefore(chipCamioneta, chipsOficina.firstChild);
    }
    cuerpo.appendChild(chipsOficina);

    // Pedido: se mira y, al lado, se edita.
    var pedidoCaja = crear('div', 'pedido-caja');
    var pedidoCab = crear('div', 'pedido-cab');
    var titulo = 'Ver pedido' + (p.ticket ? ' · ticket ' + p.ticket : '');
    var ver = crear('button', 'pedido-ver', titulo + ' ▾');
    ver.type = 'button';
    var editar = crear('button', 'mini', 'Editar pedido');
    editar.type = 'button';
    pedidoCab.appendChild(ver);
    pedidoCab.appendChild(editar);
    var detalle = crear('div', 'pedido-detalle', (p.detalle || 'Sin detalle cargado') + (importe(p.importe) ? '\n\nImporte: ' + pesos(importe(p.importe)) : ''));
    detalle.hidden = true;
    ver.addEventListener('click', function () {
      detalle.hidden = !detalle.hidden;
      ver.textContent = titulo + (detalle.hidden ? ' ▾' : ' ▴');
    });
    var formPed = null;
    function finEdicion() { editar.textContent = 'Editar pedido'; }
    editar.addEventListener('click', function () {
      if (formPed && formPed.isConnected) { cerrarFormulario(formPed); finEdicion(); return; }
      detalle.hidden = true;
      ver.textContent = titulo + ' ▾';
      var pagos = [''].concat(METODOS.map(function (m) { return m.valor; }));
      var pagoActual = String(p.pago || '').trim();
      if (pagos.indexOf(pagoActual) < 0) pagos.push(pagoActual); // lo que ya estaba escrito no se pierde
      var salidas = ['', 'TALAR', 'BROWN', 'TALAR Y BROWN'];
      if (p.saleDe && salidas.indexOf(p.saleDe.toUpperCase()) < 0) salidas.push(p.saleDe);
      formPed = formularioEdicion(p, 'Editar pedido', [
        { clave: 'detalle', etiqueta: 'Detalle del pedido', valor: p.detalle, tipo: 'area' },
        { clave: 'observaciones', etiqueta: 'Observaciones', valor: p.observaciones, tipo: 'area' },
        { clave: 'franja', etiqueta: 'Franja horaria', valor: p.franja },
        { clave: 'saleDe', etiqueta: 'Sale de', valor: p.saleDe && salidas.indexOf(p.saleDe.toUpperCase()) >= 0 ? p.saleDe.toUpperCase() : p.saleDe, tipo: 'select', lista: salidas },
        { clave: 'pago', etiqueta: 'Método de pago', valor: pagoActual, tipo: 'select', lista: pagos },
        { clave: 'importe', etiqueta: 'Importe final', valor: p.importe },
        { clave: 'ticket', etiqueta: 'N° de ticket', valor: p.ticket },
        { clave: 'facturaA', etiqueta: 'Factura A (CUIT)', valor: p.facturaA }
      ], finEdicion);
      pedidoCaja.appendChild(formPed);
      editar.textContent = 'Cerrar';
    });
    pedidoCaja.appendChild(pedidoCab);
    pedidoCaja.appendChild(detalle);
    cuerpo.appendChild(pedidoCaja);
  }

  function chipsDe(item, alPago, sinEstado) {
    var p = item.pedido;
    var chips = crear('div', 'chips');
    function chip(texto, clase) { chips.appendChild(crear('span', 'chip ' + (clase || ''), texto)); }
    if (p.entregado) { if (!sinEstado) chip('Entregado', 'ok'); }
    else if (item.tarde) chip('Llega tarde', 'mal');
    else if (item.nodo != null && item.franja.hasta != null) chip('A tiempo', 'ok');
    chip(item.salida.length ? 'Sale de ' + item.salida.map(function (s) { return RETIROS[s].nombre; }).join(' y ') : (p.saleDe ? 'No entiendo "Sale de": ' + p.saleDe : 'Falta de dónde sale'), item.sinSalida ? 'mal' : '');
    if (p.armado) chip(p.armado.listos >= p.armado.total ? 'Armado' : 'Falta armar', p.armado.listos >= p.armado.total ? 'ok' : 'mal');
    var pago = formaDePago(p);
    var textoPago = pago === 'efectivo' ? 'Cobrar ' + (importe(p.importe) ? pesos(importe(p.importe)) : 'en efectivo')
      : pago === 'falta' ? 'Falta el pago'
      : pago === 'ctacte' ? 'Cta. cte.'
      : pago === 'regalo' ? 'Regalo'
      : (pagoConfirmado(p) ? 'Pagado · ' : '') + ((metodoDe(p.pago) || {}).texto || sinPagoPor(p.pago)) + (sePuedeConfirmar(p) && !pagoConfirmado(p) ? ' · sin confirmar' : '');
    var clasePago = pago === 'falta' ? 'mal' : pagoConfirmado(p) ? 'ok' : sePuedeConfirmar(p) ? 'pend' : '';
    if (alPago) {
      var cajaPago = crear('span', 'menu-caja');
      var botonPago = crear('button', 'chip chip-boton ' + clasePago, textoPago + ' ▾');
      botonPago.type = 'button';
      botonPago.setAttribute('aria-haspopup', 'menu');
      alPago(cajaPago, botonPago);
      cajaPago.appendChild(botonPago);
      chips.appendChild(cajaPago);
    } else chip(textoPago, clasePago);
    if (!p.entregado && !p.cancelado && p.direccion && !item.punto) chip('No encontré la dirección', 'mal');
    if (p.facturaA) chip('Factura A');
    if (p.categoria) chip('Cliente ' + p.categoria);
    if (p.clienteNuevo) chip('Cliente nuevo');
    return chips;
  }

  function detalleEntrega(cuerpo, item) {
    if (!esChofer) { tarjetaOficina(cuerpo, item); return; }
    var p = item.pedido;
    var lugar = p.localidad || (/^zona/i.test(p.zona) ? '' : p.zona);
    cuerpo.appendChild(crear('b', '', (p.cliente || 'Sin nombre') + (lugar ? ' · ' + lugar : '')));
    cuerpo.appendChild(crear('p', '', (p.direccion || 'Sin dirección') + '\n' + (p.franja ? 'Franja: ' + p.franja : 'Sin franja') + (p.observaciones ? '\n' + p.observaciones : '')));
    cuerpo.appendChild(chipsDe(item));
    if (p.detalle) {
      var det = crear('details');
      det.appendChild(crear('summary', '', 'Ver pedido' + (p.ticket ? ' · ticket ' + p.ticket : '')));
      det.appendChild(crear('div', '', p.detalle));
      cuerpo.appendChild(det);
    }
    var acciones = crear('div', 'acciones');
    // En el celular del chofer abre WhatsApp; en la computadora solo copia (WhatsApp Web molesta).
    if (p.telefono && esChofer) acciones.appendChild(enlace('boton mini', 'WhatsApp', 'https://wa.me/549' + p.telefono));
    else if (p.telefono) {
      var numero = crear('button', 'mini', 'Copiar WhatsApp');
      numero.type = 'button';
      numero.addEventListener('click', function () { copiar('+549' + p.telefono, numero, '✓ Número copiado', cuerpo); });
      acciones.appendChild(numero);
    }
    if (!esChofer && !p.entregado && item.nodo != null && fechaElegida() >= fechaISO(0)) {
      var seguimiento = crear('button', 'mini', 'Copiar seguimiento');
      seguimiento.type = 'button';
      seguimiento.addEventListener('click', function () { compartir(p, seguimiento, cuerpo); });
      acciones.appendChild(seguimiento);
    }
    var ver = enlaceFila(p);
    if (ver) acciones.appendChild(ver);
    if (!esChofer && !p.entregado && (item.punto || p.direccion)) {
      var textoCorregir = item.punto ? 'Corregir ubicación' : 'Ubicar a mano';
      var corregir = crear('button', 'mini', textoCorregir);
      corregir.type = 'button';
      var editor = null;
      corregir.addEventListener('click', function () {
        if (editor) { editor.remove(); editor = null; corregir.textContent = textoCorregir; vistaPrevia(null); return; }
        editor = editorUbicacion(p);
        cuerpo.appendChild(editor);
        corregir.textContent = 'Cerrar';
        if (item.punto) mapa.panTo([item.punto.lat, item.punto.lng]);
      });
      acciones.appendChild(corregir);
    }
    cuerpo.appendChild(acciones);
  }

  // ---------- Copiar y seguimiento ----------

  function nota(cuerpo, texto) {
    var p = cuerpo.querySelector('.nota-copia');
    if (!p) { p = crear('p', 'nota-copia'); cuerpo.appendChild(p); }
    p.textContent = texto;
    return p;
  }

  // El botón queda en verde unos segundos para que se note que copió.
  function marcarCopiado(boton, texto) {
    var original = boton.getAttribute('data-texto') || boton.textContent;
    boton.setAttribute('data-texto', original);
    boton.textContent = texto;
    boton.classList.add('copiado');
    clearTimeout(boton.espera);
    boton.espera = setTimeout(function () { boton.textContent = original; boton.classList.remove('copiado'); }, 4000);
  }

  function copiar(texto, boton, listo, cuerpo) {
    var intento = navigator.clipboard ? navigator.clipboard.writeText(texto) : Promise.reject(new Error('sin portapapeles'));
    return intento.then(function () { marcarCopiado(boton, listo); return true; }).catch(function () {
      var p = nota(cuerpo, 'No se pudo copiar solo. Copialo de acá:');
      var campo = crear('textarea');
      campo.readOnly = true;
      campo.value = texto;
      p.appendChild(campo);
      campo.select();
      return false;
    });
  }

  function reloj(minutos) { return minutos == null ? '' : hhmm(minutos); }

  // La oficina solo copia el link: la camioneta la elige el chofer al empezar
  // y desde ese momento el mismo link muestra dónde está.
  async function compartir(pedido, boton, cuerpo) {
    var anterior = cuerpo.querySelector('.nota-copia');
    if (anterior) anterior.remove();
    boton.disabled = true;
    boton.textContent = 'Preparando…';
    try {
      var numeroDe = await GanaderaSeguimiento.publicar(datosDeRuta());
      var url = new URL('cliente.html?id=' + encodeURIComponent(numeroDe(pedido)), window.location.href).href;
      boton.disabled = false;
      boton.textContent = 'Copiar seguimiento';
      await copiar('Seguimiento de tu pedido · Ganadera Panamericana\n' + url, boton, '✓ Seguimiento copiado', cuerpo);
    } catch (e) {
      boton.disabled = false;
      boton.textContent = 'Copiar seguimiento';
      nota(cuerpo, e.message || 'No se pudo crear el seguimiento.');
    }
  }

  function dibujarMapa(plan) {
    if (!window.L) { $('mapa').textContent = 'No se pudo cargar el mapa.'; return; }
    if (!mapa) {
      mapa = L.map('mapa', { attributionControl: true }).setView([-34.52, -58.55], 11);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapa);
      capa = L.layerGroup().addTo(mapa);
      capaCamionetas = L.layerGroup().addTo(mapa);
      capaVista = L.layerGroup().addTo(mapa);
    }
    mapa.invalidateSize();
    capa.clearLayers();
    capaVista.clearLayers();
    var limites = [];
    function icono(clase, texto) { return L.divIcon({ className: '', html: '<div class="pin ' + clase + '">' + texto + '</div>', iconSize: [30, 30], iconAnchor: [15, 15] }); }
    Object.keys(RETIROS).forEach(function (c) {
      if (estado.filtro !== 'todos' && estado.filtro !== c) return;
      var r = RETIROS[c];
      L.marker([r.lat, r.lng], { icon: icono('retiro-pin ' + c, r.marca), title: 'Retiro ' + r.nombre }).addTo(capa);
      limites.push([r.lat, r.lng]);
    });
    plan.items.forEach(function (item) {
      if (!item.punto) return;
      var m = L.marker([item.punto.lat, item.punto.lng], {
        icon: icono(colorDe(item), item.pedido.entregado ? '✓' : (item.pedido.cancelado ? '✕' : Number(item.numero) || '•')),
        title: item.pedido.cliente
      }).addTo(capa);
      limites.push([item.punto.lat, item.punto.lng]);
    });
    dibujarCamionetas();
    camionetasVisibles().forEach(function (c) { limites.push([c.lat, c.lng]); });
    if (limites.length > 1) mapa.fitBounds(limites, MARGEN_MAPA);
    var linea = plan.paradas.map(function (p) { return p.tipo === 'retiro' ? RETIROS[p.punto] : p.item.punto; });
    if (linea.length < 2) return;
    var capaActual = capa, turno = turnoPlan, planActual = plan;
    fetch('https://router.project-osrm.org/route/v1/driving/' + linea.map(function (p) { return p.lng + ',' + p.lat; }).join(';') + '?overview=full&geometries=geojson')
      .then(function (r) { return r.json(); })
      .then(function (d) { return d.routes[0].geometry.coordinates.map(function (c) { return [c[1], c[0]]; }); })
      .catch(function () { return linea.map(function (p) { return [p.lat, p.lng]; }); })
      .then(function (coords) {
        if (turno === turnoPlan && estado.plan === planActual) L.polyline(coords, { color: '#d92b2b', weight: 4, opacity: 0.8 }).addTo(capaActual);
      });
  }

  // ---------- Camionetas (GPS) ----------

  // Son las posiciones de este momento: solo tienen sentido mirando el día de hoy.
  function camionetasVisibles() {
    return !esChofer && estado.clave && fechaElegida() === fechaISO(0) ? camionetas : [];
  }

  function horaDe(ms) {
    return new Intl.DateTimeFormat('es-AR', { timeZone: ZONA_HORARIA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  }

  function estadoCamioneta(c) {
    var min = c.hora ? Math.max(0, Math.round((Date.now() - c.hora) / 60000)) : null;
    var vieja = min == null || min > 30;
    var andando = !vieja && c.kmh >= 5;
    var texto = vieja ? 'Sin señal reciente' : andando ? 'En marcha · ' + c.kmh + ' km/h' : 'Detenida';
    if (min != null) texto += vieja ? ' · última a las ' + horaDe(c.hora) : min < 1 ? ' · recién' : ' · hace ' + min + ' min';
    return { texto: texto, clase: vieja ? 'sin-senal' : andando ? 'andando' : 'detenida' };
  }

  function dibujarCamionetas() {
    var lista = camionetasVisibles();
    var caja = $('camionetas');
    caja.textContent = '';
    caja.hidden = esChofer || fechaElegida() !== fechaISO(0) || (!lista.length && !errorGPS);
    if (capaCamionetas) capaCamionetas.clearLayers();
    lista.forEach(function (c, i) {
      var e = estadoCamioneta(c);
      var boton = crear('button', 'camioneta ' + e.clase);
      boton.type = 'button';
      boton.appendChild(crear('b', '', '🚚 ' + c.patente));
      boton.appendChild(crear('span', '', e.texto));
      boton.addEventListener('click', function () { if (mapa) mapa.setView([c.lat, c.lng], 15); });
      caja.appendChild(boton);
      if (!capaCamionetas) return;
      // Si están juntas (por ejemplo cargando), el segundo cartel va abajo para que se lean los dos.
      var encima = lista.slice(0, i).some(function (otra) { return lineaRecta(otra, c) < 300; });
      L.marker([c.lat, c.lng], {
        icon: L.divIcon({ className: '', html: '<div class="camion ' + e.clase + (encima ? ' abajo' : '') + '">🚚 ' + c.patente + '</div>', iconSize: [96, 28], iconAnchor: [48, encima ? -8 : 36] }),
        title: c.patente + ' · ' + e.texto, zIndexOffset: 1000
      }).addTo(capaCamionetas).bindPopup(c.patente + ' · ' + e.texto);
    });
    if (errorGPS && !caja.hidden) caja.appendChild(crear('p', 'sub', 'No se pudo consultar el GPS. Se vuelve a intentar en un minuto.'));
  }

  async function buscarCamionetas() {
    if (esChofer || consultandoGPS || document.hidden || !estado.clave || $('panel').hidden || fechaElegida() !== fechaISO(0)) return;
    consultandoGPS = true;
    try {
      var respuesta = await fetch(API_CAMIONETAS, { headers: { 'x-clave-chofer': estado.clave }, cache: 'no-store', signal: conLimite(20000) });
      if (respuesta.status === 401) return; // la clave la resuelve la carga de pedidos
      var datos = await respuesta.json();
      if (!datos.ok) throw new Error('gps');
      var primeraVez = !camionetas.length;
      camionetas = datos.camionetas || [];
      errorGPS = false;
      dibujarCamionetas();
      // Al aparecer por primera vez se agranda el mapa para que entren; después no se mueve solo.
      if (primeraVez && mapa && estado.plan && camionetas.length) {
        var limites = mapa.getBounds();
        if (!camionetas.every(function (c) { return limites.contains([c.lat, c.lng]); })) {
          camionetas.forEach(function (c) { limites.extend([c.lat, c.lng]); });
          mapa.fitBounds(limites, MARGEN_MAPA);
        }
      }
    } catch (e) {
      errorGPS = true;
      dibujarCamionetas();
    } finally {
      consultandoGPS = false;
    }
  }

  function dibujar(plan) {
    estado.plan = plan;
    // Si alguien está escribiendo un cambio o tiene un menú abierto, no se le borra: se redibuja al cerrar.
    if (!esChofer && document.querySelector('.form-edicion, .menu-tarjeta')) { pendienteRedibujar = true; return; }
    dibujarResumen(plan);
    dibujarAvisos(plan);
    dibujarParadas(plan);
    dibujarMapa(plan);
  }

  function recalcular() {
    if (!estado.datos) return;
    var turno = ++turnoPlan;
    planificar(estado.datos.pedidos).then(function (plan) {
      if (turno !== turnoPlan) return;
      dibujar(plan);
      var partes = [];
      if (esChofer) { mostrarAviso(''); avisarMapaListo(plan); return; }
      if (plan.delChofer) partes.push('El orden de las paradas es el que dejó el chofer en su celular.');
      if (estado.datos.sinFecha) partes.push(estado.datos.sinFecha + ' pedido(s) en la planilla sin fecha de entrega.');
      if (plan.estimada && plan.paradas.length) partes.push('Los tiempos son aproximados: el servicio de rutas no respondió.');
      mostrarAviso(partes.join(' '));
    }).catch(function () { mostrarAviso('No se pudo calcular la ruta. Tocá Actualizar.'); });
  }

  // ---------- Carga ----------

  function pedirClave(mensaje) {
    $('panel').hidden = true;
    $('selector-dia').hidden = true;
    $('ingreso').hidden = false;
    $('ingreso-error').textContent = mensaje || '';
  }

  function fechaElegida() {
    return estado.modo === 'hoy' ? fechaISO(0) : estado.modo === 'manana' ? fechaISO(1) : estado.fecha;
  }

  function marcarControles() {
    var fecha = fechaElegida();
    var larga = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(fecha + 'T12:00:00Z'));
    $('fecha-texto').textContent = larga.charAt(0).toUpperCase() + larga.slice(1) +
      (estado.datos && estado.datos.fecha === fecha ? ' · actualizado ' + estado.datos.actualizado : '');
    $('dia-hoy').classList.toggle('activo', estado.modo === 'hoy');
    $('dia-manana').classList.toggle('activo', estado.modo === 'manana');
    $('dia-otro').value = fecha;
    document.querySelectorAll('[data-filtro]').forEach(function (b) {
      b.classList.toggle('activo', b.dataset.filtro === estado.filtro);
      b.setAttribute('aria-pressed', String(b.dataset.filtro === estado.filtro));
    });
  }

  var cargando = 0; // número de la lectura de la planilla en marcha (0: ninguna)
  var huella = ''; // la última respuesta de la planilla tal como llegó, para no redibujar si no cambió nada
  var falloCarga = false;

  // deFondo: se actualiza sola, sin apagar el botón ni borrar lo que se está viendo.
  // urgente: otro dispositivo avisó un cambio; no espera a la lectura que esté en marcha.
  async function cargar(deFondo, urgente) {
    if (!estado.clave) { pedirClave(); return; }
    if (deFondo && cargando && !urgente) return;
    var turno = cargando = ++turnoCarga;
    var fecha = fechaElegida();
    $('ingreso').hidden = true;
    $('selector-dia').hidden = false;
    $('panel').hidden = false;
    if (!deFondo) $('actualizar').disabled = true;
    if (estado.datos && estado.datos.fecha !== fecha) {
      estado.datos = null; estado.plan = null;
      ['resumen', 'retiros', 'avisos', 'paradas', 'enlaces-mapa'].forEach(function (id) { $(id).textContent = ''; });
      if (capa) capa.clearLayers();
    }
    marcarControles();
    dibujarCamionetas();
    if (!deFondo) buscarCamionetas();
    if (!estado.datos) mostrarAviso('Buscando pedidos…');
    var datos = null, texto = '';
    try {
      var respuesta = await fetch(API + '?fecha=' + fecha, { headers: { 'x-clave-chofer': estado.clave }, cache: 'no-store', signal: conLimite(20000) });
      if (turno !== turnoCarga) return;
      if (respuesta.status === 401) {
        estado.clave = ''; estado.datos = null;
        guardar('ganadera-clave-pedidos', '');
        pedirClave('Clave incorrecta.');
        return;
      }
      datos = await respuesta.json();
      if (turno !== turnoCarga) return;
      if (!datos.ok) { falloCarga = true; mostrarAviso(datos.error || 'No se pudieron leer los pedidos.'); return; }
    } catch (e) {
      if (turno !== turnoCarga) return;
      falloCarga = true;
      mostrarAviso(estado.datos ? 'Sin conexión: estás viendo lo de las ' + estado.datos.actualizado + '. Se vuelve a intentar solo.' : 'Sin conexión. Revisá la señal y tocá Actualizar.');
      return;
    } finally {
      // El botón depende solo de la planilla: nunca espera al mapa ni al buscador de direcciones.
      if (cargando === turno) { cargando = 0; $('actualizar').disabled = false; }
    }
    guardar('ganadera-clave-pedidos', estado.clave);
    texto = JSON.stringify([datos.fecha, datos.sinFecha, datos.pedidos]);
    if (estado.datos && estado.plan && texto === huella) {
      estado.datos.actualizado = datos.actualizado;
      marcarControles();
      if (esChofer) avisarMapaListo(estado.plan); // sin redibujar, para no moverle el mapa
      if (falloCarga) { falloCarga = false; recalcular(); }
      if (!deFondo) ubicarFaltantes(estado.datos);
      return;
    }
    huella = texto;
    falloCarga = false;
    estado.datos = datos;
    marcarControles();
    escucharOrdenDelChofer(fecha);
    escucharCambios(fecha);
    var dibujado = false;
    await Promise.race([esperar(4000), traerUbicacionesCompartidas(datos.pedidos).then(function (cambio) {
      if (cambio && dibujado && estado.datos === datos) recalcular();
    })]);
    if (estado.datos !== datos) return;
    dibujado = true;
    // En la oficina se ve el cambio enseguida y las direcciones nuevas se ubican después.
    // El celular del chofer espera a tenerlas todas, para no empezar un recorrido incompleto.
    if (esChofer) await ubicarFaltantes(datos);
    else ubicarFaltantes(datos);
    if (estado.datos === datos) recalcular();
  }

  var ubicando = null, noEncontradas = {};
  async function ubicarFaltantes(datos) {
    if (ubicando === datos) return;
    var faltan = datos.pedidos.filter(function (p) {
      var clave = claveUbicacion(p);
      return p.direccion && !ubicaciones[clave] && !(Date.now() - noEncontradas[clave] < 600000);
    });
    if (!faltan.length) return;
    ubicando = datos;
    for (var i = 0; i < faltan.length; i++) {
      mostrarAviso('Ubicando direcciones en el mapa… ' + (i + 1) + ' de ' + faltan.length);
      var punto = null;
      try { punto = await ubicar(faltan[i]); } catch (e) { /* queda como no encontrada */ }
      if (!punto) noEncontradas[claveUbicacion(faltan[i])] = Date.now();
      if (estado.datos !== datos) return; // llegó una lectura nueva, que ubica las suyas
      if (punto && !esChofer) recalcular();
    }
    ubicando = null;
    if (!esChofer) recalcular();
  }

  // Lo que se guardó en la planilla se ve en el momento; después se confirma con la planilla y se avisa a los demás.
  function trasGuardar(pedido, cambios) {
    var datos = estado.datos;
    if (datos) {
      // Mientras se editaba pudo llegar una lectura nueva: se busca el mismo pedido en la lista actual.
      datos.pedidos.forEach(function (p) { if (p.fila === pedido.fila && p.cliente === pedido.cliente) Object.assign(p, cambios); });
      huella = '';
      recalcular();
      try { GanaderaSeguimiento.avisarCambio(datos.fecha).catch(function () {}); } catch (e) { /* los demás lo ven en la próxima lectura */ }
    }
    cargar(true, true);
  }

  // Otro dispositivo cambió algo en la planilla: se vuelve a leer en el momento.
  var dejarDeEscucharCambios = null, cambiosDe = '';
  function escucharCambios(fecha) {
    if (cambiosDe === fecha) return;
    if (dejarDeEscucharCambios) dejarDeEscucharCambios();
    dejarDeEscucharCambios = null;
    cambiosDe = fecha;
    try { dejarDeEscucharCambios = GanaderaSeguimiento.observarCambios(fecha, function () { if (aLaVista()) cargar(true, true); }); } catch (e) { cambiosDe = ''; }
  }

  // El mapa del celular del chofer está oculto mientras mira la pestaña Pedidos.
  function aLaVista() { return !document.hidden && !!estado.clave && !$('panel').hidden && (!esChofer || window.innerWidth > 0); }

  $('ingreso').addEventListener('submit', function (e) {
    e.preventDefault();
    estado.clave = $('clave').value.trim().toUpperCase();
    $('clave').value = '';
    cargar();
  });
  $('dia-hoy').addEventListener('click', function () { estado.modo = 'hoy'; cargar(); });
  $('dia-manana').addEventListener('click', function () { estado.modo = 'manana'; cargar(); });
  $('dia-otro').min = lunesDeLaSemana();
  $('dia-otro').max = fechaISO(7);
  $('dia-otro').addEventListener('change', function () {
    var v = $('dia-otro').value;
    if (!v) return;
    if (v < $('dia-otro').min || v > $('dia-otro').max) {
      mostrarAviso('Se puede ver desde el lunes de esta semana hasta 7 días adelante.');
      return;
    }
    estado.modo = v === fechaISO(0) ? 'hoy' : v === fechaISO(1) ? 'manana' : 'otra';
    estado.fecha = v;
    cargar();
  });
  $('actualizar').addEventListener('click', function () { noEncontradas = {}; cargar(); });
  document.querySelectorAll('[data-filtro]').forEach(function (b) {
    b.addEventListener('click', function () { estado.filtro = b.dataset.filtro; marcarControles(); recalcular(); });
  });
  $('salida').addEventListener('change', recalcular);
  $('minutos').addEventListener('change', recalcular);
  // Se actualiza cada vez que alguien entra: al abrir la página y al volver a ella.
  document.addEventListener('visibilitychange', function () {
    if (aLaVista()) cargar(true, true);
  });
  // Y sola, sin tocar nada: cada minuto (por lo que se cambia a mano en la planilla) y cuando vuelve la señal.
  setInterval(function () { if (aLaVista()) cargar(true); }, 60000);
  window.addEventListener('online', function () { if (aLaVista()) cargar(true, true); });
  setInterval(function () {
    if (pendienteRedibujar && !document.querySelector('.form-edicion, .menu-tarjeta')) { pendienteRedibujar = false; recalcular(); }
  }, 1000);

  setInterval(buscarCamionetas, 60000);
  // Cada minuto se fija si alguien corrigió una ubicación (la oficina desde el panel o el chofer desde su celular).
  setInterval(function () {
    if (document.hidden || !estado.datos || !estado.clave) return;
    traerUbicacionesCompartidas(estado.datos.pedidos).then(function (cambio) { if (cambio) recalcular(); });
  }, 60000);

  var pedida = /[?&]fecha=(\d{4}-\d{2}-\d{2})/.exec(window.location.search);
  if (esChofer && pedida) { estado.modo = 'otra'; estado.fecha = pedida[1]; }
  cargar();
})();
