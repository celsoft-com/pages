import { eq } from "drizzle-orm";
import type { PagesApp } from "./pages-app";
import { siteValues } from "./schema";
import type { SiteSettings } from "./types";

const KEY = "settings";
export const DEFAULT_SETTINGS: SiteSettings = {
  title: "Pages",
  description: "",
  head: "",
  header: "",
  footer: "",
  theme: "default",
};

// A caller writing settings inside a transaction passes it as db.
type Db = Pick<PagesApp["db"], "select" | "insert">;

export async function getSettings(app: PagesApp, db: Db = app.db): Promise<SiteSettings> {
  const [row] = await db.select().from(siteValues).where(eq(siteValues.key, KEY));
  return { ...DEFAULT_SETTINGS, ...((row?.value as Partial<SiteSettings> | undefined) ?? {}) };
}

export async function saveSettings(app: PagesApp, update: Partial<SiteSettings>, db: Db = app.db): Promise<SiteSettings> {
  const next = { ...(await getSettings(app, db)), ...update };
  await db
    .insert(siteValues)
    .values({ key: KEY, value: next })
    .onConflictDoUpdate({ target: siteValues.key, set: { value: next } });
  return next;
}
