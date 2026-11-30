/* =============================================================
   OpenAI settings in one place (read at each call: a change in the
   hosting panel takes effect after the app restarts, and tests can set them).
     OPENAI_MODEL             default gpt-6.1-terra
     OPENAI_REASONING_EFFORT  none | low | medium | high (default low)
     OPENAI_BASE_URL          default https://api.openai.com/v1
   The agent talks to the Responses API (/v1/responses): it takes function
   tools together with reasoning, which Chat Completions refuses for
   gpt-6.1-terra. Transcription keeps /v1/audio/transcriptions (media.js).
   ============================================================= */
const EFFORTS = ['none', 'low', 'medium', 'high'];

const openaiModel = () => String(process.env.OPENAI_MODEL || '').trim() || 'gpt-6.1-terra';
const reasoningEffort = () => {
    const e = String(process.env.OPENAI_REASONING_EFFORT || '').trim().toLowerCase();
    return EFFORTS.includes(e) ? e : 'low';
};
const openaiBaseUrl = () => (String(process.env.OPENAI_BASE_URL || '').trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');

module.exports = { openaiModel, reasoningEffort, openaiBaseUrl, EFFORTS };
