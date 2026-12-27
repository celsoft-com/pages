import { testApp } from "@celsoft/platform/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assets } from "../schema";
import { assetFile } from "../store";
import app from "../worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

async function refusal(call: Promise<unknown>): Promise<string | null> {
  return call.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
}

const call = (name: string, input: Record<string, unknown>) => t.as(owner).call(name, input) as Promise<any>;

async function seed() {
  await call("publish_page", {
    path: "/trip",
    content: "# Trip\n\nSee [day one](/p/trip/day1).",
  });
  await call("publish_page", {
    path: "/trip/day1",
    content: '# Day one\n\n<script>fetch("/data/trip/stops.json")</script>',
  });
  await call("put_item", {
    path: "/trip/kinds",
    id: "museum",
    fields: { name: "Museum" },
  });
  await call("put_item", {
    path: "/trip/stops",
    id: "louvre",
    fields: { kind: "museum" },
  });
  await call("set_collection_refs", {
    path: "/trip/stops",
    refs: { kind: "/trip/kinds" },
  });
}

describe("page transfers", () => {
  it("moves a page alone and reports what still names it and what stayed", async () => {
    await seed();
    const moved = await call("move_page", {
      from: "/trip/day1",
      to: "/trip/first",
    });
    expect(moved).toMatchObject({
      operation: "move",
      scope: "page",
      applied: true,
      resources: [
        {
          kind: "page",
          from: "/trip/day1",
          to: "/trip/first",
          replaced: false,
        },
      ],
      pages_to_update: [{ path: "/trip", lines: [{ line: 3 }] }],
    });
    expect(moved.resources[0].url).toMatch(/\/p\/trip\/first$/);
    expect(await refusal(call("get_page", { path: "/trip/day1" }))).toMatch(/^400 No page exists at \/trip\/day1/);
    expect((await call("get_page", { path: "/trip/first" })).title).toBe("Day one");
  });

  it("names the rest of the bundle a page move leaves behind", async () => {
    await seed();
    const moved = await call("move_page", { from: "/trip", to: "/journey" });
    expect(moved.rest_of_bundle).toEqual(
      expect.arrayContaining([
        { kind: "page", path: "/trip/day1" },
        { kind: "collection", path: "/trip/stops" },
      ]),
    );
  });

  it("refuses an occupied target unless overwrite is passed", async () => {
    await seed();
    await call("publish_page", { path: "/other", content: "# Other" });
    expect(await refusal(call("copy_page", { from: "/trip", to: "/other" }))).toMatch(
      /^400 .*a page already exists at \/other/,
    );
    const copied = await call("copy_page", {
      from: "/trip",
      to: "/other",
      overwrite: true,
    });
    expect(copied.resources[0].replaced).toBe(true);
    expect((await call("get_page", { path: "/other" })).title).toBe("Trip");
  });
});

describe("collection transfers", () => {
  it("copies with fresh revs and keeps ids, order and refs", async () => {
    await seed();
    await call("put_item", {
      path: "/trip/stops",
      id: "louvre",
      fields: { note: "x" },
      if_rev: 1,
    });
    const copied = await call("copy_collection", {
      from: "/trip/stops",
      to: "/saved/stops",
    });
    expect(copied.resources[0]).toMatchObject({
      items: 1,
      rev: 1,
      refs: { kind: "/trip/kinds" },
    });
    expect(await call("get_item", { path: "/saved/stops", id: "louvre" })).toMatchObject({
      rev: 1,
      item: { id: "louvre", kind: "museum", note: "x" },
    });
  });

  it("reports the records a delete leaves pointing at nothing", async () => {
    await seed();
    const deleted = await call("delete_collection", { path: "/trip/kinds" });
    expect(deleted.breaks).toEqual([
      {
        path: "/trip/stops",
        field: "kind",
        references: "/trip/kinds",
        count: 1,
      },
    ]);
  });
});

describe("bundle transfers", () => {
  it("returns the inventory without confirm and changes nothing", async () => {
    await seed();
    const planned = await call("move_bundle", {
      from: "/trip",
      to: "/journey",
    });
    expect(planned.applied).toBe(false);
    expect(planned.resources).toHaveLength(4);
    expect((await call("get_page", { path: "/trip" })).title).toBe("Trip");
  });

  it("moves everything with confirm and rewrites refs inside the bundle", async () => {
    await seed();
    const moved = await call("move_bundle", {
      from: "/trip",
      to: "/journey",
      confirm: true,
    });
    expect(moved.applied).toBe(true);
    const { collections } = await call("list_collections", {});
    expect(collections).toMatchObject([
      { path: "/journey/kinds" },
      { path: "/journey/stops", refs: { kind: "/journey/kinds" } },
    ]);
  });

  it("refuses / at either end", async () => {
    await seed();
    expect(await refusal(call("delete_bundle", { path: "/", confirm: true }))).toMatch(/^400 \/ is not a bundle/);
    expect(await refusal(call("list_bundle", { path: "/" }))).toMatch(/^400 \/ is not a bundle/);
  });
});

describe("list_bundle", () => {
  it("lists what sits under a path", async () => {
    await seed();
    const bundle = await call("list_bundle", { path: "/trip" });
    expect(bundle).toMatchObject({
      path: "/trip",
      has_page: true,
      pages: [{ path: "/trip" }, { path: "/trip/day1" }],
      collections: [{ path: "/trip/kinds" }, { path: "/trip/stops" }],
      assets: [],
    });
  });
});

describe("access", () => {
  it("lets only the owner move things", async () => {
    await seed();
    const guest = await t.signUp("guest@example.com");
    expect(await refusal(t.as(guest).call("move_page", { from: "/trip", to: "/x" }))).toMatch(/^404 not found/);
  });
});

// A private /trip holding /trip/day1, and a public /tripwire beside it.
async function privateTrip() {
  await call("publish_page", { path: "/trip/day1", content: "# Day one" });
  await call("publish_page", { path: "/tripwire", content: "# Tripwire" });
  await call("set_privacy", { path: "/trip", private: true });
}

describe("privacy_changes", () => {
  it("report a resource leaving a private path as now public", async () => {
    await privateTrip();
    const moved = await call("move_page", { from: "/trip/day1", to: "/day1" });
    expect(moved.privacy_changes).toEqual([
      { kind: "page", path: "/day1", was: "private, under /trip", now: "public" },
    ]);
    expect(moved.notes.join(" ")).toContain("is now public to anyone who has the URL");
  });

  it("report a resource moving into a private path as now closed", async () => {
    await privateTrip();
    const copied = await call("copy_page", { from: "/tripwire", to: "/trip/wire" });
    expect(copied.privacy_changes).toEqual([
      { kind: "page", path: "/trip/wire", was: "public", now: "private, under /trip" },
    ]);
  });

  it("leave privacy_changes out when nothing crossed an edge", async () => {
    await privateTrip();
    expect(await call("move_page", { from: "/trip/day1", to: "/trip/day-one" })).not.toHaveProperty(
      "privacy_changes",
    );
  });
});

describe("a private path the caller cannot open, inside what they transfer", () => {
  type Call = (name: string, input?: Record<string, unknown>) => Promise<any>;
  let write: Call;

  // Someone who may write and delete across the site but was given nothing on a path the owner closed.
  async function siteWriter() {
    const writer = await t.signUp("writer@example.com");
    await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 4)`);
    return t.as(writer);
  }

  const file = (path: string) =>
    call("upload_asset", { path, file: new File(["a"], "a.txt", { type: "text/plain" }) });

  // Every private thing names something that goes, so each is a name the reply could let slip.
  async function closedInside(trip: Record<string, unknown> = {}) {
    await call("publish_page", { path: "/trip", content: "# Trip", ...trip });
    await call("put_item", { path: "/trip/kinds", id: "museum", fields: { name: "Museum" } });
    await file("/trip/map.txt");
    await call("publish_page", { path: "/trip/kept", content: "[trip](/p/trip) /data/trip/kinds.json" });
    await call("put_item", { path: "/trip/kept/stops", id: "louvre", fields: { kind: "museum" } });
    await call("set_collection_refs", { path: "/trip/kept/stops", refs: { kind: "/trip/kinds" } });
    await file("/trip/kept/a.txt");
    await call("set_privacy", { path: "/trip/kept", private: true });
    const writer = await siteWriter();
    write = (name, input = {}) => writer.call(name, input) as Promise<any>;
  }

  const paths = async (path: string) => {
    const held = await call("list_bundle", { path });
    return [...held.pages, ...held.collections, ...held.assets].map((entry: { path: string }) => entry.path);
  };
  const KEPT = ["/trip/kept", "/trip/kept/stops", "/trip/kept/a.txt"];
  const status = async (url: string) => (await t.fetch(url, { redirect: "manual" })).status;

  it("is not named by a reference to it, which still travels", async () => {
    await closedInside();
    await call("set_collection_refs", { path: "/trip/kinds", refs: { stop: "/trip/kept/stops" } });
    const refsIn = (entries: { refs?: unknown }[]) => entries.flatMap((entry) => (entry.refs ? [entry.refs] : []));
    const unnamed = [{ stop: null }];
    expect(refsIn((await write("list_bundle", { path: "/trip" })).collections)).toEqual(unnamed);
    expect(refsIn((await write("copy_bundle", { from: "/trip", to: "/copy" })).resources)).toEqual(unnamed);
    expect(refsIn((await write("copy_bundle", { from: "/trip", to: "/copy", confirm: true })).resources)).toEqual(unnamed);
    expect(refsIn((await call("list_bundle", { path: "/copy" })).collections)).toEqual([{ stop: "/trip/kept/stops" }]);
  });

  it.each([
    ["copy_bundle", { from: "/trip", to: "/copy" }],
    ["move_bundle", { from: "/trip", to: "/copy" }],
    ["delete_bundle", { path: "/trip" }],
  ])("is left where it is and never named by %s", async (verb, input) => {
    await closedInside();
    expect(JSON.stringify(await write(verb, input))).not.toContain("kept");
    const done = await write(verb, { ...input, confirm: true });
    expect(done.applied).toBe(true);
    expect(done.resources).toHaveLength(3);
    expect(JSON.stringify(done)).not.toContain("kept");
    const stayed = verb === "copy_bundle" ? ["/trip", "/trip/kinds", "/trip/map.txt", ...KEPT] : KEPT;
    expect((await paths("/trip")).sort()).toEqual([...stayed].sort());
    if (verb !== "delete_bundle") expect(await paths("/copy")).toEqual(["/copy", "/copy/kinds", "/copy/map.txt"]);
    expect(await status("/p/copy/kept")).toBe(404);
    expect(await status("/data/copy/kept/stops.json")).toBe(404);
    expect(await status("/assets/copy/kept/a.txt")).toBe(404);
  });

  it.each([
    ["copy_page", { from: "/trip", to: "/copy" }],
    ["move_page", { from: "/trip", to: "/copy" }],
    ["delete_page", { path: "/trip" }],
  ])("is not named in rest_of_bundle by %s", async (verb, input) => {
    await closedInside();
    const done = await write(verb, input);
    expect(done.rest_of_bundle).toEqual([
      { kind: "collection", path: "/trip/kinds" },
      { kind: "asset", path: "/trip/map.txt" },
    ]);
    expect(JSON.stringify(done)).not.toContain("kept");
    expect(await paths("/trip")).toEqual(expect.arrayContaining(KEPT));
  });

  it("is not named when the never-published page above it goes", async () => {
    await closedInside({ draft: true });
    await call("delete_page", { path: "/trip/kept" });
    const done = await write("move_bundle", { from: "/trip", to: "/copy", confirm: true });
    expect(done.resources).toHaveLength(3);
    expect(JSON.stringify(done)).not.toContain("kept");
  });

  it("answers a bundle holding nothing else as one that is empty", async () => {
    await closedInside();
    await write("delete_bundle", { path: "/trip", confirm: true });
    expect(await refusal(write("delete_bundle", { path: "/trip", confirm: true }))).toBe(
      "400 Nothing is at or under /trip.",
    );
    expect(await paths("/trip")).toEqual(KEPT);
  });

  it("goes with the bundle when the owner transfers it", async () => {
    await closedInside();
    expect((await call("move_bundle", { from: "/trip", to: "/copy", confirm: true })).resources).toHaveLength(6);
  });
});

describe("an asset whose bytes are gone", () => {
  it("can still be deleted, so its listing row does not outlive it", async () => {
    await call("upload_asset", { path: "/gone/a.txt", file: new File(["a"], "a.txt", { type: "text/plain" }) });
    const [row] = await t.db.select().from(assets).where(eq(assets.path, "/gone/a.txt"));
    await t.files.delete(assetFile(row.asset));
    expect((await call("delete_asset", { path: "/gone/a.txt" })).applied).toBe(true);
    expect((await call("list_assets", {})).assets).toEqual([]);
  });
});

describe("an asset target holding ~", () => {
  it("is refused, by a bundle as by an asset, and nothing moves", async () => {
    await call("upload_asset", { path: "/trip/a.txt", file: new File(["a"], "a.txt", { type: "text/plain" }) });
    expect(await refusal(call("move_asset", { from: "/trip/a.txt", to: "/x~a.txt" }))).toMatch(/^400 .*~/);
    expect(await refusal(call("copy_asset", { from: "/trip/a.txt", to: "/x~a.txt" }))).toMatch(/^400 .*~/);
    expect(await refusal(call("move_bundle", { from: "/trip", to: "/x~y", confirm: true }))).toMatch(/^400 .*~/);
    expect((await call("list_assets", {})).assets).toMatchObject([{ path: "/trip/a.txt" }]);
  });
});
