CREATE TABLE "withdrawal_destinations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"address" text NOT NULL,
	"usable_after" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withdrawal_destinations_kind_check" CHECK ("withdrawal_destinations"."kind" in ('chain_address')),
	CONSTRAINT "withdrawal_destinations_address_check" CHECK ("withdrawal_destinations"."address" ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "withdrawal_destinations_label_check" CHECK (char_length("withdrawal_destinations"."label") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "transfers" ADD COLUMN "destination_id" uuid;--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD CONSTRAINT "withdrawal_destinations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "withdrawal_destinations_active_address" ON "withdrawal_destinations" USING btree ("customer_id","address") WHERE "withdrawal_destinations"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "withdrawal_destinations_customer_idx" ON "withdrawal_destinations" USING btree ("customer_id","created_at");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_destination_id_withdrawal_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."withdrawal_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_chain_destination_check" CHECK ("transfers"."rail" <> 'chain' or "transfers"."destination_id" is not null);