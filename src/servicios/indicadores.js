'use strict';
// Tablero: indicadores del PETI para el P01
//   KPI 1  Tiempo medio desde el reporte hasta la atención (solución)        — mensual
//   KPI 2  Reportes duplicados agrupados automáticamente (meta ≥ 90%; el resto se une a mano) — mensual
//   KPI 3  Incidencias atendidas dentro del plazo (meta ≥ 90%)               — mensual
const db = require('../db');
const { ahora, iso, sumarHoras, horasEntre } = require('../util');

const META_EN_PLAZO = 90;
// Meta propuesta de satisfacción (porcentaje de clientes que califican con 4 o 5 estrellas)
const META_SATISFACCION = 80;
const META_DUPLICADOS = 90;

// Indicadores estratégicos del PETI (KGI): se miden fuera del sistema y se actualizan una vez al año.
// Fuente: Memoria Anual 2025 de ENSA; metas: PETI (OTI 2 y OTI 4), alineadas al PEI (OEI 6 y OEI 2).
const ESTRATEGICOS = [
  { codigo: 'SAIDI', nombre: 'Duración de las interrupciones (SAIDI)', unidad: 'h', valor: 7.14, anio: 2025, meta: 6.41, sentido: 'menor',
    plazo: 'Dic-2028', alineacion: 'OEI 6 · OTI 2', fuente: 'Memoria Anual 2025 · INCIDENSA', aporte: 'El P01 aporta con el tiempo hasta el restablecimiento (KPI 1).' },
  { codigo: 'SAIFI', nombre: 'Frecuencia de las interrupciones (SAIFI)', unidad: 'veces', valor: 2.61, anio: 2025, meta: 2.91, sentido: 'menor',
    plazo: 'Dic-2028', alineacion: 'OEI 6 · OTI 2', fuente: 'Memoria Anual 2025 · INCIDENSA', aporte: 'Se mantiene dentro de la meta.' },
  { codigo: 'ISCAL', nombre: 'Satisfacción con la calidad percibida (ISCAL)', unidad: 'pts', valor: 52.8, anio: 2025, meta: 63.0, sentido: 'mayor',
    plazo: 'Dic-2028', alineacion: 'OEI 2 · OTI 4', fuente: 'Memoria Anual 2025 · encuesta ISCAL', aporte: 'El P01 aporta con el seguimiento al cliente y la encuesta de satisfacción.' },
];

// Clientes por unidad de negocio al cierre de 2025 (Memoria Anual 2025), para comparar unidades de distinto tamaño
const CLIENTES_UNIDAD = { CHI: 205748, SUC: 160305, CAJ: 130266 };

// Denuncias de alumbrado público atendidas fuera de plazo (DAFP), Procedimiento N° 094-2017-OS/CD de Osinergmin.
// Se reporta por trimestre; tolerancia 1.1%. Valores de ENSA en 2025 (Memoria Anual 2025): 1.07%, 0.81%, 0.76%, 0.75%.
const TOLERANCIA_DAFP = 1.1;

function rango(f) {
  const hoy = new Date(ahora().getTime() - 5 * 3600e3).toISOString().slice(0, 10); // fecha en Lima
  const hasta = f.hasta || hoy;
  const desde = f.desde || new Date(new Date(`${hasta}T00:00:00Z`).getTime() - 29 * 864e5).toISOString().slice(0, 10);
  return {
    desde, hasta,
    desdeIso: new Date(`${desde}T00:00:00-05:00`).toISOString(),
    hastaIso: sumarHoras(new Date(`${hasta}T00:00:00-05:00`).toISOString(), 24),
  };
}

const prom = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const pct = (a, b) => (b ? (100 * a) / b : null);
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

function calcularPeriodo(f = {}) {
  const { desde, hasta, desdeIso, hastaIso } = rango(f);
  const cond = ['i.fecha_registro >= ?', 'i.fecha_registro < ?', 'i.fusionada_en_id IS NULL'];
  const p = [desdeIso, hastaIso];
  if (f.unidad_id) { cond.push('z.unidad_negocio_id = ?'); p.push(Number(f.unidad_id)); }
  if (f.tipo_id) { cond.push('i.tipo_id = ?'); p.push(Number(f.tipo_id)); }
  const incs = db.todos(
    `SELECT i.*, t.nombre AS tipo, t.codigo AS tipo_codigo, z.nombre AS zona, u.nombre AS unidad, u.codigo AS unidad_codigo
       FROM incidencia i JOIN tipo_incidencia t ON t.id = i.tipo_id JOIN zona z ON z.id = i.zona_id
       JOIN unidad_negocio u ON u.id = z.unidad_negocio_id
      WHERE ${cond.join(' AND ')}`, ...p,
  );
  const condR = ['r.fecha >= ?', 'r.fecha < ?'], pR = [desdeIso, hastaIso];
  if (f.unidad_id) { condR.push('z.unidad_negocio_id = ?'); pR.push(Number(f.unidad_id)); }
  if (f.tipo_id) { condR.push('i.tipo_id = ?'); pR.push(Number(f.tipo_id)); }
  const reps = db.todos(
    `SELECT r.canal, r.es_duplicado, r.tipo_agrupacion, r.confirmacion, i.estado AS estado_incidencia, t.codigo AS tipo_codigo,
            i.fecha_limite, i.fecha_solucion FROM reporte r JOIN incidencia i ON i.id = r.incidencia_id JOIN tipo_incidencia t ON t.id = i.tipo_id
       JOIN zona z ON z.id = i.zona_id WHERE ${condR.join(' AND ')}`, ...pR,
  );

  // Encuestas de satisfacción de las incidencias del periodo (mismos filtros)
  const encuestas = db.todos(
    `SELECT e.*, c.codigo AS cuadrilla, c.nombre AS cuadrilla_nombre, c.tipo AS cuadrilla_tipo, em.nombre AS empresa
       FROM encuesta e JOIN incidencia i ON i.id = e.incidencia_id JOIN zona z ON z.id = i.zona_id
       LEFT JOIN cuadrilla c ON c.id = e.cuadrilla_id LEFT JOIN empresa_contratista em ON em.id = c.empresa_id
      WHERE ${cond.join(' AND ')}`, ...p,
  );
  const promedioDe = (lista, campo) => r1(prom(lista.map((e) => e[campo]).filter((v) => v != null)));
  const porCuadrilla = new Map();
  for (const e of encuestas.filter((x) => x.cuadrilla)) {
    if (!porCuadrilla.has(e.cuadrilla)) {
      porCuadrilla.set(e.cuadrilla, { cuadrilla: e.cuadrilla, nombre: e.cuadrilla_nombre,
        responsable: e.cuadrilla_tipo === 'PROPIA' ? 'Propia de ENSA' : e.empresa, lista: [] });
    }
    porCuadrilla.get(e.cuadrilla).lista.push(e);
  }

  const ahoraIso = iso();
  const validas = incs.filter((i) => i.estado !== 'ANULADA');
  // Con servicio restablecido (validado o por validar): el KPI mide lo que vive el cliente
  const conSolucion = (i) => ['RESTABLECIDA', 'SOLUCIONADA'].includes(i.estado) && i.fecha_solucion;
  const solucionadas = validas.filter(conSolucion);
  const porValidar = validas.filter((i) => i.estado === 'RESTABLECIDA');
  const enPlazo = solucionadas.filter((i) => i.fecha_solucion <= i.fecha_limite);
  const abiertas = validas.filter((i) => ['REGISTRADA', 'ASIGNADA', 'EN_CAMINO', 'EN_LUGAR', 'REPARANDO'].includes(i.estado));
  const vencidas = abiertas.filter((i) => i.fecha_limite < ahoraIso);
  const tAtencion = solucionadas.map((i) => horasEntre(i.fecha_registro, i.fecha_solucion));
  // Respuesta: del registro a la emisión de la orden de trabajo. Llegada: del registro a la llegada de la cuadrilla al lugar.
  const tRespuesta = validas.filter((i) => i.fecha_asignacion).map((i) => horasEntre(i.fecha_registro, i.fecha_asignacion));
  const tLlegada = validas.filter((i) => i.fecha_atencion).map((i) => horasEntre(i.fecha_registro, i.fecha_atencion));
  const dup = reps.filter((r) => r.es_duplicado);
  const dupAuto = dup.filter((r) => r.tipo_agrupacion === 'AUTOMATICA').length;

  const agrupar = (clave) => {
    const m = new Map();
    for (const i of validas) {
      const k = i[clave];
      if (!m.has(k)) m.set(k, { nombre: k, unidad: i.unidad, incidencias: 0, reportes: 0, abiertas: 0, vencidas: 0, sol: 0, plazo: 0, horas: [] });
      const g = m.get(k);
      g.incidencias++; g.reportes += i.cantidad_reportes;
      if (abiertas.includes(i)) { g.abiertas++; if (i.fecha_limite < ahoraIso) g.vencidas++; }
      if (conSolucion(i)) { g.sol++; if (i.fecha_solucion <= i.fecha_limite) g.plazo++; g.horas.push(horasEntre(i.fecha_registro, i.fecha_solucion)); }
    }
    return [...m.values()]
      .map((g) => ({ nombre: g.nombre, unidad: g.unidad, incidencias: g.incidencias, reportes: g.reportes, abiertas: g.abiertas, vencidas: g.vencidas, pct_en_plazo: r1(pct(g.plazo, g.sol)), tiempo_medio_h: r1(prom(g.horas)) }))
      .sort((a, b) => b.reportes - a.reportes);
  };

  // Tendencia semanal (lunes a domingo, hora de Lima)
  const semanas = new Map();
  for (const i of validas) {
    const lima = new Date(new Date(i.fecha_registro).getTime() - 5 * 3600e3);
    const dia = (lima.getUTCDay() + 6) % 7;
    const lunes = new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate() - dia)).toISOString().slice(0, 10);
    if (!semanas.has(lunes)) semanas.set(lunes, { semana: lunes, incidencias: 0, sol: 0, plazo: 0, horas: [] });
    const s = semanas.get(lunes);
    s.incidencias++;
    if (conSolucion(i)) { s.sol++; if (i.fecha_solucion <= i.fecha_limite) s.plazo++; s.horas.push(horasEntre(i.fecha_registro, i.fecha_solucion)); }
  }
  const canales = {};
  for (const r of reps) canales[r.canal] = (canales[r.canal] || 0) + 1;

  // Dónde se pierde el tiempo: despacho (registro → orden), traslado (orden → llegada) y reparación (llegada → restablecido)
  const etapas = (lista) => {
    const comp = lista.filter((i) => conSolucion(i) && i.fecha_asignacion && i.fecha_atencion);
    const d = comp.map((i) => horasEntre(i.fecha_registro, i.fecha_asignacion));
    const t = comp.map((i) => horasEntre(i.fecha_asignacion, i.fecha_atencion));
    const r = comp.map((i) => horasEntre(i.fecha_atencion, i.fecha_solucion));
    return { incidencias: comp.length, despacho_h: r1(prom(d)), traslado_h: r1(prom(t)), reparacion_h: r1(prom(r)) };
  };
  const tiposVistos = [...new Set(validas.map((i) => i.tipo))];

  // Comparación por unidad de negocio, con reportes por cada 10 mil clientes
  const porUnidad = db.todos('SELECT id, codigo, nombre FROM unidad_negocio ORDER BY id').map((u) => {
    const lista = validas.filter((i) => i.unidad_codigo === u.codigo);
    const sol = lista.filter(conSolucion);
    const nRep = lista.reduce((a, i) => a + i.cantidad_reportes, 0);
    const enc = encuestas.filter((e) => lista.some((i) => i.id === e.incidencia_id) && e.general != null);
    const clientes = CLIENTES_UNIDAD[u.codigo] || null;
    return {
      unidad: u.nombre.replace('Unidad de Negocio ', ''), codigo: u.codigo, clientes, incidencias: lista.length, reportes: nRep,
      reportes_10mil: clientes ? r1((nRep * 10000) / clientes) : null,
      tiempo_medio_h: r1(prom(sol.map((i) => horasEntre(i.fecha_registro, i.fecha_solucion)))),
      pct_en_plazo: r1(pct(sol.filter((i) => i.fecha_solucion <= i.fecha_limite).length, sol.length)),
      satisfaccion: r1(prom(enc.map((e) => e.general))),
    };
  }).filter((u) => !f.unidad_id || u.incidencias > 0);

  // Desempeño por empresa (contratistas y personal propio): órdenes de trabajo de las incidencias del periodo
  const ordenes = db.todos(
    `SELECT ot.*, c.tipo AS cuadrilla_tipo, em.nombre AS empresa, i.fecha_limite, i.fecha_registro AS inc_registro
       FROM orden_trabajo ot JOIN incidencia i ON i.id = ot.incidencia_id JOIN zona z ON z.id = i.zona_id
       JOIN cuadrilla c ON c.id = ot.cuadrilla_id LEFT JOIN empresa_contratista em ON em.id = c.empresa_id
      WHERE ${cond.join(' AND ')} AND ot.estado <> 'CANCELADA'`, ...p,
  );
  const porEmpresa = new Map();
  for (const o of ordenes) {
    const k = o.cuadrilla_tipo === 'PROPIA' ? 'Personal propio de ENSA' : o.empresa;
    if (!porEmpresa.has(k)) porEmpresa.set(k, { empresa: k, propia: o.cuadrilla_tipo === 'PROPIA', ordenes: [], cuadrillas: new Set() });
    const g = porEmpresa.get(k); g.ordenes.push(o); g.cuadrillas.add(o.cuadrilla_id);
  }
  const por_empresa = [...porEmpresa.values()].map((g) => {
    const cerradas = g.ordenes.filter((o) => o.fecha_restablecida);
    const enc = encuestas.filter((e) => g.ordenes.some((o) => o.id === e.orden_trabajo_id) && e.general != null);
    return {
      empresa: g.empresa, propia: g.propia, cuadrillas: g.cuadrillas.size, ordenes: g.ordenes.length, restablecidas: cerradas.length,
      pct_en_plazo: r1(pct(cerradas.filter((o) => o.fecha_restablecida <= o.fecha_limite).length, cerradas.length)),
      llegada_h: r1(prom(g.ordenes.filter((o) => o.fecha_llegada).map((o) => horasEntre(o.fecha_asignacion, o.fecha_llegada)))),
      devoluciones: g.ordenes.reduce((a, o) => a + (o.devoluciones || 0), 0),
      rechazadas_cliente: g.ordenes.filter((o) => o.estado === 'RECHAZADA').length,
      satisfaccion: r1(prom(enc.map((e) => e.general))),
      pct_satisfechos: r1(pct(enc.filter((e) => e.general >= 4).length, enc.length)),
      encuestas: enc.length,
    };
  }).sort((a, b) => b.ordenes - a.ordenes);

  // DAFP: denuncias (reportes) de alumbrado público cuya falla se atendió fuera de plazo o sigue abierta vencida
  const ap = reps.filter((r) => r.tipo_codigo === 'ALUMBRADO' && r.estado_incidencia !== 'ANULADA');
  const apFuera = ap.filter((r) => (r.fecha_solucion ? r.fecha_solucion > r.fecha_limite : r.fecha_limite < ahoraIso));

  return {
    periodo: { desde, hasta },
    estrategicos: ESTRATEGICOS,
    regulatorio: {
      dafp_pct: r1(pct(apFuera.length, ap.length)), denuncias_ap: ap.length, fuera_de_plazo: apFuera.length,
      tolerancia: TOLERANCIA_DAFP, norma: 'Procedimiento N° 094-2017-OS/CD (Osinergmin)', referencia_2025: [1.07, 0.81, 0.76, 0.75],
    },
    tiempos: { general: etapas(validas), por_tipo: tiposVistos.map((t) => ({ tipo: t, ...etapas(validas.filter((i) => i.tipo === t)) })).sort((a, b) => b.incidencias - a.incidencias) },
    por_unidad: porUnidad,
    por_empresa,
    kpi: {
      tiempo_medio_atencion_h: r1(prom(tAtencion)),
      tiempo_medio_respuesta_h: r1(prom(tRespuesta)),
      tiempo_medio_llegada_h: r1(prom(tLlegada)),
      pct_confirmado_cliente: r1(pct(reps.filter((r) => r.confirmacion === 'SI').length, reps.filter((r) => r.confirmacion).length)),
      pct_en_plazo: r1(pct(enPlazo.length, solucionadas.length)),
      meta_en_plazo: META_EN_PLAZO,
      pct_duplicados_agrupados_auto: r1(pct(dupAuto, dup.length)),
      meta_duplicados: META_DUPLICADOS,
      pct_reportes_duplicados: r1(pct(dup.length, reps.length)),
      satisfaccion_promedio: promedioDe(encuestas, 'general'),
      pct_satisfechos: r1(pct(encuestas.filter((e) => e.general >= 4).length, encuestas.filter((e) => e.general != null).length)),
      meta_satisfaccion: META_SATISFACCION,
    },
    satisfaccion: {
      encuestas: encuestas.length,
      // Tasa de respuesta: encuestas sobre reportes de incidencias con el servicio restablecido
      pct_respuesta: r1(pct(encuestas.length, reps.filter((r) => ['RESTABLECIDA', 'SOLUCIONADA'].includes(r.estado_incidencia)).length)),
      distribucion: [5, 4, 3, 2, 1].map((n) => ({ estrellas: n, encuestas: encuestas.filter((e) => e.general === n).length })),
      rapidez_promedio: promedioDe(encuestas, 'rapidez'),
      por_cuadrilla: [...porCuadrilla.values()]
        .map((g) => ({ cuadrilla: g.cuadrilla, nombre: g.nombre, responsable: g.responsable, encuestas: g.lista.length,
          promedio: promedioDe(g.lista, 'general'), rapidez: promedioDe(g.lista, 'rapidez'),
          pct_satisfechos: r1(pct(g.lista.filter((e) => e.general >= 4).length, g.lista.filter((e) => e.general != null).length)) }))
        .sort((a, b) => b.encuestas - a.encuestas),
    },
    totales: {
      reportes: reps.length,
      incidencias: validas.length,
      duplicados: dup.length,
      duplicados_auto: dupAuto,
      duplicados_manual: dup.length - dupAuto,
      solucionadas: solucionadas.length,
      en_plazo: enPlazo.length,
      abiertas: abiertas.length,
      vencidas: vencidas.length,
      anuladas: incs.length - validas.length,
      por_validar: porValidar.length,
      reabiertas: validas.filter((i) => i.reaperturas > 0).length,
      confirmaciones_si: reps.filter((r) => r.confirmacion === 'SI').length,
      confirmaciones_no: reps.filter((r) => r.confirmacion === 'NO').length,
    },
    por_zona: agrupar('zona'),
    por_tipo: agrupar('tipo'),
    por_canal: Object.entries(canales).map(([canal, n]) => ({ canal, reportes: n })).sort((a, b) => b.reportes - a.reportes),
    tendencia: [...semanas.values()].sort((a, b) => a.semana.localeCompare(b.semana))
      .map((s) => ({ semana: s.semana, incidencias: s.incidencias, pct_en_plazo: r1(pct(s.plazo, s.sol)), tiempo_medio_h: r1(prom(s.horas)) })),
  };
}

// Periodo con el que se compara: si se eligió un mes (completo o en curso), el mes calendario anterior;
// en otro caso, los mismos días justo antes del periodo
function periodoAnterior(desde, hasta) {
  const dia = (s) => Date.parse(`${s}T00:00:00Z`);
  const fecha = (ms) => new Date(ms).toISOString().slice(0, 10);
  const hastaAnt = fecha(dia(desde) - 864e5);
  if (desde.endsWith('-01') && desde.slice(0, 7) === hasta.slice(0, 7)) {
    return { desde: `${hastaAnt.slice(0, 7)}-01`, hasta: hastaAnt, mes: true };
  }
  const dias = Math.round((dia(hasta) - dia(desde)) / 864e5) + 1;
  return { desde: fecha(dia(hastaAnt) - (dias - 1) * 864e5), hasta: hastaAnt, mes: false };
}

// Indicadores del periodo con la comparación contra el periodo anterior
function calcular(f = {}) {
  const actual = calcularPeriodo(f);
  const previo = periodoAnterior(actual.periodo.desde, actual.periodo.hasta);
  const ant = calcularPeriodo({ ...f, desde: previo.desde, hasta: previo.hasta });
  actual.anterior = { periodo: ant.periodo, es_mes: previo.mes, kpi: ant.kpi,
    totales: { reportes: ant.totales.reportes, incidencias: ant.totales.incidencias }, dafp_pct: ant.regulatorio.dafp_pct };
  return actual;
}

// Exportación CSV para el reporte mensual de indicadores (actividad 19 del roadmap)
function csv(f = {}) {
  const { desdeIso, hastaIso } = rango(f);
  const filas = db.todos(
    `SELECT i.codigo, t.nombre AS tipo, u.nombre AS unidad, z.nombre AS zona, i.direccion, i.estado, i.prioridad, a.nombre AS area,
            (SELECT c.codigo FROM orden_trabajo ot JOIN cuadrilla c ON c.id = ot.cuadrilla_id WHERE ot.id = i.orden_actual_id) AS cuadrilla, i.cantidad_reportes, i.fecha_registro, i.fecha_limite, i.fecha_asignacion, i.fecha_atencion, i.fecha_solucion,
            (SELECT ROUND(AVG(e.general), 1) FROM encuesta e WHERE e.incidencia_id = i.id) AS satisfaccion
       FROM incidencia i JOIN tipo_incidencia t ON t.id = i.tipo_id JOIN zona z ON z.id = i.zona_id
       JOIN unidad_negocio u ON u.id = z.unidad_negocio_id JOIN area a ON a.id = i.area_id
      WHERE i.fecha_registro >= ? AND i.fecha_registro < ? ORDER BY i.fecha_registro`, desdeIso, hastaIso,
  );
  const cab = ['codigo', 'tipo', 'unidad', 'zona', 'direccion', 'estado', 'prioridad', 'area', 'cuadrilla', 'reportes',
    'fecha_registro', 'fecha_limite', 'fecha_asignacion', 'fecha_atencion', 'fecha_solucion', 'horas_atencion', 'en_plazo', 'satisfaccion'];
  const esc = (v) => {
    if (v == null) return '';
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // evita inyección de fórmulas en Excel
    return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lineas = filas.map((r) => [
    r.codigo, r.tipo, r.unidad, r.zona, r.direccion, r.estado, r.prioridad, r.area, r.cuadrilla, r.cantidad_reportes,
    r.fecha_registro, r.fecha_limite, r.fecha_asignacion, r.fecha_atencion, r.fecha_solucion,
    r.fecha_solucion ? r1(horasEntre(r.fecha_registro, r.fecha_solucion)) : '',
    r.fecha_solucion ? (r.fecha_solucion <= r.fecha_limite ? 'SI' : 'NO') : '',
    r.satisfaccion,
  ].map(esc).join(';'));
  return `﻿${cab.join(';')}\n${lineas.join('\n')}\n`;
}

module.exports = { calcular, csv, META_EN_PLAZO, META_DUPLICADOS, META_SATISFACCION };
