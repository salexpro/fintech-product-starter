CREATE TABLE "assets" (
	"code" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"scale" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_kind_check" CHECK ("assets"."kind" in ('fiat', 'stablecoin', 'equity')),
	CONSTRAINT "assets_scale_check" CHECK ("assets"."scale" between 0 and 18)
);
--> statement-breakpoint
CREATE TABLE "instruments" (
	"symbol" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"base_asset" text NOT NULL,
	"quote_asset" text NOT NULL,
	"price_scale" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instruments_price_scale_check" CHECK ("instruments"."price_scale" between 0 and 18),
	CONSTRAINT "instruments_assets_differ_check" CHECK ("instruments"."base_asset" <> "instruments"."quote_asset")
);
--> statement-breakpoint
ALTER TABLE "instruments" ADD CONSTRAINT "instruments_base_asset_assets_code_fk" FOREIGN KEY ("base_asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruments" ADD CONSTRAINT "instruments_quote_asset_assets_code_fk" FOREIGN KEY ("quote_asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;