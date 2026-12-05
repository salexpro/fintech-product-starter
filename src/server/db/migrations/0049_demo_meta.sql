CREATE TABLE "demo_meta" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"seeded_at" timestamp with time zone NOT NULL,
	"reset_at" timestamp with time zone,
	CONSTRAINT "demo_meta_singleton_check" CHECK ("demo_meta"."singleton"),
	CONSTRAINT "demo_meta_epoch_check" CHECK ("demo_meta"."epoch" >= 1)
);
