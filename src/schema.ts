import { id, timestamps, user } from "@celsoft/platform/schema";
import { jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { Asset, CollectionSummary, DroppedFile, LayoutPart, PageSummary } from "./types";

// The app's tables. After changing them, run `npx @celsoft/platform db generate` and commit drizzle/.

// A page, collection or asset is one file in app.files, and that file is the truth. These rows are
// what a listing reads instead of opening every file, written after the file by the one function
// that writes each kind; see store.ts.
export const pageSummaries = pgTable("page_summaries", {
  id: id(),
  path: text("path").notNull().unique(),
  summary: jsonb("summary").$type<PageSummary>().notNull(),
  ...timestamps(),
});

export const collectionSummaries = pgTable("collection_summaries", {
  id: id(),
  path: text("path").notNull().unique(),
  summary: jsonb("summary").$type<CollectionSummary>().notNull(),
  ...timestamps(),
});

export const assets = pgTable("assets", {
  id: id(),
  key: text("key").notNull().unique(),
  path: text("path").unique(),
  asset: jsonb("asset").$type<Asset>().notNull(),
  ...timestamps(),
});

// One row per site-wide value: settings and the owner's instructions.
export const siteValues = pgTable("site_values", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  ...timestamps(),
});

// A redirect a move left from inside a private path. The platform's redirects answer everyone, so these
// are kept here and answered only by the route whose gate admits the old path; see redirects.ts.
export const privateRedirects = pgTable("private_redirects", {
  from: text("from_address").primaryKey(),
  to: text("to_address").notNull(),
  path: text("path").notNull(),
  ...timestamps(),
});

// A link a client gave its user to add files in their browser, and which uploads came of it; see drops.ts.
export const drops = pgTable("drops", {
  id: id(),
  userId: uuid("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  // Of the key its client reads the files back with.
  keyHash: text("key_hash").notNull().unique(),
  purpose: text("purpose").notNull(),
  files: jsonb("files").$type<DroppedFile[]>().notNull().default([]),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ...timestamps(),
});

// Each changed piece of the layout draft, and each piece the last publish replaced, kept here and never
// beside the live pages, files and settings, so nothing that reads those can show one; see layout/service.ts.
// Content is null for a piece that is not there. Base is a hash of the live piece the content was made from.
export const layoutPieces = pgTable(
  "layout_pieces",
  {
    copy: text("copy").$type<"draft" | "previous">().notNull(),
    part: text("part").$type<LayoutPart>().notNull(),
    path: text("path").notNull(),
    content: text("content"),
    base: text("base"),
    ...timestamps(),
  },
  (table) => [primaryKey({ columns: [table.copy, table.part, table.path] })],
);
