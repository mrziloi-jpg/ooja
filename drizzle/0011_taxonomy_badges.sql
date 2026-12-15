CREATE TABLE "skin_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	CONSTRAINT "skin_types_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "concerns" ADD COLUMN "archived" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "archived" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "badges" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- The five base skin types (were fixed in the code).
INSERT INTO "skin_types" ("slug", "name", "sort") VALUES
  ('dry', 'خشک', 1), ('oily', 'چرب', 2), ('combination', 'مختلط', 3), ('sensitive', 'حساس', 4), ('normal', 'نرمال', 5)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
-- Each product's single badge becomes the first of its badges (only where none were set yet).
UPDATE "products" SET "badges" = ARRAY["badge"] WHERE "badge" IS NOT NULL AND "badges" = '{}';
