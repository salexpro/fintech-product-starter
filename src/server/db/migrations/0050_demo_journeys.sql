CREATE TABLE "demo_journeys" (
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"journey" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "demo_journeys_record_type_record_id_pk" PRIMARY KEY("record_type","record_id"),
	CONSTRAINT "demo_journeys_record_type_check" CHECK ("demo_journeys"."record_type" in ('transfer', 'order', 'conversion', 'kyc_application'))
);
