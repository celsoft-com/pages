import { testApp } from "@celsoft/platform/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assets } from "../schema";
import { assetFile } from "../store";
import { withoutNonce } from "../test/platform";
import app from "../worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

const call = (name: string, input: Record<string, unknown>) => t.as(owner).call(name, input) as Promise<any>;

async function refusal(promise: Promise<unknown>): Promise<string | null> {
  return promise.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
}

const tokenOf = (link: string) => link.split("#link=")[1];

// A trip: a page, a deeper page, a collection and an asset, all under /trip, and a neighbour that is not.
async function trip() {
  await call("publish_page", { path: "/trip", content: "# Trip" });
  await call("publish_page", { path: "/trip/day1", content: "# Day one" });
  await call("publish_page", { path: "/tripwire", content: "# Tripwire" });
  await call("put_item", { path: "/trip/stops", id: "louvre", fields: { name: "Louvre" } });
  await call("upload_asset", {
    path: "/trip/note.txt",
    file: new File(["bonjour"], "note.txt", { type: "text/plain" }),
  });
}

const URLS = ["/p/trip", "/p/trip/day1", "/data/trip/stops.json", "/assets/trip/note.txt"];

async function statuses(init?: RequestInit) {
  return Promise.all(URLS.map(async (url) => (await t.fetch(url, init)).status));
}

describe("set_privacy", () => {
  it("closes a path and everything under it, and leaves a neighbour open", async () => {
    await trip();
    expect(await call("set_privacy", { path: "/trip", private: true })).toMatchObject({
      path: "/trip",
      private: true,
      closed: { pages: 2, collections: 1, assets: 1 },
    });
    expect(await statuses()).toEqual([404, 404, 404, 404]);
    expect((await t.fetch("/p/tripwire")).status).toBe(200);
  });

  it("answers a stranger at a closed path exactly as at a missing one", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    const closed = await t.fetch("/p/trip/day1");
    const missing = await t.fetch("/p/trip/day9");
    expect(closed.status).toBe(missing.status);
    // The 404 page names the path it was asked for in its sign-in link, and nothing else differs.
    expect(withoutNonce(await closed.text()).replaceAll("day1", "day9")).toBe(withoutNonce(await missing.text()));
  });

  it("still lets the owner read and write it", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect((await t.as(owner).fetch("/p/trip/day1")).status).toBe(200);
    expect(await call("get_page", { path: "/trip/day1" })).toMatchObject({ title: "Day one" });
    await call("update_page", { path: "/trip/day1", content: "# Day 1" });
  });

  it("refuses it to a signed-in reader, through the tools as through the pages", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    const guest = await t.signUp("guest@example.com");
    expect(await refusal(t.as(guest).call("get_page", { path: "/trip/day1" }))).toMatch(/^404/);
    expect((await t.as(guest).fetch("/p/trip")).status).toBe(404);
    expect(await refusal(t.as(guest).call("set_privacy", { path: "/trip", private: false }))).toMatch(/^404/);
  });

  it("keeps drafts behind the gate too", async () => {
    await trip();
    await call("update_page", { path: "/trip", content: "# Draft", draft: true });
    await call("set_privacy", { path: "/trip", private: true });
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    expect((await t.fetch("/preview/trip", { headers: { "x-access-link": tokenOf(link) } })).status).toBe(404);
    expect((await t.as(owner).fetch("/preview/trip")).status).toBe(200);
  });

  it("refuses / and points at /root", async () => {
    expect(await refusal(call("set_privacy", { path: "/", private: true }))).toMatch(/^400 \/ cannot be private.*\/root/);
  });

  it("does not nest, either way", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await refusal(call("set_privacy", { path: "/trip/day1", private: true }))).toMatch(
      /^400 \/trip is already private and privacy does not nest/,
    );
    await call("set_privacy", { path: "/trip", private: false });
    await call("set_privacy", { path: "/trip/day1", private: true });
    expect(await refusal(call("set_privacy", { path: "/trip", private: true }))).toMatch(
      /^400 \/trip\/day1 is already private and privacy does not nest, so \/trip cannot close over it/,
    );
  });

  it("matches on segments, so a neighbour is not a nested scope", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await call("set_privacy", { path: "/tripwire", private: true })).toMatchObject({ private: true });
  });

  it("says when it was already private or already public", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect((await call("set_privacy", { path: "/trip", private: true })).note).toBe("/trip was already private.");
    expect((await call("set_privacy", { path: "/tripwire", private: false })).note).toBe("/tripwire was already public.");
  });

  it("refuses to reopen a path that is private only because one above it is", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await refusal(call("set_privacy", { path: "/trip/day1", private: false }))).toMatch(
      /^400 \/trip\/day1 has no privacy of its own: it is private because \/trip is/,
    );
  });

  it("reopens everything and kills every link on it", async () => {
    await trip();
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    await call("share_path", { path: "/trip", label: "Sam" });
    expect(await call("set_privacy", { path: "/trip", private: false })).toMatchObject({
      private: false,
      revoked: ["Dana", "Sam"],
    });
    expect(await statuses()).toEqual([200, 200, 200, 200]);
    await call("set_privacy", { path: "/trip", private: true });
    expect(await statuses({ headers: { "x-access-link": tokenOf(link) } })).toEqual([404, 404, 404, 404]);
  });
});

describe("an asset's ~ key", () => {
  it("never reaches a private file from outside its path, with a link or after one is revoked", async () => {
    await trip();
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    const headers = { "x-access-link": tokenOf(link) };
    expect((await t.fetch("/assets/trip~note.txt")).status).toBe(404);
    expect((await t.fetch("/assets/trip~note.txt", { headers })).status).toBe(404);
    expect((await t.fetch("/assets/trip/note.txt", { headers })).status).toBe(200);
    await call("revoke_share", { path: "/trip", label: "Dana" });
    expect((await t.fetch("/assets/trip~note.txt", { headers })).status).toBe(404);
    expect((await t.fetch("/assets/trip/note.txt", { headers })).status).toBe(404);
  });

  it("names nothing to a transfer, so the gate it passed is the file's own", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await refusal(call("delete_asset", { path: "/trip~note.txt" }))).toMatch(/^400 No asset exists/);
    expect(await refusal(call("move_asset", { from: "/trip~note.txt", to: "/out.txt" }))).toMatch(/^400 No asset/);
    expect(await refusal(call("copy_asset", { from: "/trip~note.txt", to: "/out.txt" }))).toMatch(/^400 No asset/);
    expect((await t.as(owner).fetch("/assets/trip/note.txt")).status).toBe(200);
  });

  it("still serves a file stored at a path holding ~ there, gated on that path", async () => {
    const asset = {
      key: "old~dir~a.txt",
      path: "/old~dir/a.txt",
      filename: "a.txt",
      contentType: "text/plain",
      size: 1,
      createdAt: Date.now(),
    };
    await t.files.put(assetFile(asset), "a", asset.contentType);
    await t.db.insert(assets).values({ key: asset.key, path: asset.path, asset });
    expect(await (await t.fetch("/assets/old~dir/a.txt")).text()).toBe("a");
    const { link } = await call("share_path", { path: "/old~dir", label: "Dana" });
    expect((await t.fetch("/assets/old~dir/a.txt")).status).toBe(404);
    expect((await t.fetch("/assets/old~dir~a.txt")).status).toBe(404);
    expect((await t.fetch("/assets/old/dir/a.txt")).status).toBe(404);
    const headers = { "x-access-link": tokenOf(link) };
    expect((await t.fetch("/assets/old~dir/a.txt", { headers })).status).toBe(200);
  });
});

describe("share_path", () => {
  it("opens the whole scope with the link, and only that scope", async () => {
    await trip();
    await call("set_privacy", { path: "/tripwire", private: true });
    const shared = await call("share_path", { path: "/trip", label: "Dana" });
    expect(shared).toMatchObject({ path: "/trip", label: "Dana", closed: true });
    expect(shared.link).toMatch(/\/p\/trip#link=.+/);
    const headers = { "x-access-link": tokenOf(shared.link) };
    expect(await statuses({ headers })).toEqual([200, 200, 200, 200]);
    expect((await t.fetch("/p/tripwire", { headers })).status).toBe(404);
  });

  it("closes the path when it was public, and says so", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect((await call("share_path", { path: "/trip", label: "Dana" })).closed).toBe(false);
  });

  it("refuses a second link with the same label on a path", async () => {
    await trip();
    await call("share_path", { path: "/trip", label: "Dana" });
    expect(await refusal(call("share_path", { path: "/trip", label: "Dana" }))).toMatch(
      /^400 \/trip already has a share labelled "Dana"/,
    );
  });

  it("refuses a path inside a private one, naming the one to share", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await refusal(call("share_path", { path: "/trip/day1", label: "Dana" }))).toMatch(
      /^400 \/trip is already private.*Share \/trip instead/,
    );
  });

  it("lasts 90 days unless asked otherwise, and says the link is a secret", async () => {
    await trip();
    const shared = await call("share_path", { path: "/trip", label: "Dana" });
    const days = (Date.parse(shared.expires) - Date.parse(shared.created)) / 86_400_000;
    expect(Math.round(days)).toBe(90);
    expect(shared.note).toMatch(/secret/);
    expect((await call("share_path", { path: "/trip", label: "Sam", expires_in_days: 7 })).expires).toEqual(expect.any(String));
    expect((await call("share_path", { path: "/trip", label: "Kim", expires_in_days: null })).expires).toBeNull();
    const shares = (await call("list_shares", { path: "/trip" })).private[0].shares;
    expect(shares.map((s: { label: string; expires: string | null }) => [s.label, s.expires === null])).toEqual([
      ["Dana", false],
      ["Sam", false],
      ["Kim", true],
    ]);
  });

  it("opens nothing once its expiry has passed", async () => {
    await trip();
    const { link } = await call("share_path", { path: "/trip", label: "Dana", expires_in_days: 1 });
    const headers = { "x-access-link": tokenOf(link) };
    expect((await t.fetch("/p/trip", { headers })).status).toBe(200);
    await t.db.execute(sql`update access_link set expires_at = now() - interval '1 minute' where label = 'Dana'`);
    expect((await t.fetch("/p/trip", { headers })).status).toBe(404);
  });

  it("refuses a missing label", async () => {
    expect(await refusal(call("share_path", { path: "/trip", label: "  " }))).toMatch(/^400 .*label is required/);
  });
});

describe("list_shares", () => {
  it("lists every private path with its links, and never the links themselves", async () => {
    await trip();
    await call("share_path", { path: "/trip", label: "Dana" });
    await call("set_privacy", { path: "/tripwire", private: true });
    const listed = await call("list_shares", {});
    expect(listed.private.map((p: { path: string }) => p.path)).toEqual(["/trip", "/tripwire"]);
    expect(listed.private[0].shares).toEqual([{ label: "Dana", created: expect.any(String), expires: expect.any(String) }]);
    expect(listed.private[1].shares).toEqual([]);
    expect(JSON.stringify(listed)).not.toContain("#link=");
  });

  it("names the path closing one that has no scope of its own", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await call("list_shares", { path: "/trip/day1" })).toMatchObject({ private: [], closed_by: "/trip" });
    expect((await call("list_shares", { path: "/tripwire" })).note).toBe("/tripwire is public.");
  });

  it("is the owner's alone", async () => {
    const guest = await t.signUp("guest@example.com");
    expect(await refusal(t.as(guest).call("list_shares", {}))).toMatch(/^404/);
  });
});

describe("revoke_share", () => {
  it("kills one recipient's link and leaves the others working", async () => {
    await trip();
    const dana = await call("share_path", { path: "/trip", label: "Dana" });
    const sam = await call("share_path", { path: "/trip", label: "Sam" });
    expect(await call("revoke_share", { path: "/trip", label: "Dana" })).toMatchObject({
      revoked: ["Dana"],
      remaining: 1,
    });
    expect((await t.fetch("/p/trip", { headers: { "x-access-link": tokenOf(dana.link) } })).status).toBe(404);
    expect((await t.fetch("/p/trip", { headers: { "x-access-link": tokenOf(sam.link) } })).status).toBe(200);
  });

  it("revokes every link without a label, and leaves the path closed", async () => {
    await trip();
    await call("share_path", { path: "/trip", label: "Dana" });
    await call("share_path", { path: "/trip", label: "Sam" });
    expect(await call("revoke_share", { path: "/trip" })).toMatchObject({ revoked: ["Dana", "Sam"], remaining: 0 });
    expect(await statuses()).toEqual([404, 404, 404, 404]);
  });

  it("says when there was nothing to revoke", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    expect(await call("revoke_share", { path: "/trip", label: "Nobody" })).toMatchObject({
      revoked: [],
      note: '/trip has no share labelled "Nobody".',
    });
  });

  it("refuses a public path and one closed from above", async () => {
    await trip();
    expect(await refusal(call("revoke_share", { path: "/trip" }))).toMatch(/^400 \/trip is not private/);
    await call("set_privacy", { path: "/trip", private: true });
    expect(await refusal(call("revoke_share", { path: "/trip/day1" }))).toMatch(/^400 .*Revoke on \/trip/);
  });
});

describe("listings", () => {
  it("leave private pages out of the contents at /", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    const contents = await (await t.fetch("/")).text();
    expect(contents).toContain("/tripwire");
    expect(contents).not.toContain('href="/p/trip"');
    await call("set_privacy", { path: "/trip", private: false });
    expect(await (await t.fetch("/")).text()).toContain('href="/p/trip"');
  });

  it("leave private collections out of the index", async () => {
    await trip();
    await call("put_item", { path: "/open", id: "a", fields: {} });
    await call("set_privacy", { path: "/trip", private: true });
    const index = (await (await t.fetch("/data/_collections.json")).json()) as { path: string }[];
    expect(index.map((c) => c.path)).toEqual(["/open"]);
  });

  it("show a template only what a stranger may see", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    await call("publish_page", {
      path: "/list",
      content:
        "# List\n\n```pages\n{% for p in site.pages %}[{{ p.path }}]{% endfor %}" +
        '|{{ collections["/trip/stops"] | size }}\n```',
    });
    const body = await (await t.fetch("/p/list")).text();
    expect(body).toContain("[/list][/tripwire]|0");
  });

  it("show a page inside a private path that path's own pages, and nothing of another's", async () => {
    await trip();
    await call("publish_page", { path: "/other/page", content: "# Other" });
    await call("set_privacy", { path: "/other", private: true });
    await call("set_privacy", { path: "/trip", private: true });
    await call("publish_page", {
      path: "/trip/list",
      content:
        "# List\n\n```pages\n{% for p in site.pages %}[{{ p.path }}]{% endfor %}" +
        '|{{ collections["/trip/stops"] | size }}\n```',
    });
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    const body = await (await t.fetch("/p/trip/list", { headers: { "x-access-link": tokenOf(link) } })).text();
    expect(body).toContain("[/trip][/trip/day1][/trip/list][/tripwire]|1");
    expect(body).not.toContain("/other/page");
  });
});

describe("a signed-in account that is not the owner", () => {
  async function guestOfPrivateTrip() {
    await trip();
    await call("update_page", { path: "/trip", content: "# Draft", draft: true });
    await call("update_page", { path: "/tripwire", content: "# Wire draft", draft: true });
    await call("set_privacy", { path: "/trip", private: true });
    const guest = await t.signUp("guest@example.com");
    return (name: string, input: Record<string, unknown> = {}) => t.as(guest).call(name, input) as Promise<any>;
  }

  const paths = (list: { path?: string }[]) => list.map((entry) => entry.path);

  it("sees nothing under a private path in any listing", async () => {
    const as = await guestOfPrivateTrip();
    expect(paths((await as("list_pages")).pages)).toEqual(["/tripwire"]);
    expect(paths((await as("list_collections")).collections)).toEqual([]);
    expect(paths((await as("list_assets")).assets)).toEqual([]);
    expect((await as("get_site")).pages).toBe(1);
    expect((await call("get_site", {})).pages).toBe(3);
  });

  it("finds nothing in a private collection, across the site or by naming it", async () => {
    const as = await guestOfPrivateTrip();
    expect(await as("search_items", { query: "louvre" })).toMatchObject({ total: 0, matches: [] });
    expect(await refusal(as("search_items", { query: "louvre", path: "/trip/stops" }))).toMatch(/^404/);
    expect((await call("search_items", { query: "louvre" })).total).toBe(1);
  });

  it("sees nothing private inside a public bundle", async () => {
    const as = await guestOfPrivateTrip();
    await call("publish_page", { path: "/notes", content: "# Notes" });
    await call("publish_page", { path: "/notes/secret", content: "# Secret" });
    await call("put_item", { path: "/notes/secret/list", id: "a", fields: {} });
    await call("set_privacy", { path: "/notes/secret", private: true });
    expect(await as("list_bundle", { path: "/notes" })).toMatchObject({
      pages: [{ path: "/notes" }],
      collections: [],
      assets: [],
    });
    expect(await refusal(as("list_bundle", { path: "/trip" }))).toMatch(/^404/);
  });

  it("never reads or learns of a working copy", async () => {
    const as = await guestOfPrivateTrip();
    expect(await refusal(as("get_page", { path: "/trip", draft: true }))).toMatch(/^404/);
    expect(await refusal(as("get_page", { path: "/tripwire", draft: true }))).toMatch(/^404/);
    expect(await as("get_page", { path: "/tripwire" })).toMatchObject({ content: "# Tripwire", has_draft: false });
    expect((await as("list_pages")).pages[0].has_draft).toBe(false);
    expect(await call("get_page", { path: "/tripwire", draft: true })).toMatchObject({ content: "# Wire draft" });
    expect((await call("list_pages", {})).pages.find((p: { path: string }) => p.path === "/tripwire").has_draft).toBe(
      true,
    );
  });

  it("is refused the tools that are for writing the site", async () => {
    const as = await guestOfPrivateTrip();
    for (const name of ["get_instructions", "check_links", "list_redirects"])
      expect(await refusal(as(name)), name).toMatch(/^404/);
    expect(await refusal(as("geocode", { query: "Paris" }))).toMatch(/^404/);
  });
});

describe("a move inside a private path", () => {
  const location = async (url: string, headers: Record<string, string> = {}) => {
    const response = await t.fetch(url, { redirect: "manual", headers });
    return `${response.status} ${response.headers.get("location") ?? ""}`;
  };

  it("leaves redirects only those the path admits can follow", async () => {
    await trip();
    const { link } = await call("share_path", { path: "/trip", label: "Dana" });
    const headers = { "x-access-link": tokenOf(link) };
    const moves = [
      await call("move_page", { from: "/trip/day1", to: "/trip/secret-day" }),
      await call("move_collection", { from: "/trip/stops", to: "/trip/secret-stops" }),
      await call("move_asset", { from: "/trip/note.txt", to: "/trip/secret-note.txt" }),
    ];
    expect(moves.flatMap((m) => m.redirects)).toEqual([
      { from: "/p/trip/day1", to: "/p/trip/secret-day", private: true },
      { from: "/data/trip/stops.json", to: "/data/trip/secret-stops.json", private: true },
      { from: "/assets/trip/note.txt", to: "/assets/trip/secret-note.txt", private: true },
    ]);
    for (const [from, to] of [
      ["/p/trip/day1", "/p/trip/secret-day"],
      ["/data/trip/stops.json", "/data/trip/secret-stops.json"],
      ["/assets/trip/note.txt", "/assets/trip/secret-note.txt"],
    ]) {
      expect(await location(from)).toBe("404 ");
      expect(await location(from, headers)).toBe(`301 ${to}`);
    }
  });

  it("lists them to the owner and to nobody the path does not admit", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    await call("move_page", { from: "/trip/day1", to: "/trip/secret-day" });
    expect((await call("list_redirects", {})).redirects).toEqual([
      { from: "/p/trip/day1", to: "/p/trip/secret-day", status: 301, prefix: false, private: true },
    ]);
    const writer = await t.signUp("writer@example.com");
    await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
    expect((await t.as(writer).call("list_redirects", {})).redirects).toEqual([]);
    expect(await call("remove_redirect", { from: "/p/trip/day1" })).toEqual({ from: "/p/trip/day1", removed: true });
    expect((await t.as(owner).fetch("/p/trip/day1", { redirect: "manual" })).status).toBe(404);
  });

  it("leaves none from a public address into a private path, and says so", async () => {
    await trip();
    await call("set_privacy", { path: "/trip", private: true });
    await call("publish_page", { path: "/loose", content: "# Loose" });
    const moved = await call("move_page", { from: "/loose", to: "/trip/loose" });
    expect(moved).not.toHaveProperty("redirects");
    expect(moved.notes.join(" ")).toMatch(/No redirect was left from \/p\/loose/);
    expect(await location("/p/loose")).toBe("404 ");
  });
});

describe("an asset uploaded with no path", () => {
  it("is written under the gate its address is read through", async () => {
    const file = () => new File(["hush"], "hush.txt", { type: "text/plain" });
    const { url } = await call("upload_asset", { file: file() });
    const key = url.split("/assets/")[1];
    await call("set_privacy", { path: `/${key}`, private: true });
    expect((await t.fetch(`/assets/${key}`)).status).toBe(404);

    const writer = await t.signUp("writer@example.com");
    await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
    const other = new File(["loud"], "loud.txt", { type: "text/plain" });
    expect((await t.as(writer).call("upload_asset", { file: other })).path).toBeNull();
    expect(await refusal(t.as(writer).call("upload_asset", { file: file() }))).toMatch(/^404/);
  });
});
