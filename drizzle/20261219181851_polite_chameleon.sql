CREATE TABLE "private_redirects" (
	"from_address" text PRIMARY KEY NOT NULL,
	"to_address" text NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
