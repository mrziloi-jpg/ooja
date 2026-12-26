ALTER TABLE "categories" ADD COLUMN "traits" text[] DEFAULT '{"skin","concern","ingredient"}' NOT NULL;--> statement-breakpoint
UPDATE "categories" SET "traits" = '{}' WHERE "slug" = 'makeup' AND "parent_id" IS NULL;--> statement-breakpoint
UPDATE "categories" SET "traits" = '{"ingredient"}' WHERE "slug" = 'haircare' AND "parent_id" IS NULL;
