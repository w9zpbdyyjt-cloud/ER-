# MA CONTROL CENTER

لوحة تحكم ويب + بوت Discord لإدارة السيرفرات. Node.js و discord.js و Express و Supabase.
*(English summary at the end.)*

## التشغيل

**المتطلبات:** Node.js 20 أو أحدث، حساب Discord، مشروع Supabase.

### 1. Supabase
1. أنشئ مشروعاً جديداً.
2. افتح **SQL Editor** والصق محتوى `supabase/schema.sql` ثم شغّله (إعادة تشغيله آمنة).
3. من **Project Settings → API** انسخ رابط المشروع ومفتاح **secret / service_role** (ليس `anon`).

### 2. تطبيق Discord
من https://discord.com/developers/applications:
1. **New Application**، وانسخ **Application ID** و **Client Secret** (من OAuth2).
2. من **Bot**: انسخ التوكن، وفعّل **Server Members Intent** و **Message Content Intent**.
3. من **OAuth2 → Redirects** أضف: `http://localhost:3000/auth/callback` (أو رابط موقعك متبوعاً بـ `/auth/callback`).

### 3. التشغيل
```bash
npm install --omit=dev
cp .env.example .env    # ثم عبّئ القيم
npm start
```
افتح `BASE_URL`، سجّل الدخول، ثم اضغط **أضف البوت** بجانب سيرفرك.

> **مهم:** بعد إضافة البوت، اسحب رتبته في إعدادات السيرفر **فوق** الرتب التي تريده أن يديرها.

## أول إعداد من اللوحة
| المطلوب | المكان |
|---|---|
| قناة السجلات | الإعدادات |
| التذاكر: التصنيفات، رتب الدعم، نشر اللوحة | التذاكر |
| التقديمات: إنشاء نموذج ثم «نشر» | التقديمات |
| قناة الاقتراحات | الاقتراحات |
| الترحيب والمغادرة | الترحيب والمغادرة |
| الحماية (معطلة افتراضياً) | الحماية |

## أوامر البوت
`/help` `/ping` `/warn` `/warnings` `/unwarn` `/ban` `/unban` `/kick` `/mute` `/unmute`
`/role give|take|create|delete` `/channel create|lock|unlock|slowmode` `/ticket panel|claim|close|reopen`
`/apply` `/suggest` `/suggestion` `/rank` `/leaderboard` `/points` `/rate` `/setlog`

`/unban`: اختر المستخدم أو الصق معرّفه في خانة العضو. قائمة المحظورين متاحة أيضاً في صفحة الأعضاء.

## الصلاحيات والأمان
- دخول لوحة السيرفر يتطلب **إدارة السيرفر**، ويُفحص من Discord عند كل طلب.
- كل إجراء يتطلب صلاحيته (حظر، طرد، إدارة الرتب...) مع احترام ترتيب الرتب، من البوت والموقع معاً.
- لا يمكن لأحد منح صلاحية لا يملكها. صفحة السجلات تتطلب **عرض سجل التدقيق**.
- لا توجد مفاتيح في الكود. لا ترفع `.env` إلى Git.
- الجداول محمية بـ RLS ولا يصلها إلا الخادم. توكن OAuth لا يُخزَّن.

## النشر
أي استضافة تشغّل Node بشكل دائم (VPS أو Railway أو Render). لا تصلح الاستضافة عديمة الخادم لأن البوت يحتاج اتصالاً مستمراً.
استخدم `BASE_URL` يبدأ بـ `https://` واضبط `TRUST_PROXY=1` خلف البروكسي. شغّل **نسخة واحدة فقط**.

## هيكل المشروع
```
src/index.js          نقطة التشغيل
src/config.js         متغيرات البيئة
src/errors.js         معالجة الأخطاء
src/settings.js       إعدادات كل سيرفر والتحقق منها
src/services/         المنطق المشترك بين البوت والموقع
src/bot/              الأوامر والأزرار والقوائم والأحداث
src/web/              OAuth2 وواجهة API
public/               الواجهة (عربي/إنجليزي)
supabase/schema.sql   قاعدة البيانات
test/                 الاختبارات
```
لإضافة ميزة: منطقها في `services/`، ثم أمر في `bot/commands.js`، ومسار في `web/api.js`، وصفحة في `public/pages.js`.

## الاختبارات
```bash
npm install
npm test                                  # البوت + API فوق PostgreSQL و PostgREST حقيقيين
bash test/run.sh python3 test/ui.py       # الواجهة في Chrome (يتطلب Playwright)
```
تحتاج Linux مع PostgreSQL و[PostgREST](https://github.com/PostgREST/postgrest/releases) (`POSTGREST=/path/to/postgrest`).

**حدود الاختبار:** Discord في الاختبارات **محاكى** (`test/mock-discord.js`) وقاعدة البيانات PostgreSQL محلية وليست مشروع Supabase. المحاكي لا يفرض صلاحيات Discord ولا حدود المعدل، لذا جرّب على سيرفر تجريبي قبل السيرفر الحقيقي.

## قائمة تحقق على Discord الحقيقي
- [ ] تسجيل الدخول وظهور السيرفرات
- [ ] صفحة «حالة البوت»: كل الصلاحيات خضراء
- [ ] `/ping` و `/help`
- [ ] فتح تذكرة، استلامها، إغلاقها، إعادة فتحها، ووصول رسالة التقييم
- [ ] تقديم طلب بأكثر من 5 أسئلة ثم قبوله
- [ ] اقتراح والتصويت عليه
- [ ] تحذير وإسكات وطرد وحظر لحساب تجريبي
- [ ] دخول وخروج عضو (رسالة الترحيب)
- [ ] رسالة تحتوي رابطاً بعد تفعيل منع الروابط

## حل المشاكل
| العَرَض | الحل |
|---|---|
| `disallowed intents` | فعّل الـ Intents في صفحة Bot |
| `Cannot reach the database` | شغّل `schema.sql` وتأكد من المفتاح |
| `redirect_uri` غير صالح | طابق الرابط مع `BASE_URL` + `/auth/callback` |
| «البوت لا يملك الصلاحية» | ارفع رتبة البوت |
| «طلب مرفوض» عند الحفظ | افتح اللوحة من نفس رابط `BASE_URL` |

## English summary
Run `supabase/schema.sql`, create a Discord application (enable Server Members and Message Content intents, add `BASE_URL/auth/callback` as redirect), copy `.env.example` to `.env`, then `npm install --omit=dev && npm start`. Tests run against a **simulated** Discord and a local PostgreSQL, so verify on a test server before production.
