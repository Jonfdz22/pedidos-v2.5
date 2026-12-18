(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const abrir = $('pedidoImportarExcel');
  const archivo = $('pedidoArchivoExcel');
  const modal = $('modalImportarPedido');
  const destinoUI = $('pedidoImportarDestino');
  const estado = $('pedidoImportarEstado');
  const detalle = $('pedidoImportarDetalles');
  const tabla = $('pedidoImportarFilas');
  const avisosUI = $('pedidoImportarAvisos');
  const aplicar = $('pedidoImportarAplicar');
  const cancelar = $('pedidoImportarCancelar');
  const unidades = new Set(['PIEZA', 'GALON', 'LITRO', 'CUBETA']);
  const dinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
  let revision;
  let lectura = 0;

  const texto = valor => String(valor ?? '').trim();
  const clave = valor => texto(valor).replace(/\s+/g, ' ').toUpperCase();
  const encabezado = valor => clave(valor).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[.:]/g, '');
  const deSucursal = (linea, sucursal) => linea.sucursal === sucursal || !linea.sucursal;
  const puedeImportar = () => tabActual === 'pedido' && permisoPestana('pedido');

  function numero(valor, moneda = false) {
    if (typeof valor === 'number') return Number.isFinite(valor) && valor >= 0 ? valor : null;
    const dato = moneda ? texto(valor).replace(/^MXN\s*/i, '').replace(/^\$\s*/, '') : texto(valor);
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(dato)) return null;
    const importe = Number(dato.replace(/,/g, ''));
    return Number.isFinite(importe) ? importe : null;
  }

  function leerPedido(libro) {
    const nombres = [...libro.SheetNames].sort((a, b) => Number(clave(b) === 'PEDIDO') - Number(clave(a) === 'PEDIDO'));
    for (const nombre of nombres) {
      const hoja = libro.Sheets[nombre];
      if (!hoja['!ref']) continue;
      const rango = XLSX.utils.decode_range(hoja['!ref']);
      if (rango.e.r - rango.s.r > 50000 || rango.e.c - rango.s.c > 100) continue;
      const filas = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: '', blankrows: true });
      const cabeza = filas.findIndex(fila => {
        const titulos = fila.map(encabezado);
        return titulos.includes('PIDO') && titulos.some(h => h === 'REX' || h === 'SKU' || h === 'CLAVE');
      });
      if (cabeza < 0) continue;
      const titulos = filas[cabeza].map(encabezado);
      const colSku = titulos.findIndex(h => h === 'REX' || h === 'SKU' || h === 'CLAVE');
      const colPido = titulos.indexOf('PIDO');
      const colDesc = titulos.indexOf('DESCRIPCION');
      const colPrecio = titulos.indexOf('PRECIO');
      const colUm = titulos.indexOf('UM');
      let sucursalArchivo = '';
      for (const fila of filas.slice(0, cabeza)) {
        const indice = fila.findIndex(celda => encabezado(celda) === 'SUCURSAL');
        if (indice >= 0) sucursalArchivo = texto(fila[indice + 1]);
      }

      const productosArchivo = new Map();
      const duplicados = new Set();
      const avisos = [];
      for (let i = cabeza + 1; i < filas.length; i++) {
        const fila = filas[i];
        const celdaSku = hoja[XLSX.utils.encode_cell({ r: i + rango.s.r, c: colSku + rango.s.c })];
        const sku = clave(/^0\d+$/.test(celdaSku?.w ?? '') ? celdaSku.w : fila[colSku]);
        const descripcion = texto(fila[colDesc]);
        if (/^(TOTAL(?:ES)?|SUBTOTAL)$/.test(sku) || (!sku && /^(TOTAL(?:ES)?|SUBTOTAL)$/.test(clave(descripcion)))) continue;
        if (!sku && !descripcion && !texto(fila[colPido])) continue;
        const linea = i + rango.s.r + 1;
        const cantidad = numero(fila[colPido]);
        if (!sku || /[\x00-\x1f\x7f]/.test(sku) || !Number.isSafeInteger(cantidad)) {
          avisos.push(`Fila ${linea} · Revisa la clave y la cantidad de Pido.`);
          continue;
        }
        const precioTexto = texto(fila[colPrecio]);
        const precio = numero(fila[colPrecio], true);
        const anterior = productosArchivo.get(sku);
        if (!anterior) {
          productosArchivo.set(sku, { sku, cantidad, descripcion, precio, precioInvalido: Boolean(precioTexto) && precio === null, um: encabezado(fila[colUm]) });
        } else if (anterior.cantidad !== cantidad) {
          duplicados.add(sku);
        }
      }
      for (const sku of duplicados) {
        productosArchivo.delete(sku);
        avisos.push(`${sku} · Aparece con cantidades distintas en Pido.`);
      }
      return { productosArchivo, avisos, sucursalArchivo };
    }
    throw new Error('Usa el formato que descarga Pedidos. Debe incluir las columnas Rex y Pido.');
  }

  function prepararCambios(carga) {
    const actuales = pedido.filter(p => deSucursal(p, carga.sucursal));
    carga.pedidoRevisado = JSON.stringify(actuales);
    const porSku = new Map();
    for (const p of actuales) {
      const sku = clave(p.sku);
      const coincidencia = porSku.get(sku);
      const cantidad = numero(p.cantidad) ?? 0;
      if (coincidencia) coincidencia.cantidad += cantidad;
      else porSku.set(sku, { producto: p, cantidad });
    }

    const cambios = new Map();
    const avisos = [...carga.avisos];
    const conteo = { agregar: 0, actualizar: 0, retirar: 0 };
    for (const fila of carga.productosArchivo.values()) {
      const existente = porSku.get(fila.sku);
      if (fila.cantidad === (existente?.cantidad ?? 0)) continue;
      if (existente) {
        const accion = fila.cantidad === 0 ? 'retirar' : 'actualizar';
        cambios.set(fila.sku, { accion, cantidad: fila.cantidad, anterior: existente.cantidad, producto: existente.producto });
        conteo[accion]++;
        continue;
      }
      const referencia = buscarProductoPorSku(fila.sku);
      const descripcion = fila.descripcion || referencia?.descripcion;
      if (!descripcion || fila.precioInvalido) {
        avisos.push(`${fila.sku} · ${fila.precioInvalido ? 'El precio del Excel es inválido.' : 'Agrega la descripción en el Excel.'}`);
        continue;
      }
      const um = unidades.has(fila.um) ? fila.um : referencia?.um;
      const producto = {
        sku: fila.sku, descripcion, precio: fila.precio ?? numero(referencia?.precio, true) ?? 0,
        um: unidades.has(um) ? um : detectarUM(fila.sku), cantidad: fila.cantidad, fuente: referencia?.fuente || 'Excel'
      };
      cambios.set(fila.sku, { accion: 'agregar', cantidad: fila.cantidad, anterior: 0, producto });
      conteo.agregar++;
    }
    Object.assign(carga, { cambios, avisosPlan: avisos, conteo });
  }

  function mostrarRevision(carga, actualizado = false) {
    prepararCambios(carga);
    const { agregar, actualizar, retirar } = carga.conteo;
    const totales = `${agregar} nuevos · ${actualizar} por actualizar · ${retirar} por retirar.`;
    estado.textContent = (actualizado ? 'El pedido cambió mientras lo revisabas. Comprueba las cantidades antes de aplicar. ' : '') + totales;
    if (!carga.cambios.size) estado.textContent += ' El archivo no tiene cambios aplicables.';
    if (carga.cambios.size > 30) estado.textContent += ' Se muestran los primeros 30 cambios.';
    if (carga.avisosPlan.length) estado.textContent += ` ${carga.avisosPlan.length} avisos.`;
    aplicar.disabled = !carga.cambios.size;
    detalle.hidden = !carga.cambios.size;
    tabla.replaceChildren();
    for (const cambio of [...carga.cambios.values()].slice(0, 30)) {
      const fila = tabla.insertRow();
      fila.insertCell().textContent = cambio.producto.sku;
      const descripcion = fila.insertCell();
      descripcion.textContent = cambio.producto.descripcion || '—';
      if (cambio.accion === 'agregar') {
        const precio = document.createElement('div');
        precio.className = 'small';
        precio.textContent = dinero.format(cambio.producto.precio);
        descripcion.append(precio);
      }
      fila.insertCell().textContent = cambio.anterior;
      fila.insertCell().textContent = cambio.cantidad;
      fila.insertCell().textContent = { agregar: 'Agregar', actualizar: 'Actualizar', retirar: 'Retirar' }[cambio.accion];
    }
    avisosUI.replaceChildren();
    avisosUI.hidden = !carga.avisosPlan.length;
    for (const texto of carga.avisosPlan.slice(0, 10)) {
      const aviso = document.createElement('li');
      aviso.textContent = texto;
      avisosUI.append(aviso);
    }
    if (carga.avisosPlan.length > 10) {
      const aviso = document.createElement('li');
      aviso.textContent = `${carga.avisosPlan.length - 10} avisos más.`;
      avisosUI.append(aviso);
    }
  }

  function cerrar() {
    lectura++;
    revision = null;
    const estabaAbierto = modal.classList.contains('activo');
    modal.classList.remove('activo');
    if (estabaAbierto && puedeImportar()) abrir.focus();
  }

  async function seleccionarArchivo() {
    const file = archivo.files[0];
    archivo.value = '';
    if (!file || !puedeImportar()) return;
    const turno = ++lectura;
    const destino = { sucursal: sucursalActual, usuario: usuarioLogueado, nombre: getSucursalActual().nombre };
    revision = null;
    aplicar.disabled = true;
    detalle.hidden = avisosUI.hidden = true;
    destinoUI.textContent = `${file.name} · Pedido de ${destino.nombre}`;
    estado.textContent = 'Leyendo el Excel…';
    modal.classList.add('activo');
    cancelar.focus();
    try {
      if (file.size > 12 * 1024 * 1024) throw new Error('Selecciona un Excel de hasta 12 MB.');
      const datos = await file.arrayBuffer();
      if (turno !== lectura || !modal.classList.contains('activo')) return;
      const carga = leerPedido(XLSX.read(datos, { type: 'array' }));
      if (!puedeImportar() || destino.sucursal !== sucursalActual || destino.usuario !== usuarioLogueado) {
        throw new Error('La sucursal o el usuario cambió. Vuelve a seleccionar el Excel.');
      }
      if (carga.sucursalArchivo && clave(carga.sucursalArchivo) !== clave(destino.nombre)) {
        destinoUI.textContent = `${file.name} · El archivo indica ${carga.sucursalArchivo}. Los cambios se aplicarán en ${destino.nombre}.`;
      }
      revision = { ...carga, ...destino };
      mostrarRevision(revision);
    } catch (error) {
      if (turno === lectura) estado.textContent = error.message || 'No se pudo leer el Excel.';
    }
  }

  function aplicarCambios() {
    const carga = revision;
    if (!carga?.cambios.size || !puedeImportar() || !modal.classList.contains('activo')) return;
    if (sucursalActual !== carga.sucursal || usuarioLogueado !== carga.usuario) {
      estado.textContent = 'La sucursal o el usuario cambió. Vuelve a seleccionar el Excel.';
      aplicar.disabled = true;
      return;
    }
    if (JSON.stringify(pedido.filter(p => deSucursal(p, carga.sucursal))) !== carga.pedidoRevisado) {
      mostrarRevision(carga, true);
      return;
    }
    const actualizados = new Set();
    const anterior = pedido;
    pedido = anterior.flatMap(p => {
      const sku = clave(p.sku);
      const cambio = deSucursal(p, carga.sucursal) ? carga.cambios.get(sku) : null;
      if (!cambio) return [p];
      if (cambio.accion === 'retirar' || actualizados.has(sku)) return [];
      actualizados.add(sku);
      return [{ ...p, cantidad: cambio.cantidad, sucursal: carga.sucursal }];
    });
    const fecha = new Date().toISOString();
    for (const { producto, accion } of carga.cambios.values()) {
      if (accion === 'agregar') pedido.push({ ...producto, sucursal: carga.sucursal, agregadoPor: carga.usuario, fecha });
    }
    if (!guardarEstado()) {
      pedido = anterior;
      estado.textContent = 'No se pudo guardar el pedido en este dispositivo. Tus cambios siguen en la vista previa.';
      return;
    }
    renderPedido();
    cerrar();
    toast('✔ Pedido actualizado desde Excel');
  }

  abrir.addEventListener('click', () => { if (puedeImportar()) archivo.click(); });
  archivo.addEventListener('change', seleccionarArchivo);
  aplicar.addEventListener('click', aplicarCambios);
  cancelar.addEventListener('click', cerrar);
  modal.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    cerrar();
  });
  window.pedidosExcel = { cerrar };
})();
