/**
 * Optional server-side model call, so the key never reaches the browser.
 * Netlify Function: POST /api/draft  { question, retrieval, brief }
 * Reads LLM_API_KEY, LLM_BASE_URL and LLM_MODEL from the environment.
 * With no key it answers 501 and the browser falls back to the mock composer.
 */
export default async (request) => {
  const json = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

  if (request.method !== 'POST') return json(405, { error: 'method not allowed' });

  const key = process.env.LLM_API_KEY;
  const baseUrl = process.env.LLM_BASE_URL;
  const model = process.env.LLM_MODEL;
  if (!key || !baseUrl || !model) return json(501, { error: 'model not configured on the server' });

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'body must be JSON' });
  }

  const { question = '', retrieval = [], brief = {}, systemPrompt = '' } = payload;
  if (typeof question !== 'string' || !question.trim()) return json(400, { error: 'question is required' });

  const context = (Array.isArray(retrieval) ? retrieval : []).slice(0, 5)
    .map((hit) => `[${hit.id}] Q: ${hit.question}\nA: ${hit.answer}`).join('\n\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const upstream = await fetch(`${String(baseUrl).replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 400,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `BRIEF:\n${JSON.stringify(brief)}\n\nRETRIEVED APPROVED ANSWERS:\n${context}\n\nAPPLICANT QUESTION:\n${question}` },
        ],
      }),
    });
    if (!upstream.ok) return json(502, { error: `model http ${upstream.status}` });
    const data = await upstream.json();
    const text = data.choices?.[0]?.message?.content || '{}';
    return json(200, { draft: JSON.parse(text), model, usage: data.usage || null });
  } catch (error) {
    return json(502, { error: error.name === 'AbortError' ? 'model timeout' : error.message });
  } finally {
    clearTimeout(timer);
  }
};

export const config = { path: '/api/draft' };
