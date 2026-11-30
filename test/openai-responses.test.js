/* The agent on OpenAI through the Responses API (/v1/responses): function tools together with reasoning (gpt-6.1-terra
   refuses them in Chat Completions). A direct reply; one and several function calls (each round sends back the
   output — reasoning items included — and the results); errors 400 / 401 / 429 shown and alerted as before
   («openai — <model>: OpenAI <status>: <message>»), and back to normal after a success; the stored history stays plain
   text turns (an older Chat Completions history is read); effort none sends no reasoning; a model without reasoning
   is asked again without it. No real network: the AI is a fake. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../src/db');
const agent = require('../src/agent');
const aiConfig = require('../src/ai-config');

const ENV = { AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test-not-real' };
function withEnv(t, extra = {}) {
    const saved = {};
    for (const k of ['AI_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_REASONING_EFFORT', 'ANTHROPIC_API_KEY', 'OPENAI_BASE_URL']) saved[k] = process.env[k];
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_MODEL;
    delete process.env.OPENAI_REASONING_EFFORT;
    Object.assign(process.env, ENV, extra);
    t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}
const say = (text) => ({ output: [{ type: 'reasoning', id: 'rs_x', summary: [] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] });
const call = (name, args, id) => ({ type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id, name, arguments: JSON.stringify(args) });
function fake(script) {
    const requests = [];
    let i = 0;
    return { requests, responses: { create: async (params) => {
        requests.push(structuredClone(params));
        const step = typeof script === 'function' ? script(params, i) : script[Math.min(i, script.length - 1)];
        i += 1;
        if (step instanceof Error) throw step;
        return step;
    } } };
}
const base = (db, client, extra = {}) => ({ db, key: 'test:oa', channel: 'agent-test', phone: '96800000000', createQuote: () => null, notifyHuman: async () => {}, client, ...extra });

test('settings: gpt-6.1-terra and low by default; OPENAI_REASONING_EFFORT none / medium / nonsense', (t) => {
    withEnv(t);
    assert.equal(aiConfig.openaiModel(), 'gpt-6.1-terra');
    assert.equal(agent.modelName(), 'gpt-6.1-terra');
    assert.equal(aiConfig.reasoningEffort(), 'low');
    process.env.OPENAI_REASONING_EFFORT = 'medium';
    assert.equal(aiConfig.reasoningEffort(), 'medium');
    process.env.OPENAI_REASONING_EFFORT = 'turbo';
    assert.equal(aiConfig.reasoningEffort(), 'low', 'an unknown value falls back to low');
    process.env.OPENAI_MODEL = 'gpt-4.1-mini';
    assert.equal(agent.modelName(), 'gpt-4.1-mini');
});

test('a direct reply: one request with instructions, input, flat strict tools and reasoning low', async (t) => {
    withEnv(t);
    const db = openDatabase(':memory:');
    const client = fake([say('أهلاً بك! كيف أساعدك؟')]);
    const r = await agent.chat({ ...base(db, client), text: 'مرحبا' });
    assert.equal(r.reply, 'أهلاً بك! كيف أساعدك؟');
    assert.equal(client.requests.length, 1);
    const p = client.requests[0];
    assert.equal(p.model, 'gpt-6.1-terra');
    assert.deepEqual(p.reasoning, { effort: 'low' });
    assert.ok(typeof p.instructions === 'string' && p.instructions.length > 100);
    assert.deepEqual(p.input, [{ role: 'user', content: 'مرحبا' }]);
    assert.ok(p.tools.length === 16 && p.tools.every((x) => x.type === 'function' && x.strict === true && x.parameters && !x.function));
    assert.ok(!('messages' in p) && !('temperature' in p) && !('max_tokens' in p));
    // Stored as plain text turns (no reasoning items)
    const stored = JSON.parse(db.prepare("SELECT messages_json FROM agent_conversations WHERE conversation_key = 'oa:test:oa'").get().messages_json);
    assert.deepEqual(stored, [{ role: 'user', content: 'مرحبا' }, { role: 'assistant', content: 'أهلاً بك! كيف أساعدك؟' }]);
});

test('one function call: the system\'s own tool runs; the output (reasoning included) is sent back as returned', async (t) => {
    withEnv(t);
    const db = openDatabase(':memory:');
    const client = fake((params, i) => (i === 0
        ? { output: [{ type: 'reasoning', id: 'rs_1', encrypted_content: 'enc', summary: [] }, call('list_door_options', {}, 1)] }
        : say('هذه الخيارات المتاحة')));
    const r = await agent.chat({ ...base(db, client), text: 'ما الأنواع المتوفرة؟' });
    assert.equal(r.reply, 'هذه الخيارات المتاحة');
    assert.equal(client.requests.length, 2);
    const second = client.requests[1].input;
    assert.deepEqual(second.slice(0, 1), [{ role: 'user', content: 'ما الأنواع المتوفرة؟' }]);
    assert.deepEqual(second[1], { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc', summary: [] }, 'the reasoning item goes back');
    assert.equal(second[2].type, 'function_call');
    assert.equal(second[3].type, 'function_call_output');
    assert.equal(second[3].call_id, 'call_1');
    assert.ok(Array.isArray(JSON.parse(second[3].output).shutter_types), 'the real tool ran');
    // Only text turns kept
    const stored = JSON.parse(db.prepare("SELECT messages_json FROM agent_conversations WHERE conversation_key = 'oa:test:oa'").get().messages_json);
    assert.deepEqual(stored.map((m) => m.role), ['user', 'assistant']);
});

test('several function calls in one round: each result with its call_id; a tool error goes back as an error', async (t) => {
    withEnv(t);
    const db = openDatabase(':memory:');
    const client = fake((params, i) => (i === 0
        ? { output: [call('list_door_options', {}, 'a'), call('find_region', { query: 'نزوى' }, 'b'), call('no_such_tool', {}, 'c')] }
        : say('تم')));
    const r = await agent.chat({ ...base(db, client), text: 'سعر بوابة في نزوى' });
    assert.equal(r.reply, 'تم');
    const outs = client.requests[1].input.filter((x) => x.type === 'function_call_output');
    assert.deepEqual(outs.map((o) => o.call_id), ['call_a', 'call_b', 'call_c']);
    assert.ok(!JSON.parse(outs[1].output).error, 'find_region answered');
    assert.match(JSON.parse(outs[2].output).error, /أداة غير معروفة/);
});

test('errors 400 / 401 / 429: the real reason in the alert, as before; a success clears it', async (t) => {
    withEnv(t);
    const db = openDatabase(':memory:');
    const err = (status, message) => Object.assign(new Error(`OpenAI ${status}: ${message}`), { status });
    for (const [status, message] of [[400, 'Invalid value for input'], [401, 'Incorrect API key provided'], [429, 'Rate limit reached for gpt-6.1-terra']]) {
        const client = fake([err(status, message)]);
        await assert.rejects(agent.chat({ ...base(db, client), text: 'مرحبا' }), new RegExp(`OpenAI ${status}`));
        assert.equal(agent.getLastError().message, `OpenAI ${status}: ${message}`);
    }
    const alert = db.prepare("SELECT state, last_error FROM system_alerts WHERE key = 'ai'").get();
    assert.equal(alert.state, 'failing', 'alerted after 2 failures');
    assert.equal(alert.last_error, 'openai — gpt-6.1-terra: OpenAI 429: Rate limit reached for gpt-6.1-terra');
    await agent.chat({ ...base(db, fake([say('عاد العمل')])), text: 'مرحبا' });
    assert.equal(db.prepare("SELECT state FROM system_alerts WHERE key = 'ai'").get().state, 'ok', 'back to normal');
});

test('an older Chat Completions history is read as text turns; tool messages are left out', async (t) => {
    withEnv(t);
    const db = openDatabase(':memory:');
    const old = [
        { role: 'user', content: 'كم سعر الشتر؟' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'list_door_options', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'x', content: '{"ok":true}' },
        { role: 'assistant', content: 'يبدأ من 120 ر.ع' }
    ];
    db.prepare("INSERT INTO agent_conversations (conversation_key, channel, messages_json) VALUES ('oa:test:oa', 'agent-test', ?)").run(JSON.stringify(old));
    const client = fake([say('نعم')]);
    await agent.chat({ ...base(db, client), text: 'وللأوفرهيد؟' });
    assert.deepEqual(client.requests[0].input, [
        { role: 'user', content: 'كم سعر الشتر؟' }, { role: 'assistant', content: 'يبدأ من 120 ر.ع' }, { role: 'user', content: 'وللأوفرهيد؟' }
    ]);
});

test('effort none: no reasoning sent; a model that refuses reasoning is asked again without it (rollback to gpt-4.1-mini)', async (t) => {
    withEnv(t, { OPENAI_REASONING_EFFORT: 'none' });
    const db = openDatabase(':memory:');
    let client = fake([say('ok')]);
    await agent.chat({ ...base(db, client), text: 'مرحبا' });
    assert.ok(!('reasoning' in client.requests[0]));

    process.env.OPENAI_REASONING_EFFORT = 'low';
    process.env.OPENAI_MODEL = 'gpt-4.1-mini';
    client = fake((params) => (params.reasoning
        ? Object.assign(new Error("OpenAI 400: Unsupported parameter: 'reasoning.effort' is not supported with this model."), { status: 400 })
        : say('بدون استدلال')));
    const r = await agent.chat({ ...base(db, client), key: 'test:oa2', text: 'مرحبا' });
    assert.equal(r.reply, 'بدون استدلال');
    assert.equal(client.requests.length, 2);
    assert.ok(client.requests[0].reasoning && !client.requests[1].reasoning);
});

test('the real client posts to /v1/responses with the key in the header; an error keeps «OpenAI <status>: <message>»', async (t) => {
    withEnv(t, { OPENAI_BASE_URL: 'https://openai.example.test/v1/' });
    const realFetch = global.fetch;
    const seen = [];
    global.fetch = async (url, opts) => {
        seen.push({ url, opts });
        return seen.length === 1
            ? new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'مرحباً' }] }] }), { status: 200 })
            : new Response(JSON.stringify({ error: { message: 'Function tools with reasoning_effort are not supported' } }), { status: 400 });
    };
    t.after(() => { global.fetch = realFetch; });
    const db = openDatabase(':memory:');
    const r = await agent.chat({ db, key: 'test:real', channel: 'agent-test', phone: null, text: 'مرحبا', createQuote: () => null, notifyHuman: async () => {} });
    assert.equal(r.reply, 'مرحباً');
    assert.equal(seen[0].url, 'https://openai.example.test/v1/responses');
    assert.equal(seen[0].opts.headers.Authorization, 'Bearer sk-test-not-real');
    const body = JSON.parse(seen[0].opts.body);
    assert.deepEqual([body.model, body.reasoning.effort, Array.isArray(body.input), typeof body.instructions], ['gpt-6.1-terra', 'low', true, 'string']);
    await assert.rejects(agent.chat({ db, key: 'test:real', channel: 'agent-test', phone: null, text: 'مرة ثانية', createQuote: () => null, notifyHuman: async () => {} }),
        /^Error: OpenAI 400: Function tools with reasoning_effort are not supported$/);
});

test('«تجربة المساعد»: the status shows OpenAI, the model and the reasoning effort', async (t) => {
    withEnv(t);
    process.env.ADMIN_TOKEN = 'test-token-long-enough-1234';
    const http = require('node:http');
    const { createApp } = require('../src/server');
    const server = http.createServer(createApp(openDatabase(':memory:')));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const s = await (await fetch(`http://127.0.0.1:${server.address().port}/api/admin/agent/status`, { headers: { Authorization: 'Bearer ' + process.env.ADMIN_TOKEN } })).json();
    assert.deepEqual([s.configured, s.provider, s.model, s.reasoning_effort], [true, 'openai', 'gpt-6.1-terra', 'low']);
});
