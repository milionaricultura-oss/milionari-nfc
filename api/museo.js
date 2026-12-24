// Accesos especiales del Museo Virtual. Las claves viven SOLO aquí (variables de Vercel),
// nunca en el código de la página.
//
//   POST {action:'vip'}  + Authorization: Bearer <sesión de Mi Cuenta>
//        -> entra si el cliente tiene al menos una gorra registrada a su nombre.
//   POST {action:'vip', pin}      -> entra si el PIN coincide con VIP_PIN.
//   POST {action:'ceo', password, uid?} -> entra como CEO si coincide con CEO_PASSWORD; con uid
//        lo marca en Firebase (museo/ceo/<uid>) usando FIREBASE_DB_URL y FIREBASE_DB_SECRET.
//   POST {action:'slot'}          -> la máquina de la suerte: el SERVIDOR decide si ganas,
//        cuenta las jugadas del día y entrega un código de descuento único de un solo uso
//        (tabla milionari_slot_codigos). Variables: SLOT_WIN_CHANCE (% , por defecto 2),
//        SLOT_MAX_PLAYS (por día, por defecto 7), SLOT_DISCOUNT_PCT (por defecto 20).
//   POST {action:'battle_score', score, wave, name} -> MILIONARI BATTLE ROYALE: guarda el puntaje de
//        la partida (tabla milionari_battle_puntajes) y devuelve el top de la semana y tu puesto.
//   POST {action:'battle_top'}    -> solo el top de la semana (lunes a domingo, hora de Bogotá).
//   POST {action:'battle_me'}     -> (con sesión de Mi Cuenta) progreso guardado del jugador (tabla
//        milionari_battle_progreso), sus gorras registradas (para las armas exclusivas) y, si quedó en el
//        top 3 de la semana pasada, su código de 15 % (tabla milionari_battle_codigos, uno por semana).
//   POST {action:'battle_sync', progreso} -> (con sesión) guarda el progreso (monedas, nivel, apariencias).
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { verifyToken, tokenFromRequest } = require('../lib/session');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

function igual(a, b) {
  if (!a || !b) return false;
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
const espera = ms => new Promise(r => setTimeout(r, ms));
const num = (v, d) => { const n = parseFloat(v); return isFinite(n) ? n : d; };

// Identifica al jugador sin guardar datos personales: la cédula (si tiene sesión de Mi Cuenta)
// o una huella de su conexión, ambas pasadas por un hash con clave.
function jugador(req, ses) {
  const sal = process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_KEY || 'milionari';
  const base = ses && ses.ced
    ? 'ced:' + ses.ced
    : 'ip:' + String((req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.headers['x-real-ip'] || '') + '|' + String(req.headers['user-agent'] || '').slice(0, 120);
  return crypto.createHmac('sha256', sal).update(base).digest('hex').slice(0, 32);
}
function hoyBogota() {
  return new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}
// Lunes de la semana actual (hora de Bogotá), para el ranking semanal.
function semanaBogota() {
  const d = new Date(Date.now() - 5 * 3600 * 1000);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = lunes
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
// Top de la semana: el mejor puntaje de cada jugador, de mayor a menor.
async function topSemana(semana, quien) {
  const { data } = await supabase.from('milionari_battle_puntajes').select('quien,nombre,puntaje').eq('semana', semana).order('puntaje', { ascending: false }).limit(1000);
  const vistos = new Set(), lista = [];
  for (const f of (data || [])) { if (vistos.has(f.quien)) continue; vistos.add(f.quien); lista.push(f); }
  const rank = quien ? lista.findIndex(f => f.quien === quien) + 1 : 0;
  return { top: lista.slice(0, 10).map(f => ({ name: f.nombre, score: f.puntaje })), rank: rank || null };
}

function semanaPasada() {
  const d = new Date(semanaBogota() + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
}
// Revisa que el progreso que manda el juego tenga forma y valores razonables.
function progresoValido(p) {
  if (!p || typeof p !== 'object' || p.v !== 1) return null;
  const txt = JSON.stringify(p);
  if (txt.length > 20000) return null;
  const m = num(p.m, -1), lvl = num(p.lvl, -1), xp = num(p.xp, -1);
  if (m < 0 || m > 5000000 || lvl < 1 || lvl > 500 || xp < 0 || xp > 1e8) return null;
  return JSON.parse(txt);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { action, pin, password } = req.body || {};

  try {
    if (action === 'vip') {
      // 1) Dueño de una gorra con sesión abierta en Mi Cuenta: entra directo.
      const ses = verifyToken(tokenFromRequest(req));
      if (ses && ses.ced) {
        const { data } = await supabase.from('nfc_codes').select('code').eq('owner_cedula', ses.ced).eq('activated', true).limit(1);
        if (data && data.length) return res.status(200).json({ success: true, via: 'cuenta' });
        if (!pin) return res.status(200).json({ success: false, sin_gorra: true });
      }
      // 2) PIN general de la sala.
      if (pin && igual(String(pin).trim(), process.env.VIP_PIN)) return res.status(200).json({ success: true, via: 'pin' });
      if (pin) await espera(700);
      return res.status(200).json({ success: false, error: pin ? 'PIN incorrecto' : 'Necesitas un PIN o iniciar sesión' });
    }

    if (action === 'slot') {
      const ses = verifyToken(tokenFromRequest(req));
      const quien = jugador(req, ses);
      const dia = hoyBogota();
      const max = Math.max(1, Math.round(num(process.env.SLOT_MAX_PLAYS, 7)));
      const prob = Math.min(100, Math.max(0, num(process.env.SLOT_WIN_CHANCE, 2)));
      const pct = Math.round(num(process.env.SLOT_DISCOUNT_PCT, 20));

      const { data: fila } = await supabase.from('milionari_slot_jugadas').select('*').eq('quien', quien).eq('dia', dia).maybeSingle();
      const jugadas = fila ? fila.jugadas : 0;
      if (jugadas >= max) return res.status(200).json({ success: false, limite: true, error: 'Ya usaste tus ' + max + ' jugadas de hoy. Vuelve mañana.' });

      // ¿Ya ganó alguna vez? Un premio por persona (cualquier premio).
      const { data: yaGano } = await supabase.from('milionari_slot_codigos').select('code').eq('quien', quien).limit(1);
      // La probabilidad total sigue siendo SLOT_WIN_CHANCE; se reparte entre los premios
      // (jackpot 20 %, 3 gorras 15 %, 10 % y envío gratis). El tipo se reconoce por el prefijo del código.
      const PREMIOS = [
        { tipo: 'jackpot', peso: 20, pct: pct, prefijo: 'SUERTE-' },
        { tipo: 'gorra', peso: 20, pct: 15, prefijo: 'GORRA15-' },
        { tipo: 'diez', peso: 30, pct: 10, prefijo: 'MILI10-' },
        { tipo: 'envio', peso: 30, pct: 0, prefijo: 'ENVIO-' }
      ];
      const tiro = crypto.randomInt(0, 10000);
      let gano = !(yaGano && yaGano.length) && (tiro < prob * 100);
      let code = null, premio = null;
      if (gano) {
        let acum = 0;
        const punto = tiro / (prob * 100) * 100; // 0..100 dentro de la franja ganadora
        premio = PREMIOS[PREMIOS.length - 1];
        for (const p of PREMIOS) { acum += p.peso; if (punto < acum) { premio = p; break; } }
        const { data: libres } = await supabase.from('milionari_slot_codigos').select('code').is('entregado_at', null).like('code', premio.prefijo + '%').limit(5);
        for (const c of (libres || [])) {
          const { data: tomado } = await supabase.from('milionari_slot_codigos')
            .update({ entregado_at: new Date().toISOString(), quien })
            .eq('code', c.code).is('entregado_at', null).select('code');
          if (tomado && tomado.length) { code = tomado[0].code; break; }
        }
        if (!code) gano = false; // se acabaron los códigos: cuenta como no ganador
      }

      if (fila) await supabase.from('milionari_slot_jugadas').update({ jugadas: jugadas + 1 }).eq('quien', quien).eq('dia', dia);
      else await supabase.from('milionari_slot_jugadas').insert({ quien, dia, jugadas: 1 });

      return res.status(200).json({ success: true, gano, code, tipo: gano ? premio.tipo : undefined, pct: gano ? premio.pct : undefined, restantes: max - jugadas - 1 });
    }

    if (action === 'battle_score' || action === 'battle_top') {
      const ses = verifyToken(tokenFromRequest(req));
      const quien = jugador(req, ses);
      const semana = semanaBogota();
      if (action === 'battle_score') {
        const b = req.body || {};
        const wave = Math.max(1, Math.min(300, Math.round(num(b.wave, 1))));
        const score = Math.max(0, Math.round(num(b.score, 0)));
        // Tope de puntaje posible para esa oleada (evita puntajes inventados).
        if (score > 2000 * wave * wave + 8000 * wave) return res.status(200).json({ success: false, error: 'Puntaje no válido' });
        // Máximo una partida guardada cada 20 segundos por jugador.
        const { data: ult } = await supabase.from('milionari_battle_puntajes').select('created_at').eq('quien', quien).order('created_at', { ascending: false }).limit(1);
        const reciente = ult && ult.length && (Date.now() - new Date(ult[0].created_at).getTime() < 20000);
        const nombre = String(b.name || '').toUpperCase().replace(/[^A-Z0-9ÁÉÍÓÚÑ_ .-]/g, '').trim().slice(0, 14) || 'JUGADOR';
        if (!reciente && score > 0) await supabase.from('milionari_battle_puntajes').insert({ quien, nombre, puntaje: score, oleada: wave, semana });
      }
      const r = await topSemana(semana, quien);
      return res.status(200).json({ success: true, top: r.top, rank: r.rank, semana });
    }

    if (action === 'battle_me' || action === 'battle_sync') {
      const ses = verifyToken(tokenFromRequest(req));
      if (!ses || !ses.ced) return res.status(200).json({ success: false, error: 'Inicia sesión en Mi Cuenta' });
      const quien = jugador(req, ses);
      if (action === 'battle_sync') {
        const p = progresoValido((req.body || {}).progreso);
        if (!p) return res.status(200).json({ success: false, error: 'Progreso no válido' });
        const { error } = await supabase.from('milionari_battle_progreso').upsert({ quien, data: p, updated_at: new Date().toISOString() }, { onConflict: 'quien' });
        if (error) throw error;
        return res.status(200).json({ success: true });
      }
      const { data: fila } = await supabase.from('milionari_battle_progreso').select('data').eq('quien', quien).maybeSingle();
      // Gorras registradas a su nombre: solo se manda la edición (MRK, BCR…) y un identificador sin el código real.
      const { data: gs } = await supabase.from('nfc_codes').select('code').eq('owner_cedula', ses.ced).eq('activated', true).limit(50);
      const gorras = (gs || []).map(g => ({ pre: String(g.code || '').slice(0, 3).toUpperCase(), code: crypto.createHash('sha256').update('gorra:' + g.code).digest('hex').slice(0, 16) }));
      // Premio del ranking: top 3 de la semana pasada.
      let premio = null;
      const antes = semanaPasada();
      const { data: ya } = await supabase.from('milionari_battle_codigos').select('code,puesto').eq('semana', antes).eq('quien', quien).maybeSingle();
      if (ya) premio = { code: ya.code, puesto: ya.puesto, pct: 15 };
      else {
        const r = await topSemana(antes, quien);
        if (r.rank && r.rank <= 3) {
          const { data: libres } = await supabase.from('milionari_battle_codigos').select('code').is('entregado_at', null).limit(5);
          for (const c of (libres || [])) {
            const { data: tomado, error } = await supabase.from('milionari_battle_codigos')
              .update({ entregado_at: new Date().toISOString(), quien, semana: antes, puesto: r.rank })
              .eq('code', c.code).is('entregado_at', null).select('code');
            if (error) break; // ya tenía uno de esa semana (índice único)
            if (tomado && tomado.length) { premio = { code: tomado[0].code, puesto: r.rank, pct: 15 }; break; }
          }
          if (!premio) console.error('Battle: no quedan códigos de premio libres');
        }
      }
      return res.status(200).json({ success: true, progreso: fila ? fila.data : null, gorras, premio });
    }

    if (action === 'ceo') {
      if (igual(password, process.env.CEO_PASSWORD)) {
        // Si llega la identidad anónima de Firebase del visitante, se marca como CEO en Firebase
        // (las reglas solo dejan usar el avatar y el nombre FELIX a quien esté en museo/ceo).
        const uid = String((req.body || {}).uid || '');
        let firebase = false;
        if (/^[A-Za-z0-9]{20,40}$/.test(uid) && process.env.FIREBASE_DB_URL && process.env.FIREBASE_DB_SECRET) {
          try {
            const url = process.env.FIREBASE_DB_URL.replace(/\/+$/, '') + '/museo/ceo/' + uid + '.json?auth=' + encodeURIComponent(process.env.FIREBASE_DB_SECRET);
            const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'true' });
            firebase = r.ok;
            if (!r.ok) console.error('Firebase CEO', r.status, await r.text());
          } catch (e) { console.error('Firebase CEO', e); }
        }
        return res.status(200).json({ success: true, firebase });
      }
      await espera(700);
      return res.status(200).json({ success: false, error: 'Incorrecta' });
    }

    return res.status(400).json({ error: 'Acción no válida' });
  } catch (e) {
    console.error('Error museo:', e);
    return res.status(500).json({ success: false, error: 'Error del servidor' });
  }
};
