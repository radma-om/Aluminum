# مهمة: جعل المساعد الذكي متوافقاً مع `gpt-6.1-terra` بمستوى استدلال `low`

## السياق

- المشروع: نظام ردما (calcshutter.radma.co) — Node.js / Express، مستضاف على Hostinger، الفرع `main`.
- متغيرات البيئة الحالية على Hostinger:
  - `OPENAI_API_KEY` مضبوط.
  - `OPENAI_MODEL=gpt-6.1-terra`
  - غير موجودة: `AI_PROVIDER`، `ANTHROPIC_API_KEY`، `OPENAI_TRANSCRIBE_MODEL`، `OPENAI_BASE_URL`.
- الخطأ الحالي عند كل رسالة للمساعد (في «تجربة المساعد» وفي واتساب عبر MazBot):

```
OpenAI 400: Function tools with reasoning_effort are not supported for gpt-6.1-terra
in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.
```

- المطلوب: أن يعمل المساعد على `gpt-6.1-terra` **مع الأدوات (function tools) ومع `reasoning effort = low`**.
  بما أن Chat Completions لا يقبل الأدوات مع الاستدلال لهذا النموذج، فالحل هو **الانتقال إلى Responses API (`/v1/responses`)** في كل مسار يستخدم أدوات.

## قواعد العمل

- لا تغيّر أي متغير بيئة على Hostinger، ولا تنشر (deploy) ولا تدفع (push) إلى `main` دون موافقتي.
- اعمل على فرع جديد: `fix/openai-responses-api`.
- لا تطبع ولا تسجّل (log) قيمة أي مفتاح أو توكن.
- لا ترسل رسائل واتساب حقيقية أثناء الاختبار؛ اختبر عبر «تجربة المساعد» أو اختبارات محلية بـ mock.
- حافظ على سلوك المساعد الحالي كما هو: نفس التعليمات، نفس الأدوات، نفس منطق التسعير، نفس تنبيهات الأعطال.

## الخطوات

### 1) استكشاف الكود

ابحث عن كل استدعاء لـ OpenAI:

```bash
grep -rn "chat/completions\|chat.completions\|reasoning_effort\|OPENAI_MODEL\|api.openai.com\|tool_calls\|function_call" --include=*.js --include=*.ts --include=*.mjs . | grep -v node_modules
```

اكتب لي قائمة قصيرة بالملفات والمسارات قبل التعديل، مصنّفة:
- (أ) مسارات تستخدم أدوات (المساعد الذكي للرد على العملاء، تجربة المساعد، مساعد الموقع، …) ← **تُنقل إلى Responses API**.
- (ب) مسارات بلا أدوات (تلخيص، تصنيف، قراءة الصور/الصوت، …) ← تُنقل أيضاً إلى Responses API لتوحيد الكود، أو تبقى على Chat Completions **بشرط** إرسال `reasoning_effort` صالح بلا أدوات. الأفضل التوحيد.
- (ج) تحويل الصوت إلى نص (transcription) ← **لا يتأثر**؛ يبقى على `/v1/audio/transcriptions` بنموذجه الحالي.

### 2) إعداد موحّد للنموذج

أضف (أو حدّث) ملف إعداد واحد يقرأ:

```js
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-6.1-terra';
const OPENAI_REASONING_EFFORT = process.env.OPENAI_REASONING_EFFORT || 'low'; // none | low | medium | high
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
```

- القيمة الافتراضية `low` تعمل دون إضافة متغير جديد على Hostinger.
- لا تكرر اسم النموذج أو الـ effort داخل الملفات؛ استوردهما من هنا.

### 3) الانتقال إلى Responses API

استبدل استدعاء `POST /v1/chat/completions` بـ `POST /v1/responses` (أو `client.responses.create` إن كان المشروع يستخدم حزمة `openai` الرسمية — حدّثها إلى إصدار يدعم `responses` إن لزم).

#### خريطة التحويل

| Chat Completions | Responses API |
|---|---|
| `messages: [{role:'system', content}]` | `instructions: '...'` (أو عنصر `role:'developer'` داخل `input`) |
| `messages` (user/assistant) | `input: [{ role:'user', content:'...' }, { role:'assistant', content:'...' }]` |
| `reasoning_effort: 'low'` | `reasoning: { effort: 'low' }` |
| `max_tokens` / `max_completion_tokens` | `max_output_tokens` |
| `tools: [{ type:'function', function:{ name, description, parameters } }]` | `tools: [{ type:'function', name, description, parameters, strict }]` (مسطّحة، بلا غلاف `function`) |
| `tool_choice: { type:'function', function:{ name } }` | `tool_choice: { type:'function', name }` |
| `choices[0].message.tool_calls[]` | عناصر في `output[]` نوعها `function_call` وفيها `call_id`, `name`, `arguments` |
| رسالة `{ role:'tool', tool_call_id, content }` | عنصر `{ type:'function_call_output', call_id, output }` |
| `choices[0].message.content` | `output_text` (في الـ SDK) أو تجميع `output[].content[]` ذات النوع `output_text` |
| `usage.prompt_tokens / completion_tokens` | `usage.input_tokens / output_tokens` |
| `response_format: { type:'json_schema', ... }` | `text: { format: { type:'json_schema', name, schema, strict } }` |
| صورة: `{ type:'image_url', image_url:{ url } }` | `{ type:'input_image', image_url: url }` |
| نص داخل محتوى مركّب: `{ type:'text', text }` | `{ type:'input_text', text }` |

- **احذف** `temperature` و`top_p` و`presence_penalty` و`frequency_penalty` من طلبات هذا النموذج إن كان يرفضها مع الاستدلال (تحقق من رد الـ API؛ إن رجع 400 بسببها فاحذفها).

#### حلقة الأدوات (tool loop)

```js
let input = buildInputFromHistory(history, userMessage); // user/assistant فقط
for (let step = 0; step < MAX_TOOL_STEPS; step++) {
  const res = await openai.responses.create({
    model: OPENAI_MODEL,
    reasoning: { effort: OPENAI_REASONING_EFFORT },
    instructions: systemPrompt,
    input,
    tools,
    max_output_tokens: 1200,
  });

  const calls = res.output.filter(o => o.type === 'function_call');
  if (calls.length === 0) return res.output_text;

  // أعد كل عناصر output (بما فيها reasoning) كما هي، ثم أضف نتائج الأدوات
  input = [...input, ...res.output];
  for (const c of calls) {
    const result = await runTool(c.name, JSON.parse(c.arguments || '{}'));
    input.push({ type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(result) });
  }
}
```

ملاحظات مهمة:
- **يجب** إعادة عناصر `reasoning` الواردة في `output` مع `function_call` في الجولة التالية، وإلا قد يرفض الـ API الطلب. أبسط طريقة: أعد `res.output` كاملاً كما في المثال.
- إن كان الكود يرسل `store: false`، فأضف `include: ['reasoning.encrypted_content']` حتى يمكن إعادة عناصر الاستدلال. وإلا اترك `store` على الافتراضي، أو استخدم `previous_response_id: res.id` بدلاً من إعادة الإرسال.
- احتفظ بحد أقصى لعدد الجولات (`MAX_TOOL_STEPS`) كما هو حالياً، أو 5 إن لم يوجد.
- تاريخ المحادثة المخزّن في قاعدة البيانات يبقى بصيغته الحالية (user/assistant نصوص)؛ فقط حوّله إلى `input` عند الإرسال. لا تخزّن عناصر reasoning في التاريخ الدائم.

### 4) الأخطاء والتنبيهات

- حافظ على نفس شكل رسالة الخطأ التي تظهر في «تجربة المساعد» ولوحة «تنبيهات الأعطال»:
  `openai — <model>: OpenAI <status>: <message>`
- استخرج رسالة الخطأ من `error.message` في رد Responses API بنفس الطريقة.
- لا تغيّر منطق العدّ (يُنبَّه عند 2) ولا رسائل «عاد للعمل».
- رسالة الشريط الأحمر القديمة (429 مع gpt-4.1-mini) يجب أن تختفي تلقائياً بعد أول نجاح؛ تأكد أن مسار النجاح الجديد يستدعي نفس دالة «عاد للعمل».

### 5) شاشة «تجربة المساعد»

- يجب أن تعرض: `الحالة: مفعّل OpenAI — النموذج: gpt-6.1-terra — الاستدلال: low`.

### 6) الاختبار

1. اختبارات وحدة بـ mock لرد Responses API تغطي: رد نصي مباشر، رد فيه `function_call` واحد، رد فيه أكثر من `function_call`، رد خطأ 400/401/429.
2. شغّل الخادم محلياً بمفتاح من `.env` محلي (لا تُدرجه في git) وجرّب من «تجربة المساعد»:
   - «كم سعر بوابة شتر عرض 3 متر وارتفاع 2.5 متر؟» ← يجب أن يستدعي أداة التسعير ويعطي سعراً مطابقاً لحاسبة التسعير في النظام.
   - «كم مدة التركيب؟» ← رد من معلومات الشركة.
   - رسالة فيها صورة (إن كان المسار يدعم الصور).
3. تأكد أن `npm test` و`npm run build` (إن وُجد) ينجحان.

### 7) التسليم

- commit واضح على الفرع `fix/openai-responses-api`.
- اكتب لي ملخصاً: الملفات المعدّلة، ما تحوّل إلى Responses API وما بقي، نتائج الاختبارات، وأي متغير بيئة جديد اختياري (`OPENAI_REASONING_EFFORT`).
- **توقف قبل الدمج في `main` أو النشر** وانتظر موافقتي.

## خطة الرجوع

إن فشل شيء بعد النشر: غيّر `OPENAI_MODEL` مؤقتاً إلى نموذج يعمل مع Chat Completions والأدوات (مثل `gpt-4.1-mini`)، بشرط أن يبقى الكود الجديد قادراً على العمل مع أي نموذج عبر Responses API.
