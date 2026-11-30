CREATE TABLE "order_fills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"quantity" numeric(38, 0) NOT NULL,
	"price" numeric(38, 0) NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"executed_at" timestamp with time zone NOT NULL,
	"provider_fill_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_fills_order_provider_fill_key" UNIQUE("order_id","provider_fill_id"),
	CONSTRAINT "order_fills_values_check" CHECK ("order_fills"."quantity" > 0 and "order_fills"."price" > 0 and "order_fills"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"side" text NOT NULL,
	"type" text NOT NULL,
	"quantity" numeric(38, 0) NOT NULL,
	"limit_price" numeric(38, 0),
	"quote_price" numeric(38, 0) NOT NULL,
	"worst_price" numeric(38, 0) NOT NULL,
	"state" text DEFAULT 'created' NOT NULL,
	"filled_quantity" numeric(38, 0) DEFAULT 0 NOT NULL,
	"locked_amount" numeric(38, 0) DEFAULT 0 NOT NULL,
	"filled_amount" numeric(38, 0) DEFAULT 0 NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"provider_ref" text,
	"reason_code" text,
	"expires_at" timestamp with time zone,
	"cancel_requested_at" timestamp with time zone,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_side_check" CHECK ("orders"."side" in ('buy', 'sell')),
	CONSTRAINT "orders_type_check" CHECK ("orders"."type" in ('market', 'limit')),
	CONSTRAINT "orders_state_check" CHECK ("orders"."state" in ('created', 'submitted', 'partially_filled', 'filled', 'cancelled', 'rejected', 'expired')),
	CONSTRAINT "orders_quantity_check" CHECK ("orders"."quantity" > 0),
	CONSTRAINT "orders_filled_quantity_check" CHECK ("orders"."filled_quantity" >= 0 and "orders"."filled_quantity" <= "orders"."quantity"),
	CONSTRAINT "orders_prices_check" CHECK ("orders"."quote_price" > 0 and "orders"."worst_price" > 0),
	CONSTRAINT "orders_limit_price_check" CHECK (("orders"."type" = 'limit') = ("orders"."limit_price" is not null) and ("orders"."limit_price" is null or "orders"."limit_price" > 0)),
	CONSTRAINT "orders_amounts_check" CHECK ("orders"."locked_amount" >= 0 and "orders"."filled_amount" >= 0),
	CONSTRAINT "orders_locked_amount_check" CHECK (("orders"."side" = 'buy') = ("orders"."locked_amount" > 0)),
	CONSTRAINT "orders_buy_within_lock_check" CHECK ("orders"."side" <> 'buy' or "orders"."filled_amount" <= "orders"."locked_amount"),
	CONSTRAINT "orders_filled_state_check" CHECK ("orders"."state" <> 'filled' or "orders"."filled_quantity" = "orders"."quantity"),
	CONSTRAINT "orders_attempt_check" CHECK ("orders"."attempt" >= 0),
	CONSTRAINT "orders_reason_code_check" CHECK ("orders"."reason_code" is null or "orders"."reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "order_fills" ADD CONSTRAINT "order_fills_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_symbol_instruments_symbol_fk" FOREIGN KEY ("symbol") REFERENCES "public"."instruments"("symbol") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_customer_idempotency_key" ON "orders" USING btree ("customer_id","idempotency_key") WHERE "orders"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "orders_customer_created_idx" ON "orders" USING btree ("customer_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "orders_due_idx" ON "orders" USING btree ("next_attempt_at") WHERE "orders"."state" in ('submitted', 'partially_filled');