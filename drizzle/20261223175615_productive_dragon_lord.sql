CREATE TABLE "layout_pieces" (
	"copy" text NOT NULL,
	"part" text NOT NULL,
	"path" text NOT NULL,
	"content" text,
	"base" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "layout_pieces_copy_part_path_pk" PRIMARY KEY("copy","part","path")
);
