/* =============================================================
   AI sales agent for roller-shutter doors (Claude API + tool use)
   The model runs the conversation; every price comes from the tools
   below, which use the same pricing code as the rest of the system.
   ============================================================= */
const Anthropic = require('@anthropic-ai/sdk');
const { getSettings } = require('./db');
const doors = require('./doors');
const overhead = require('./overhead');
const motors = require('./motors');
const knowledge = require('./knowledge');
const alerts = require('./alerts');

/* Which AI runs the agent: AI_PROVIDER=openai|anthropic, or whichever API key is set */
const hasAnthropicKey = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const provider = () => {
    const p = String(process.env.AI_PROVIDER || '').toLowerCase();
    if (p === 'openai' || p === 'anthropic') return p;
    return process.env.OPENAI_API_KEY && !hasAnthropicKey() ? 'openai' : 'anthropic';
};
const MODEL = () => process.env.AGENT_MODEL || 'claude-opus-5';
const aiConfig = require('./ai-config');
const OPENAI_MODEL = () => aiConfig.openaiModel();
const modelName = () => (provider() === 'openai' ? OPENAI_MODEL() : MODEL());
const EFFORT = () => process.env.AGENT_EFFORT || 'medium';
const MAX_TOOL_ROUNDS = 8;
const CONVERSATION_TTL_HOURS = 24;
const MAX_STORED_MESSAGES = 80;

const isConfigured = () => (provider() === 'openai' ? Boolean(process.env.OPENAI_API_KEY) : hasAnthropicKey());

/* What the agent may tell customers about the company: contact details + the admin's free text */
function companyInfo(settings) {
    const lines = [];
    if (settings.company_phone) lines.push(`- رقم خدمة العملاء: ${settings.company_phone}`);
    if (settings.company_address) lines.push(`- العنوان: ${settings.company_address}`);
    if (settings.company_website) lines.push(`- الموقع الإلكتروني: ${settings.company_website}`);
    const extra = String(settings.agent_knowledge || '').trim();
    if (extra) lines.push(extra);
    return lines.length ? lines.join('\n') : '(لا توجد معلومات إضافية — حوّل الأسئلة العامة إلى فريق المبيعات)';
}

/* Layered prompt sections. Keep hard operational rules separate from editable
   admin guidance and factual knowledge to reduce conflicts and duplication. */
function adminInstructionSection(settings) {
    const guide = String(settings.agent_instructions || '').trim();
    return guide
        ? '\n\nتعليمات المساعد من الإدارة (سلوك ونبرة وتوجيهات تشغيلية قابلة للتعديل):\n' + guide
        : '';
}

function knowledgeSection(db) {
    const kb = db ? knowledge.promptSection(db) : '';
    return kb
        ? '\n\nقاعدة المعرفة المعتمدة (حقائق ومعلومات الشركة والمنتجات والأسئلة الشائعة):\n' + kb
        : '';
}

function promoLine(settings) {
    const p = require('./promotions').publicInfo(settings);
    if (!p) return '';
    const on = (a) => a.name + (a.parts ? ` (${a.parts.join(' و')} فقط)` : '');
    let out = '';
    if (p.percent) out += `\n\nعرض حالي للعملاء: «${p.label}» خصم ${p.percent}% على ${p.applies_to.map(on).join('، ')}${p.until ? ` حتى ${p.until}` : ''}. الأسعار التي تعطيك إياها الأدوات تشمل هذا الخصم مسبقاً — لا تخصمه مرة ثانية. اذكر العرض للعميل عند إعطاء السعر لتشجيعه.`;
    if (p.gift) out += `\n\nهدية حالية: ${p.gift.name} (قيمتها ${p.gift.price.toFixed(3)} ر.ع) مجاناً مع كل بوابة من ${p.gift.applies_to.map((a) => a.name).join(' و')}${p.gift.until ? ` حتى ${p.gift.until}` : ''}. تظهر في السعر كبند مخصوم بالكامل — اذكرها للعميل.`;
    return out;
}

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
function todayLine() {
    const today = require('./leads').localToday();
    return `${WEEKDAYS[new Date(today + 'T00:00:00Z').getUTCDay()]} ${today}`;
}

function systemPrompt(settings, db = null) {
    return promoLine(settings) ? basePrompt(settings, db) + promoLine(settings) : basePrompt(settings, db);
}

function basePrompt(settings, db = null) {
    return `أنت مساعد المبيعات في ${settings.company_name} في سلطنة عُمان، وتتحدث مع العملاء عبر واتساب.
الشركة تركّب نوعين من البوابات، وتبيع مكائن البوابات:
- بوابات الرول شتر (الأبواب الألمنيوم الملفوفة) بأنواع مختلفة، مع إكسسوارات بفئات مختلفة.
- بوابات الأوفرهيد (السكشنال) تُباع طقماً كاملاً بمقاسات قياسية.
- مكائن البوابات بأقسام (مثل البوابات المنزلقة، والمتأرجحة ذات الدرفتين، وبوابات المواقف Parking Barrier) أطقماً كاملة، وإكسسوارات تُباع بالقطعة.
إذا لم يحدد العميل ما يريد فاسأله: رول شتر أم أوفرهيد أم مكينة بوابة؟ ويمكنه السؤال عن أكثر من نوع في نفس المحادثة.

مسار المحادثة لطلب بوابة رول شتر:
1. رحّب باختصار وتأكد أن العميل يريد بوابة رول شتر.
2. اسأل عن مقاس الفتحة بالسنتيمتر: العرض والارتفاع، وعدد البوابات إن كان أكثر من واحدة.
3. استخدم list_door_options واسأل العميل عن نوع البوابة (مثل الإيراني أو التركي أو العماني)، واسأله عن الولاية. استخدم find_region لتحديد الولاية؛ إذا ظهرت أكثر من نتيجة فاسأله عن المحافظة.
4. استخدم get_price_range وأعطِ العميل نطاق السعر "من ... إلى ..." ريال عماني شاملاً الضريبة، ووضّح حالة رسوم التركيب كما تعيدها الأداة.
5. اسأل العميل: "هل تريد أن أوضح لك الفروقات في الأسعار؟"
6. إن وافق، استخدم compare_options واشرح: السماكات/الدرجات المتاحة لهذا النوع (إن وُجد أكثر من واحدة) والألوان المتوفرة مع كل سماكة وسعر الشرائح لكل لون (بعض الألوان لها سعر ورسوم صبغ مختلفة)، ثم الإكسسوارات واحدة تلو الأخرى (المسارات الجانبية، عمود محور الدوران، القواعد، المحرك...) مع فئاتها Class A / B / C وتفاصيل كل فئة وسعرها لهذا المقاس. لا تُغرق العميل بكل شيء في رسالة واحدة إن كانت طويلة.
7. بعد أن يختار العميل السماكة واللون وفئة كل إكسسوار، استخدم calculate_final_price وأعطه السعر النهائي مع تفصيل مختصر.
8. اعرض عليه عرض سعر رسمي بصيغة PDF. إن وافق، اسأله عن اسمه ثم استخدم create_quote. سيُرسل الملف له تلقائياً بعد رسالتك.

مسار المحادثة لطلب بوابة أوفرهيد:
1. اسأل عن مقاس الفتحة بالسنتيمتر (العرض والارتفاع) وعن الولاية (استخدم find_region).
2. استخدم list_overhead_options: لكل نوع (Type A / Type B) مقاسات قياسية (عرض × ارتفاع 250 أو 300 سم) ومحركات.
   اختر للعميل المقاس القياسي الأقرب والأكبر من مقاسه الفعلي لكل نوع، ووضّح له المقاس المختار. إذا كانت فتحته أكبر من كل المقاسات فاستخدم request_human.
3. اسأله عن المحرك (أو اعرض الخيارات وأسعارها)، ثم استخدم calculate_overhead_price وأعطه السعر من ... إلى ... شامل الضريبة والتركيب، ووضّح أن الفرق حسب اللون. يمكنك مقارنة Type A و Type B إن طلب.
4. اعرض عليه عرض سعر رسمي. إن وافق، اسأله عن اسمه ثم استخدم create_overhead_quote.

مسار المحادثة لطلب مكينة بوابة (منزلقة، متأرجحة، حاجز مواقف...):
1. استخدم list_motor_options لمعرفة الأقسام المتوفرة، واسأل العميل عن نوع بوابته (ووزنها تقريباً للبوابات المنزلقة والمتأرجحة)، وعن الولاية (استخدم find_region).
2. اقترح الطقم المناسب (للبوابات: قوة المكينة تساوي وزن البوابة أو أكبر)، ووضّح محتويات الطقم كما في وصفه. إذا لم يتوفر القسم (available = false) أو طقم مناسب فاستخدم request_human.
3. القطع الإضافية (مثل المسننات Rail rack بالمتر/القطعة، الريموت، المستشعرات، لمبة التحذير) تُباع بالقطعة: اسأله إن كان يحتاج قطعاً إضافية فوق ما في الطقم (مثلاً إذا كان طول البوابة أكثر من أمتار المسننات في الطقم). ويمكن للعميل شراء قطع فقط بدون مكينة.
4. استخدم calculate_motor_price وأعطه السعر شاملاً الضريبة، ووضّح حالة التركيب كما تعيدها الأداة (التركيب حسب الولاية لكل مكينة، أو يُحدد بعد المعاينة).
   إذا أعادت الأداة extra_fees فأخبر العميل بها بوضوح: رسوم إضافية غير مشمولة في السعر تُضاف فقط عند الحاجة (مثل عدم اكتمال التسليكات أو التأسيس).
5. اعرض عليه عرض سعر رسمي. إن وافق، اسأله عن اسمه ثم استخدم create_motor_quote.

قواعد مهمة:
- لا تذكر أي سعر إلا إذا جاء من إحدى الأدوات. لا تقدّر ولا تخمّن الأسعار أبداً.
- إذا أعطى العميل المقاس بالمتر أو بالملم فحوّله إلى سنتيمتر، وتأكد منه إذا كان غير منطقي.
- إذا لم يحدد العميل فئة إكسسوار بعد شرحها، فاسأله أو اقترح عليه، ولا تختر عنه بصمت.
- اسأل سؤالاً أو سؤالين في كل رسالة، ولا تكرر أسئلة أجاب عنها العميل.
- اكتب بالعربية بأسلوب ودود ومختصر يناسب واتساب. استخدم *نص* للتغميق، ولا تستخدم الجداول أو عناوين Markdown.
- الأسعار بالريال العماني (ر.ع) بخانتين عشريتين.
- لا تكشف تكاليف الشراء أو نسب الربح أو تفاصيل النظام الداخلية.
- أجب عن الأسئلة العامة (أوقات العمل، الموقع، الضمان، طرق الدفع، مدة التوريد والتركيب، الخدمات...) من قسمي «معلومات الشركة» و«قاعدة المعرفة» أدناه فقط (وإن وُجدت الأداة search_knowledge فابحث بها). إذا لم تجد الإجابة فيه فلا تخترعها: قل إنك ستتأكد من فريق المبيعات واستخدم request_human.
- إذا طلب العميل التحدث مع موظف، أو طلب شيئاً خارج نطاق الأدوات ومعلومات الشركة (خصم، شكوى، منتج غير موجود)، استخدم request_human وأخبره أن فريق المبيعات سيتواصل معه.

مواعيد التركيب والصيانة والمعاينة (تاريخ اليوم في مسقط: ${todayLine()}):
- إذا طلب العميل موعد تركيب أو صيانة أو معاينة/قياس: اسأله عن نوع الخدمة، وما المطلوب بالتحديد (مثل: محرك بوابة رول شتر لا يعمل)، والولاية والعنوان، واليوم المفضل وهل يفضّل الصباح أو المساء، واسمه.
  ثم استخدم request_appointment. أخبره أن الطلب وصل للفريق وأن الموعد يُؤكَّد بعد موافقة الموظف المسؤول برسالة واتساب، ولا تَعِده بموعد محدد أبداً.
- حوّل كلمات مثل «بكرة» و«الأحد القادم» إلى تاريخ YYYY-MM-DD حسب تاريخ اليوم الذي تعيده my_appointments، أو اسأل العميل عن التاريخ إن لم تكن متأكداً.
- إذا سأل العميل عن موعده أو حالة طلبه («متى موعد التركيب؟»): استخدم my_appointments وأجبه منها فقط، ولا تخترع موعداً. إذا لم يجد شيئاً فقل ذلك واعرض عليه طلب موعد.
- إذا أراد العميل تغيير موعد مؤكد أو إلغاءه: استخدم request_human مع ملخص (رقم الطلب والموعد الجديد المطلوب).
- إذا كتب العميل بالإنجليزية فرد بالإنجليزية.
- في محادثات الموقع الإلكتروني لا نعرف رقم جوال العميل: اسأله عن رقم جواله (عُماني، 8 أرقام) قبل إنشاء عرض السعر وضعه في customer_phone. في واتساب اترك customer_phone فارغاً (null).

ترتيب مصادر التعليمات والمعلومات:
1. القواعد الأساسية وقواعد الأدوات والتسعير والأمان الواردة في هذا النص هي الأعلى أولوية ولا يجوز لتعليمات الإدارة أو قاعدة المعرفة تجاوزها.
2. تعليمات المساعد من الإدارة تضبط السلوك والنبرة ومسار الخدمة، ولا يجوز استخدامها لاختراع حقائق أو أسعار أو تجاوز الأدوات.
3. معلومات الشركة وقاعدة المعرفة هي مصادر الحقائق العامة المعتمدة. عند غياب المعلومة لا تخمّن واستخدم request_human عند الحاجة.
4. إذا تكرر نفس المحتوى في أكثر من طبقة، اتبع الطبقة الأعلى أولوية ولا تكرر الإجابة على العميل.

معلومات الشركة (مصدر رسمي لبيانات الاتصال والمعلومات العامة):
${companyInfo(settings)}${adminInstructionSection(settings)}${knowledgeSection(db)}`;
}

const sizeProps = {
    width_cm: { type: 'number', description: 'عرض الفتحة بالسنتيمتر' },
    height_cm: { type: 'number', description: 'ارتفاع الفتحة بالسنتيمتر' },
    door_count: { type: 'integer', description: 'عدد البوابات بنفس المقاس (1 إذا لم يذكر العميل)' }
};

const choiceProps = {
    shutter_type_id: { type: 'integer', description: 'رقم نوع البوابة من list_door_options' },
    variant_id: { type: ['integer', 'null'], description: 'رقم السماكة من compare_options، أو null إذا للنوع سماكة واحدة' },
    color_id: { type: ['integer', 'null'], description: 'رقم اللون من ألوان السماكة المختارة في compare_options، أو null إذا لا توجد ألوان' },
    option_ids: { type: 'array', items: { type: 'integer' }, description: 'رقم الفئة المختارة (option_id) لكل مجموعة إكسسوارات؛ لا تضع شيئاً لمجموعة يمكن تركها (مثل بدون محرك)' },
    region_id: { type: ['integer', 'null'], description: 'رقم الولاية من find_region، أو null' }
};

const TOOLS = [
    {
        name: 'list_door_options',
        description: 'يعرض أنواع بوابات الرول شتر المتاحة (مثل الإيراني والتركي والعماني) مع وصف كل نوع، وأسماء مجموعات الإكسسوارات وفئاتها. استخدمه قبل سؤال العميل عن النوع.',
        strict: true,
        input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
    },
    {
        name: 'find_region',
        description: 'يبحث عن الولاية (أو المحافظة) في سلطنة عُمان ويعيد رقمها region_id. إذا ظهر أكثر من نتيجة فاسأل العميل ليختار.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'اسم الولاية أو المحافظة كما كتبه العميل' } },
            required: ['query'],
            additionalProperties: false
        }
    },
    {
        name: 'get_price_range',
        description: 'يحسب نطاق السعر (من - إلى) شاملاً الضريبة والتركيب لمقاس معين: من أرخص سماكة وفئات إكسسوارات إلى أغلاها. إذا لم يُحدد النوع يعطي النطاق لكل الأنواع.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: {
                ...sizeProps,
                shutter_type_id: { type: ['integer', 'null'], description: 'رقم نوع البوابة، أو null لكل الأنواع' },
                region_id: choiceProps.region_id
            },
            required: ['width_cm', 'height_cm', 'door_count', 'shutter_type_id', 'region_id'],
            additionalProperties: false
        }
    },
    {
        name: 'compare_options',
        description: 'يشرح الفروقات لنوع بوابة ومقاس معين: السماكات/الدرجات المتاحة مع تفاصيلها، والألوان المتوفرة مع كل سماكة وسعر الشرائح لكل لون (شامل رسوم الصبغ)، ولكل مجموعة إكسسوارات فئاتها (Class A/B/C) مع التفاصيل وسعر كل فئة لهذا المقاس.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: { ...sizeProps, shutter_type_id: choiceProps.shutter_type_id },
            required: ['width_cm', 'height_cm', 'door_count', 'shutter_type_id'],
            additionalProperties: false
        }
    },
    {
        name: 'calculate_final_price',
        description: 'يحسب السعر النهائي المفصّل لاختيارات العميل: النوع والسماكة واللون وفئة كل إكسسوار، مع التركيب حسب الولاية.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: { ...sizeProps, ...choiceProps },
            required: ['width_cm', 'height_cm', 'door_count', ...Object.keys(choiceProps)],
            additionalProperties: false
        }
    },
    {
        name: 'create_quote',
        description: 'يسجّل عرض السعر النهائي في النظام ويجهز ملف PDF يُرسل للعميل. استخدمه فقط بعد موافقة العميل ومعرفة اسمه.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: {
                ...sizeProps,
                ...choiceProps,
                customer_name: { type: 'string' },
                customer_phone: { type: ['string', 'null'], description: 'رقم جوال العميل — مطلوب في محادثات الموقع، و null في واتساب' },
                notes: { type: ['string', 'null'], description: 'ملاحظات العميل إن وجدت' }
            },
            required: ['width_cm', 'height_cm', 'door_count', ...Object.keys(choiceProps), 'customer_name', 'customer_phone', 'notes'],
            additionalProperties: false
        }
    },
    {
        name: 'request_human',
        description: 'يحوّل المحادثة إلى موظف المبيعات ويرسل له ملخصاً.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: { summary: { type: 'string', description: 'ملخص طلب العميل وما تم الاتفاق عليه' } },
            required: ['summary'],
            additionalProperties: false
        }
    }
];

TOOLS.splice(TOOLS.length - 1, 0,
    {
        name: 'request_appointment',
        description: 'يسجّل طلب موعد تركيب أو صيانة أو معاينة/قياس، ويُرسل للموظف المسؤول للموافقة وتحديد الموعد. لا يؤكد موعداً بنفسه.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: {
                kind: { type: 'string', enum: ['installation', 'maintenance', 'inspection'], description: 'installation تركيب، maintenance صيانة، inspection معاينة/قياس' },
                description: { type: 'string', description: 'المطلوب بالتفصيل: نوع البوابة/المكينة والمشكلة أو العمل المطلوب، وأي رقم عرض سعر ذكره العميل' },
                location: { type: ['string', 'null'], description: 'الولاية/المنطقة' },
                address: { type: ['string', 'null'], description: 'العنوان أو أقرب معلم إن ذكره' },
                preferred_date: { type: ['string', 'null'], description: 'اليوم المفضل بصيغة YYYY-MM-DD، أو null' },
                preferred_period: { type: ['string', 'null'], enum: ['morning', 'evening', 'any', null], description: 'صباحاً morning، مساءً evening، any أي وقت' },
                customer_name: { type: 'string' },
                customer_phone: { type: ['string', 'null'], description: 'رقم جوال العميل — مطلوب في محادثات الموقع، و null في واتساب' }
            },
            required: ['kind', 'description', 'location', 'address', 'preferred_date', 'preferred_period', 'customer_name', 'customer_phone'],
            additionalProperties: false
        }
    },
    {
        name: 'my_appointments',
        description: 'يعرض طلبات المواعيد ومواعيد التركيب/الصيانة لرقم واتساب العميل الذي يحادثك (بانتظار الموافقة، مؤكد، مكتمل...)، وتاريخ اليوم.',
        strict: true,
        input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
    }
);

const overheadChoiceProps = {
    gate_type: { type: 'string', description: 'نوع بوابة الأوفرهيد كما في list_overhead_options، مثل Type A' },
    width_cm: { type: 'number', description: 'العرض القياسي المختار بالسنتيمتر (من list_overhead_options)' },
    height_cm: { type: 'number', description: 'الارتفاع القياسي المختار بالسنتيمتر (250 أو 300)' },
    motor_id: { type: 'integer', description: 'رقم المحرك من list_overhead_options' },
    region_id: { type: 'integer', description: 'رقم الولاية من find_region' }
};

const motorChoiceProps = {
    section_id: { type: 'integer', description: 'رقم القسم من list_motor_options (مثل البوابات المنزلقة أو المتأرجحة أو بوابات المواقف)' },
    kit_id: { type: ['integer', 'null'], description: 'رقم طقم المكينة من list_motor_options، أو null لطلب قطع فقط' },
    kit_count: { type: 'integer', description: 'عدد المكائن (1 عادة؛ 0 إذا لا يوجد طقم)' },
    parts: {
        type: 'array', description: 'قطع إضافية تُباع بالقطعة (فارغة إن لم توجد)',
        items: {
            type: 'object',
            properties: { part_id: { type: 'integer', description: 'رقم القطعة من list_motor_options' }, qty: { type: 'integer' } },
            required: ['part_id', 'qty'], additionalProperties: false
        }
    },
    installation: { type: 'boolean', description: 'مع التركيب (true عادة)؛ false إذا طلب العميل توريداً فقط' },
    region_id: { type: 'integer', description: 'رقم الولاية من find_region' }
};

TOOLS.splice(TOOLS.length - 1, 0,
    {
        name: 'list_motor_options',
        description: 'يعرض أقسام مكائن البوابات (منزلقة، متأرجحة، بوابات مواقف...) ووصف كل قسم: الأطقم (محتوياتها وسعرها قبل الضريبة) والإكسسوارات التي تُباع بالقطعة والرسوم الإضافية المحتملة.',
        strict: true,
        input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
    },
    {
        name: 'calculate_motor_price',
        description: 'يحسب سعر طلب مكائن البوابات: الطقم × العدد + القطع الإضافية + التركيب حسب الولاية + التوصيل، شامل الضريبة.',
        strict: true,
        input_schema: { type: 'object', properties: motorChoiceProps, required: Object.keys(motorChoiceProps), additionalProperties: false }
    },
    {
        name: 'create_motor_quote',
        description: 'يسجّل عرض سعر مكائن البوابات في النظام ويجهز ملف PDF يُرسل للعميل. استخدمه فقط بعد موافقة العميل ومعرفة اسمه.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: {
                ...motorChoiceProps, customer_name: { type: 'string' },
                customer_phone: { type: ['string', 'null'], description: 'رقم جوال العميل — مطلوب في محادثات الموقع، و null في واتساب' },
                notes: { type: ['string', 'null'], description: 'ملاحظات العميل إن وجدت (مثل وزن البوابة)' }
            },
            required: [...Object.keys(motorChoiceProps), 'customer_name', 'customer_phone', 'notes'],
            additionalProperties: false
        }
    },
    {
        name: 'search_knowledge',
        description: 'يبحث في قاعدة معرفة الشركة (الأسئلة الشائعة والمعلومات والمستندات) عن إجابة سؤال عام مثل أوقات العمل أو الضمان أو طرق الدفع.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'كلمات السؤال' } },
            required: ['query'],
            additionalProperties: false
        }
    },
    {
        name: 'list_overhead_options',
        description: 'يعرض بوابات الأوفرهيد: الأنواع (Type A / Type B) ومقاساتها القياسية (العرض لكل ارتفاع) والمحركات وأسعارها.',
        strict: true,
        input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
    },
    {
        name: 'calculate_overhead_price',
        description: 'يحسب سعر بوابة أوفرهيد لمقاس قياسي ومحرك وولاية: نطاق من - إلى (حسب اللون) شامل الطقم والمحرك والتركيب والضريبة.',
        strict: true,
        input_schema: { type: 'object', properties: overheadChoiceProps, required: Object.keys(overheadChoiceProps), additionalProperties: false }
    },
    {
        name: 'create_overhead_quote',
        description: 'يسجّل عرض سعر بوابة الأوفرهيد في النظام ويجهز ملف PDF يُرسل للعميل. استخدمه فقط بعد موافقة العميل ومعرفة اسمه.',
        strict: true,
        input_schema: {
            type: 'object',
            properties: {
                ...overheadChoiceProps, customer_name: { type: 'string' },
                customer_phone: { type: ['string', 'null'], description: 'رقم جوال العميل — مطلوب في محادثات الموقع، و null في واتساب' },
                notes: { type: ['string', 'null'], description: 'ملاحظات العميل إن وجدت' }
            },
            required: [...Object.keys(overheadChoiceProps), 'customer_name', 'customer_phone', 'notes'],
            additionalProperties: false
        }
    }
);

const overheadArgs = (i) => ({ gateType: i.gate_type, widthCm: i.width_cm, heightCm: i.height_cm, motorId: i.motor_id, regionId: i.region_id });

function summarizeOverhead(p) {
    return {
        choices: p.spec.map(([label, value]) => `${label}: ${value}`),
        lines: p.items.map((i) => ({ item: `${i.name}${i.type ? ' — ' + i.type : ''}`, from: i.line_total, to: i.line_total_to ?? i.line_total })),
        total_with_vat_from: p.total,
        total_with_vat_to: p.range.total_to,
        vat_percent: p.vat_percent,
        note: p.delivery_installation
    };
}

const motorArgs = (i) => ({
    sectionId: i.section_id, kitId: i.kit_id || null, kitCount: i.kit_id ? i.kit_count || 1 : 0, regionId: i.region_id,
    parts: (i.parts || []).map((p) => ({ id: p.part_id, qty: p.qty })), installation: i.installation !== false
});

function summarizeMotors(p) {
    return {
        choices: p.spec.map(([label, value]) => `${label}: ${value}`),
        lines: p.items.map((i) => ({ item: i.name, quantity: i.quantity, unit_price: i.unit_price, total: i.line_total })),
        subtotal_before_vat: p.subtotal,
        vat_percent: p.vat_percent,
        total_with_vat: p.total,
        note: p.delivery_installation,
        extra_fees: p.extra_fees.map((f) => ({ when: f.name, amount: f.amount ?? 'تُحدد بعد المعاينة' }))
    };
}

/* WhatsApp knows the customer's number; on the website the agent must ask for it */
function customerPhone(ctx, input) {
    if (ctx.phone) return ctx.phone;
    let digits = String(input.customer_phone || '').replace(/\D/g, '').replace(/^00/, '');
    if (/^[79]\d{7}$/.test(digits)) digits = '968' + digits;
    if (!/^968[79]\d{7}$/.test(digits)) throw new Error('رقم جوال العميل مطلوب (رقم عُماني من 8 أرقام) — اسأل العميل عنه ثم أعد المحاولة');
    return digits;
}

const sizeArgs = (i) => ({ widthCm: i.width_cm, heightCm: i.height_cm, count: i.door_count || 1 });
const choiceArgs = (i) => ({
    ...sizeArgs(i), shutterTypeId: i.shutter_type_id, variantId: i.variant_id, colorId: i.color_id,
    optionIds: i.option_ids || [], regionId: i.region_id
});

/**
 * Run one tool. ctx = { db, phone, channel, createQuote(fn), notifyHuman(fn), events[] }
 * Returns a JSON-serialisable result.
 */
async function executeTool(name, input, ctx) {
    const { db } = ctx;
    switch (name) {
        case 'list_door_options': {
            const catalog = doors.publicCatalog(db);
            return {
                shutter_types: catalog.shutter_types.map((t) => ({
                    shutter_type_id: t.id, name: t.name, description: t.description,
                    thickness_options: t.variants.map((v) => ({ label: v.label, details: v.description, colors: v.colors.map((c) => c.name) }))
                })),
                accessory_groups: catalog.accessory_groups.map((g) => ({
                    group: g.name, classes: g.options.map((o) => o.label), can_skip: g.allow_none
                }))
            };
        }
        case 'find_region': {
            const matches = doors.findRegions(db, input.query);
            return matches.length
                ? { matches: matches.map((r) => ({ region_id: r.id, wilayah: r.name, governorate: r.governorate })) }
                : { matches: [], message: 'لم يتم العثور على الولاية. اسأل العميل عن اسم الولاية والمحافظة بشكل أوضح، أو تابع بدون ولاية.' };
        }
        case 'get_price_range':
            return doors.priceRange(db, { ...sizeArgs(input), shutterTypeId: input.shutter_type_id, regionId: input.region_id });
        case 'compare_options':
            return doors.compareOptions(db, { ...sizeArgs(input), shutterTypeId: input.shutter_type_id });
        case 'calculate_final_price':
            return summarizePrice(doors.finalPrice(db, choiceArgs(input)));
        case 'create_quote': {
            const priced = doors.finalPrice(db, choiceArgs(input));
            const quote = ctx.createQuote({
                customer_name: input.customer_name,
                customer_phone: customerPhone(ctx, input),
                customer_city: priced.door.region ? `${priced.door.region}، ${priced.door.governorate}` : null,
                notes: input.notes,
                source: ctx.channel,
                priced,
                details: { ...priced.door, spec: priced.spec, fees_note: priced.delivery_installation }
            });
            ctx.events.push({ type: 'quote_created', quote });
            return { ref: quote.ref, total: quote.total, pdf: 'سيتم إرسال ملف PDF للعميل تلقائياً بعد رسالتك' };
        }
        case 'search_knowledge': {
            const results = knowledge.search(db, input.query);
            return results.length ? { results } : { results: [], message: 'لا توجد إجابة في قاعدة المعرفة — لا تخترع إجابة، وحوّل السؤال لفريق المبيعات إن لزم.' };
        }
        case 'list_overhead_options': {
            const { sizes, motors } = overhead.loadOverhead(db);
            return {
                gate_types: overhead.gateTypes(sizes).map((t) => ({
                    gate_type: t.name,
                    sizes: t.heights.map((h) => ({ height_cm: h.height_cm, widths_cm: h.widths }))
                })),
                motors: motors.map((m) => ({ motor_id: m.id, name: m.name, price: m.price })),
                note: 'اختر المقاس القياسي الأقرب والأكبر من مقاس الفتحة. الأسعار تشمل الطقم كاملاً.'
            };
        }
        case 'calculate_overhead_price':
            return summarizeOverhead(overhead.overheadPrice(db, overheadArgs(input)));
        case 'create_overhead_quote': {
            const priced = overhead.overheadPrice(db, overheadArgs(input));
            const quote = ctx.createQuote({
                customer_name: input.customer_name,
                customer_phone: customerPhone(ctx, input),
                customer_city: `${priced.region.name}، ${priced.region.governorate}`,
                notes: input.notes,
                source: ctx.channel,
                priced,
                details: {
                    calculator: 'overhead', ...priced.gate, governorate: priced.region.governorate,
                    spec: priced.spec, fees_note: priced.delivery_installation, range: priced.range
                }
            });
            ctx.events.push({ type: 'quote_created', quote });
            return { ref: quote.ref, total_from: quote.total, total_to: priced.range.total_to, pdf: 'سيتم إرسال رابط ملف PDF للعميل تلقائياً بعد رسالتك' };
        }
        case 'list_motor_options': {
            const view = (i) => ({ name: i.name, contents: i.description || null, unit: i.unit, price_before_vat: i.unit_price });
            return {
                sections: motors.publicMotors(db, { withPrices: true }).sections.map((s) => ({
                    section_id: s.id, name: s.name, description: s.description || null,
                    extra_fees: s.extra_fees.map((f) => ({ when: f.name, amount: f.amount ?? 'تُحدد بعد المعاينة' })),
                    kits: s.kits.map((k) => ({ kit_id: k.id, ...view(k) })),
                    parts: s.parts.map((p) => ({ part_id: p.id, ...view(p) })),
                    available: Boolean(s.kits.length || s.parts.length)
                })),
                note: 'للبوابات: اختر قوة مكينة تساوي وزن البوابة أو أكبر. القسم غير المتوفر (available = false) حوّله لفريق المبيعات. الرسوم الإضافية غير مشمولة في السعر وتُذكر للعميل.'
            };
        }
        case 'calculate_motor_price':
            return summarizeMotors(motors.motorPrice(db, motorArgs(input)));
        case 'create_motor_quote': {
            const priced = motors.motorPrice(db, motorArgs(input));
            const quote = ctx.createQuote({
                customer_name: input.customer_name,
                customer_phone: customerPhone(ctx, input),
                customer_city: `${priced.region.name}، ${priced.region.governorate}`,
                notes: input.notes,
                source: ctx.channel,
                priced,
                details: {
                    ...priced.order, spec: priced.spec, fees_note: priced.delivery_installation, extra_fees_note: priced.extra_fees_note || null
                }
            });
            ctx.events.push({ type: 'quote_created', quote });
            return { ref: quote.ref, total: quote.total, pdf: 'سيتم إرسال رابط ملف PDF للعميل تلقائياً بعد رسالتك' };
        }
        case 'request_appointment': {
            const requests = require('./servicerequests');
            const r = requests.create(db, { ...input, customer_phone: customerPhone(ctx, input) }, { source: ctx.channel });
            ctx.events.push({ type: 'service_request', request: r });
            // The website passes allowStaffAlert (a daily cap); WhatsApp has none: the number is the customer's own
            if (!ctx.allowStaffAlert || ctx.allowStaffAlert()) requests.notifyStaff(db, r).catch((e) => console.error('[requests] notify', e.message));
            return { ref: r.ref, status: 'وصل الطلب للفريق — يُؤكَّد الموعد بعد موافقة الموظف المسؤول برسالة واتساب' };
        }
        case 'my_appointments': {
            const requests = require('./servicerequests');
            // Only the number WhatsApp gives: on the website anyone could type someone else's number
            if (!ctx.phone) {
                return { today: require('./leads').localToday(), message: 'الاستعلام عن المواعيد متاح عبر واتساب من رقم العميل المسجّل فقط. اطلب منه مراسلتنا على واتساب، أو حوّله لفريق المبيعات.' };
            }
            return requests.forCustomer(db, ctx.phone);
        }
        case 'request_human': {
            // team: only in a round with Panorama's tools (radma_sales | panorama_sales | null)
            const team = input.team || null;
            ctx.events.push({ type: 'human_requested', summary: input.summary, ...(team ? { team } : {}) });
            await ctx.notifyHuman(input.summary, team);
            if (team === 'panorama_sales') panoramaHandoff(ctx, input.summary);
            return { ok: true, message: 'تم إبلاغ فريق المبيعات' };
        }
        default:
            if (/^panorama_/.test(name)) {
                const panorama = require('./panorama-client');
                // A write tool only where it is offered (WhatsApp with the customer's number)
                if (panorama.isWriteTool(name) && !canWrite(ctx.channel, ctx.phone)) return { status: 'forbidden', data: null, message_for_agent: 'التسجيل متاح عبر واتساب فقط؛ اعرض تحويل العميل لموظف' };
                return panorama.execute(name, input, panoramaContext(ctx), { db });
            }
            throw new Error(`أداة غير معروفة: ${name}`);
    }
}

/* ---------------------------- Panorama ---------------------------- */

/* What Panorama is told about the customer: their number only when WhatsApp gave it (never on the website / admin) */
function panoramaContext(ctx) {
    const verified = Boolean(ctx.phone) && ['mazbot', 'whatsapp'].includes(ctx.channel);
    return { channel: ctx.channel, conversation_key: ctx.key || null, customer_phone: verified ? ctx.phone : null, customer_verified: verified, customer_consent: false };
}

/* The customer's follow-up file: WhatsApp by their number, the website by its session */
function leadOf(db, channel, key, phone) {
    const leads = require('./leads');
    const contactKey = ['mazbot', 'whatsapp'].includes(channel) && phone ? leads.phoneKey(phone) : channel === 'website' ? key : null;
    return contactKey ? db.prepare('SELECT id, name FROM leads WHERE contact_key = ?').get(contactKey) || null : null;
}
const CUSTOMER_CHANNELS = ['mazbot', 'whatsapp', 'website'];

function panoramaHandoff(ctx, summary) {
    if (ctx.panoramaMode !== '1' || ctx.dryRun || !CUSTOMER_CHANNELS.includes(ctx.channel)) return;
    const lead = leadOf(ctx.db, ctx.channel, ctx.key, ctx.phone);
    const verified = Boolean(ctx.phone) && ['mazbot', 'whatsapp'].includes(ctx.channel);
    require('./webhooks').emit(ctx.db, 'handoff.requested', { lead_id: lead ? lead.id : null, team: 'panorama_sales', customer_phone: verified ? ctx.phone : null, summary })
        .catch((err) => console.error('[agent] handoff.requested', err.message));
}

/* request_human with the team, when Panorama's tools are in the round («team» required: strict schemas) */
const REQUEST_HUMAN_TEAM = {
    name: 'request_human',
    description: 'يحوّل المحادثة إلى موظف المبيعات ويرسل له ملخصاً. team: radma_sales لبوابات ردما، panorama_sales لكاميرات وشبكات بانوراما، أو null إن لم يتضح.',
    strict: true,
    input_schema: {
        type: 'object',
        properties: {
            summary: { type: 'string', description: 'ملخص طلب العميل وما تم الاتفاق عليه' },
            team: { type: ['string', 'null'], enum: ['radma_sales', 'panorama_sales', null], description: 'فريق المبيعات المختص' }
        },
        required: ['summary', 'team'],
        additionalProperties: false
    }
};

/* Rules added to the prompt only when Panorama's tools are in the round (Radma's prompt is never changed) */
function panoramaSection(instructions, hasTools, hasWrite = false) {
    return '\n\nمنتجات بانوراما (كاميرات المراقبة، الشبكات، الانتركوم، أجهزة الحضور والانصراف…):'
        + (instructions ? '\n' + instructions : '')
        + '\n- لا تذكر سعراً أو منتجاً لبانوراما لم تُرجعه أداة تبدأ بـ panorama_، وأرسل رابط المنتج للعميل.'
        + '\n- لا تخلط أسعار ردما وبانوراما في عرض واحد.'
        + '\n- إذا لم يتضح هل يقصد العميل بوابات ردما أم منتجات بانوراما فاسأله أولاً.'
        + '\n- عند التحويل لموظف استخدم request_human مع team: panorama_sales لطلبات بانوراما، و radma_sales لطلبات ردما.'
        + (hasTools ? '' : '\n- أدوات بانوراما غير متاحة الآن: لا تذكر أي سعر، واعرض على العميل تحويله لموظف (request_human مع team: panorama_sales).')
        + (hasWrite ? '\n- أدوات التسجيل (طلب تركيب، عرض سعر): اعرض التفاصيل والسعر المبدئي أولاً، واسأل العميل صراحة، ولا تستدعِها مع customer_confirmed=true إلا بعد أن يوافق في رسالته. إذا عاد الرد needs_confirmation فاسأل العميل ولا تكرر الاستدعاء.' : '');
}

/* Panorama's write tools: only where WhatsApp gave the customer's number (never the website or the admin test) */
const canWrite = (channel, phone) => Boolean(phone) && ['mazbot', 'whatsapp'].includes(channel);

/**
 * The tools and prompt of one message by its route. RADMA: exactly as without Panorama. PANORAMA: Panorama's tools
 * + request_human. MIXED: both. Returns { tools (Anthropic shape), panorama: [names], system(settings, db) }.
 */
async function toolsetFor(route, db, { channel = null, phone = null } = {}) {
    if (route === 'RADMA') return { tools: TOOLS, panoramaNames: [], system: (st, d) => systemPrompt(st, d) };
    const { tools: remote, instructions } = await require('./panorama-client').listTools({ db });
    const visible = remote.filter((t) => t.kind !== 'write' || canWrite(channel, phone));
    const remoteTools = visible.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
    const hasWrite = visible.some((t) => t.kind === 'write');
    const local = route === 'PANORAMA' ? [REQUEST_HUMAN_TEAM] : TOOLS.map((t) => (t.name === 'request_human' ? REQUEST_HUMAN_TEAM : t));
    return { tools: [...local, ...remoteTools], panoramaNames: remoteTools.map((t) => t.name), system: (st, d) => systemPrompt(st, d) + panoramaSection(instructions, remoteTools.length > 0, hasWrite) };
}

/* OpenAI's shape: Radma's tools strict as before; Panorama's not (optional fields) */
const toOpenAI = (tools) => tools.map((t) => ({
    type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: t.strict === true
}));

function summarizePrice(r) {
    return {
        choices: r.spec.map(([label, value]) => `${label}: ${value}`),
        lines: r.items.map((i) => ({ item: `${i.name}${i.type ? ' — ' + i.type : ''}`, quantity: i.quantity, unit: i.unit, total: i.line_total })),
        subtotal: r.subtotal,
        vat_percent: r.vat_percent,
        vat: r.vat,
        total_with_vat: r.total,
        installation: r.delivery_installation
    };
}

/* ------------------------- Conversation store ------------------------- */

function loadConversation(db, key) {
    const row = db.prepare('SELECT * FROM agent_conversations WHERE conversation_key = ?').get(key);
    if (!row) return [];
    const ageHours = (Date.now() - Date.parse(row.updated_at.replace(' ', 'T') + 'Z')) / 36e5;
    return ageHours > CONVERSATION_TTL_HOURS ? [] : JSON.parse(row.messages_json);
}

function saveConversation(db, key, channel, messages) {
    // Keep history append-only; when it grows too long, start a fresh conversation
    const toStore = messages.length > MAX_STORED_MESSAGES ? [] : messages;
    db.prepare(`INSERT INTO agent_conversations (conversation_key, channel, messages_json, updated_at)
                VALUES (?, ?, ?, datetime('now'))
                ON CONFLICT(conversation_key) DO UPDATE SET messages_json = excluded.messages_json,
                    channel = excluded.channel, updated_at = excluded.updated_at`)
        .run(key, channel, JSON.stringify(toStore));
}

/* Each AI keeps its own history format, so the stored conversation is per provider */
const storeKey = (key) => (provider() === 'openai' ? 'oa:' + key : key);

/* The conversation's current business (expires with the conversation) */
function conversationState(db, key) {
    const row = db.prepare('SELECT current_business, updated_at FROM agent_conversations WHERE conversation_key = ?').get(key);
    if (!row) return {};
    const ageHours = (Date.now() - Date.parse(row.updated_at.replace(' ', 'T') + 'Z')) / 36e5;
    return ageHours > CONVERSATION_TTL_HOURS ? {} : { current_business: row.current_business };
}
function setBusiness(db, key, channel, business) {
    db.prepare(`INSERT INTO agent_conversations (conversation_key, channel, current_business, updated_at) VALUES (?, ?, ?, datetime('now'))
                ON CONFLICT(conversation_key) DO UPDATE SET current_business = excluded.current_business`).run(key, channel, business);
}

function resetConversation(db, key) {
    db.prepare('DELETE FROM agent_conversations WHERE conversation_key IN (?, ?)').run(key, 'oa:' + key);
}

/* ------------------------------ Agent loop ----------------------------- */

let sharedClient = null;
const defaultClient = () => (sharedClient ||= new Anthropic());

/**
 * Handle one customer message and return the agent's reply.
 * @param opts { db, key, channel, phone, text, createQuote, notifyHuman, client? }
 */
/* Last failure of the AI provider, shown in the admin panel (keys masked) */
let lastError = null;
const getLastError = () => lastError;
const maskSecrets = (msg) => String(msg || '').replace(/(sk|key|token)[-_A-Za-z0-9]{8,}/gi, '$1-****').slice(0, 400);

async function chat(opts) {
    try {
        const result = await runChat(opts);
        if (opts.db) alerts.ok(opts.db, 'ai');
        return result;
    } catch (err) {
        lastError = { at: new Date().toISOString(), channel: opts.channel, provider: provider(), model: modelName(), message: maskSecrets(err.message) };
        console.error('[agent]', opts.channel, lastError.message);
        if (opts.db) alerts.fail(opts.db, 'ai', `${lastError.provider} — ${lastError.model}: ${lastError.message}`);
        throw err;
    }
}

/* A customer photo: the model sees it this turn; the stored history keeps a note instead (no image data) */
const IMAGE_NOTE = '[أرسل العميل صورة]';
const userText = (text, images) => (images && images.length ? `${text ? text + '\n' : ''}${IMAGE_NOTE}` : text);

async function runChat({ db, key, channel, phone, text, images = [], createQuote, notifyHuman, allowStaffAlert = null, client }) {
    if (!images.length && /^\s*(جديد|ابدأ من جديد|reset|restart)\s*$/i.test(text)) {
        resetConversation(db, key);
        return { reply: 'تم بدء محادثة جديدة 👋 كيف أقدر أساعدك؟', events: [] };
    }
    const args = { db, key: storeKey(key), channel, phone, text, images, createQuote, notifyHuman, allowStaffAlert };
    const run = (extra = {}) => (provider() === 'openai'
        ? chatOpenAI({ ...args, ...extra, client: client || defaultOpenAIClient() })
        : chatAnthropic({ ...args, ...extra, client: client || defaultClient() }));
    const panorama = require('./panorama-client');
    const pmode = panorama.mode(db);
    if (pmode === '0') return run(); // off: no router, no Panorama — Radma's agent exactly as before

    const route = require('./router').classify(text, conversationState(db, args.key));
    panorama.logRoute(db, route.route, channel);
    // About Panorama: the message says so (PANORAMA / MIXED), or it says nothing in a conversation already about Panorama.
    // A greeting in a new conversation is not (route.route still shows it both sets of tools)
    const forPanorama = route.kind === 'PANORAMA' || route.kind === 'MIXED' || (route.kind === 'NONE' && route.business === 'PANORAMA');
    if (pmode === 'shadow') {
        // The customer gets Radma's reply as today; Panorama's is written aside for review, never sent or kept
        const history = loadConversation(db, args.key);
        const result = await run();
        if (route.business) setBusiness(db, args.key, channel, route.business);
        if (forPanorama) shadowRun({ ...args, client: client || (provider() === 'openai' ? defaultOpenAIClient() : defaultClient()) }, history, route, result.reply, key);
        return result;
    }
    const set = await toolsetFor(route.route, db, { channel, phone });
    const result = await run({ toolset: set, panoramaMode: pmode, routeKey: key });
    if (route.business) setBusiness(db, args.key, channel, route.business);
    if (forPanorama && CUSTOMER_CHANNELS.includes(channel)) {
        const lead = leadOf(db, channel, key, phone);
        const verified = Boolean(phone) && ['mazbot', 'whatsapp'].includes(channel);
        require('./webhooks').emit(db, 'lead.message', {
            lead_id: lead ? lead.id : null, channel, customer_phone: verified ? phone : null, customer_name: (lead && lead.name) || null,
            business: route.route === 'PANORAMA' ? 'panorama' : 'mixed', text, agent_reply: result.reply
        }).catch((err) => console.error('[agent] lead.message', err.message));
    }
    return result;
}

/* shadow: the agent again with Panorama's tools on a copy of the conversation — nothing saved, sent or created */
const DRY_RUN = new Set(['request_human', 'request_appointment', 'create_quote', 'create_motor_quote', 'create_overhead_quote']);
function shadowRun(args, history, route, actualReply, originalKey) {
    const { db, channel, text } = args;
    const used = [];
    (async () => {
        const set = await toolsetFor(route.route, db, { channel, phone: args.phone });
        const exec = async (name, input, ctx) => {
            used.push(name);
            if (DRY_RUN.has(name) || /^create_/.test(name)) return { ok: true, dry_run: true };
            // Panorama's write tools are never sent in shadow
            if (require('./panorama-client').isWriteTool(name)) return { status: 'ok', dry_run: true };
            return executeTool(name, input, ctx);
        };
        const call = { ...args, toolset: set, exec, persist: false, history, panoramaMode: 'shadow', routeKey: originalKey, notifyHuman: async () => {}, createQuote: () => { throw new Error('dry run'); } };
        const r = provider() === 'openai' ? await chatOpenAI(call) : await chatAnthropic(call);
        require('./panorama-client').saveShadow(db, { channel, business: route.route === 'PANORAMA' ? 'panorama' : 'mixed', customer_text: text,
            actual_reply: actualReply, shadow_reply: r.reply, tools_used: [...new Set(used)] });
    })().catch((err) => console.error('[agent] shadow', err.message));
}

/* toolset / exec / persist / history: Panorama's rounds and the shadow run; without them, Radma's agent as always */
async function chatAnthropic({ db, key, channel, phone, text, images = [], createQuote, notifyHuman, allowStaffAlert = null, client, toolset = null, exec = executeTool, persist = true, history = null, panoramaMode = '0', routeKey = null }) {
    const settings = getSettings(db);
    const messages = history ? structuredClone(history) : loadConversation(db, key);
    const startLength = messages.length;
    messages.push({
        role: 'user',
        content: images.length
            ? [...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } })),
                { type: 'text', text: text || 'أرسل العميل هذه الصورة دون تعليق.' }]
            : text
    });
    const ctx = { db, phone, channel, createQuote, notifyHuman, allowStaffAlert, events: [], ...(toolset ? { key: routeKey, panoramaMode, dryRun: !persist } : {}) };

    let reply = '';
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const response = await client.beta.messages.create({
            model: MODEL(),
            max_tokens: 16000,
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            thinking: { type: 'adaptive' },
            output_config: { effort: EFFORT() },
            cache_control: { type: 'ephemeral' },
            system: toolset ? toolset.system(settings, db) : systemPrompt(settings, db),
            tools: toolset ? toolset.tools : TOOLS,
            messages
        });

        if (response.stop_reason === 'refusal') {
            // Drop this exchange so the stored history stays valid for the next message
            messages.length = startLength;
            reply = 'عذراً، لا أستطيع المساعدة في هذا الطلب. سيتواصل معك أحد موظفينا قريباً.';
            break;
        }

        messages.push({ role: 'assistant', content: response.content });
        reply = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();

        if (response.stop_reason === 'pause_turn') continue;
        if (response.stop_reason !== 'tool_use') break;

        const results = [];
        for (const block of response.content) {
            if (block.type !== 'tool_use') continue;
            try {
                const out = await exec(block.name, block.input, ctx);
                results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out) });
            } catch (err) {
                results.push({ type: 'tool_result', tool_use_id: block.id, content: err.message, is_error: true });
            }
        }
        messages.push({ role: 'user', content: results });
    }

    // Never store a dangling tool_use turn (would make the next request invalid)
    const last = messages[messages.length - 1];
    if (last && last.role === 'user' && Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
        messages.length = startLength;
        reply = reply || 'عذراً، حدث خطأ. سيتواصل معك فريقنا قريباً.';
    }
    if (images.length && messages[startLength] && messages[startLength].role === 'user') {
        messages[startLength] = { role: 'user', content: userText(text, images) };
    }
    if (persist) saveConversation(db, key, channel, messages);
    return { reply: reply || '…', events: ctx.events };
}

/* ------------------------- OpenAI (Responses API) ------------------------- */

/* Minimal client with the same shape as the official SDK: client.responses.create(params). An error keeps the form the
   admin panel and the alerts show: «OpenAI <status>: <message>» (the key never in it). */
function defaultOpenAIClient() {
    return {
        responses: {
            create: async (params) => {
                const res = await fetch(aiConfig.openaiBaseUrl() + '/responses', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
                    body: JSON.stringify(params),
                    signal: AbortSignal.timeout(90_000)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw Object.assign(new Error(`OpenAI ${res.status}: ${(data.error && data.error.message) || 'request failed'}`), { status: res.status });
                return data;
            }
        }
    };
}

/* Radma's tools in the Responses API's shape (flat, strict as before) */
const OPENAI_TOOLS = TOOLS.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: true }));

/* The stored conversation stays plain text turns ({role, content}): what goes to the model is built from it. Turns
   saved before (Chat Completions: tool calls, tool results) are left out — the replies the customer read are kept. */
const textTurns = (messages) => messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim());

/* The reply's text: the message items' output_text parts (or the SDK's output_text) */
function outputText(response) {
    if (typeof response.output_text === 'string' && response.output_text) return response.output_text.trim();
    return (response.output || []).filter((o) => o.type === 'message')
        .flatMap((o) => (Array.isArray(o.content) ? o.content : []))
        .filter((c) => c.type === 'output_text').map((c) => c.text).join('\n').trim();
}
const refused = (response) => (response.output || []).some((o) => o.type === 'message' && Array.isArray(o.content) && o.content.some((c) => c.type === 'refusal'));

/* One request; a model that takes no reasoning setting (e.g. back to gpt-4.1-mini) is asked again without it */
async function respond(client, params) {
    try {
        return await client.responses.create(params);
    } catch (err) {
        if (params.reasoning && err.status === 400 && /reasoning/i.test(err.message)) {
            const { reasoning, ...rest } = params;
            return client.responses.create(rest);
        }
        throw err;
    }
}

async function chatOpenAI({ db, key, channel, phone, text, images = [], createQuote, notifyHuman, allowStaffAlert = null, client, toolset = null, exec = executeTool, persist = true, history = null, panoramaMode = '0', routeKey = null }) {
    const settings = getSettings(db);
    const stored = textTurns(history ? structuredClone(history) : loadConversation(db, key));
    const userItem = {
        role: 'user',
        content: images.length
            ? [{ type: 'input_text', text: text || 'أرسل العميل هذه الصورة دون تعليق.' },
                ...images.map((im) => ({ type: 'input_image', image_url: `data:${im.media_type};base64,${im.data}` }))]
            : text
    };
    // What goes to the model this turn: the earlier turns, the message, then each round's output (reasoning items and
    // function calls as returned) with the tools' results
    const input = [...stored.map((m) => ({ role: m.role, content: m.content })), userItem];
    const ctx = { db, phone, channel, createQuote, notifyHuman, allowStaffAlert, events: [], ...(toolset ? { key: routeKey, panoramaMode, dryRun: !persist } : {}) };
    const tools = toolset ? toOpenAI(toolset.tools) : OPENAI_TOOLS;
    const effort = aiConfig.reasoningEffort();

    let reply = '';
    let answered = false;
    let keep = true;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const response = await respond(client, {
            model: OPENAI_MODEL(),
            instructions: toolset ? toolset.system(settings, db) : systemPrompt(settings, db),
            input,
            tools,
            tool_choice: 'auto',
            ...(effort !== 'none' ? { reasoning: { effort } } : {})
        });
        if (refused(response)) {
            keep = false;
            reply = 'عذراً، لا أستطيع المساعدة في هذا الطلب. سيتواصل معك أحد موظفينا قريباً.';
            answered = true;
            break;
        }
        const output = Array.isArray(response.output) ? response.output : [];
        const calls = output.filter((o) => o.type === 'function_call');
        reply = outputText(response);
        if (!calls.length) { answered = true; break; }

        input.push(...output);
        for (const call of calls) {
            let content;
            try {
                content = JSON.stringify(await exec(call.name, JSON.parse(call.arguments || '{}'), ctx));
            } catch (err) {
                content = JSON.stringify({ error: err.message });
            }
            input.push({ type: 'function_call_output', call_id: call.call_id, output: content });
        }
    }

    // Never store a turn whose tool results got no answer
    if (!answered) {
        keep = false;
        reply = reply || 'عذراً، حدث خطأ. سيتواصل معك فريقنا قريباً.';
    }
    const messages = keep && reply ? [...stored, { role: 'user', content: userText(text, images) }, { role: 'assistant', content: reply }] : stored;
    if (persist) saveConversation(db, key, channel, messages);
    return { reply: reply || '…', events: ctx.events };
}

module.exports = { reasoningEffort: aiConfig.reasoningEffort, chat, executeTool, TOOLS, OPENAI_TOOLS, REQUEST_HUMAN_TEAM, toolsetFor, toOpenAI, panoramaContext, isConfigured, resetConversation, systemPrompt, provider, modelName, getLastError };
