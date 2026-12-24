# إضافة "قائمة الموظفين" على ms-rate

شاشة جديدة في قائمة **Team ← Staff list**: موظفين كل فرع (الاسم، الرقم، الجنسية، النوع، الوظيفة) مع فلاتر وإكسل وطباعة.

## كيف تشتغل بدون كود ms-rate
`worker.js` يترفع على مشروع `ms-rate` كـ `_worker.js`، وكل طلب يروح كما هو للنسخة الشغّالة اليوم من ms-rate
(`edf44739.ms-rate.pages.dev`)، فالموقع يشتغل نفس ما هو. الإضافة بس:
1. تضيف سطر "Staff list" في قائمة Team داخل `ms.js` (لو تغيّر ms.js وما ركب التعديل، ينعرض ms.js بدون تغيير).
2. تعرض `/staffinfo.html` و `/api/x/staffinfo` للي ms-rate نفسه يقول إنه داخل كـ Admin أو عنده صلاحية HR.

## الأوامر
```
node build.mjs     # يبني dist/_worker.js
```
رفع تجربة (ما يأثر على الموقع): فرع `staff-test` ← https://staff-test.ms-rate.pages.dev
الرفع النهائي: نفس الملف على الفرع `main`.
الرجوع: في Cloudflare ← ms-rate ← Deployments ← نسخة edf44739 ← Rollback.

## الحالة
- 2026-12-20: انرفعت على الموقع الأساسي (آخر نسخة de3ec933). النسخة القديمة اللي تتمرر لها الطلبات: edf44739.
- الرجوع: Cloudflare ← Workers & Pages ← ms-rate ← Deployments ← edf44739 ← Rollback to this deployment.
