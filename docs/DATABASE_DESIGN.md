# تصميم قاعدة البيانات — Vineland Clinical Suite

## لماذا SQLite؟

| المعيار | SQLite (المختار) | خادم (PostgreSQL/MySQL) | ملفات JSON |
|---|---|---|---|
| أخصائي واحد / جهاز واحد | ✅ مثالي | ❌ زائد عن الحاجة | ⚠️ هش |
| بلا خادم وبلا إنترنت | ✅ | ❌ يتطلب تشغيل خادم | ✅ |
| استعلامات وتحليلات | ✅ SQL كامل | ✅ | ❌ يدوي |
| نسخ احتياطي/نقل | ✅ ملف واحد | ⚠️ أصعب | ✅ |
| تشفير على القرص | ✅ (طبقة AES) | ⚠️ إعداد إضافي | ⚠️ |

الخلاصة: لاستخدام عيادي فردي محلي، **SQLite** هو الخيار الأمثل. التطبيق يخزّن قاعدة SQLite كاملة ثم يشفّرها بالكامل (AES‑256‑GCM) قبل كتابتها على القرص، والمفتاح مشتق من كلمة مرور الأخصائي عبر `scrypt`.

> إذا تحوّل الاستخدام مستقبلاً إلى عيادة متعددة المستخدمين على شبكة، يُرحَّل التصميم نفسه إلى PostgreSQL بتغييرات محدودة (نفس الجداول).

---

## المخطّط (Schema)

### `app_user` — حساب الأخصائي
| الحقل | النوع | ملاحظات |
|---|---|---|
| id | INTEGER PK | |
| username | TEXT | اسم الأخصائي |
| created_at | TEXT | |

> كلمة المرور لا تُخزَّن إطلاقاً. يُحفظ فقط «ملح» ومتحقّق مشفّر في `vineland.meta.json` للتأكد من صحة كلمة المرور.

### `patient` — المراجعون
| الحقل | النوع | ملاحظات |
|---|---|---|
| id | INTEGER PK | |
| full_name | TEXT NOT NULL | الاسم الكامل |
| national_id | TEXT | رقم الهوية |
| gender | TEXT | ذكر/أنثى |
| dob | TEXT | تاريخ الميلاد (ISO) |
| guardian_name | TEXT | ولي الأمر |
| contact | TEXT | رقم التواصل |
| diagnosis | TEXT | التشخيص/الفئة |
| notes | TEXT | ملاحظات |
| created_at, updated_at | TEXT | |

### `assessment_session` — جلسات التقييم
تجمع عدة مقاييس مطبّقة في تاريخ واحد لنفس المراجع.
| الحقل | النوع | ملاحظات |
|---|---|---|
| id | INTEGER PK | |
| patient_id | INTEGER FK→patient | حذف متسلسل |
| examiner_name | TEXT | |
| session_date | TEXT | |
| status | TEXT | open/closed |
| notes | TEXT | |
| created_at | TEXT | |

### `scale_result` — نتيجة مقياس واحد
| الحقل | النوع | ملاحظات |
|---|---|---|
| id | INTEGER PK | |
| session_id | INTEGER FK→session | |
| patient_id | INTEGER FK→patient | |
| scale_key | TEXT | communication / daily_living / socialization / motor / maladaptive / depression |
| scale_name | TEXT | الاسم العربي |
| age_category | TEXT | الفئة العمرية المختارة |
| chrono_age_years, chrono_age_months | INTEGER | العمر الزمني المحسوب |
| raw_total | REAL | الدرجة الخام |
| standard_score | REAL | الدرجة المعيارية (SS) |
| stanine | REAL | الدرجة التساعية |
| age_equivalent | TEXT | العمر المكافئ |
| level_label | TEXT | التصنيف (ضمن المتوسط، حدّي، عجز...) |
| result_json | TEXT | كامل تفاصيل النتيجة (الأبعاد الفرعية، التفسير) |
| items_json | TEXT | إجابات كل بند (للأرشفة والمراجعة) |
| created_at | TEXT | |

> حفظ مقياس موجود مسبقاً في نفس الجلسة **يستبدل** النتيجة السابقة (لا تكرار).

### `final_report` — التقرير النهائي المتكامل
| الحقل | النوع | ملاحظات |
|---|---|---|
| id | INTEGER PK | |
| session_id | INTEGER FK→session | |
| patient_id | INTEGER FK→patient | |
| report_html | TEXT | محتوى التقرير المولّد |
| report_text | TEXT | نسخة نصية |
| generated_at | TEXT | |

### الفهارس
- `idx_session_patient` على `assessment_session(patient_id)`
- `idx_result_patient` على `scale_result(patient_id)`
- `idx_result_session` على `scale_result(session_id)`
- `idx_result_scale` على `scale_result(scale_key)`

---

## العلاقات

```
app_user (1)
patient (1) ───< assessment_session (N) ───< scale_result (N)
                              │
                              └─────────────< final_report (1)
```

---

## كيف تُستخدم البيانات في التحليلات

- **تطور الحالة عبر الجلسات**: `scale_result.standard_score` لكل `scale_key` مرتبة بـ `session_date`.
- **الملف النمائي (Radar)**: درجات المجالات التكيفية لآخر جلسة.
- **إحصاءات العيادة**: متوسط `standard_score` لكل مقياس عبر جميع المراجعين، وتوزيع الجنس.
- **الملخص السريري التلقائي**: يُبنى من آخر جلسة + متوسط الأداء التكيفي العام.

---

## الأمان

- تشفير القرص: AES‑256‑GCM (سرّية + سلامة/Authenticated Encryption).
- اشتقاق المفتاح: `scrypt(password, salt, N=16384, r=8, p=1)`.
- لا تُخزَّن كلمة المرور ولا المفتاح على القرص.
- كل البيانات محلية على جهاز الأخصائي فقط — لا إرسال لأي خادم.
