import { EndpointError } from "@celsoft/platform";
import { and, eq, lt, sql } from "drizzle-orm";
import type { PagesApp } from "./pages-app";
import { sha256Hex } from "./crypto/hmac";
import { randomToken } from "./crypto/random";
import { drops } from "./schema";
import type { DroppedFile } from "./types";

// A client with no shell cannot send a large file itself, so it gives its user a link, /drop/<id>. There they
// add files, which go through the platform's own uploads, and the page records each upload's id here for the
// client to publish. A link is its maker's alone, and it only takes files. Reading them back takes the key the
// client was given with the link, kept here only as a hash and told to nobody else: a script in a stored page
// acts as whoever reads it, so being that user is not enough, or it could publish what they had only handed to
// Claude.

export const DROP_PATH = "/drop";
const LINK_HOURS = 24;
// The platform keeps an upload for an hour.
const UPLOAD_MINUTES = 60;
// What the platform lets one user have waiting, so a link never holds more.
const MAX_FILES = 200;

export type Drop = typeof drops.$inferSelect;

const noDrop = () =>
  new EndpointError(404, "This link does not work: it has expired, or it was made for another account. Ask Claude for a new one.");

export async function createDrop(app: PagesApp, purpose: string): Promise<{ drop: Drop; key: string }> {
  const user = await app.requireUser();
  // An expired link's last uploads are still good for an hour.
  await app.db.delete(drops).where(lt(drops.expiresAt, sql`now() - ${`${UPLOAD_MINUTES} minutes`}::interval`));
  const key = randomToken(32);
  const [drop] = await app.db
    .insert(drops)
    .values({ userId: user.id, keyHash: await sha256Hex(key), purpose, expiresAt: sql`now() + ${`${LINK_HOURS} hours`}::interval` })
    .returning();
  return { drop, key };
}

const OPEN = sql`${drops.expiresAt} > now()`;

// The link as its page may open it: its maker's, and not expired. Any other answers alike.
export async function openDrop(app: PagesApp, id: string): Promise<Drop> {
  const user = await app.requireUser();
  const [drop] = await app.db
    .select()
    .from(drops)
    .where(and(eq(drops.id, id), eq(drops.userId, user.id), OPEN));
  if (!drop) throw noDrop();
  return drop;
}

// One statement, since a page sends several files at once and each records its own.
export async function recordDropped(app: PagesApp, id: string, file: Omit<DroppedFile, "addedAt">): Promise<number> {
  const user = await app.requireUser();
  const added = JSON.stringify([{ ...file, addedAt: new Date().toISOString() }]);
  const [drop] = await app.db
    .update(drops)
    .set({ files: sql`${drops.files} || ${added}::jsonb` })
    .where(and(eq(drops.id, id), eq(drops.userId, user.id), OPEN, sql`jsonb_array_length(${drops.files}) < ${MAX_FILES}`))
    .returning({ files: drops.files });
  if (drop) return drop.files.length;
  await openDrop(app, id);
  throw new EndpointError(400, `This link has taken ${MAX_FILES} files, which is the most it can. Ask Claude for a new one.`);
}

// What arrived, for the client that made the link. Files too old to publish come apart, since their uploads
// are gone.
export async function droppedFiles(app: PagesApp, key: string) {
  const user = await app.requireUser();
  const [drop] = await app.db
    .select()
    .from(drops)
    .where(and(eq(drops.userId, user.id), eq(drops.keyHash, await sha256Hex(key))));
  if (!drop) throw new EndpointError(404, "No link has that key, or it expired. Make a new one with create_drop_link.");
  const oldest = new Date(Date.now() - UPLOAD_MINUTES * 60_000).toISOString();
  return {
    drop,
    files: drop.files.filter((file) => file.addedAt > oldest),
    expired: drop.files.filter((file) => file.addedAt <= oldest),
  };
}
