// Recibe un anotado de la lista de espera de Me Lancé (melance.netlify.app) y lo
// guarda en Firestore, colección melance_lista_espera. Solo AGREGA: no lee ni
// devuelve nada de la lista, así la dirección de la base no queda en la landing.
//
// POST /.netlify/functions/melance-lead
// body JSON: { nombre, whatsapp, pais, etapa, correo, origen, web }
//   web = trampa anti-spam (campo oculto): si viene lleno se responde ok y no se guarda.
// Respuesta: { ok: true }

const FS = 'https://firestore.googleapis.com/v1/projects/bkdrop-5c8df/databases/(default)/documents/';
const COLECCION = 'melance_lista_espera';
const ORIGENES = ['https://melance.netlify.app', 'http://localhost:8765'];
const CAMPOS = { nombre: 80, whatsapp: 30, pais: 40, etapa: 60, correo: 120, origen: 300 };

const cors = (origin) => ({
  'Access-Control-Allow-Origin': ORIGENES.includes(origin) ? origin : ORIGENES[0],
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
});

exports.handler = async (event) => {
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  const resp = (code, obj) => ({ statusCode: code, headers: cors(origin), body: JSON.stringify(obj) });
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(origin), body: '' };
  if (event.httpMethod !== 'POST') return resp(405, { error: 'Method not allowed' });

  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return resp(400, { error: 'JSON inválido' }); }
  if (d.web) return resp(200, { ok: true }); // bot

  const limpio = {};
  for (const [k, max] of Object.entries(CAMPOS)) limpio[k] = String(d[k] || '').trim().slice(0, max);
  if (!limpio.nombre || limpio.whatsapp.replace(/\D/g, '').length < 7) return resp(400, { error: 'Faltan nombre o WhatsApp' });

  const fields = {
    fecha: { timestampValue: new Date().toISOString() },
    pagina: { stringValue: origin.replace(/^https?:\/\//, '') || 'desconocida' },
  };
  for (const [k, v] of Object.entries(limpio)) fields[k] = { stringValue: v };

  const r = await fetch(FS + COLECCION, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
  if (!r.ok) return resp(502, { error: 'No se pudo guardar', status: r.status });
  return resp(200, { ok: true });
};
