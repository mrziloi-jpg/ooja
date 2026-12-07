CREATE TABLE "currencies" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"rate" numeric(14, 2),
	"source" text,
	"auto" boolean DEFAULT true NOT NULL,
	"rate_at" timestamp with time zone,
	"note" text,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Starting currencies (must exist before products reference them). Toman is fixed at 1; dollar and dirham get their rate
-- from Navasan (usd_sell = Tehran dollar, sell; aed_sell = Dubai dirham, sell) or from Admin › Currencies.
INSERT INTO "currencies" ("code", "name", "symbol", "rate", "source", "auto", "rate_at", "sort") VALUES
  ('IRT', 'تومان', 'تومان', 1, NULL, false, now(), 0),
  ('USD', 'دلار آمریکا', '$', NULL, 'usd_sell', true, NULL, 1),
  ('AED', 'درهم امارات', 'AED', NULL, 'aed_sell', true, NULL, 2)
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
CREATE TABLE "currency_rates" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"rate" numeric(14, 2) NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "currency" text DEFAULT 'IRT' NOT NULL;--> statement-breakpoint
ALTER TABLE "variants" ADD COLUMN "base_price" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "variants" ADD COLUMN "base_compare_at" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "currency_rates" ADD CONSTRAINT "currency_rates_code_currencies_code_fk" FOREIGN KEY ("code") REFERENCES "public"."currencies"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "currency_rates_code_idx" ON "currency_rates" USING btree ("code","created_at");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;
