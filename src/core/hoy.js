// El reparto de "Hoy": qué hacer hoy para llegar a cada entrega con lo que queda repartido
// lo más parejo posible entre los días que faltan. Aritmética pura, sin modelo: aquí no se
// adivina nada, se cuenta.
//
// Entra una lista de pendientes con { key, due, orden, peso, fijo, at, saltar, done,
// courseId, kind, title } y sale un plan por días; el primero es hoy.
//
// Cómo: cada día tiene una capacidad (el ritmo). Lo de hora fija (la reunión del Gathering)
// va en su día y se come su parte de la capacidad; lo demás se acomoda en orden alrededor,
// respetando la fecha de cada cosa: lo que vence un día entra ese día sí o sí. El ritmo
// es el de la entrega que más aprieta. Una tarea que no cabe en un día se parte en sesiones.

const DAY = 864e5;
const EPS = 1e-9;

// Medianoche local del día en que cae `ms`.
export function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// El día de la reunión de un Gathering: el día fijo `wd` (0 = domingo) de la semana en que
// vence su reporte de asistencia (el reporte vence el sábado; la reunión es antes).
export function meetingDay(due, wd = 3) {
  const d = new Date(due);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay() + wd);
}

// Los días de trabajo desde hoy hasta `hasta` (incluido), saltando los de descanso (0 =
// domingo … 6 = sábado). Si hoy es de descanso, cuenta solo cuando `hoyCuenta` (algo vence
// hoy o ya venció: entonces no hay más remedio).
export function workDays(now, hasta, descanso = [], hoyCuenta = false) {
  const out = [];
  const end = Math.max(dayStart(hasta), dayStart(now));
  for (let d = dayStart(now); d <= end; d = dayStart(d + DAY + 3600e3)) {
    if (!descanso.includes(new Date(d).getDay()) || (d === dayStart(now) && hoyCuenta)) out.push(d);
  }
  return out;
}

// Días de trabajo que quedan hasta la entrega, contando hoy. Vencida o de hoy → 1.
export function daysLeft(due, now, descanso = []) {
  return Math.max(1, workDays(now, due, descanso, dayStart(due) <= dayStart(now)).length);
}

// Orden de trabajo: primero por fecha de entrega, luego por curso, luego por la posición
// en el módulo (los que no están en el módulo, al final de su bloque), luego por título.
export function sortWork(items) {
  return [...items].sort((a, b) =>
    dayStart(a.due) - dayStart(b.due)
    || String(a.courseId || '').localeCompare(String(b.courseId || ''))
    || (a.orden ?? 1e9) - (b.orden ?? 1e9)
    || String(a.title || '').localeCompare(String(b.title || ''))
  );
}

const peso = (it) => Math.max(0.5, Number(it.peso) || 1);
// Lo de hora fija (el Gathering, por la noche) va en su día pero no gasta el bloque de estudio
// de la mañana (26-10, Daniel: "que el Gathering no tenga peso"): los cinco días se llenan igual.
const gasta = (it) => (it.fijo ? 0 : peso(it));
// Lo que se puede partir en sesiones: lo que se escribe, o lo que pesa de verdad.
const partible = (it) => it.kind === 'Tarea' || it.kind === 'Discusión' || peso(it) >= 5;

/**
 * planificar(items, now, { descanso }) → [{ at, hoy: [...], entrega, dias }]
 * Un plan por día de trabajo, desde hoy hasta la última entrega. Cada elemento del día
 * lleva `frac` (qué parte de él toca ese día) y, si va en sesiones, `sesion` / `sesiones`.
 */
export function planificar(items, now = Date.now(), { descanso = [], ligero = [], factorLigero = 0.4 } = {}) {
  const today = dayStart(now);
  const valid = items.filter((it) => it && !it.done && !it.saltar && it.due && !Number.isNaN(Date.parse(it.due)));
  const fixed = valid.filter((it) => it.fijo && it.at != null && dayStart(it.at) >= today);
  let flex = sortWork(valid.filter((it) => !fixed.includes(it)));
  const all = [...fixed, ...flex];
  if (!all.length) return [];

  const lastDue = Math.max(...all.map((it) => Math.max(dayStart(it.due), it.fijo && it.at != null ? dayStart(it.at) : 0)));
  const urgente = flex.some((it) => dayStart(it.due) <= today);
  const days = workDays(now, lastDue, descanso, urgente);
  if (!days.length) return [];
  // El día en que hay que tenerlo: el último día de trabajo que no pase de su fecha (lo
  // que vence en domingo se termina el sábado). Vencido → hoy. El devocional, además, antes
  // de la reunión de su semana: en el Gathering se habla de él (Daniel, 22-09). Lo demás que
  // vence el día de la reunión puede ir ese día solo si cabe en lo que la reunión deja libre
  // (lo decide `simulate` la víspera); si no, se hace la víspera.
  const meetings = [...new Set(fixed.map((it) => dayStart(it.at)))];
  const hastaOf = (it) => {
    const d = dayStart(it.due);
    let best = today;
    for (const x of days) if (x <= d) best = x;
    const week = dayStart(d - new Date(d).getDay() * DAY + 3 * 3600e3);
    const limit = it.kind === 'Devocional' ? meetings.filter((m) => m >= week && m <= best).sort((a, b) => a - b)[0] : undefined;
    if (limit !== undefined) {
      const prev = days.filter((x) => x >= today && x < limit).pop();
      if (prev !== undefined) best = Math.min(best, prev);
    }
    return best;
  };
  const hasta = new Map(flex.map((it) => [it.key, hastaOf(it)]));
  const dueDay = (it) => hasta.get(it.key) ?? today;
  // El orden de trabajo sigue al día en que hay que tenerlo (el devocional sube delante).
  const pos = new Map(flex.map((it, i) => [it.key, i]));
  flex = [...flex].sort((a, b) => dueDay(a) - dueDay(b) || pos.get(a.key) - pos.get(b.key));

  // Capacidad de cada dia: 1 normal, menos los dias ligeros (el sabado remata, no carga).
  const capOf = (at) => (ligero.includes(new Date(at).getDay()) && at !== today ? factorLigero : 1);

  // Ritmo por tramos (28-09). El tramo hasta la entrega que más aprieta (peso que vence hasta
  // ella / capacidad de sus días) lleva ese ritmo; los días de después, con lo que queda,
  // llevan el suyo, y así. Antes había un solo ritmo para toda la semana, el del tramo más
  // cargado: pasada esa entrega, una tarea larga cabía entera en un día y los siguientes
  // quedaban vacíos (W05: la Application Activity entera el jueves, viernes y sábado sin nada;
  // Daniel: "pártela jueves y viernes"). Lo que vence hoy entra hoy de todas formas: no cuenta.
  const carga = new Map(days.map((d) => [d, 0]));
  for (const it of fixed) if (dayStart(it.at) > today && carga.has(dayStart(it.at))) carga.set(dayStart(it.at), carga.get(dayStart(it.at)) + gasta(it));
  for (const it of flex) if (dueDay(it) > today) carga.set(dueDay(it), carga.get(dueDay(it)) + peso(it));
  const ritmoDe = new Map();
  for (let s = 0; s < days.length;) {
    let best = 0, end = days.length - 1, acc = 0, cap = 0;
    for (let e = s; e < days.length; e++) {
      acc += carga.get(days[e]); cap += capOf(days[e]);
      if (acc / Math.max(0.5, cap) > best + EPS) { best = acc / Math.max(0.5, cap); end = e; }
    }
    for (let i = s; i <= end; i++) ritmoDe.set(days[i], best);
    s = end + 1;
  }
  // Sin nada que repartir más allá de hoy (todo vence hoy): el ritmo es todo lo pendiente.
  const total = all.reduce((s, it) => s + peso(it), 0);
  const ritmo = (at) => Math.max(ritmoDe.get(at) || total, 0.5);
  return label(mejor(), days);

  // El ritmo ideal (lo pendiente entre la capacidad) casi nunca cae justo: una lectura va
  // entera y lo que no cabe espera al día siguiente, así que lo que sobraba de cada día se
  // iba acumulando hasta el día de la entrega. Saltarse un día lo hacía visible: el lunes
  // sin hacer no cargaba el martes, se iba todo al sábado (el día ligero, el de la entrega).
  // Se prueban ritmos algo mayores y se queda el plan más parejo: el que tiene el día más
  // cargado (medido contra su capacidad) más ligero; a igualdad, el segundo, y así; y si
  // aún empatan, el que carga antes (adelantar es más seguro que dejar para el final).
  function mejor() {
    let best = null;
    for (let k = 0; k <= 40; k++) {
      const { days: out } = simulate(1 + k * 0.025);
      const loads = out.map((d) => d.hoy.reduce((s, h) => s + gasta(h) * h.frac, 0));
      const norm = out.map((d, i) => loads[i] / capOf(d.at)).sort((a, b) => b - a);
      const cand = { out, loads, norm };
      if (!best || better(cand, best)) best = cand;
    }
    return best.out;
  }
  function better(a, b) {
    for (let i = 0; i < a.norm.length; i++) {
      if (a.norm[i] < b.norm[i] - 0.05) return true;
      if (a.norm[i] > b.norm[i] + 0.05) return false;
    }
    for (let i = 0; i < a.loads.length; i++) {
      if (a.loads[i] > b.loads[i] + 0.05) return true;
      if (a.loads[i] < b.loads[i] - 0.05) return false;
    }
    return false;
  }

  // `f`: cuánto por encima del ritmo de cada tramo se prueba (lo elige `mejor`).
  function simulate(f) {
    const left = new Map(flex.map((it) => [it.key, peso(it)]));
    const out = days.map((at) => ({ at, hoy: [] }));
    // Orden del curso (28-09, Daniel): nada se adelanta antes de lo que va primero en su curso
    // y vence antes o el mismo día (el Math Quiz no antes del Math Prep). No es una regla de qué
    // va cada día: solo del orden. El devocional, que vence antes de la reunión, no espera a la
    // lección que vence después.
    const esperaA = (it) => flex.some((p) => p !== it && p.courseId === it.courseId && (p.orden ?? 1e9) < (it.orden ?? 1e9) && dueDay(p) <= dueDay(it) && left.get(p.key) > EPS);

    for (let di = 0; di < out.length; di++) {
      const day = out[di];
      const r = ritmo(day.at) * f;
      let cap = r * capOf(day.at);
      // Víspera de una reunión: lo que vence el día de la reunión solo se deja para ese día si
      // cabe en lo que la reunión deja libre (por pesos, en orden); lo demás se hace hoy. Antes
      // entraba ese día "sí o sí" aunque no cupiera (22-09: devocional, Math Prep y Gathering
      // el mismo miércoles). No es una regla de qué va cada día: es capacidad.
      const mustToday = new Set();
      const next = out[di + 1]?.at;
      if (next !== undefined && meetings.includes(next)) {
        let budget = ritmo(next) * f * capOf(next) - fixed.filter((it) => dayStart(it.at) === next).reduce((s, it) => s + gasta(it), 0);
        for (const it of flex) {
          if (dueDay(it) !== next) continue;
          const w = left.get(it.key);
          if (w <= EPS) continue;
          if (w <= budget + EPS) budget -= w; else mustToday.add(it.key);
        }
      }
      for (const it of fixed) if (dayStart(it.at) === day.at) { day.hoy.push({ ...it, frac: 1, hasta: day.at }); cap -= gasta(it); }
      // El día de la reunión es un día más (la reunión no gasta el bloque de estudio).
      const strict = false;
      let chunked = false;
      let taken = 0;
      // Dentro de una misma entrega el orden es el del curso: si algo no cabe, lo que va
      // detrás con la misma fecha espera. Solo se adelanta lo de entregas posteriores.
      let blockedDue = null;
      for (const it of flex) {
        const w = left.get(it.key);
        if (w <= EPS) continue;
        // Vence hoy (o no cabe el día de la reunión): entra sí o sí. La fecha manda sobre el reparto.
        if (dueDay(it) <= day.at || mustToday.has(it.key)) { day.hoy.push({ ...it, frac: w / peso(it), hasta: Math.min(dueDay(it), day.at) }); left.set(it.key, 0); taken += w; continue; }
        if (blockedDue != null && dueDay(it) === blockedDue) continue;
        if (esperaA(it)) continue;
        const room = cap - taken;
        if (w <= room + EPS) { day.hoy.push({ ...it, frac: w / peso(it), hasta: dueDay(it) }); left.set(it.key, 0); taken += w; continue; }
        // No cabe entero. Si se puede partir y queda sitio de verdad, una sesión de lo que
        // quepa; si no, entero si se pasa por menos de la mitad; si no, al día siguiente.
        // Una sesión solo si lo que queda para otro día es una sesión de verdad (no un cabo).
        if (!chunked && partible(it) && room >= 0.35 * r && w - room >= Math.max(1, 0.3 * w)) {
          day.hoy.push({ ...it, frac: room / peso(it), hasta: dueDay(it) }); left.set(it.key, w - room); taken += room; chunked = true; continue;
        }
        if (!strict && w - room < w / 2) { day.hoy.push({ ...it, frac: w / peso(it), hasta: dueDay(it) }); left.set(it.key, 0); taken += w; break; }
        blockedDue = dueDay(it);
      }
      // Un día no se queda vacío mientras haya algo pendiente: entra lo primero, entero.
      // (El día de la reunión ya tiene su cosa; no se fuerza.)
      if (!strict && !day.hoy.some((h) => !h.fijo)) {
        const first = flex.find((it) => left.get(it.key) > EPS && dueDay(it) >= day.at);
        if (first && (cap - taken) > 0.15 * r * capOf(day.at)) { day.hoy.push({ ...first, frac: left.get(first.key) / peso(first), hasta: dueDay(first) }); left.set(first.key, 0); }
      }
    }
    return { days: out };
  }
}

// Numera las sesiones de lo que quedó partido y añade la entrega y los días a cada día.
function label(planDays, days) {
  const count = new Map();
  for (const day of planDays) for (const h of day.hoy) count.set(h.key, (count.get(h.key) || 0) + 1);
  const seen = new Map();
  for (const day of planDays) {
    for (const h of day.hoy) {
      const n = count.get(h.key);
      if (n > 1) { seen.set(h.key, (seen.get(h.key) || 0) + 1); h.sesion = seen.get(h.key); h.sesiones = n; }
    }
    const first = day.hoy.find((h) => !h.fijo) || day.hoy[0];
    day.entrega = first ? Date.parse(first.due) : null;
    day.dias = first ? Math.max(1, days.filter((d) => d >= day.at && d <= dayStart(first.due)).length) : 0;
  }
  return planDays;
}

/**
 * repartir(items, now, opts) → { hoy, entrega, dias, plan }
 * Lo de hoy en orden, la próxima entrega con algo pendiente y los días hasta ella.
 */
export function repartir(items, now = Date.now(), opts = {}) {
  const plan = planificar(items, now, opts);
  const today = plan[0] && plan[0].at === dayStart(now) ? plan[0] : null;
  if (!today) return { hoy: [], entrega: null, dias: 0, plan, descanso: plan.length > 0 };
  const pend = sortWork(items.filter((it) => it && !it.done && !it.saltar && it.due && !Number.isNaN(Date.parse(it.due))));
  const next = pend[0];
  return { hoy: today.hoy, entrega: next ? Date.parse(next.due) : null, dias: next ? daysLeft(next.due, now, opts.descanso) : 0, plan };
}

// Los próximos días del plan, sin hoy.
export function simular(items, now = Date.now(), dias = 4, opts = {}) {
  return planificar(items, now, opts).filter((d) => d.at !== dayStart(now)).slice(0, dias);
}
