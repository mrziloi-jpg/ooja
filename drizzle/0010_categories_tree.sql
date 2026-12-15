ALTER TABLE "categories" ADD COLUMN "parent_id" integer;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "categories_parent_idx" ON "categories" USING btree ("parent_id");--> statement-breakpoint
-- Main category "مراقبت پوست" above the skincare categories, plus two new subcategories. Re-runnable: rows that
-- already exist (by slug) are left alone, and only categories without a parent are moved under it.
INSERT INTO "categories" ("slug", "name", "parent_id", "role", "sort") VALUES ('skincare', 'مراقبت پوست', NULL, NULL, 1)
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint
UPDATE "categories" SET "sort" = 2 WHERE "slug" = 'makeup' AND "parent_id" IS NULL;--> statement-breakpoint
UPDATE "categories" SET "parent_id" = (SELECT "id" FROM "categories" WHERE "slug" = 'skincare')
WHERE "slug" IN ('cleansers', 'serums', 'moisturizers', 'spf') AND "parent_id" IS NULL;--> statement-breakpoint
INSERT INTO "categories" ("slug", "name", "parent_id", "role", "sort") VALUES
  ('brightening', 'روشن‌کننده‌ها', (SELECT "id" FROM "categories" WHERE "slug" = 'skincare'), NULL, 5),
  ('eye-care', 'دور چشم', (SELECT "id" FROM "categories" WHERE "slug" = 'skincare'), NULL, 6)
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint
-- Glossary: caffeine.
INSERT INTO "ingredients" ("slug", "name_en", "name_fa", "does", "pct", "good_for", "avoid_with", "sym", "functions", "when_to_use", "pregnancy", "sort", "body") VALUES (
  'caffeine', 'Caffeine', 'کافئین',
  'رگ‌های ریز زیر پوست را موقتاً جمع می‌کند؛ پف و تیرگی دور چشم را کمتر نشان می‌دهد و آنتی‌اکسیدان است.',
  '۳ تا ۵٪',
  'پف و تیرگی دور چشم، پوست خسته',
  'تداخل مهمی ندارد',
  'Cf',
  ARRAY['bright', 'protect'],
  'صبح و شب؛ صبح‌ها برای کم کردن پف بیشتر به چشم می‌آید',
  'در محصولات موضعی معمولاً بی‌خطر است؛ در بارداری و شیردهی با پزشک مشورت کنید',
  11,
  'کافئین در محصولات مراقبت پوست، به‌ویژه سرم‌ها و کرم‌های دور چشم، به کار می‌رود. روی پوست، رگ‌های خونی ریز را برای مدتی جمع می‌کند؛ به همین دلیل پف زیر چشم و تیرگی‌ای که از رگ‌ها می‌آید کمتر دیده می‌شود.

اثر کافئین موقت است و با قطع مصرف از بین می‌رود. تیرگی دور چشم که از رنگدانه یا ارث باشد با کافئین برطرف نمی‌شود.

کافئین آنتی‌اکسیدان هم هست و معمولاً با ترکیباتی مثل EGCG (عصاره‌ی چای سبز) یا پپتیدها در یک فرمول می‌آید.'
)
ON CONFLICT ("slug") DO NOTHING;
