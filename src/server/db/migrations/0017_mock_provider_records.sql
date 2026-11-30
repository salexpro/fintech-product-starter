CREATE TABLE "mock_provider_records" (
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"idempotency_key" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mock_provider_records_kind_reference_pk" PRIMARY KEY("kind","reference"),
	CONSTRAINT "mock_provider_records_kind_check" CHECK ("mock_provider_records"."kind" in ('kyc', 'screening', 'rails', 'custody', 'issuer', 'broker', 'marketData'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "mock_provider_records_idempotency_key" ON "mock_provider_records" USING btree ("kind","idempotency_key") WHERE "mock_provider_records"."idempotency_key" is not null;