(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const panel = $('ventaPreciosAdmin');
  const archivo = $('ventaPreciosArchivo');
  const mensaje = $('ventaPreciosMensaje');
  const formulario = $('ventaPreciosPublicar');
  const conflictosUI = $('ventaPreciosConflictos');
  const opcionesUI = $('ventaPreciosOpciones');
  const alta = $('ventaPreciosAlta');
  const productoManual = $('ventaPreciosProducto');
  const revisarManual = productoManual.querySelector('[type=submit]');
  const correo = $('ventaPreciosCorreo');
  const enviarEnlace = $('ventaPreciosEnviarEnlace');
  const verificacion = $('ventaPreciosVerificacion');
  const enlace = $('ventaPreciosEnlace');
  const botonPublicar = formulario.querySelector('[type=submit]');
  const cancelar = $('ventaPreciosCancelar');
  const limiteProductos = 20000;
  const dinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
  let origen = '';
  let catalogo = { version: 0, precios: {}, actualizado_en: null };
  let lista = new Map();
  let conexion = false;
  let solicitud;
  let vistaPrevia;
  let seleccion = 0;
  let publicando = false;
  let enviandoEnlace = false;
  let correoSolicitado = '';
  let clientePublicacion;

  const skuNormalizado = sku => String(sku ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
  const encabezado = valor => String(valor ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().toUpperCase().replace(/[.:]+/g, '').replace(/\s+/g, ' ');

  function puedeAdministrar() {
    return permisoPestana('baseDatos') && _esAdminSesion();
  }

  function mostrarMensaje(texto) {
    mensaje.textContent = texto;
    mensaje.hidden = !texto;
  }

  function reiniciarVistaPrevia() {
    seleccion++;
    vistaPrevia = null;
    formulario.reset();
    correoSolicitado = '';
    verificacion.hidden = true;
    formulario.hidden = true;
    archivo.value = '';
    $('ventaPreciosResumen').textContent = '';
    $('ventaPreciosOmitidos').textContent = '';
    $('ventaPreciosVistaPrevia').replaceChildren();
    conflictosUI.hidden = true;
    opcionesUI.replaceChildren();
    mostrarMensaje('');
  }

  function actualizarAcceso() {
    panel.hidden = !puedeAdministrar();
    if (panel.hidden) {
      reiniciarVistaPrevia();
      productoManual.reset();
      alta.open = false;
    }
  }

  function mostrarEstado() {
    const fecha = catalogo.actualizado_en;
    const fechaTexto = fecha ? new Date(fecha).toLocaleString('es-MX') : '';
    $('ventaPreciosEstado').textContent = fecha
      ? `${lista.size.toLocaleString('es-MX')} precios publicados · ${fechaTexto}${conexion ? '' : ' · Sin sincronizar'}`
      : (conexion ? 'Todavía no hay una lista publicada.' : 'Esperando conexión para consultar la lista.');
  }

  function cargarCatalogo(nuevo) {
    catalogo = nuevo;
    lista = new Map(Object.entries(nuevo.precios));
  }

  function revisarOrigen() {
    const actual = configSupabase.url || '';
    if (actual === origen) return;
    origen = actual;
    conexion = false;
    cargarCatalogo({ version: 0, precios: {}, actualizado_en: null });
    reiniciarVistaPrevia();
    try {
      const guardado = JSON.parse(localStorage.getItem('relma_precios_venta_' + origen));
      if (guardado?.version > 0 && guardado.precios) cargarCatalogo(guardado);
    } catch (_) { /* Se volverá a descargar al conectar. */ }
    mostrarEstado();
  }

  function guardarCatalogo(nuevo) {
    if (nuevo.version < catalogo.version) return;
    cargarCatalogo(nuevo);
    try { localStorage.setItem('relma_precios_venta_' + origen, JSON.stringify(nuevo)); } catch (_) {
      // La lista sigue disponible en memoria.
    }
    if (tabActual === 'ventas') ventaRapidaBuscar();
  }

  async function sincronizar(cliente) {
    try {
      const consulta = col => cliente.from('relma_precios_venta').select(col).eq('id', true).single();
      const { data: cabecera, error } = await consulta('version');
      if (error || !cabecera) throw error || new Error('Lista no disponible.');
      if (cliente !== supabaseClient) return false;
      if (cabecera.version !== catalogo.version) {
        const { data, error: fallo } = await consulta('version,precios,actualizado_en');
        if (fallo || !data) throw fallo || new Error('Lista no disponible.');
        if (cliente !== supabaseClient) return false;
        guardarCatalogo(data);
      }
      conexion = true;
    } catch (_) {
      if (cliente !== supabaseClient) return false;
      conexion = false;
    }
    mostrarEstado();
    return conexion;
  }

  function refrescar() {
    revisarOrigen();
    if ((!permisoPestana('ventas') && !puedeAdministrar()) || !supabaseClient || !navigator.onLine) {
      conexion = false;
      mostrarEstado();
      return Promise.resolve(false);
    }
    if (solicitud?.cliente === supabaseClient) return solicitud.promesa;
    const cliente = supabaseClient;
    const promesa = sincronizar(cliente).finally(() => {
      if (solicitud?.cliente === cliente) solicitud = null;
    });
    solicitud = { cliente, promesa };
    return promesa;
  }

  function leerImporte(valor) {
    if (typeof valor !== 'number') {
      const texto = String(valor ?? '').trim().replace(/^MXN\s*/i, '').replace(/^\$\s*/, '');
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(texto)) return null;
      valor = Number(texto.replace(/,/g, ''));
    }
    if (!Number.isFinite(valor) || valor <= 0 || valor > 10000000) return null;
    const centavos = Math.round(valor * 100);
    return centavos > 0 ? centavos / 100 : null;
  }

  function ubicarColumnas(filas) {
    const claves = ['CLAVE', 'SKU', 'REX', 'CODIGO', 'CODIGO DE PRODUCTO'];
    const precios = ['PRECIO DE VENTA', 'PRECIO VENTA', 'PRECIO UNITARIO', 'PRECIO U', 'PRECIO'];
    for (let i = 0; i < filas.length; i++) {
      const fila = filas[i].map(encabezado);
      const sku = fila.findIndex(valor => claves.includes(valor));
      const columnasPrecio = precios.map(valor => fila.indexOf(valor));
      const precio = columnasPrecio.find(indice => indice >= 0);
      if (sku >= 0 && precio != null) {
        const descripcion = fila.findIndex(valor => valor === 'DESCRIPCION' || valor === 'PRODUCTO');
        return { fila: i, sku, precio, descripcion };
      }
    }
    return null;
  }

  function leerHoja(libro) {
    for (const nombre of libro.SheetNames) {
      const hoja = libro.Sheets[nombre];
      if (!hoja['!ref']) continue;
      const rango = XLSX.utils.decode_range(hoja['!ref']);
      if (rango.e.r > 100000 || rango.e.c > 256) continue;
      const filas = XLSX.utils.sheet_to_json(hoja, { header: 1, defval: '', raw: true, blankrows: true });
      const columnas = ubicarColumnas(filas);
      if (!columnas) continue;
      const esCosto = filas.slice(0, columnas.fila).some(fila => fila.some((valor, i) => {
        const texto = encabezado(valor);
        return /^PRECIO(?: DE)? COST[OE]\b/.test(texto)
          || (texto === 'PRECIO' && /\bCOST[OE]\b/.test(encabezado(fila[i + 1])));
      }));
      if (esCosto) throw new Error('El reporte indica precio de costo. Exporta el reporte con Precio de Venta.');
      return { hoja, filas, columnas, rango };
    }
    throw new Error('El Excel debe tener encabezados Clave y Precio U. o Precio de Venta.');
  }

  function analizarExcel(libro) {
    const { hoja, filas, columnas, rango } = leerHoja(libro);
    const porSku = new Map();
    const omitidos = [];
    let repetidos = 0;
    for (let i = columnas.fila + 1; i < filas.length; i++) {
      const fila = filas[i];
      const celdaSku = hoja[XLSX.utils.encode_cell({ r: i + rango.s.r, c: columnas.sku + rango.s.c })];
      const rawSku = fila[columnas.sku];
      const formatoSku = /^0\d+$/.test(celdaSku?.w ?? '') ? celdaSku.w : rawSku;
      const sku = skuNormalizado(formatoSku);
      if (!sku || /^(TOTAL(?: GENERAL)?|SUBTOTAL)$/.test(sku)) continue;

      const precio = leerImporte(fila[columnas.precio]);
      if (precio === null || sku.length > 100 || /[\x00-\x1f\x7f]/.test(sku)) {
        omitidos.push(`Fila ${i + rango.s.r + 1} · ${sku.slice(0, 100)}`);
        continue;
      }
      const descripcion = String(fila[columnas.descripcion] ?? '').trim().slice(0, 240);
      if (!porSku.has(sku)) porSku.set(sku, new Map());
      const opciones = porSku.get(sku);
      const candidato = opciones.get(precio);
      const numeroFila = i + rango.s.r + 1;
      if (candidato) {
        if (!candidato.descripcion) candidato.descripcion = descripcion;
        candidato.filas.push(numeroFila);
        repetidos++;
      } else {
        opciones.set(precio, { precio, descripcion, filas: [numeroFila] });
      }
    }
    if (!porSku.size) throw new Error('El archivo no contiene precios de venta válidos mayores que cero.');
    if (porSku.size > limiteProductos) throw new Error('La carga admite hasta 20,000 claves por archivo.');
    const precios = new Map();
    const conflictos = new Map();
    for (const [sku, opciones] of porSku) {
      if (opciones.size === 1) precios.set(sku, opciones.values().next().value);
      else conflictos.set(sku, [...opciones.values()]);
    }
    return { precios, conflictos, omitidos, repetidos };
  }

  function mostrarConflictos(carga) {
    conflictosUI.hidden = !carga.conflictos.size;
    const filas = document.createDocumentFragment();
    for (const [sku, alternativas] of carga.conflictos) {
      const fila = document.createElement('tr');
      const vigente = carga.vigentes.get(sku);
      fila.insertCell().textContent = sku;
      fila.insertCell().textContent = vigente ? dinero.format(vigente.precio) : '—';
      const selector = document.createElement('select');
      selector.setAttribute('aria-label', 'Precio para ' + sku);
      selector.style.maxWidth = '100%';
      selector.add(new Option('Elige una opción', ''));
      selector.add(new Option('Dejar pendiente', 'omitir'));
      alternativas.forEach(({ precio, filas: numeros }, indice) => {
        const referencia = numeros.slice(0, 5).join(', ');
        const mas = numeros.length > 5 ? ` y ${numeros.length - 5} más` : '';
        selector.add(new Option(`${dinero.format(precio)} · ${numeros.length === 1 ? 'fila' : 'filas'} ${referencia}${mas}`, indice));
      });
      selector.addEventListener('change', () => {
        if (vistaPrevia !== carga || publicando) return;
        const eleccion = selector.value;
        if (eleccion === '') carga.elecciones.delete(sku);
        else carga.elecciones.set(sku, eleccion === 'omitir' ? null : alternativas[Number(eleccion)]);
        mostrarVistaPrevia();
      });
      fila.insertCell().append(selector);
      filas.append(fila);
    }
    opcionesUI.replaceChildren(filas);
  }

  function mostrarVistaPrevia() {
    const { precios, omitidos, repetidos, conflictos, elecciones, vigentes } = vistaPrevia;
    const propuestos = new Map(precios);
    let pendientes = 0;
    for (const [sku, elegido] of elecciones) {
      if (elegido) propuestos.set(sku, elegido);
      else pendientes++;
    }
    const cambios = new Map();
    let nuevos = 0;
    for (const [sku, p] of propuestos) {
      const vigente = vigentes.get(sku);
      const descripcion = p.descripcion || vigente?.descripcion || '';
      if (!vigente) nuevos++;
      if (vigente?.precio !== p.precio || vigente?.descripcion !== descripcion) cambios.set(sku, { precio: p.precio, descripcion });
    }
    vistaPrevia.cambios = cambios;
    const porRevisar = conflictos.size - elecciones.size;
    actualizarAccionesPublicacion();
    $('ventaPreciosResumen').textContent =
      `${nuevos} nuevos · ${cambios.size - nuevos} actualizados · ${propuestos.size - cambios.size} sin cambios · ${omitidos.length} omitidos.`;
    if (repetidos) $('ventaPreciosResumen').textContent += ` ${repetidos} repetidos con el mismo precio.`;
    if (porRevisar) $('ventaPreciosResumen').textContent += ` ${porRevisar} por revisar.`;
    if (pendientes) $('ventaPreciosResumen').textContent += ` ${pendientes} dejados pendientes.`;
    const muestra = $('ventaPreciosVistaPrevia');
    muestra.replaceChildren();
    for (const [sku, p] of [...cambios].slice(0, 20)) {
      const fila = muestra.insertRow();
      fila.insertCell().textContent = sku;
      fila.insertCell().textContent = p.descripcion || '—';
      const vigente = vigentes.get(sku);
      fila.insertCell().textContent = vigente ? dinero.format(vigente.precio) : '—';
      fila.insertCell().textContent = dinero.format(p.precio);
    }
    $('ventaPreciosOmitidos').textContent = omitidos.length
      ? 'Importe vacío, cero o inválido, o clave no válida. ' + omitidos.slice(0, 8).join(' / ')
      : '';
    if (!cambios.size && !porRevisar) $('ventaPreciosResumen').textContent += ' No hay cambios para publicar.';
    if (cambios.size > 20) $('ventaPreciosResumen').textContent += ' Se muestran los primeros 20 cambios.';
  }

  async function revisarCarga(titulo, procesar) {
    if (!puedeAdministrar() || publicando) return;
    revisarOrigen();
    reiniciarVistaPrevia();
    const turno = seleccion;
    mostrarMensaje('Consultando la lista publicada…');
    try {
      const online = await refrescar();
      if (turno !== seleccion || !puedeAdministrar()) return;
      if (!online) throw new Error('Conéctate para consultar la lista publicada y vuelve a revisar el cambio.');
      const resultado = await procesar();
      if (turno !== seleccion || !puedeAdministrar()) return;
      vistaPrevia = { conflictos: new Map(), ...resultado, version: catalogo.version, vigentes: lista, elecciones: new Map() };
      mostrarConflictos(vistaPrevia);
      correo.value = usuarios[usuarioLogueado]?.email || '';
      mostrarVistaPrevia();
      formulario.hidden = false;
      mostrarMensaje(titulo);
    } catch (error) {
      if (turno === seleccion) mostrarMensaje(error.message || 'No se pudo preparar la publicación.');
    }
  }

  function seleccionarArchivo() {
    const file = archivo.files[0];
    if (!file) return;
    void revisarCarga(file.name, async () => {
      if (file.size > 12 * 1024 * 1024) throw new Error('Selecciona un Excel de hasta 12 MB.');
      const libro = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      return analizarExcel(libro);
    });
  }

  function revisarProducto(event) {
    event.preventDefault();
    const sku = skuNormalizado($('ventaPreciosSku').value);
    const descripcionEscrita = $('ventaPreciosDescripcion').value.trim();
    const precio = leerImporte($('ventaPreciosImporte').valueAsNumber);
    void revisarCarga('Precio de venta · ' + sku, () => {
      if (!sku || sku.length > 100 || /[\x00-\x1f\x7f]/.test(sku) || /^(TOTAL(?: GENERAL)?|SUBTOTAL)$/.test(sku)) {
        throw new Error('Escribe una clave de producto válida.');
      }
      if (precio === null) throw new Error('Escribe un precio de venta mayor que cero.');
      const descripcion = descripcionEscrita || lista.get(sku)?.descripcion || buscarProductoPorSku(sku)?.descripcion;
      if (!descripcion) throw new Error('Captura la descripción del producto para darlo de alta.');
      return { precios: new Map([[sku, { precio, descripcion: descripcion.slice(0, 240) }]]), omitidos: [], repetidos: 0 };
    });
  }

  function actualizarAccionesPublicacion() {
    const listo = Boolean(vistaPrevia?.cambios?.size && vistaPrevia.conflictos.size === vistaPrevia.elecciones.size);
    const verificacionPendiente = Boolean(correoSolicitado && correoSolicitado === correo.value.trim().toLowerCase());
    enviarEnlace.disabled = !listo || enviandoEnlace || publicando;
    botonPublicar.disabled = enviarEnlace.disabled || !verificacionPendiente || !enlace.value.trim();
    verificacion.hidden = !verificacionPendiente;
  }

  function obtenerClientePublicacion() {
    if (clientePublicacion?.referencia !== supabaseClient) {
      clientePublicacion = {
        referencia: supabaseClient,
        cliente: supabase.createClient(configSupabase.url, configSupabase.key, {
          auth: { flowType: 'implicit', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'relma-publicacion-precios' }
        })
      };
    }
    return clientePublicacion.cliente;
  }

  async function solicitarEnlace() {
    if (!puedeAdministrar() || !supabaseClient || enviarEnlace.disabled || !correo.reportValidity()) return;
    const email = correo.value.trim().toLowerCase();
    const turno = seleccion;
    enviandoEnlace = true;
    actualizarAccionesPublicacion();
    mostrarMensaje('Solicitando la verificación…');
    try {
      const { error } = await obtenerClientePublicacion().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
      if (error) throw error;
      if (turno !== seleccion || !puedeAdministrar() || correo.value.trim().toLowerCase() !== email) return;
      correoSolicitado = email;
      enlace.value = '';
      mostrarMensaje('Revisa tu correo y pega aquí el enlace o código para confirmar la publicación.');
    } catch (error) {
      if (turno !== seleccion) return;
      mostrarMensaje({
        otp_disabled: 'Esta cuenta no tiene habilitado el acceso por correo.',
        over_email_send_rate_limit: 'Espera un minuto antes de solicitar otra verificación y revisa tu correo.',
        email_address_not_authorized: 'Supabase no pudo enviar la verificación a ese correo. Revisa que sea el correo autorizado.'
      }[error.code] || 'No se pudo enviar la verificación. Comprueba el correo autorizado y la conexión.');
    } finally {
      enviandoEnlace = false;
      actualizarAccionesPublicacion();
    }
  }

  function datosDeVerificacion(valor, email) {
    if (/^\d{6,10}$/.test(valor)) return { email, token: valor, type: 'email' };
    try {
      const url = new URL(valor);
      const auth = new URL(configSupabase.url);
      const token = url.searchParams.get('token');
      if (url.protocol === 'https:' && url.origin === auth.origin && url.pathname === '/auth/v1/verify'
        && url.searchParams.get('type') === 'magiclink' && /^[a-f0-9]{56,64}$/i.test(token || '')) {
        return { token_hash: token, type: 'email' };
      }
    } catch (_) { /* El valor no es un enlace de verificación. */ }
    return null;
  }

  async function publicar(event) {
    event.preventDefault();
    if (!puedeAdministrar() || !vistaPrevia || !supabaseClient || publicando || botonPublicar.disabled) return;
    const preview = vistaPrevia;
    const cambios = Object.fromEntries(preview.cambios);
    const cliente = supabaseClient;
    const email = correoSolicitado;
    const datos = datosDeVerificacion(enlace.value.trim(), email);
    if (!datos) {
      mostrarMensaje('Pega la dirección completa del enlace sin abrirlo, o escribe el código del correo.');
      return;
    }
    enlace.value = '';
    const turno = seleccion;
    publicando = cancelar.disabled = archivo.disabled = correo.disabled = enlace.disabled = true;
    revisarManual.disabled = true;
    conflictosUI.disabled = true;
    actualizarAccionesPublicacion();
    mostrarMensaje('Verificando el correo…');
    let publicador;
    try {
      publicador = obtenerClientePublicacion();
      const acceso = await publicador.auth.verifyOtp(datos);
      if (acceso.error) throw acceso.error;
      if (turno !== seleccion || cliente !== supabaseClient || !puedeAdministrar()) return;
      if (acceso.data?.user?.email?.toLowerCase() !== email) {
        mostrarMensaje('La verificación pertenece a otro correo. Usa el mensaje recibido en el correo autorizado.');
        return;
      }
      mostrarMensaje('Publicando los precios…');
      const { data, error } = await publicador.rpc('relma_publicar_precios_venta', {
        p_version: preview.version, p_precios: cambios
      });
      if (error) throw error;
      if (cliente !== supabaseClient) return;
      guardarCatalogo({ ...data, precios: { ...catalogo.precios, ...cambios } });
      conexion = true;
      mostrarEstado();
      if (turno === seleccion) {
        reiniciarVistaPrevia();
        productoManual.reset();
        alta.open = false;
        mostrarMensaje('Precios publicados en todas las sucursales.');
      }
    } catch (error) {
      if (turno !== seleccion) return;
      if (error.code === '40001') {
        reiniciarVistaPrevia();
        void refrescar();
        mostrarMensaje('La lista se actualizó durante la revisión. Selecciona el Excel de nuevo para comparar.');
      } else {
        mostrarMensaje({
          otp_expired: 'El enlace o código venció o ya se usó. Solicita otra verificación por correo.',
          '42501': 'Esta cuenta de Supabase todavía no está autorizada para publicar precios.',
          '22023': 'La carga supera el tamaño permitido o contiene precios inválidos.'
        }[error.code] || 'No se pudo confirmar la publicación. Revisa la conexión e inténtalo nuevamente.');
      }
    } finally {
      await publicador?.auth.signOut({ scope: 'local' }).catch(() => {});
      publicando = cancelar.disabled = archivo.disabled = correo.disabled = enlace.disabled = false;
      revisarManual.disabled = false;
      conflictosUI.disabled = false;
      actualizarAccionesPublicacion();
    }
  }

  archivo.addEventListener('change', seleccionarArchivo);
  productoManual.addEventListener('submit', revisarProducto);
  formulario.addEventListener('submit', publicar);
  cancelar.addEventListener('click', reiniciarVistaPrevia);
  enviarEnlace.addEventListener('click', solicitarEnlace);
  correo.addEventListener('input', () => {
    correoSolicitado = '';
    enlace.value = '';
    actualizarAccionesPublicacion();
  });
  enlace.addEventListener('input', actualizarAccionesPublicacion);
  window.addEventListener('online', refrescar);
  window.addEventListener('offline', () => { conexion = false; mostrarEstado(); });
  function refrescarPestanaActiva() {
    if (!document.hidden && (tabActual === 'ventas' || (tabActual === 'baseDatos' && puedeAdministrar()))) void refrescar();
  }
  document.addEventListener('visibilitychange', refrescarPestanaActiva);
  setInterval(refrescarPestanaActiva, 15000);
  window.preciosVenta = {
    actualizarAcceso,
    refrescar,
    entradas: () => { revisarOrigen(); return lista.entries(); },
    obtener: sku => { revisarOrigen(); return lista.get(skuNormalizado(sku)); }
  };
  actualizarAcceso();
  refrescarPestanaActiva();
})();
