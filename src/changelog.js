/* =============================================================
   The app's versions and what changed in each (newest first), shown to
   staff in «الإصدارات» and in «ما الجديد» after an update.
   Add an entry with every release: a test checks that the newest entry
   is the version in package.json.
   ============================================================= */
module.exports = [
    {
        version: '3.95.0', date: '2026-12-30',
        ar: ['شكل جديد للتهنئة «يوم تولّي السلطان»: ليلة احتفالية فوق حصن عُماني مرسوم (برج كبير وأسوار بشرفاتها وباب خشبي ونوافذ مضيئة) وعلم عُمان يرفرف على البرج، وجبال الحجر خلفه، ونخيل، وأحبال أضواء حمراء وخضراء وبيضاء تتلألأ، وألعاب نارية بألوان العلم والذهبي، و«ذكرى تولّي جلالة السلطان مقاليد الحكم» بخط الرقعة الذهبي. زر «تهنئة» بجانب المناسبة في التقويم يختاره ويكتب نص التهنئة الرسمي مع رقم الذكرى',
            '«تهاني مجدولة»: زر «جدولة» يحفظ التهنئة بأيامها دون أن يغيّر التهنئة الحالية، فتظهر كل تهنئة وحدها في يومها (مثل الإسراء والمعراج يوم 5 يناير ثم يوم تولّي السلطان يوم 11 يناير)، مع «معاينة» و«حذف» لكل واحدة',
            'تهنئة يوم تولّي السلطان: جامع السلطان قابوس الأكبر يظهر تدريجياً بجانب الحصن، وصورة يرفعها المدير تظهر كما هي في إطار ذهبي فوق النص (وفي الحاسوب كبيرة في وسط المشهد من تحت الأزرار حتى الأرض، والجامع يساراً والقلعة يميناً)، وزر «تشغيل السلام الوطني العماني» لتسجيل يرفعه المدير — لا صورة ولا تسجيل داخل الكود'],
        en: ['A new «Accession day» greeting style: a festive night over a drawn Omani fort (a great tower, crenellated walls, a wooden gate and lit windows) with Oman\'s flag waving on the tower, the Hajar mountains behind, palms, twinkling strings of red, green and white lights, fireworks in the flag\'s colours and gold, and «The anniversary of His Majesty the Sultan\'s accession» in gold Ruqaa calligraphy. The «Greeting» button next to the occasion in the calendar picks it with a formal wording and the anniversary\'s number',
            '«Scheduled greetings»: a «Schedule» button saves a greeting with its days without changing the current one, so each shows on its own day (Isra & Mi\'raj on 5 January, then the accession day on 11 January), each with «Preview» and «Delete»',
            'The accession day greeting: the Sultan Qaboos Grand Mosque fades in beside the fort, a picture the manager uploads shows unaltered in a gold frame above the text (on a computer, large in the middle of the scene from under the buttons to the ground, the mosque on the left and the fort on the right), and a «Play the Omani National Anthem» button for a recording the manager uploads — no picture or recording in the code']
    },
    {
        version: '3.94.0', date: '2026-12-30',
        ar: ['شكل جديد للتهنئة «الإسراء والمعراج»: مشهد ليلي مرسوم — الهلال والنجوم، الكعبة المشرفة (بالحزام الذهبي والباب والكسوة المرفوعة)  من جهة وقبة الصخرة من الجهة الأخرى، وطريق من نور بينهما، فوق صحراء بنخيل حول الكعبة وأرض فلسطين بأشجار الزيتون حول الأقصى، مع غيوم خفيفة — ونجوم تتلألأ وطيور تحلّق في السماء، و«الإسراء والمعراج» بخط الرقعة الذهبي (خط Aref Ruqaa، مرخّص OFL ومحفوظ مع التطبيق)، والنص في السماء فوقه. زر «تهنئة» بجانب الإسراء والمعراج في التقويم يختاره تلقائياً'],
        en: ['A new «Isra & Mi\'raj» greeting style: a drawn night scene — the crescent and stars, the Kaaba on one side and the Dome of the Rock on the other, and a path of light between them, over a desert with palm trees by the Kaaba and the olive groves of Palestine by Al-Aqsa, with a few soft clouds — twinkling stars and birds gliding in the sky, with «Isra & Mi\'raj» in gold Ruqaa calligraphy (the Aref Ruqaa font, OFL, shipped with the app) and the text in the sky above. The «Greeting» button next to Isra & Mi\'raj in the calendar picks it']
    },
    {
        version: '3.93.0', date: '2026-12-30',
        ar: ['«تهنئة العملاء في الحاسبات»: «شكل التهنئة» وطنية (علم عُمان وألعاب نارية) أو دينية (هلال 🌙 ونجوم ذهبية هادئة دون ألعاب نارية) — تناسب الإسراء والمعراج ورمضان والعيدين',
            'زر «تهنئة» في تقويم المناسبات يختار الشكل والنص المناسبين: للإسراء والمعراج «ردما للبوابات الإلكترونية تهنئكم بذكرى الإسراء والمعراج، أعادها الله علينا وعليكم بالخير واليُمن والبركات»'],
        en: ['«Greeting customers in the calculators»: a «Greeting style», national (Oman\'s flag and fireworks) or religious (a crescent 🌙 and calm gold stars, no fireworks) — for Isra & Mi\'raj, Ramadan and the Eids',
            'The «Greeting» button in the occasions calendar picks the matching style and wording: for Isra & Mi\'raj «Radma Electronic Gates congratulates you on the anniversary of Isra & Mi\'raj»']
    },
    {
        version: '3.92.1', date: '2026-12-21',
        ar: ['«المبيعات» في أعلى لوحة المؤشرات: تحت مربعات الاختصار مباشرة وفوق «مباشر» (كانت في أسفل الصفحة)'],
        en: ['«Sales» at the top of the dashboard: right under the quick tiles and above «Live» (it was at the bottom of the page)']
    },
    {
        version: '3.92.0', date: '2026-12-21',
        ar: ['لوحة المؤشرات: بطاقة «المبيعات» كما في دفترة بأربعة تبويبات — «الفواتير» (رسم يومي للإجمالي والمدفوعة وغير المدفوعة والمرتجع، وحلقة نسبة المدفوع)، و«الربح والخسارة» لآخر 12 شهراً للمديرين (مستحق أو نقدي)، و«أحدث الفواتير»، و«فواتير متأخرة عن الدفع» مع عددها',
            'زر «•••» بجانب كل فاتورة يفتحها، و«التفاصيل» ينقلك إلى الفواتير أو الربحية؛ الموظف يرى فواتير عملائه فقط'],
        en: ['Dashboard: a «Sales» card as in Daftra with four tabs — «Invoices» (a daily chart of total, paid, unpaid and returned, and a paid-share ring), «Profit & loss» for the last 12 months for managers (accrual or cash), «Latest invoices» and «Overdue invoices» with their count',
            'The «•••» button next to each invoice opens it, and «Details» takes you to the invoices or the profitability; staff see their own customers\' invoices only']
    },
    {
        version: '3.91.1', date: '2026-12-21',
        ar: ['المكائن والإكسسوارات: «سعر البيع» يتغيّر فوراً عند تغيير نسبة الربح % أو «سعر بيع ثابت» أو التكلفة أو نسبة الربح الافتراضية، قبل الحفظ (كان لا يتغيّر إلا بعد الحفظ)؛ ومن لا يرى التكلفة يظهر له «عند الحفظ» حين يتغيّر الربح لأن السعر يحسبه الخادم'],
        en: ['Gate motors & accessories: «Sale price» changes as soon as the profit %, the «fixed sale price», the cost or the default profit % is changed, before saving (it only changed after saving); staff who do not see the cost see «On save» when the profit changes, as the server computes it']
    },
    {
        version: '3.91.0', date: '2026-12-21',
        ar: ['بند «التوصيل» لبوابات الأوفرهيد: سعر توصيل لكل ولاية في تبويب «بوابات الأوفرهيد»، يُضاف مرة واحدة للطلب على طرفي نطاق السعر؛ اتركه فارغاً إذا لم يكن هناك توصيل',
            'مكائن البوابات لها سعر توصيل خاص بها لكل ولاية في تبويب «مكائن البوابات» (كانت تأخذ سعر توصيل الشتر). بدأ بنفس سعر توصيل الشتر الحالي فلا تتغير الأسعار حتى تعدّله',
            'موظف الأوفرهيد أو المكائن يعدّل التوصيل الخاص بقسمه فقط، وتُسجَّل التغييرات في سجل النشاط'],
        en: ['A «Delivery» line for overhead gates: a delivery price per wilayah in «Overhead Gates», added once per order on both ends of the price range; leave it empty for no delivery',
            'Gate motors have their own delivery price per wilayah in «Gate Motors» (they used the shutter delivery price). It starts as the current shutter delivery price, so prices do not change until you edit it',
            'Overhead or motors staff edit only their own section\'s delivery fee, and the changes show in the activity log']
    },
    {
        version: '3.90.0', date: '2026-12-21',
        ar: ['القائمة الجانبية كما في دفترة: أقسام رئيسية تنطوي وتنفتح (المبيعات، التركيب والصيانة، المشتريات، المخزون والمنتجات، الحاسبات والتسعير، الموظفون، التقارير، الإعدادات)، وبداخل كل منها أقسامه الفرعية',
            'قسم الصفحة المفتوحة ينفتح وحده، والأقسام التي فتحتها تبقى مفتوحة على جهازك؛ والقسم الذي لا صلاحية لك في أي من أقسامه الفرعية لا يظهر',
            'عنوان الصفحة يبيّن مكانك: «المبيعات ‹ الفواتير والمدفوعات»؛ وقسم مطويّ فيه تنبيه (متابعة، موارد بشرية، عهدة) تظهر عليه نقطة حمراء',
            'القائمة المطوية للأيقونات والقائمة على الجوال تعملان كما كانتا',
            'شكل اللوحة كما في دفترة: قائمة جانبية فاتحة (الأقسام الفرعية في صندوق رمادي بلا أيقونات)، شريط علوي أزرق بالمسار، بطاقات مسطحة، صندوق «بحث» للفلاتر، أزرار «إضافة» خضراء، وصفوف نتائج بفواصل',
            'اختصارات في القائمة («إنشاء عرض سعر»، «أمر عمل جديد») ومربعات اختصار سريعة في لوحة المؤشرات — لما يحق لك فتحه فقط'],
        en: ['The side menu as in Daftra: main sections that fold open (Sales, Installation & maintenance, Purchasing, Inventory & products, Calculators & pricing, Staff, Reports, Settings), each holding its sub-sections',
            'The section of the page on screen opens by itself, and the sections you open stay open on your device; a section with none of its sub-sections open to you is not shown',
            'The page title shows where you are: «Sales › Invoices & payments»; a folded section with something waiting (follow-up, HR, petty cash) shows a red dot',
            'The menu folded to icons and the menu on phones work as before',
            'The look as in Daftra: a light side menu (sub-sections in a grey box, no icons), a blue top bar with the path, flat cards, a «Search» box for the filters, green «add» buttons and result rows with separators',
            'Shortcuts in the menu («New quote», «New work order») and quick tiles on the dashboard — only for what you may open']
    },
    {
        version: '3.89.2', date: '2026-12-21',
        ar: ['الربحية: القطعة المُرجعة من أمر عمل تُحسب بمتوسط تكلفة ما بقي مصروفاً عليه فعلاً، فلا تُشوّه دورةُ صرف وإرجاع سابقة قبل تغيّر السعر تكلفةَ المواد (كان يبقى على المشروع مبلغ رغم إرجاع كل القطع)',
            'ملخص الفترة: «المبيعات» صافية بعد الإشعارات الدائنة الصادرة، كما يحسبها تقرير المشاريع'],
        en: ['Profitability: a piece brought back from a work order is valued at the average cost of what is still out on that order, so an earlier issue-and-return cycle before a price change no longer leaves a cost on the project after everything came back',
            'Period summary: «Sales» are net of the issued credit notes, as the project report counts revenue']
    },
    {
        version: '3.89.1', date: '2026-12-20',
        ar: ['إصلاح: عرض السعر الملغى يظهر «ملغى» (مع اسم من ألغاه وسببه) في ملف العميل وفي المتابعة، لا حالته السابقة مثل «مقبول»',
            'زر «نسخ» مباشرة في قائمة عروض الأسعار وفي ملف العميل، دون فتح العرض'],
        en: ['Fix: a cancelled quote shows «Cancelled» (with who cancelled it and why) in the customer\'s file and the follow-up, not its former status such as «Accepted»',
            'A «Copy» button straight on the quotes list and in the customer\'s file, without opening the quote']
    },
    {
        version: '3.89.0', date: '2026-12-20',
        ar: ['«نسخ العرض»: من نافذة أي عرض سعر يُفتح عرض جديد بنفس البنود والبوابات والخصومات، تعدّل ما تريد (والعميل) ثم تحفظه برقم جديد — والعرض الأصلي لا يتغير',
            'البند الحر يلزمه «سعر التكلفة»: لا يُحفظ العرض دونه، ويدخل في حساب التكلفة والربح والهامش وفي ربحية المشروع — ولا يظهر للعميل ولا في PDF ولا في حدث «quote.created»',
            'زر «إلغاء» في قائمة «وافق العميل على العرض» لمن أنشأ العرض أو للمدير، مع سبب الإلغاء — ولا يُلغى عرض صدرت فاتورته (تُلغى الفاتورة أولاً)'],
        en: ['«Copy quote»: from any quote\'s window a new quote opens with the same lines, gates and discounts; change what you need (and the customer) and save it under a new number — the original stays as it is',
            'A free line needs its «cost price»: the quote is not saved without it, and it counts in the cost, profit and margin and in the project\'s profitability — never shown to the customer, in the PDF or in the «quote.created» event',
            'A «Cancel» button on the «Customer accepted the quote» list for the quote\'s maker or a manager, with the reason — a quote already invoiced is not cancelled (the invoice first)']
    },
    {
        version: '3.88.0', date: '2026-12-19',
        ar: ['قسم جديد «الربحية» (للمديرين): لكل فاتورة الإيراد قبل الضريبة بعد الإشعارات الدائنة، ناقص المواد المصروفة لأوامر عملها، ناقص العمولات المعتمدة — الربح الإجمالي والهامش، مع تصدير CSV',
            'تكلفة المواد تُحفظ مع كل صرف وإرجاع بتكلفتها يوم الصرف (الشرائح بمعادلة LME لكل متر × طول القطعة، والباقي بسعر الشراء)، فلا يغيّر تغيّرُ الأسعار لاحقاً ربح مشروع منتهٍ',
            'قبل الصرف تظهر التكلفة التقديرية من بنود الفاتورة بعلامة «تقديري»، والبند بلا تكلفة معروفة يُذكر ولا يُحسب صفراً بصمت',
            'ملخص الفترة: المبيعات والمحصّل وما على العملاء، والمشتريات المرحّلة وما للموردين، وقيمة المخزون بتكلفة اليوم وعدد ما تحت حد الطلب'],
        en: ['A new «Profitability» section (managers): per invoice the revenue before VAT after credit notes, less the materials issued to its work orders, less the approved commissions — gross profit and margin, with a CSV export',
            'The cost of materials is kept with each issue and return at its cost on the day (slats by the LME formula per metre × the piece length, the rest by purchase price), so a later price change never rewrites a finished project',
            'Before anything is issued the estimated cost from the invoice lines shows, marked «estimated»; an item without a known cost is listed, never counted as zero silently',
            'The period summary: sales, collected and owed by customers, posted purchases and owed to suppliers, the stock at today\'s cost and how many items are below their reorder level']
    },
    {
        version: '3.87.0', date: '2026-12-19',
        ar: ['«قائمة المواد» لكل أمر عمل من بوابة فاتورته أو عرضه: عدد الشرائح = (الارتفاع + 60) ÷ 8 مقرّباً للأعلى، والقص = العرض + 20 من أقصر طول قياسي يكفي — مثل 390×250 ← 39 شريحة 4.20 م مع Starter وEnd Slot، و385×250 بأطوال الجملة ← 39 × 4.15 م؛ والمسارات الجانبية بكميتها في الفاتورة',
            'زر «تعبئة من قائمة المواد» في نافذة الصرف: يملأ الصنف والطول والعدد المتبقي، ويبقى الصرف يدوياً بتأكيد مسؤول المبيعات',
            'تُثبَّت القائمة عند أول صرف (أو بزر «تثبيت القائمة»)، فلا يغيّرها تعديل الفاتورة بعد ذلك؛ وتغييرها بعد الصرف للمديرين',
            'المقارنة في «المواد»: المخطط والمصروف والمُرجع والفرق لكل صنف وطول، والمتر الطولي الذي تحتاجه البوابات مقابل المستخدم (البقايا غير المرجعة والهدر)',
            'القاعدة قابلة للتعديل من «المخزون ← الأصناف» (للمديرين): ارتفاع الشريحة، وإضافة الارتفاع والعرض، والأصناف المرافقة لكل بوابة'],
        en: ['A «materials list» for each work order from the gate in its invoice or quote: slats = ⌈(height + 60) ÷ 8⌉, cut = width + 20 from the shortest usual length long enough — e.g. 390×250 → 39 slats of 4.20 m with a Starter and End slot, 385×250 with a wholesaler\'s lengths → 39 × 4.15 m; side channels by their invoiced quantity',
            'A «Fill from the materials list» button in the issue window: it fills the item, length and the count still to issue; issuing stays manual, confirmed by the sales officer',
            'The list is frozen at the first issue (or with «Freeze the list»), so a later change to the invoice does not move it; changing it after an issue is for managers',
            'The comparison under «Materials»: planned, issued, returned and the difference per item and length, and the linear metres the gates need against those used (offcuts not returned and waste)',
            'The rule can be changed under «Inventory → Items» (managers): the slat height, the height and width allowances, and the items that go with each gate']
    },
    {
        version: '3.86.0', date: '2026-12-19',
        ar: ['قسم جديد «المخزون»: المستودع الرئيسي والورشة، والرصيد من دفتر حركات لا يُعدَّل — والشرائح بالقطعة حسب الطول (مثل 377 قطعة × 4.20 م) مع مجموع المتر الطولي، والإكسسوارات مثل Starter وEnd Slot والمسارات الجانبية بالعدد أو المتر',
            'الصرف يدوي من داخل أمر العمل: يختار مسؤول المبيعات الصنف والطول والعدد (مثال: 39 شريحة 4.20 م مع Starter وEnd Slot)، فينقص المخزون بالعدد نفسه، ويُكتب في سجل الأمر، ويرى الفني «المواد» دون أسعار',
            'علامة ظاهرة «مصبوغة / بدون صبغ» بجانب كل بند شرائح في نموذج الصرف وفي مواد أمر العمل وفي الأرصدة',
            'إرجاع ما لم يُستخدم أو القطعة المتبقية من القص بطولها — تصبح قطعة «بقايا» في المخزون تُصرف لبوابة صغيرة',
            'استلام المشتريات يُدخل المخزون: من المصنع بعدد الشرائح لكل طول (الوزن للمعلومة)، ومن شركات الجملة بالمتر المربع مع العدد المكتوب يدوياً والأصناف المرافقة (Starter وEnd Slots) بلا سعر مستقل؛ إلغاء الاستلام يُخرجها إن لم تُصرف',
            'لا رصيد سالب أبداً، ولا يتكرر الصرف عند إعادة الإرسال، والحجز لأمر عمل يُنقص المتاح لغيره',
            'التحويل بين المستودعين، والجرد بلحظة تثبيت واعتماد المدير (وهو أيضاً الرصيد الافتتاحي)، وتنبيه «تحت حد الطلب»، وفحص مرتجعات العملاء وإدخال المقبول مرة واحدة',
            'صلاحية جديدة «المخزون والمستودعات»؛ ومن لديه «أوامر العمل» يرى الأرصدة ويصرف من الأمر'],
        en: ['A new section «Inventory»: the main warehouse and the workshop, balances from a ledger of moves that is never edited — slats as pieces per length (e.g. 377 × 4.20 m) with the total in linear metres, accessories such as the Starter, End Slot and side channels by count or metre',
            'Issuing is by hand from the work order: the sales officer picks the item, length and count (e.g. 39 slats of 4.20 m with the Starter and End Slot); stock goes down by exactly that, the order\'s log records it, and the technician sees «Materials» without prices',
            'A clear «painted / unpainted» label next to every slat line in the issue form, the work order\'s materials and the balances',
            'What was not used, or an offcut by its own length, is returned — it becomes an «offcut» piece in stock, issued later to a small gate',
            'Purchase receipts go into stock: from a factory by the slat count per length (the weight is information only), from a wholesaler by the square metre with the count typed by hand and the items that come with it (Starter and End Slots) without a price of their own; cancelling a receipt takes them out if not issued',
            'Never a negative balance, an issue is never doubled on a resend, and a reservation for a work order lowers what others can take',
            'Transfers between the two places, a stocktake at a fixed cut-off approved by a manager (also the opening balance), «below the reorder level» alerts, and customer returns inspected and taken in once',
            'A new permission «Inventory and warehouses»; whoever has «Work orders» sees the balances and issues from the order']
    },
    {
        version: '3.85.0', date: '2026-12-19',
        ar: ['قسم جديد «الموردون والمشتريات»: سجل الموردين (الكود، الاتصال، العملة، مدة السداد) مع كشف حساب كل مورد والمستحق له',
            'أمر الشراء ← الاستلام الجزئي أو الكامل ← فاتورة المورد ← الدفع، مع مطابقة كل بند (المطلوب، المستلم، المفوتر، فرق السعر)؛ الفاتورة التي تسبق الاستلام لا تُرحَّل إلا بسبب مكتوب',
            'لا يتكرر رقم فاتورة المورد لنفس المورد، ولا يتكرر استلام أو فاتورة أو دفعة عند إعادة الإرسال',
            'الشحن والجمارك توزَّع على الأصناف حسب القيمة أو الكمية أو الوزن بالبيسة، وتكلفة الوحدة بلا الضريبة — وترحيل الفاتورة يسجّلها في «أسعار الشراء» مرة واحدة دون المساس بتسعير الشرائح بـ LME',
            'دفعة المورد توزَّع على فاتورة أو أكثر دون تجاوز المفتوح، والباقي دفعة مقدمة',
            'ربط أسماء الموردين المكتوبة سابقاً في «أسعار الشراء» بسجلات موردين بضغطة (للمديرين)'],
        en: ['A new section «Suppliers and purchasing»: supplier records (code, contact, currency, payment terms) with each supplier\'s statement and what is due to them',
            'Purchase order → partial or full receipt → supplier bill → payment, with each line matched (ordered, received, billed, price difference); a bill ahead of the receipt is posted only with a written reason',
            'A supplier bill number is never used twice for the same supplier, and a receipt, bill or payment is never doubled on a resend',
            'Shipping and customs spread over the items by value, quantity or weight to the baisa, the unit cost without VAT — posting the bill records it in «Purchase prices» once, without touching the LME pricing of slats',
            'A supplier payment is allocated to one bill or more without going beyond what is open; the rest is an advance',
            'The supplier names typed earlier in «Purchase prices» linked to supplier records in one click (managers)']
    },
    {
        version: '3.84.1', date: '2026-12-19',
        ar: ['تحديث أمني: مكتبة إرسال البريد (nodemailer) من 10.1.7 إلى 10.6.8 — تعالج الثغرات الثماني التي نبّه إليها فحص Hostinger (واحدة عالية، خمس متوسطة، اثنتان غير مصنّفة) في تحليل العناوين والترويسات والمرفقات'],
        en: ['Security update: the e-mail library (nodemailer) from 10.1.7 to 10.6.8 — fixes the eight advisories in Hostinger\'s scan (one high, five moderate, two unrated) in address, header and attachment handling']
    },
    {
        version: '3.84.0', date: '2026-12-19',
        ar: ['«الفواتير والمدفوعات» بقالب القوائم: بحث فوري، فلتر الحالة و«متأخرة السداد»، فرز بالعناوين، صفحات، وإجماليات كل النتائج (الصافي بعد الإشعارات والمدفوع والمتبقي)',
            'الإشعار الدائن (للمديرين): مرتجع بنود من الفاتورة بكمياتها (لا يتجاوز المفوتر ناقص المرتجع سابقاً) أو تصحيح سعر بمبلغ — يخفض ما على العميل مرة واحدة، والبضاعة المرتجعة «بانتظار الفحص»',
            'الاسترداد النقدي منفصل عن المرتجع: لا يتجاوز رصيد العميل على الفاتورة',
            'لا تتكرر الدفعة عند النقر مرتين أو إعادة الإرسال',
            'كشف حساب العميل من ملفه: الرصيد الافتتاحي والحركات بالرصيد الجاري والختامي وأعمار المبالغ — على الشاشة وPDF وCSV',
            'أعمار الديون لكل العملاء من «الفواتير والمدفوعات»'],
        en: ['«Invoices and payments» on the list template: instant search, status and «overdue» filters, sort by heading, pages, and the totals of all results (net after credit notes, paid, remaining)',
            'Credit notes (managers): a return of invoice lines by quantity (never more than invoiced less what was returned) or a price correction by amount — lowers what the customer owes once; returned goods are «awaiting inspection»',
            'A cash refund is separate from the return: never more than the customer\'s credit on the invoice',
            'A payment is never recorded twice on a double click or a resend',
            'The customer statement from the customer file: opening balance, movements with a running and closing balance, and ageing — on screen, PDF and CSV',
            'Debt ageing for all customers from «Invoices and payments»']
    },
    {
        version: '3.83.0', date: '2026-12-18',
        ar: ['قائمة «العملاء» بقالب جديد: بحث فوري، فلاتر المحافظة والمصدر و«عليهم مبالغ» كرقائق قابلة للإزالة، فرز بالضغط على العنوان، صفحات 20/50/100، وإجماليات كل النتائج — ويتذكر الجهاز اختيارك',
            'استيراد عملاء دفترة (للمديرين): ارفع نسخة ZIP أو CSV، فتظهر معاينة بسبعة قرارات (جديد، ربط، تحديث، مطابق، تعارض، ناقص، مستبعد) قبل أي تغيير، وتراجع التعارض والناقص سطراً سطراً، ثم «اعتماد الاستيراد» — دون أي رسالة أو إشعار، ومع إمكانية التراجع عن الدفعة',
            'تنقية الأرقام: الأرقام العربية و+968 و00968 والعلامات المخفية؛ ولا يُستكمل رقم ناقص ولا يُخترع رقم',
            'ملف العميل يعرض المحافظة ورقمه في دفترة وجهات الاتصال'],
        en: ['The «Customers» list on a new template: instant search, governorate / source / «owing» filters as removable chips, sort by clicking a heading, pages of 20/50/100, and the totals of all results — remembered on your device',
            'Import Daftra customers (managers): upload a ZIP or CSV backup and a preview with seven decisions (new, link, update, same, conflict, incomplete, excluded) appears before anything changes; conflicts and incomplete rows are reviewed one by one, then «Approve the import» — with no message or notification, and the batch can be rolled back',
            'Phone cleaning: Arabic digits, +968, 00968 and hidden marks; a short number is never completed and no number is invented',
            'The customer file shows the governorate, the Daftra number and the contacts']
    },
    {
        version: '3.82.1', date: '2026-12-18',
        ar: ['إصلاح السلامة المالية للرواتب والعمولات (HR-F01…F08): لا يُعتمد مسير محسوب على بيانات تغيّرت (هيكل، حساب بنكي، عمل إضافي، إجازة…) — يعود للمسودة مع السبب ويُطلب إعادة الاحتساب',
            'ملف البنك صار «دفعات» بالمتبقي لكل موظف (لا يتكرر المدفوع)، تُحفظ نسختها وتُطابق مع كشف البنك قبل تسجيل الدفع؛ ومن بلا حساب معتمد يظهر استثناءً',
            'لا تُسجَّل الدفعة مرتين بنفس المرجع أو بإعادة الإرسال، ولا يتجاوز المدفوع الصافي؛ وعكس الدفعة المسجلة خطأً بسبب ظاهر',
            'الاستقطاع اليدوي يحتاج قاعدة استقطاع معتمدة بمرجعها القانوني ومستنداً — السبب النصي وحده لا يكفي؛ وعمولة سالبة بلا أصلها لا تُخصم من الأجر تلقائياً',
            'الحساب البنكي الجديد المعتمد يُستخدم وحده؛ وتغيير حساب صافٍ معتمد يمر بـ«تعديل تعليمات الدفع» باعتماد حساب آخر',
            'حد الاستقطاع تراكمي لكل قاعدة في الفترة مهما تجزأت التسويات، مع عرض الحد والمستخدم والمتبقي',
            'العمولات: شهر انتقال واحد من «المكافآت والعمولات» إلى السياسات (يقترحه مدير ويعتمده آخر)، واستيراد لا يكرر، وتعديل الخطة بعد الانتقال يُنشئ مسودة إصدار',
            'سياسات العمولات المتداخلة لا تُجمع إلا إذا اعتُمدت «قابلة للجمع»: يُحتسب الأخص، والتساوي تعارض يمنع الاعتماد حتى يُحسم',
            'تقرير «السلامة المالية» للقراءة فقط للإدارة، وبنود جديدة في «جاهزية التشغيل»، والنسخ الاحتياطي يشمل الجداول الجديدة'],
        en: ['Payroll and commission financial integrity (HR-F01…F08): a run calculated on data that has since changed (structure, bank account, overtime, leave…) can no longer be approved — it goes back to draft with the reason and needs a new calculation',
            'The bank file is now «batches» of each employee\'s remaining amount (nothing paid twice), kept and reconciled with the bank statement before a payment is recorded; employees without an approved account are listed as exceptions',
            'A payment is never recorded twice for the same reference or a resend, and payments never exceed the net; a payment recorded by mistake is reversed with a visible reason',
            'A manual deduction needs an approved deduction rule with its legal reference and a document — a text reason alone is not enough; a negative commission without its original is not deducted from pay automatically',
            'Only the newly approved bank account is used; changing the account of an approved net goes through «payment-instruction change» approved by another account',
            'The deduction cap is cumulative per rule in the period however the settlements are split, with the cap, used and remaining shown',
            'Commissions: one cutover month from «Bonuses and commissions» to the policies (proposed by one manager, approved by another), an import that does not duplicate, and a plan edit after the cutover creates a draft version',
            'Overlapping commission policies are not added up unless approved as «stackable»: the more specific one counts, and a tie is a conflict that blocks approval until decided',
            'A read-only «financial integrity» report for managers, new «operating readiness» items, and the backup covers the new tables']
    },
    {
        version: '3.82.0', date: '2026-12-18',
        ar: ['«الموارد البشرية» المرحلة الثامنة: «جاهزية التشغيل» في «لوحة وتقارير» — قائمة بما بقي على الإدارة قبل أول مسير (الهياكل، الحسابات البنكية، الحماية الاجتماعية، أيام الراحة، الأرصدة، القواعد، المدير الثاني، قالب WPS) دون تفعيل أي قاعدة',
            'تصحيح: الإجازة بدون راتب تخفض تكلفة الأجر الفعلية في تقرير التكلفة (بخلاف قسط السلفة)، وفهارس لتسريع المسير والتقارير',
            'اختبارات أمن (لا قسيمة أو ملف زميل بتغيير الرقم، الحساب البنكي مقنّع لغير المدير، لا اعتماد ذاتي، اعتمادان متزامنان يعطيان واحداً، لا أسرار في السجل والإشعارات) واختبار قبول لشهر كامل تتطابق فيه الدفاتر، ودليل التشغيل والتقرير النهائي'],
        en: ['«Human resources» phase eight: «Operating readiness» in «Dashboard and reports» — what the management still has to decide before the first payroll (structures, bank accounts, social protection, rest days, balances, rules, a second manager, the WPS template), without turning any rule on',
            'Fix: an unpaid leave lowers the actual wage cost in the cost report (unlike an advance instalment); indexes to speed up the payroll and the reports',
            'Security tests (no colleague\'s payslip or file by changing an id, bank details masked for non-managers, no self-approval, two simultaneous approvals give one, no secrets in the log or notifications) and an acceptance test of a whole month where the books agree; the operations guide and the final report']
    },
    {
        version: '3.81.0', date: '2026-12-18',
        ar: ['«الموارد البشرية» المرحلة السابعة: «لوحة وتقارير» — الموظفون والوثائق، والرواتب المعتمدة والمدفوعة والمتأخرة، والعمولات، والسلف والمطالبات والعهد، والمخالفات، والإجازات. كلٌّ بحسب صلاحية الحساب',
            'تكلفة الموظفين على أساس الاستحقاق (الأجور وحصة صاحب العمل والمصروفات المنسوبة)، حسب القسم ومركز التكلفة، مع المدفوع نقداً منفصلاً. والشهر بلا مسير معتمد «غير مكتمل». و13 تقريراً CSV بنفس صلاحيات الشاشة، ويُسجَّل التصدير',
            'مؤشرات الأداء من مصدرها أو يدوياً بمرجعها، يعتمدها حساب آخر، والبيانات الناقصة «غير كافية». وبوابة الموظف «ملفي الوظيفي»: سلفي وتعويضاتي وعهدي وعمولاتي، وطلب سلفة أو تعويض، وإفادتي أو اعتراضي على مخالفة. وإشعار «كشف راتبك جاهز للاطلاع» بلا مبالغ'],
        en: ['«Human resources» phase seven: «Dashboard and reports» — people and documents, approved / paid / late payroll, commissions, advances, claims and custody, violations, and leave, each within the account\'s access',
            'Employee cost on the accrual basis (wages, the employer\'s share and attributed expenses), by department and cost centre, with cash paid shown apart; a month without an approved payroll is «incomplete». Thirteen CSV reports with the same access as the screens; each export is logged',
            'Performance indicators from their source or typed with a reference, approved by another account; missing data is «insufficient». The employee portal «My employment file»: my advances, claims, custody and commissions, asking for an advance or a claim, and my statement or objection on a violation. A «your payslip is ready» notice with no amounts']
    },
    {
        version: '3.80.0', date: '2026-12-17',
        ar: ['«الموارد البشرية» المرحلة السادسة: «الدوام والإجازات» — أيام الراحة والعطلات، وأنواع الإجازات وأرصدتها، وطلب الإجازة ومراجعته بحساب غير الذي سجّله (ولا يعتمد الموظف إجازته)، وإشعار الموظف. ويطلب الموظف إجازته من «العهدة» ← «إجازاتي»',
            'الحضور يدوياً أو باستيراد CSV مع تقرير الأخطاء ومنع التكرار، والتصحيح يحفظ القيم القديمة وسببه. الحضور وحده لا يخصم شيئاً. الإجازة بدون راتب المعتمدة تُخصم في المسير بأيامها، والعمل الإضافي المعتمد يُحسب بقاعدة معتمدة بمرجعها',
            'تسوية نهاية الخدمة: قائمة تحقق من السجلات (السلف، العهد، المخالفات، العمولات، المطالبات، رصيد الإجازات)، ومكافأة بقاعدة معتمدة فقط، واعتماد مستقل، وكشف تسوية وشهادة خدمة PDF، وتعطيل الدخول عند الطلب. لا أرقام قانونية افتراضية'],
        en: ['«Human resources» phase six: «Time and leave» — rest days and holidays, leave types and balances, a leave request reviewed by an account other than the one that recorded it (never by the employee), and the employee notified. Employees request their own leave from «Custody» → «My leave»',
            'Attendance by hand or by CSV import with an error report and no duplicates; a correction keeps the old values and its reason. Attendance alone deducts nothing. An approved unpaid leave is deducted in the payroll by its days, and approved overtime is valued by an approved rule with its reference',
            'End-of-service settlement: a checklist from the books (advances, assets, violations, commissions, claims, leave balance), a gratuity only under an approved rule, independent approval, a settlement statement and a service certificate as PDF, and login disabled on request. No default legal numbers']
    },
    {
        version: '3.79.0', date: '2026-12-17',
        ar: ['«الموارد البشرية» المرحلة الخامسة: «الرواتب» — هيكل راتب مؤرخ لكل موظف يعتمده مدير غير الذي كتبه، ومسير شهري يجمع الثابت (بالأيام عند التعيين أو التغيير منتصف الشهر) والعمولات المعتمدة وأقساط السلف والاستقطاعات المأذونة والبنود اليدوية بسببها',
            'المسير يعتمده مدير غير الذي احتسبه، ويُقفل بعدها — التصحيح بمسير تكميلي. يمنع الاعتماد صافٍ سالب، أو موظف مشمول بالحماية الاجتماعية بلا قاعدة معتمدة بمرجعها الرسمي (لا نسب افتراضية)',
            'ملف البنك CSV عادي للمديرين (ليس صيغة WPS الرسمية)، وتسجيل الدفع بمرجعه — والسلف والاستقطاعات لا تُسدَّد إلا عند دفع الصافي كاملاً. قسيمة راتب PDF، ويرى كل موظف قسائمه في «العهدة» ← «قسائم راتبي»'],
        en: ['«Human resources» phase five: «Payroll» — a dated salary structure for each employee approved by a manager other than its author, and a monthly run gathering the fixed pay (by days when hired or changed mid-month), approved commissions, advance instalments, authorized deductions and manual lines with their reason',
            'A run is approved by a manager other than the one who calculated it, and then locks — corrections go in a supplementary run. Approval is blocked by a negative net, or by an employee covered by social protection without an approved rule carrying its official reference (no default rates)',
            'A plain bank CSV for managers (not the official WPS format), and payments recorded with their reference — advances and deductions are settled only when the whole net is paid. A PDF payslip; each employee sees theirs in «Custody» → «My payslips»']
    },
    {
        version: '3.78.0', date: '2026-12-17',
        ar: ['«الموارد البشرية» المرحلة الرابعة: سياسات المكافآت والعمولات بإصدارات مؤرخة يعتمدها مدير غير الذي كتبها — الأساس: صافي المبيعات، الربح الإجمالي، التحصيل، مبلغ التركيب، مبلغ ثابت لكل تركيب، أو مجموع الشهر فوق الهدف بالشرائح؛ مع سقف ونطاق وتوزيع على فريق',
            'احتساب الشهر يحوّل الفواتير والدفعات والتركيبات إلى معاملات مرة واحدة لكل حدث، ولا يغيّر إصدارٌ جديد ما احتُسب قبله. عمولة الربح لا تُحسب على تكلفة ناقصة (بانتظار التكلفة)، والإلغاء بعد الاعتماد يصبح معاملة عكس لا تعديلاً',
            '«المكافآت والعمولات» الحالية تبقى تعمل؛ زر «استيراد الخطط الحالية» ينقلها مسودات لا تُحتسب قبل اعتمادها'],
        en: ['«Human resources» phase four: commission and incentive policies with dated versions approved by a manager other than their author — basis: net sales, gross profit, collection, installation fee, a fixed amount per installation, or the month\'s total over a target with tiers; with a cap, a scope and a team split',
            'Calculating a month turns the invoices, payments and installations into transactions once per event, and a new version never changes what was counted before. A profit commission is never computed on a missing cost (waiting for the cost), and a cancellation after approval becomes a reversal, never an edit',
            'The current «Commissions» keep working; «Import the current plans» copies them as drafts that are not counted before they are approved']
    },
    {
        version: '3.77.0', date: '2026-12-17',
        ar: ['«الموارد البشرية» المرحلة الثالثة: المخالفات بصلاحية مستقلة مشددة «المخالفات والتحقيقات» — تسجيل، إخطار موثق للموظف، سماع دفاعه والتحقيق، قرار المسؤولية بمبرراته يعتمده مدير غير الذي أصدره، والاعتراض يوقف التسوية حتى البت فيه',
            'أربع طبائع لا تُخلط: غرامة جهة خارجية، جزاء تأديبي، تعويض تلف عهدة، دين مالي. لا يُحمَّل الموظف شيئاً قبل إخطاره وسماع دفاعه، ولا يُحصّل المبلغ مرتين، والتسوية تُعكس بسبب ولا تُحذف',
            'لا استقطاع من الراتب إلا بقاعدة تكتبها الإدارة بمرجعها القانوني ويعتمدها مدير آخر — ولا قاعدة افتراضية. الاستقطاع المصرّح به ينتظر مسير الرواتب ولا يُعدّ مدفوعاً قبله'],
        en: ['«Human resources» phase three: violations under their own stricter section «Violations and investigations» — recorded, the employee notified in writing, their defence heard and the investigation, a reasoned liability decision approved by a manager other than the one who made it, and an appeal stops the settling until it is ruled on',
            'Four natures never mixed: an outside authority\'s fine, a disciplinary penalty, compensation for damaged custody, a money debt. The employee bears nothing before being notified and heard, nothing is collected twice, and a settlement is reversed with its reason, never deleted',
            'No salary deduction except under a rule the management writes with its legal reference and another manager approves — none by default. An authorized deduction waits for the payroll and is not counted paid before it']
    },
    {
        version: '3.76.0', date: '2026-12-17',
        ar: ['«الموارد البشرية» المرحلة الثانية: المصروفات (مصروف شركة لا يصبح ديناً على الموظف، ومطالبة تعويض مستحقة له حتى تُدفع)، وتكلفة تجديد الوثيقة تُسجَّل مصروفاً مرة واحدة',
            'السلف بجدول أقساط ورصيد يُحسب من السداد المسجل فقط، بلا فوائد ولا خصم من الراتب قبل مسير الرواتب، ويُعكس السداد الخاطئ بسبب ولا يُحذف — وكشف حساب لكل موظف يفصل المستحق له وما عليه والعهدة النقدية (من «العهدة») وتكاليف الشركة',
            'العهد والأصول: تسليم وإرجاع ونقل بين الموظفين، والأصل مع شخص واحد في كل وقت، والتلف أو الفقد يفتح مراجعة بلا خصم تلقائي. الاعتماد والدفع لمدير غير الذي طلب'],
        en: ['«Human resources» phase two: expenses (a company expense never becomes a debt on the employee; a claim is owed to them until paid), and a document\'s renewal cost becomes an expense once',
            'Advances with an instalment schedule and a balance from the recorded repayments only, no interest and no salary deduction before the payroll, a wrong repayment reversed with its reason, never deleted — and a statement per employee keeping apart what is owed to them, what they owe, their petty cash (from «Petty cash») and the company\'s costs',
            'Custody and assets: handover, return and transfer between employees, one holder at a time, damage or loss opens a review without automatic deduction. Approving and paying: a manager other than the one who asked']
    },
    {
        version: '3.75.0', date: '2026-12-17',
        ar: ['جديد: «الموارد البشرية» (المرحلة الأولى) — ملف لكل موظف (البيانات الشخصية والوظيفية، الربط الاختياري بحساب الدخول، سجل الخدمة بتاريخ السريان)، والعقود كإصدارات لا تُعدَّل، والوثائق (البطاقة، الجواز، تصريح العمل…) بملفاتها وتجديدها وتكلفته',
            'تنبيهات انتهاء الوثائق 90/60/30/7 أيام ويوم الانتهاء، مرة واحدة لكل مرحلة، وصفحة «وثائق تحتاج إجراءً»', 'الحساب البنكي يظهر كاملاً للمديرين فقط، وأي تغيير فيه يعتمده مدير غير الذي طلبه — والأرقام الحساسة لا تُكتب في سجل التدقيق. يُمنح القسم من «المستخدمون والصلاحيات» ← «الموارد البشرية»'],
        en: ['New: «Human resources» (phase one) — a file for each employee (personal and job details, an optional link to a sign-in account, service history with effective dates), contracts as versions that are never edited, and documents (ID, passport, work permit…) with their files, renewal and its cost',
            'Document expiry alerts at 90/60/30/7 days and the expiry day, once per stage, and a «Documents needing action» page', 'The bank account is shown in full to managers only, and any change is approved by a manager other than the one who asked — sensitive numbers are not written into the activity log. Give the section from «Users and permissions» → «Human resources»']
    },
    {
        version: '3.74.2', date: '2026-12-17',
        ar: ['إصلاح الوقت: سجل رسائل واتساب في الفاتورة وعرض السعر وغيرها كان يعرض توقيت غرينتش (أقل بـ 4 ساعات) — صار بتوقيت مسقط في كل اللوحة', 'وتاريخ عرض السعر في ملف PDF وصفحة العميل صار يوم مسقط (عرض بعد الثامنة مساءً بتوقيت غرينتش كان يظهر بتاريخ الأمس)'],
        en: ['Time fix: the WhatsApp log on invoices and quotes and other lists showed GMT (4 hours behind) — Muscat time across the panel now', 'The quote date in the PDF and the customer page is the Muscat day (a quote after 8 pm GMT showed the day before)']
    },
    {
        version: '3.74.1', date: '2026-12-16',
        ar: ['إصلاح فاتورة PDF: فاتورة فيها بوابة وبضعة بنود ومقدم ودفعة كانت تخرج في 5 صفحات مبعثرة (كل مبلغ في صفحة) — صار كل قسم ينتقل كاملاً إلى صفحة جديدة إن لم يتسع', 'الشروط والأحكام (من «الإعدادات») تظهر في الفاتورة أيضاً كما في عرض السعر'],
        en: ['Invoice PDF fix: an invoice with a gate, a few lines, a deposit and a payment came out as 5 scattered pages (each amount on a page) — each block now moves whole to a new page when it does not fit', 'The terms and conditions (from «Settings») are printed on the invoice too, as on the quote']
    },
    {
        version: '3.74.0', date: '2026-12-16',
        ar: ['فاتورة PDF: بجانب بيانات العميل (العمود الأيسر) رقم السجل التجاري والرقم التعريفي الضريبي وتفاصيل الحساب البنكي (اسم الحساب ورقمه وIBAN)، وتفاصيل البوابة في قسم منفصل أسفلهما', 'تُعدَّل من «الإعدادات» مع بيانات الشركة، والخانة الفارغة لا تُطبع. عرض السعر لا تتغير'],
        en: ['Invoice PDF: beside the customer (left column) the commercial registration, the tax number and the bank account (name, number and IBAN)', 'Edited in «Settings» with the company details; an empty one is not printed. Quotes are unchanged']
    },
    {
        version: '3.73.0', date: '2026-12-16',
        ar: ['حماية من البيع بخسارة: لا يُقبل خصم (في عرض السعر أو تعديله أو «الإجمالي النهائي» للفاتورة أو تعديل بنودها) ينزل السعر قبل الضريبة تحت التكلفة + 10% من سعر البيع — ويسري على الجميع بمن فيهم المدير', 'تظهر رسالة حمراء أثناء إنشاء العرض ويتوقف الحفظ، والمدير ومن يرى أسعار الشراء يرون أقل إجمالي مسموح. يغيّر المدير النسبة من «المستخدمون والصلاحيات» ← «أقل هامش ربح بعد الخصم» (0 = بلا حد)'],
        en: ['Protection from selling at a loss: no discount (on a quote, its edit, an invoice\'s «Final total» or the edit of its lines) may bring the price before VAT under cost + 10% of the selling price — for everyone, managers included', 'A red message shows while building the quote and saving stops; managers and whoever sees purchase prices see the lowest total allowed. The manager changes the share in «Users and permissions» → «Minimum profit margin after a discount» (0 = none)']
    },
    {
        version: '3.72.0', date: '2026-12-16',
        ar: ['إنشاء عرض السعر: في «خصم على الإجمالي» خيار جديد «الإجمالي المطلوب شامل الضريبة» — اكتب ما يدفعه العميل (مثلاً 550.000 بدل 560.600) فيُحسب الخصم على إجمالي العرض تلقائياً', 'يدخل في حد خصم الموظف، ويبقى الإجمالي كما هو عند «تعديل البنود»، والفاتورة تصدر بنفس المبلغ'],
        en: ['Creating a quote: «Discount on the total» has a new choice, «Required total including VAT» — type what the customer pays (e.g. 550.000 instead of 560.600) and the discount on the whole quote is worked out', 'It counts against the employee\'s discount limit, the total stays when the lines are edited, and the invoice is issued at the same amount']
    },
    {
        version: '3.71.0', date: '2026-12-16',
        ar: ['إصدار الفاتورة: خانة «الإجمالي النهائي شامل الضريبة» — اكتب المبلغ الذي يدفعه العميل (مثلاً 550.000 بدل 560.600) فيُحسب الخصم على إجمالي الفاتورة تلقائياً، مع سطر يعرض قبل الإصدار المبلغ قبل الضريبة والضريبة ومقدار الخصم', 'حد خصم الموظف يُطبَّق عليها، وإن لم يُوصل إلى المبلغ بالضبط (تقريب 100 بيسة) يقترح النظام أقرب مبلغين'],
        en: ['Issuing an invoice: a «Final total including VAT» field — type what the customer pays (e.g. 550.000 instead of 560.600) and the discount on the invoice total is worked out, with a line showing the amount before VAT, the VAT and the discount before issuing', 'The employee\'s discount limit applies; when a total cannot be reached exactly (100-baisa rounding), the two nearest are suggested']
    },
    {
        version: '3.70.0', date: '2026-12-16',
        ar: ['إلغاء عرض السعر: من نافذة العرض ← «إلغاء العرض» مع سبب — للموظف الذي أعدّه أو للمدير. يبقى في القائمة «ملغى»، ولا يُحسب في الإحصاءات، وصفحته للعميل تقول إنه لم يعد متاحاً', 'لا يُلغى عرض له فاتورة (ألغِ الفاتورة أولاً)، وفلتر «ملغى» في قائمة العروض'],
        en: ['Cancel a quote: from the quote window → «Cancel the quote» with a reason — by the employee who made it or a manager. It stays listed as «Cancelled», leaves the statistics, and its customer page says it is no longer available', 'A quote with an invoice is not cancelled (cancel the invoice first); a «Cancelled» filter in the quotes list']
    },
    {
        version: '3.69.1', date: '2026-12-03',
        ar: ['«المستخدمون والصلاحيات»: عمود «حد الخصم» يعرض حد كل موظف (حده الخاص أو العام)', 'خانة «حد الخصم العام للموظفين» في نفس الصفحة: يغيّرها المدير بدل 10% — والحد الخاص لكل موظف من «تعديل» ← «أقصى خصم يعطيه»'],
        en: ['«Users and permissions»: a «Discount limit» column shows each employee\'s limit (their own or the general one)', 'A «General discount limit for staff» field on the same page: the manager changes it from 10% — each employee\'s own limit stays in «Edit» → «Maximum discount»']
    },
    {
        version: '3.69.0', date: '2026-12-02',
        ar: ['أمان: رمز «تأكيد الجوال» في الحاسبات صار من 6 أرقام بدل 4', 'أمان: 10 رموز في اليوم كحد أقصى لكل رقم، وحد يومي لكل الرموز معاً (200، يغيّره المدير من «الربط» ← «الحدود اليومية»)'],
        en: ['Security: the calculators\' «confirm your mobile» code is now 6 digits instead of 4', 'Security: at most 10 codes a day per number, and a daily cap on all codes together (200, set by the manager in «Integrations» → «Daily limits»)']
    },
    {
        version: '3.68.0', date: '2026-12-02',
        ar: ['أمان: النسخة الاحتياطية المرسلة بالبريد لم تعد تحتوي كلمات مرور الموظفين ولا تجزئاتها — عند استعادتها يبقى لكل حساب كلمة مروره الحالية', 'أمان: مع المتغير BACKUP_ENCRYPTION_KEY تُرسل النسخة مشفّرة (.xlsx.enc)، وتُستعاد من «استعادة من ملف…» كما هي'],
        en: ['Security: the backup copy sent by email no longer holds staff passwords or their hashes — restoring it keeps each account\'s current password', 'Security: with BACKUP_ENCRYPTION_KEY the copy is sent encrypted (.xlsx.enc) and restores from «Restore from file…» as is']
    },
    {
        version: '3.67.0', date: '2026-12-02',
        ar: ['حدود يومية لما يستطيع زوار الموقع تشغيله: ردود المساعد الذكي في الموقع (300 يومياً، و40 لكل محادثة) وتنبيهات واتساب للمبيعات من الحاسبات والمحادثة (60 يومياً) — يغيّرها المدير من «الربط» ← «المساعد الذكي في الموقع»، و0 = بلا حد', 'فوق الحد تبقى رسائل الزوار وعروض الأسعار والطلبات محفوظة، ويصل المدير تنبيه عطل بالبريد'],
        en: ['Daily limits on what website visitors can trigger: AI assistant replies on the website (300 a day, 40 per chat) and WhatsApp alerts to sales from the calculators and the chat (60 a day) — the manager changes them in «Integrations» → «Website AI assistant»; 0 = no limit', 'Above a limit, visitors\' messages, quotes and requests are still kept, and the manager gets a fault alert by email']
    },
    {
        version: '3.66.2', date: '2026-12-02',
        ar: ['أمان: الموظف المحدد بـ«عملائي فقط» يرى طلبات نموذج واتساب لعملائه فقط (القائمة والتفاصيل والحالة وإعادة المعالجة)', 'أمان: في «زيارة خدمة» يظهر عميل موظف آخر بأنه «لدى موظف آخر» دون بياناته، ولا تُفتح له زيارة إلا من المدير أو الموظف المسؤول أو الفني في الموقع'],
        en: ['Security: an employee limited to «own customers» sees only their customers\' WhatsApp form requests (list, details, status and reprocess)', 'Security: in «Service visit» another employee\'s customer shows as «with another employee» without their details, and only a manager, the employee in charge or the technician on site opens a visit for them']
    },
    {
        version: '3.66.1', date: '2026-12-02',
        ar: ['أمان: عرض رمز QR للتحقق بخطوتين (التفعيل أو النقل إلى جوال جديد) يطلب كلمة مرور الحساب أولاً', 'أمان: الدخول الناجح لم يعد يمسح المحاولات الخاطئة من نفس العنوان، وجلسة منتهية في تبويب مفتوح لا تُحسب محاولة خاطئة'],
        en: ['Security: showing the QR code for two-step sign-in (turning it on or moving it to a new phone) asks for the account password first', 'Security: a successful sign-in no longer clears the wrong attempts from the same address, and an ended session in an open tab no longer counts as a wrong attempt']
    },
    {
        version: '3.66.0', date: '2026-11-30',
        ar: ['المساعد الذكي يعمل الآن مع نموذج OpenAI الجديد gpt-6.1-terra بأدواته كاملة (الأسعار، عروض الأسعار، المواعيد…) ومستوى استدلال منخفض — كان يتوقف بخطأ 400', '«تجربة المساعد» تعرض النموذج ومستوى الاستدلال، ويمكن تغيير المستوى بالمتغير OPENAI_REASONING_EFFORT (none / low / medium / high)', 'الرجوع إلى نموذج أقدم مثل gpt-4.1-mini يعمل بتغيير OPENAI_MODEL وحده'],
        en: ['The AI assistant now works with OpenAI\'s new gpt-6.1-terra model with all its tools (prices, quotes, appointments…) and low reasoning effort — it used to stop with a 400 error', '«Assistant test» shows the model and the reasoning effort, which can be changed with OPENAI_REASONING_EFFORT (none / low / medium / high)', 'Going back to an older model such as gpt-4.1-mini works by changing OPENAI_MODEL alone']
    },
    {
        version: '3.65.0', date: '2026-11-28',
        ar: ['أوامر العمل: الجدولة من نافذة «تعديل / جدولة» (فني وموعد) تُبلغ الأنظمة المرتبطة مثل بانوراما بأن الأمر صار «مجدولاً» فوراً', 'حدث جديد للـ Webhooks: تغيير موعد أمر العمل أو فنيه (work_order.updated)، يُعاد تلقائياً عند الفشل — أضفه إلى اشتراك بانوراما من «الربط»', 'زيارة الخدمة المنجزة في الموقع تُبلغ الأنظمة المرتبطة أيضاً'],
        en: ['Work orders: scheduling from the «Edit / Schedule» window (technician and date) tells linked systems such as Panorama at once that the order is scheduled', 'A new webhook event: a work order\'s appointment or technician changed (work_order.updated), retried on failure — add it to Panorama\'s subscription in «Integrations»', 'A service visit done on site is reported to linked systems too']
    },
    {
        version: '3.64.0', date: '2026-11-28',
        ar: ['المساعد الذكي يستطيع على واتساب تسجيل طلب تركيب أو تجهيز عرض سعر من بانوراما، بعد أن يعرض التفاصيل والسعر ويوافق العميل صراحة — ولا يُكرَّر الطلب عند إعادة المحاولة', 'يعمل فقط بعد ضبط مفتاح الكتابة PANORAMA_WRITE_API_KEY، ولا يظهر في محادثة الموقع ولا في تجربة الإدارة، ولا يُرسل في الوضع التجريبي', 'بطاقة «بانوراما»: هل مفتاح الكتابة مضبوط، وعدد أدوات القراءة والكتابة، وعلامة ✍️ على استدعاءات الكتابة'],
        en: ['On WhatsApp the AI assistant can register an installation request or prepare a quote from Panorama, after showing the details and price and the customer\'s explicit consent — a retry never makes it twice', 'Only once the write key PANORAMA_WRITE_API_KEY is set; never in the website chat or the admin test, and never sent in trial mode', '«Panorama» card: whether the write key is set, the number of read and write tools, and ✍️ on write calls']
    },
    {
        version: '3.63.1', date: '2026-11-26',
        ar: ['إصلاح: إرسال الـ Webhooks كان يفشل كله بالرسالة «Invalid IP address: undefined» على Node 22، ومنه زر «اختبار» وأحداث بانوراما. الآن يصل كل حدث، مع بقاء الحماية من تحويل الرابط إلى عنوان داخلي كما هي'],
        en: ['Fix: every webhook delivery failed with «Invalid IP address: undefined» on Node 22, including the «Test» button and Panorama\'s events. Each event now goes out, with the protection against a link re-pointed to an internal address unchanged']
    },
    {
        version: '3.63.0', date: '2026-11-26',
        ar: ['المساعد الذكي يجيب عن الكاميرات والشبكات والانتركوم بمنتجات وأسعار بانوراما الحقيقية — يتعرف من كلمات الرسالة هل هي عن بوابات ردما أو منتجات بانوراما أو الاثنين، وأسئلة البوابات تبقى كما هي تماماً', 'ثلاثة أوضاع: معطّل (الافتراضي)، وتجريبي (يُكتب رد بانوراما المقترح في «الربط» للمراجعة ولا يُرسل للعميل)، ومفعّل', '«الربط» ← بطاقة «بانوراما» للمديرين: الحالة، و«اختبار الاتصال»، وآخر الاستدعاءات، وإحصاء الرسائل، والردود التجريبية، وأرقام مبيعات بانوراما لطلبات التحويل لموظف'],
        en: ['The AI assistant answers about cameras, networks and intercoms with Panorama\'s real products and prices — it tells from the message\'s words whether it is about Radma\'s gates, Panorama\'s products or both, and gate questions stay exactly as before', 'Three modes: off (default), trial (Panorama\'s suggested reply is written in «Integrations» for review and never sent to the customer), and on', '«Integrations» → a «Panorama» card for managers: status, «Test the connection», latest calls, message counts, trial replies, and Panorama\'s sales numbers for requests for a person']
    },
    {
        version: '3.62.2', date: '2026-11-26',
        ar: ['طلبات نموذج واتساب: يُقرأ الآن «ارتفاع الفتحة» ويظهر مع العرض، و«تسعير الآن» يملأ العرض والارتفاع معاً (وللأوفرهيد أصغر مقاس متاح يغطي الفتحة). المقاس بالمتر (مثل 4.2) يُحوَّل إلى سم'],
        en: ['WhatsApp form requests: the «opening height» is now read and shown with the width, and «Price now» fills both (for overhead, the smallest available size that covers the opening). A size in metres (e.g. 4.2) is turned into cm']
    },
    {
        version: '3.62.1', date: '2026-11-26',
        ar: ['طلبات نموذج واتساب: تُقرأ الآن الإجابات بالشكل الذي يرسله MazBot فعلاً (اسم الحقل وقيمته معاً)، فيظهر الاسم والجوال والولاية ونوع البوابة والعرض والمعاينة بدل «لم يُفهم»', 'الولاية المكتوبة بالإنجليزية (مثل Nizwa) تُطابق ولايتها (نزوى). للطلبات التي وصلت قبل الإصلاح: اضغط «إعادة المعالجة»'],
        en: ['WhatsApp form requests: the answers are now read in the shape MazBot really sends (the field\'s name and its value together), so the name, mobile, wilayah, gate type, width and visit show instead of «not understood»', 'A wilayah written in English (e.g. Nizwa) is matched to its wilayah. For requests received before the fix: press «Reprocess»']
    },
    {
        version: '3.62.0', date: '2026-11-26',
        ar: ['«طلبات العروض» ← طلبات نموذج واتساب: ما يرسله العملاء في نموذج «طلب عرض سعر – بوابات ردما» على واتساب يصل وحده — الاسم والجوال والولاية ونوع البوابة (رول شتر أو أوفرهيد) والعرض والملاحظات والمعاينة — بحالة «جديد – من نموذج واتساب»، مع «الحدث الخام» كما أرسله MazBot', 'زر «تسعير الآن» يفتح منشئ العروض بالعميل ونوع البوابة والعرض (النموذج بلا ارتفاع)، ويُضاف العميل إلى «متابعة العملاء» بحالة «يطلب موظفاً» مع إجاباته، و«نعم» لزيارة المعاينة تُنشئ طلب معاينة في «طلبات المواعيد»', 'كل نموذج يُحفظ مرة واحدة مهما أعاد MazBot الإرسال، وما لم يُفهم من الإجابات يظهر للمكتب، و«إعادة المعالجة» تقرأ النموذج من جديد'],
        en: ['«Quote requests» → WhatsApp form requests: what customers send in the WhatsApp form «Quote request – Radma gates» arrives by itself — name, mobile, wilayah, gate type (roller shutter or overhead), width, notes and site visit — with the status «New – from the WhatsApp form», and the «raw event» as MazBot sent it', 'The «Price now» button opens the quote builder with the customer, the gate type and the width (the form has no height); the customer joins «Customer follow-up» as «Needs staff» with their answers, and «yes» to the site visit creates an inspection request in «Appointment requests»', 'Each form is kept once however many times MazBot resends it, answers that were not understood are shown to the office, and «Reprocess» reads the form again']
    },
    {
        version: '3.61.0', date: '2026-11-26',
        ar: ['«متابعة العملاء» ← تذكير العملاء بلا عرض سعر (للمديرين): قائمة بمن راسلنا خلال آخر 14 يوماً ولم يصدر له عرض سعر، مع زر «إرسال للكل» وزر لكل عميل — قالب واتساب «هل تحب نجهز لك عرض سعر؟»، مرة واحدة لكل عميل', 'زر «أريد عرض سعر» يرسل للعميل رابط الحاسبة ويحوّله إلى «يطلب موظفاً» ويُبلغ فريق المبيعات، و«لا شكراً» يوقف التذكير له نهائياً'],
        en: ['«Customer follow-up» → reminder for customers without a quote (managers): a list of everyone who wrote to us in the last 14 days and never got a quote, with «Send to all» and a button per customer — a WhatsApp template «Would you like us to prepare a quote?», once per customer', 'The «I want a quote» button sends the customer the calculator link, marks them «Needs staff» and tells the sales team; «No thanks» stops the reminder for them for good']
    },
    {
        version: '3.60.0', date: '2026-11-25',
        ar: ['مسار داخلي لنظام بانوراما (/api/internal/v1) بمفتاح وتوقيع خاصين، مستقل عن لوحة الإدارة: إضافة العميل أو تحديثه، وفتح أمر عمل تركيب (حالته «جديد» ويحدد المكتب الموعد والفني كالمعتاد، ولا يصل العميل شيء عند الإنشاء)، والاستعلام عن حالة الأمر', 'لأوامر العمل حقلان جديدان: الجهة (ردما أو بانوراما) ورقم الأمر لديها — ويظهران في أحداث الـ Webhooks', 'حدثان جديدان للـ Webhooks (رسالة العميل، وطلب التحويل لموظف) يُعادان تلقائياً بعد 1 ثم 5 ثم 15 دقيقة عند فشل الإرسال — مسجلان ولا يُرسلان بعد'],
        en: ['An internal path for the Panorama system (/api/internal/v1) with its own key and signature, separate from the admin panel: add or update a customer, open an installation work order (status «New»; the office sets the day and the technician as usual, and the customer is told nothing when it is created), and look up the order\'s status', 'Work orders have two new fields: the business (Radma or Panorama) and the order\'s number there — included in the webhook events', 'Two new webhook events (a customer message, and a request for a person) retried automatically after 1, 5 and 15 minutes when delivery fails — registered, not sent yet']
    },
    {
        version: '3.59.1', date: '2026-11-23',
        ar: ['«وجهتي» و«تحديد موقع العميل»: يُقرأ الآن الموقع من روابط خرائط Google كما تنسخها الجوالات — النص مع اسم المكان والرابط معاً، والمكان المشارك باسمه (يُقرأ من صفحته)، وصفحة موافقة Google، والأرقام العربية مثل ٢٣٫٥٨', 'عند تعذر القراءة تشرح الرسالة البديل (الضغط المطول لوضع دبوس ثم نسخ الرابط، أو لصق الإحداثيات) مع السبب'],
        en: ['«My destination» and «Set the customer\'s location»: places are now read from Google Maps links as phones copy them — the text with the place\'s name and the link together, a place shared by its name (read from its page), Google\'s consent page, and Arabic digits such as ٢٣٫٥٨', 'When it cannot be read, the message explains the alternative (long-press to drop a pin then copy the link, or paste the coordinates) with the reason']
    },
    {
        version: '3.59.0', date: '2026-11-23',
        ar: ['الوقت والمسافة المتبقيان لوصول الفني: يُقرأ موقع العميل من رابط الخريطة في أمر العمل (رابط Google كامل أو قصير، أو موقع واتساب، أو إحداثيات)، ويحدده الفني أو المكتب من بطاقة أمر العمل بـ «تحديد موقع العميل» أو من مكانه عند العميل', 'مع «في الطريق» يظهر «يصل بعد 18 دقيقة · 12.4 كم» ويتحدث من موقع جوال الفني، في «تتبع الفريق» (مع خط الطريق على الخريطة) وفي شريط الفني (مع زر «ابدأ الملاحة»)، و«وصل» ضمن 150 م، وتنتهي الرحلة عند «بدأت العمل»', 'صفحة العميل «تتبع طلبي»: «الفني في الطريق إليكم — يصل خلال … تقريباً» وتتحدث كل دقيقة، دون إظهار موقع الفني', 'المسوق: زر «وجهتي» لرحلة إلى أي رابط موقع. المسافة الفعلية والوقت مع الزحمة من Google Routes عند ضبط GOOGLE_ROUTES_API_KEY، وإلا تقدير «تقريبي»'],
        en: ['Time and distance left for the technician: the customer\'s place is read from the work order\'s map link (a full or short Google link, a WhatsApp location, or coordinates), and the technician or the office sets it from the work order card with «Set the customer\'s location» or from their spot at the customer', 'With «On the way», «arrives in 18 min · 12.4 km» shows and updates from the technician\'s phone, in «Team tracking» (with the road on the map) and in the technician\'s bar (with «Start navigation»), «arrived» within 150 m, and the trip ends at «Started the work»', 'The customer\'s «Track my order» page: «The technician is on the way — arrives in about …», refreshed every minute, without showing the technician\'s location', 'Marketers: a «My destination» button for a trip to any location link. Real road distance and time with traffic from Google Routes when GOOGLE_ROUTES_API_KEY is set, otherwise an «approximate» estimate']
    },
    {
        version: '3.58.0', date: '2026-11-23',
        ar: ['«تتبع الفريق»: مواقع الفنيين والمسوقين على خريطة Google — من في الدوام ومن «مباشر الآن» وآخر موقع لكل منهم، و«مسار اليوم» لأي شخص بخطوطه ومحطاته (بدء الدوام، في الطريق، بدأ العمل، تم، زيارات العملاء)، وزر «خرائط Google» لكل موقع', 'للمديرين، ولأي موظف يُعطى صلاحية «تتبع الفريق» من «المستخدمون والصلاحيات»', 'الفني والمسوق: شريط «بدء الدوام / إنهاء الدوام» أعلى اللوحة، ويُطلب موافقته أول مرة. يُرسل موقعه كل دقيقة والنظام مفتوح على شاشته، ولقطة مع كل خطوة في أمر العمل — ولا يُشارك شيء خارج الدوام. تُحذف المواقع تلقائياً بعد 30 يوماً ولا تُكتب في سجل النشاط', 'دور جديد «مسوق»: يعمل في الأقسام التي يختارها المدير مثل الموظف (عملاء، عروض أسعار، وعمولة على مبيعاته)، ويسجل «زيارة عميل» بموقعها فيصل العميل إلى «متابعة العملاء» باسمه (قناة «زيارة ميدانية»)'],
        en: ['«Team tracking»: technicians\' and marketers\' locations on Google Maps — who is on shift, who is «live now» and each one\'s last location, plus «Today\'s route» for anyone with its path and stops (shift start, on the way, work started, done, customer visits), and a «Google Maps» button for each location', 'For managers, and any employee given «Team tracking» in «Users & permissions»', 'Technicians and marketers: a «Start / End working day» bar at the top of the panel, with their consent asked the first time. Their location is sent every minute while the system is open on their screen, plus a snapshot with each work order step — nothing is shared off shift. Locations are deleted automatically after 30 days and never written to the activity log', 'A new «Marketer» role: works in the sections the manager chooses like an employee (customers, quotes, and commission on their sales), and records a «Customer visit» with its location, so the customer reaches «Customer follow-up» under their name (channel «Field visit»)']
    },
    {
        version: '3.57.0', date: '2026-11-23',
        ar: ['«العروض والهدايا» ← تقويم المناسبات: مناسبات 2027 جاهزة (الإسراء والمعراج، يوم تولّي السلطان، رمضان، يوم المعلم، العيدان، رأس السنة الهجرية، المولد النبوي، يوم المرأة العُمانية، اليوم الوطني) ويضيف المدير ويعدّل ويحذف', 'تنبيه ⚠️ في لوحة المؤشرات للمديرين قبل كل مناسبة بأسبوع وفي يومها، مع ما جُهّز لها (خصم، هدية، تهنئة) أو «لم يُجهَّز لها عرض بعد»', 'الخصم والهدية والتهنئة لها «أول يوم» مع «آخر يوم»: تُحفظ مسبقاً فتبدأ وحدها في أول يوم وتنتهي وحدها بعد آخر يوم — وزرّا «جهّز عرضاً» و«تهنئة» في التقويم يملآن البطاقة باسم المناسبة وتاريخها'],
        en: ['«Offers & gifts» → occasions calendar: the 2027 occasions ready (Isra & Mi\'raj, the Sultan\'s accession, Ramadan, Teacher\'s Day, both Eids, the Hijri new year, the Prophet\'s birthday, Omani Women\'s Day, the National Day); the manager adds, edits and removes', 'A ⚠️ alert on the managers\' dashboard a week before each occasion and on the day, with what is ready for it (discount, gift, greeting) or «nothing ready yet»', 'The discount, the gift and the greeting have a «first day» besides the «last day»: saved ahead, they start by themselves on the first day and end by themselves after the last — «Prepare an offer» and «Greeting» in the calendar fill the card with the occasion\'s name and date']
    },
    {
        version: '3.56.0', date: '2026-11-22',
        ar: ['«العروض والهدايا» ← تهنئة العملاء في الحاسبات: رسالة تهنئة مع ألعاب نارية بألوان العلم (مثل «كل عام وعُمان بخير»)، يكتب المدير عنوانها ونصها وآخر يوم لها، مع زر «معاينة»', 'تظهر لكل زائر مرة واحدة، وتُغلق بلمسة أو وحدها بعد ثوانٍ، ولا تظهر داخل إطار الموقع، وبلا حركة لمن طلب تقليل الحركة في جهازه'],
        en: ['«Offers & gifts» → greeting customers in the calculators: a greeting with fireworks in the flag\'s colours (e.g. «Happy National Day, Oman»); the manager writes its title, text and last day, with a «Preview» button', 'Shown once per visitor, closed by a tap or by itself after a few seconds, not inside the company site\'s frame, and without motion for those who asked their device for less']
    },
    {
        version: '3.55.0', date: '2026-11-21',
        ar: ['المبالغ لأقرب 100 بيسة في العروض والفواتير والحاسبات: كل بند، والخصومات، والمجموع (مجموع البنود)، والضريبة، والإجمالي — مثل 225.500 — وأسعار الوحدات كما ضبطها المدير', 'عروض بوابات الشتر: المقاس (العرض × الارتفاع وعدد البوابات) يظهر مع بند الشرائح في ملف PDF وصفحة العرض وقائمة العروض ونافذة العرض والفاتورة ومنشئ العروض، لا المساحة وحدها — والعروض السابقة أيضاً', 'حاسبات العملاء تعرض المبالغ بثلاث خانات (225.500)'],
        en: ['Amounts to the nearest 100 baisa in quotes, invoices and calculators: each line, the discounts, the subtotal (the sum of the lines), VAT and the total — e.g. 225.500 — with unit prices as the manager set them', 'Roller-shutter quotes: the size (width × height and number of gates) shows with the slats line in the PDF, the quote page, the quotes list, the quote and invoice windows and the quote builder, not the area alone — older quotes too', 'Customer calculators show amounts with three digits (225.500)']
    },
    {
        version: '3.54.0', date: '2026-11-21',
        ar: ['عند موافقة العميل على عرضه من صفحة العرض يصل إشعار لكل موظف لديه صلاحية «الفواتير» (ويرى هذا العميل)، إضافة للمديرين وصاحب العرض — أول من يتصل ويُصدر الفاتورة تُحتسب له العمولة', '«طلبات العروض» ← نافذة «وافق العميل على العرض»: من وافق ومتى (بتوقيت مسقط)، ومن ينتظر الفاتورة أولاً مع زر «إصدار فاتورة»، ومن صدرت فاتورته ومن أصدرها'],
        en: ['When a customer accepts their quote from its page, every employee with «Invoices» (who may see this customer) is told too, besides the managers and the quote\'s owner — the first to call and issue the invoice gets the commission', '«Quotes» → «The customer accepted the quote»: who accepted and when (Muscat time), those waiting for the invoice first with «Issue invoice», and those invoiced with who issued it']
    },
    {
        version: '3.53.1', date: '2026-11-21',
        ar: ['تذكير العملاء بانتهاء العرض: زر «إرسال» لكل عميل في القائمة، مع تأكيد يذكر اسمه ورقمه، وتتحدث حالة صفه فوراً — لتجربة الرسالة أو للإرسال لعملاء مختارين', 'نفس القواعد: مرة واحدة لكل رقم في كل عرض، ولا تذكير لعرض صدرت له فاتورة أو من عرض آخر'],
        en: ['Offer-ending reminder: a «Send» button on each customer of the list, with a confirmation naming them and their number, and their row updated at once — to try the message or send to chosen customers', 'The same rules: once per number per offer, never for an invoiced quote or another offer']
    },
    {
        version: '3.53.0', date: '2026-11-21',
        ar: ['«العروض والهدايا» ← تذكير العملاء بانتهاء العرض: قائمة بمن حصل على عرض سعر بالخصم أو الهدية الحالية ولم يُصدر له فاتورة، وزر «إرسال التذكير» على واتساب', 'الرسالة: كم يوفّر العرض، وآخر يوم، ورابط عرض السعر للموافقة — مرة لكل رقم في كل عرض، وتُمدَّد صلاحية عرض السعر حتى آخر يوم'],
        en: ['«Offers & gifts» → remind customers the offer ends: a list of those with a quote under the current discount or gift and no invoice, and a «Send the reminder» button on WhatsApp', 'The message: how much the offer saves, the last day, and the quote link to accept — once per number per offer; the quote\'s validity is extended to the last day']
    },
    {
        version: '3.52.5', date: '2026-11-21',
        ar: ['عند فشل إرسال قالب واتساب يُذكر رقم القالب في سطر الحالة (مثل «فشل 1/4: قالب 3366: …») — في تنبيهات الحاسبات والفواتير وأوامر العمل والتقييم ورمز التحقق، فيُعرف من MazBot أي قالب رُفض ولماذا'],
        en: ['When a WhatsApp template fails, its number is in the status line (e.g. «failed 1/4: template 3366: …») — in the calculator alerts, invoices, work orders, ratings and the verification code — so MazBot shows which template was refused and why']
    },
    {
        version: '3.52.4', date: '2026-11-21',
        ar: ['رمز التحقق في الحاسبات: يُرسل الرمز أيضاً لزر «نسخ الرمز» في قالب المصادقة كما تشترط Meta — كان الإرسال يُرفض بخطأ (#131008)'],
        en: ['The calculators\' verification code: the code is also sent to the Authentication template\'s «Copy code» button, as Meta requires — sends were refused with (#131008)']
    },
    {
        version: '3.52.3', date: '2026-11-21',
        ar: ['«الربط» ← رمز التحقق في الحاسبات: عدد الرموز المرسلة والمؤكدة والفاشلة في آخر 24 ساعة، وسبب آخر فشل في الإرسال كما ذكره MazBot'],
        en: ['«Integrations» → the calculators\' verification code: codes sent, confirmed and failed in the last 24 hours, and MazBot\'s reason for the latest failed send']
    },
    {
        version: '3.52.2', date: '2026-11-21',
        ar: ['«الربط»: زر «فحص الدخول لحسابات MazBot» يوضح لكل حساب (الرئيسي والقوالب) هل يعمل، وما المتغير الناقص أو الخطأ', 'رسالة فشل الدخول تذكر الحساب وسبب رفض MazBot، والمسافات أو علامات التنصيص حول القيم في متغيرات البيئة لا تُفشل الدخول'],
        en: ['«Integrations»: a «Check the MazBot accounts sign-in» button says for each account (main and templates) whether it works, and which variable is missing or what is wrong', 'A failed sign-in names the account and MazBot\'s reason, and spaces or quotes around values in the environment variables no longer break the sign-in']
    },
    {
        version: '3.52.1', date: '2026-11-20',
        ar: ['طلب التقييم: إن فشل إرساله (قالب لم يُعتمد بعد، أو عطل في MazBot) يُعاد بعد 6 ساعات، حتى 3 محاولات خلال الأيام الثلاثة — وكل محاولة مكتوبة في سجل أمر العمل'],
        en: ['Rating request: a failed send (template not approved yet, or MazBot down) is tried again 6 hours later, up to 3 attempts within the 3 days — each attempt is written in the work order log']
    },
    {
        version: '3.52.0', date: '2026-11-20',
        ar: ['تقييم الخدمة على واتساب: في اليوم التالي لاكتمال أمر العمل (من 10 صباحاً) يصل العميل «كيف كانت خدمتنا؟» بأزرار من 5 ممتاز إلى 1 ضعيف', 'تقييم 4–5: شكر مع رابط التقييم على Google؛ تقييم 1–3: اعتذار وسؤال عن السبب، وإشعار فوري للمديرين، وتُحفظ ملاحظة العميل', 'التقييم والملاحظة في سجل أمر العمل وسجل العميل، وملخص آخر 30 يوماً في «الربط»'],
        en: ['Service rating on WhatsApp: the day after a work order is done (from 10 am) the customer gets «How was our service?» with buttons from 5 Excellent to 1 Poor', 'A 4–5 rating is thanked with the Google review link; 1–3 gets an apology asking why, the managers are told at once, and the customer\'s comment is kept', 'The rating and comment are in the work order and customer logs, with a 30-day summary in «Integrations»']
    },
    {
        version: '3.51.0', date: '2026-11-20',
        ar: ['اسم الشركة «ردما للبوابات الإلكترونية» في كل النظام: ملفات PDF، صفحات تتبع الطلب وعرض السعر، ردود واتساب، والمساعد الذكي', 'يُغيَّر تلقائياً إن كان الاسم المحفوظ «رادما» أو الاسم الافتراضي القديم؛ ويبقى قابلاً للتعديل من الإعدادات'],
        en: ['The company name «Radma Electronic Gates» across the system: PDFs, the order tracking and quote pages, WhatsApp replies and the assistant', 'Renamed by itself where the saved name was «Radma» or the old default; still editable in the settings']
    },
    {
        version: '3.50.5', date: '2026-11-20',
        ar: ['رد «تتبع طلبي» على واتساب أوضح: لكل فاتورة أو طلب أو عرض سطر للعنوان، وسطر للمبلغ (والمتبقي للفاتورة)، والرابط في سطر مستقل، وسطر فارغ بين كل واحد والآخر'],
        en: ['The «Track my order» WhatsApp reply is clearer: for each invoice, order or quote a title line, an amount line (and the balance for an invoice), the link on a line of its own, and an empty line between items']
    },
    {
        version: '3.50.4', date: '2026-11-20',
        ar: ['الأيقونات تظهر فوراً: صارت من النظام نفسه بدل موقع خارجي، والأيقونات المستخدمة فقط (13 كيلوبايت بدل نحو 280)، في اللوحة وحاسبات العملاء', 'لوحة المؤشرات: المبالغ بثلاث خانات عشرية مثل باقي النظام'],
        en: ['Icons show at once: they now come from the system itself instead of an outside site, only the icons used (13 KB instead of about 280), in the panel and the customer calculators', 'Dashboard: amounts with three decimals like the rest of the system']
    },
    {
        version: '3.50.3', date: '2026-11-20',
        ar: ['سرعة: كشف العمولات يفتح أسرع بعدة مرات مع كثرة الفواتير، ولوحة المؤشرات وتقرير الموظفين أخف على الخادم', 'حاسبات العملاء تظهر أسرع: الأيقونات تُحمَّل بجانب الصفحة بدل أن تؤخرها', 'حماية: حد لعدد طلبات صفحات «تتبع طلبي» و«عرض السعر» من نفس العنوان'],
        en: ['Speed: the commissions statement opens several times faster with many invoices, and the dashboard and the team report are lighter on the server', 'The customer calculators show sooner: the icons load beside the page instead of holding it back', 'Protection: a limit on requests to the «Track my order» and «Quote» pages from one address']
    },
    {
        version: '3.50.2', date: '2026-11-20',
        ar: ['المبالغ بثلاث خانات عشرية في كل مكان: ملفات PDF للفواتير وعروض الأسعار، لوحة النظام، إشعارات الجوال، التقرير الأسبوعي، سجل العميل وردود المساعد'],
        en: ['Amounts with three decimals everywhere: invoice and quote PDFs, the panel, phone notifications, the weekly report, the customer log and the assistant replies']
    },
    {
        version: '3.50.1', date: '2026-11-20',
        ar: ['مراجعة للأخطاء: رابط عرض سعر أو فاتورة بمفتاح خاطئ يحتوي حروفاً غير لاتينية كان يُظهر «خطأ في الخادم» بدل «غير موجود»', 'رد «إيقاف الإشعارات»: كلمة stop توقف الإشعارات فقط إذا كانت الرسالة كلها، لا إذا وردت داخل جملة', 'رسائل واتساب للعملاء (الفاتورة، الدفعة، المتبقي، عرض السعر) تكتب المبالغ بثلاث خانات عشرية مثل صفحات التتبع'],
        en: ['Bug review: a quote or invoice link with a wrong key holding non-Latin characters showed «server error» instead of «not found»', '«Stop notifications»: the word stop mutes only when it is the whole message, not inside a sentence', 'Customer WhatsApp messages (invoice, payment, balance, quote) write amounts with three decimals, like the tracking pages']
    },
    {
        version: '3.50.0', date: '2026-11-19',
        ar: ['حاسبات العملاء: رمز تحقق من 4 أرقام يصل العميل على واتساب (قالب MazBot المعتمد) ويكتبه في الحاسبة قبل إرسال الطلب', 'مرة كل 30 يوماً لكل رقم؛ يُفعَّل من «الربط» بعد اعتماد القالب (متوقف افتراضياً)'],
        en: ['Customer calculators: a 4-digit verification code reaches the customer on WhatsApp (the approved MazBot template) and is typed in the calculator before the request is sent', 'Once every 30 days per number; switched on from «Integrations» once the template is approved (off by default)']
    },
    {
        version: '3.49.0', date: '2026-11-19',
        ar: ['«عرض السعر جاهز»: إرسال العرض للعميل من رقم الشركة مع رابط صفحة المراجعة والموافقة — من نافذة العرض، أو مباشرة بعد حفظ عرض جديد', 'بعد الإرسال تصبح حالة العرض «تم التواصل»، ويظهر سجل الإرسال في نافذة العرض'],
        en: ['«Quote ready»: send the quote to the customer from the company number with the link to its review and acceptance page — from the quote window, or right after saving a new quote', 'After sending, the quote becomes «contacted», and the send log shows in the quote window']
    },
    {
        version: '3.48.0', date: '2026-11-19',
        ar: ['«عرض السعر»: صفحة خاصة للعميل يراجع فيها البنود والمبالغ والشروط ويضغط «أوافق على العرض» — فيصبح العرض مقبولاً ويصلك إشعار لإصدار الفاتورة', 'في نافذة العرض: «صفحة العرض للعميل» و«نسخ رابط العرض» و«إرسال الرابط من جوالي»', 'رد «تتبع» يرسل رابط صفحة العرض بدل ملف PDF'],
        en: ['«Quote page»: a private page where the customer reviews the lines, amounts and terms and presses «I accept the quote» — the quote becomes accepted and you are notified to issue the invoice', 'In the quote window: «Customer quote page», «Copy the quote link» and «Send the link from my phone»', 'The «Track» reply sends the quote page link instead of the PDF']
    },
    {
        version: '3.47.3', date: '2026-11-19',
        ar: ['«تتبع» يعرض أيضاً عروض الأسعار التي لم تتحول لفاتورة (آخر 90 يوماً) مع رابط PDF العرض وصلاحيته', '«تتبع» يبحث برقم العميل الثاني المسجل في ملفه', 'سجل رسائل حساب القوالب يكتب النتيجة الفعلية (وُجدت طلبات / لا طلبات) ونص الرد المرسل'],
        en: ['«Track» also lists quotes not invoiced yet (last 90 days) with the quote PDF link and its validity', '«Track» also searches the customer\'s second number on their record', 'The templates account log records the actual result (orders found / none) and the reply text sent']
    },
    {
        version: '3.47.2', date: '2026-11-19',
        ar: ['Webhook حساب القوالب: السرّ في متغيرات البيئة يُقبل ولو لُصق بمسافات أو علامات تنصيص', '«توقيع غير صحيح» يوضح السبب: لا ترويسة توقيع من MazBot، أو السرّ لا يطابق سرّ هذا الرابط — مع ترويسات الطلب للتشخيص'],
        en: ['Templates account webhook: the secret in the environment is accepted even when pasted with spaces or quotes', '«Bad signature» now says why: no signature header from MazBot, or the secret does not match this webhook — with the request headers to diagnose']
    },
    {
        version: '3.47.1', date: '2026-11-19',
        ar: ['تبويب «الربط»: قسم جديد لرسائل حساب القوالب — رابط الـWebhook، وكل رسالة وما حدث لها (أوقف الإشعارات، طلب التتبع، تجاهل، توقيع غير صحيح، أو لم يصل الرد وسببه)', 'سجل الرسائل الواردة يحفظ آخر 100 لكل حساب على حدة'],
        en: ['«Integrations» tab: a new section for the templates account messages — its webhook link, and each message with what happened (notices muted, tracking requested, ignored, bad signature, or the reply did not arrive and why)', 'The incoming messages log keeps the latest 100 for each account separately']
    },
    {
        version: '3.47.0', date: '2026-11-19',
        ar: ['إشعارات أوامر العمل للعميل على واتساب مع رابط «تتبع طلبي»: موعد التركيب، الفني في الطريق، بدء العمل، اكتمال العمل والمتبقي', 'زر «في الطريق» للفني في بطاقة أمر العمل', 'العميل يوقف الإشعارات 48 ساعة بزر في الرسالة، ويكتب «تتبع» ليصله رابط طلباته', 'أمر العمل بلا فاتورة له صفحة تتبع خاصة به'],
        en: ['Work order notices to the customer on WhatsApp with the «Track my order» link: the appointment, technician on the way, work started, work done and the balance', 'An «On the way» button for the technician on the work order card', 'The customer mutes notices for 48 hours with a button in the message, and writes «تتبع» to get their order links', 'A work order without an invoice has its own tracking page']
    },
    {
        version: '3.46.0', date: '2026-11-19',
        ar: ['«تتبع طلبي»: صفحة خاصة لكل عميل تعرض مراحل طلبه (عرض السعر، الفاتورة، الدفع، موعد التركيب والفني، التنفيذ، الاكتمال) والمبالغ والمتبقي والفاتورة PDF — بلا تسجيل دخول', 'رسائل واتساب للعميل ترسل رابط صفحة التتبع، وفي الفاتورة زر «صفحة التتبع» و«نسخ رابط التتبع»'],
        en: ['«Track my order»: a private page for each customer showing the steps of their order (quote, invoice, payment, installation appointment and technician, work, done), the amounts, the balance and the invoice PDF — no sign-in', 'WhatsApp messages to the customer send the tracking page link; the invoice has «Tracking page» and «Copy the tracking link»']
    },
    {
        version: '3.45.1', date: '2026-11-19',
        ar: ['حساب MazBot مستقل للقوالب المعتمدة: قوالب الحاسبات لأرقام المبيعات وقوالب العملاء (الفاتورة والدفعة والتذكير) تُرسل منه، ويبقى الحساب الأساسي للرسائل الواردة والمساعد والردود', 'حالة الحسابين في تبويب «الربط»'],
        en: ['A MazBot account of its own for approved templates: the calculators\' templates to the sales numbers and the customer templates (invoice, payment, reminder) go from it, and the main account stays for incoming messages, the assistant and replies', 'Both accounts\' status in the «Integrations» tab']
    },
    {
        version: '3.45.0', date: '2026-11-17',
        ar: ['واتساب للعميل من رقم الشركة: إرسال الفاتورة، وتأكيد كل دفعة، وتذكير بالمتبقي — مع الإجمالي والمدفوع والمتبقي ورابط PDF', 'بعد إصدار الفاتورة أو تسجيل دفعة يسألك النظام: إرسال للعميل الآن؟', 'الفني يرسل فاتورة أمر عمله أو فاتورة الخدمة من رقم الشركة', 'كل إرسال يُسجَّل في الفاتورة وفي سجل العميل، وزر «واتساب من جوالي» يبقى احتياطاً'],
        en: ['WhatsApp to the customer from the company number: the invoice, a confirmation of each payment, and a reminder of the balance — with the total, paid, balance and the PDF link', 'After issuing an invoice or recording a payment you are asked: send to the customer now?', 'The technician sends their work order\'s invoice or the service invoice from the company number', 'Every send is logged on the invoice and in the customer\'s file; «WhatsApp from my phone» stays as a fallback']
    },
    {
        version: '3.44.0', date: '2026-11-17',
        ar: ['«فاتورة خدمة منفصلة»: عند إضافة خدمة على أمر عمل له فاتورة، يختار الفني إضافتها إلى الفاتورة أو إصدار فاتورة مستقلة بالخدمة وحدها وملف PDF يرسله للعميل — والعمولة له في الحالتين', 'العمولات: دفعة سُجّلت متأخرة بتاريخ شهر أُغلق كشفه تُحتسب في أول شهر مفتوح ولا تضيع'],
        en: ['«Separate service invoice»: when adding a service to a work order that has an invoice, the technician chooses to add it to that invoice or issue an invoice of its own with the service alone and a PDF for the customer — the commission is theirs either way', 'Commissions: a payment recorded late, dated in a month already closed, counts in the first open month instead of being lost']
    },
    {
        version: '3.43.4', date: '2026-11-17',
        ar: ['العهدة: الموظف الذي حددت له حداً أدنى خاصاً يظهر له التحذير حتى قبل أول عملية في دفتره', 'العمولات وأداء الموظفين: أمر العمل المكتمل على فاتورة أُلغيت لا يُحسب ضمن الأعمال المنجزة'],
        en: ['Petty cash: an employee given a minimum of their own is warned even before the first entry in their book', 'Commissions and staff performance: a completed work order on a cancelled invoice no longer counts as a job done']
    },
    {
        version: '3.43.3', date: '2026-11-17',
        ar: ['تحذير الحد الأدنى للعهدة لا يظهر لموظف لم يستخدم العهدة أبداً', 'لكل موظف حده الخاص أو «بلا تنبيه» (0) من عمود «الحد الأدنى» في جدول العهد'],
        en: ['The petty cash minimum warning no longer shows for an employee who never used petty cash', 'Each employee can have a limit of their own, or «No alert» (0), from the «Minimum» column of the petty cash table']
    },
    {
        version: '3.43.2', date: '2026-11-17',
        ar: ['العمولات: عربون مؤرخ قبل إصدار الفاتورة يُحتسب في شهر الإصدار، لا في شهر سابق قد يكون أُغلق'],
        en: ['Commissions: a deposit dated before the invoice was issued counts in the month of issue, not in an earlier month that may already be closed']
    },
    {
        version: '3.43.1', date: '2026-11-17',
        ar: ['العهدة تتحدث تلقائياً: عند تأكيد الإرجاع أو إعطاء مبلغ أو أي عملية من جوال آخر يتغير الرصيد والدفتر دون الخروج من التبويب', 'التحديث فوري مع إشعار العهدة، وعند الرجوع إلى التطبيق، وكل 20 ثانية والتبويب مفتوح'],
        en: ['Petty cash refreshes by itself: when a return is confirmed, money is given or any entry is made on another phone, the balance and the book change without leaving the tab', 'At once with a petty cash notification, when you come back to the app, and every 20 seconds while the tab is open']
    },
    {
        version: '3.43.0', date: '2026-11-17',
        ar: ['«تسليم للمكتب» أصبح «إرجاع مبلغ للمكتب»، ولا يُخصم من الرصيد حتى يؤكد المدير أنه استلم المبلغ («استلمته» أو «لم أستلمه» بسبب)', 'زر جديد «استلمت مبلغ»: يسجّل الموظف مبلغاً استلمه (ممن؟) فيُضاف إلى عهدته فوراً، ويصل إشعار للإدارة'],
        en: ['«Return to office» is now «Return money to the office», and it is deducted only once the manager confirms receiving the money («Received» or «Not received» with a reason)', 'A new «I received money» button: the employee records money received (from whom?) and it is added to their petty cash at once; the office is notified']
    },
    {
        version: '3.42.1', date: '2026-11-17',
        ar: ['النسخة الاحتياطية (Excel) تشمل دفاتر العهدة وطلبات المبالغ وصور الإيصالات، وتُستعاد كاملة', 'إذا كبرت النسخة على البريد تُرسل بلا صور الإيصالات (تبقى في النسخ اليومية على الخادم)'],
        en: ['The backup (Excel) includes the petty cash books, money requests and receipt photos, and restores them in full', 'If the backup is too big for email it is sent without the receipt photos (they stay in the daily backups on the server)']
    },
    {
        version: '3.42.0', date: '2026-11-17',
        ar: ['«العهدة والمصروفات»: لكل موظف وفني دفتر عهدة — يستلم مبلغاً ويصرف منه (بترول، أكل، أدوات، قطع…) مع صورة الإيصال، فيتناقص الرصيد', '«طلب مبلغ»: يطلب الفني مبلغاً فيوافق المدير (بالمبلغ نفسه أو غيره) أو يرفض، ويصله إشعار بالرد', 'الإدارة: إشعار مع كل صرف، وإشعار وتنبيه أعلى اللوحة إذا قلّ الرصيد عن الحد الأدنى (عام أو لكل موظف)', 'العمليات لا تُعدَّل؛ المدير يلغي العملية بسبب وتبقى في الدفتر مشطوبة'],
        en: ['«Petty cash»: every employee and technician has a cash book — they receive an amount and spend from it (petrol, food, tools, parts…) with a receipt photo, and the balance goes down', '«Request money»: the technician asks for an amount; the manager approves it (the same or another amount) or declines, and the technician is notified', 'Managers: a notification with each expense, and a notification and a warning at the top of the panel when a balance drops below the minimum (general or per employee)', 'Entries are never edited; a manager cancels one with a reason and it stays in the book, struck through']
    },
    {
        version: '3.41.0', date: '2026-11-17',
        ar: ['«فاتورة خدمة لعميل»: الفني يصدر فاتورة خدمات لعميل جديد أو موجود دون أمر عمل مسبق (يُضاف العميل إلى السجل ويُنشأ أمر عمل «خدمة» باسمه)', 'أكثر من خدمة في الفاتورة الواحدة، و«اكتمل العمل الآن» يسجّل تاريخ الفاتورة والعمولة مباشرة', 'مربع «وصف الخدمة» في عرض السعر بعرض السطر كاملاً', 'النوافذ على الجوال: لا تكبير عند لمس الحقول، والكمية والسعر في صف واحد، وأزرار أمر العمل منظمة، وملاحظة «اكتمل» بعدة أسطر'],
        en: ['«Service invoice for a customer»: the technician issues a service invoice for a new or known customer without a prior work order (the customer is added to the records and a «Service» work order is created in their name)', 'Several services on one invoice; «The work is done now» records the invoice date and the commission at once', 'The «Service description» box in a quote spans the whole line', 'Windows on a phone: no zoom when a field is tapped, quantity and price on one row, tidy work order buttons, and a multi-line «Done» note']
    },
    {
        version: '3.40.0', date: '2026-11-16',
        ar: ['بند «خدمة» بوصفها وسعرها: يضيفه الموظفون والإدارة في عرض السعر، والفني من أمر العمل وهو عند العميل', 'خدمة الفني تُضاف إلى فاتورة أمر العمل (أو تُصدر لها فاتورة جديدة لزيارة الصيانة) ويُفتح ملف PDF ويُرسل للعميل على واتساب', 'عمولة الخدمة للفني بنسبة التركيب نفسها، ولا تدخل في مبيعات موظف المبيعات', 'كل خدمة تُسجَّل في سجل أمر العمل وسجل النشاط، ويصل إشعار للمديرين بسعرها'],
        en: ['A «Service» line with its description and price: staff and managers add it in a quote, the technician from the work order on site', 'The technician\'s service goes on the work order\'s invoice (or a new invoice for a maintenance visit); the PDF opens and can be sent to the customer on WhatsApp', 'The service commission is the technician\'s, at the same % as installation, and is not part of the salesperson\'s sales', 'Each service is recorded in the work order log and the activity log, and the managers are notified of its price']
    },
    {
        version: '3.39.0', date: '2026-11-16',
        ar: ['الفاتورة لها تاريخان: «تاريخ الإصدار» يوم تحويل العرض إلى فاتورة، و«تاريخ الفاتورة» يوم اكتمال العمل', '«تاريخ الفاتورة» يُسجَّل تلقائياً عندما ينهي الفني أو الإدارة آخر أمر عمل للفاتورة، ويمكن تعديله يدوياً', 'التاريخان يظهران في قائمة الفواتير وفي الفاتورة وملف PDF'],
        en: ['An invoice has two dates: «Issue date» when the quote became an invoice, and «Invoice date» when the work was completed', '«Invoice date» is set automatically when the technician or the office finishes the invoice\'s last work order, and can be edited by hand', 'Both dates show in the invoices list, the invoice and its PDF']
    },
    {
        version: '3.38.0', date: '2026-11-16',
        ar: ['مبلغ كل بند = الكمية الظاهرة × سعر الوحدة (لا فرق بيسة عند المراجعة بالآلة الحاسبة)', 'فاتورة شراء بتاريخ أقدم من آخر فاتورة تُسجَّل ولا تغيّر سعر الشراء الحالي', 'العرض الترويجي بلا أجزاء محددة يشمل البضاعة فقط، والتركيب والتوصيل فقط إذا اختارهما المدير', 'المدير يقرر هل يكتب الموظفون «بنوداً حرة» بسعر يدوي، ويرى عددها على العرض', 'المساعد الذكي يقارن الخيارات بالأسعار بعد العرض الترويجي', 'حاسبة التكلفة والربح تبيّن أن الربح غير مكتمل (≤) عند غياب تكلفة بند'],
        en: ['Each line amount = the quantity shown × the unit price (no baisa difference when checked by calculator)', 'A purchase invoice dated before the newest one is recorded without changing the current purchase price', 'A promotion with no parts chosen covers the goods only; installation and delivery only when the manager ticks them', 'The manager decides whether staff may add «free lines» priced by hand, and sees how many a quote has', 'The AI assistant compares options at the prices after the promotion', 'The cost & profit calculator shows the profit as incomplete (≤) when an item has no cost']
    },
    {
        version: '3.37.0', date: '2026-11-16',
        ar: ['إشعارات التحديث 🔔: يرسل المدير إشعاراً عاماً، أو «تحديث متاح»، أو تحديثاً إجبارياً، أو إيقافاً مؤقتاً للتطبيق — ويصل إشعاراً على الجوال', 'التطبيق يعرف وحده أن إصداراً جديداً متاح ويعرض زر «حدّث الآن»', 'صفحة «الإصدارات»: رقم الإصدار الحالي وما الجديد في كل إصدار', 'عرض السعر من ملف العميل متاح أيضاً لمن لديه قسم «متابعة العملاء» فقط'],
        en: ['Update notices 🔔: the manager sends a general notice, «update available», a forced update or a temporary stop of the app — also as a phone notification', 'The app detects a new version by itself and shows «Update now»', '«Versions» page: the current version and what is new in each one', 'Viewing a quote from a customer file also works for staff with only the «Customer Follow-up» section']
    },
    {
        version: '3.36.2', date: '2026-11-16',
        ar: ['عرض السعر من ملف العميل يظهر فوق الملف', 'عرض السعر مضبوط على شاشة الجوال: كل بند في بطاقة'],
        en: ['A quote opened from a customer file now shows on top of it', 'The quote view fits a phone screen: each item is a card']
    },
    {
        version: '3.36.1', date: '2026-11-16',
        ar: ['حاسبة التسعير تطابق أسعار النظام: الضريبة تُضاف مرة واحدة على البيع (ضريبة المشتريات تُسترد)'],
        en: ['The pricing calculator matches the system prices: VAT is added once, on the sale (purchase VAT is reclaimed)']
    },
    {
        version: '3.36.0', date: '2026-11-16',
        ar: ['رقم تسلسلي ثابت لكل عميل (C-0012) وأعمدة جديدة في قائمة العملاء', 'البحث في طلبات العروض باسم العميل أو رقم الجوال أو رقم العرض', 'زر «عرض» يفتح عرض السعر على الشاشة دون تحميل PDF'],
        en: ['A fixed number for each customer (C-0012) and new columns in the customers list', 'Search quote requests by customer name, mobile or quote number', 'The «View» button opens a quote on screen without downloading the PDF']
    },
    {
        version: '3.35.0', date: '2026-11-16',
        ar: ['الإنجليزية: رسائل الخادم والتحذيرات وتشخيص الربط', 'اختيار اللغة من صفحة الدخول يبقى بعد الدخول'],
        en: ['English: server messages, warnings and link diagnostics', 'The language chosen on the sign-in page is kept after sign-in']
    },
    {
        version: '3.34.1', date: '2026-11-15',
        ar: ['القائمة الجانبية تختفي على الجوال بالإنجليزية'],
        en: ['The side menu hides on a phone in English']
    },
    {
        version: '3.34.0', date: '2026-11-15',
        ar: ['الإنجليزية: النصوص داخل الأقسام (القوائم والبطاقات والإحصائيات والنوافذ)'],
        en: ['English: the texts inside the sections (lists, cards, statistics, windows)']
    },
    {
        version: '3.33.0', date: '2026-11-15',
        ar: ['اللغة الإنجليزية للوحة التحكم (زر EN)', 'الاسم «ردما للبوابات الإلكترونية» بجانب الشعار'],
        en: ['English for the admin panel (EN button)', 'The name «Radma Electronic Gates» beside the logo']
    }
];
