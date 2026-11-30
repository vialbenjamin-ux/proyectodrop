// Proxy a la API de Claude con streaming + heartbeat (Netlify Functions V2).
//
// Los US$200 mensuales de créditos de API que trae el plan Ultra se gastan
// por acá. Misma forma que gemini-proxy para que el front no cambie: recibe
// { prompt, inlineData?, webFetch? } y devuelve text/event-stream con líneas
//   data: {"candidates":[{"content":{"parts":[{"text":"..."}]}}]}
// (el formato de Gemini), así callGeminiProxyStream lo lee igual.
//
// - inlineData: { mimeType, data } imagen en base64 (foto del producto).
// - webFetch: true deja que Claude abra las URLs que vengan en el prompt
//   (por ejemplo la landing para escribir los copys).
//
// La key va en la variable de entorno ANTHROPIC_API_KEY de Netlify. Si
// falta, responde 500 y el front cae solo a Gemini.

import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-opus-5-5';

export default async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('', { status: 204, headers: corsHeaders() });
  }
  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const apiKey = Netlify.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    return jsonResponse(500, { error: 'ANTHROPIC_API_KEY no configurada' });
  }

  let body;
  try { body = await request.json(); }
  catch { return jsonResponse(400, { error: 'JSON inválido' }); }

  const prompt = (body.prompt || '').trim();
  if (!prompt) return jsonResponse(400, { error: 'Falta el campo "prompt"' });

  const content = [];
  if (body.inlineData && body.inlineData.data && body.inlineData.mimeType) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: body.inlineData.mimeType, data: body.inlineData.data },
    });
  }
  content.push({ type: 'text', text: prompt });

  const tools = body.webFetch
    ? [{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 3 }]
    : undefined;

  const client = new Anthropic({ apiKey });
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const safeEnqueue = (s) => { try { controller.enqueue(encoder.encode(s)); } catch {} };
      const sendText = (t) => safeEnqueue('data: ' + JSON.stringify({
        candidates: [{ content: { parts: [{ text: t }] } }],
      }) + '\n\n');
      const sendError = (msg) => safeEnqueue('data: ' + JSON.stringify({ error: msg }) + '\n\n');

      // Heartbeat: mantiene viva la conexión mientras Claude piensa antes
      // del primer texto (thinking + web fetch pueden tardar).
      safeEnqueue(': start\n\n');
      const hb = setInterval(() => safeEnqueue(': keep-alive\n\n'), 5000);

      try {
        const messages = [{ role: 'user', content }];
        // pause_turn: un turno largo con web_fetch puede pausarse; se manda
        // de vuelta tal cual para que el servidor lo continúe.
        for (let turn = 0; turn < 4; turn++) {
          const s = client.beta.messages.stream({
            model: MODEL,
            max_tokens: 16000,
            output_config: { effort: 'medium' },
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            ...(tools ? { tools } : {}),
            messages,
          });
          s.on('text', (t) => sendText(t));
          const final = await s.finalMessage();

          if (final.stop_reason === 'refusal') {
            const cat = final.stop_details && final.stop_details.category;
            sendError('Claude no respondió esta solicitud' + (cat ? ' (' + cat + ')' : '') + '.');
            break;
          }
          if (final.stop_reason === 'pause_turn') {
            messages.push({ role: 'assistant', content: final.content });
            continue;
          }
          safeEnqueue(': served-by ' + (final.model || MODEL) + '\n\n');
          break;
        }
      } catch (err) {
        let msg = err && err.message ? err.message : 'desconocido';
        if (err instanceof Anthropic.AuthenticationError) msg = 'ANTHROPIC_API_KEY inválida';
        else if (err instanceof Anthropic.RateLimitError) msg = 'Claude sin cuota por ahora (429). ' + msg;
        else if (err instanceof Anthropic.APIError) msg = 'Claude ' + (err.status || '') + ': ' + msg;
        sendError(String(msg).slice(0, 400));
      } finally {
        clearInterval(hb);
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      ...corsHeaders(),
    },
  });
};

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  });
}
