import { testApp } from "@celsoft/platform/testing";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  await call("put_item", {
    path: "/venues",
    id: "a",
    fields: { name: "Café Rouge", section: "north", stars: 4 },
  });
  await call("put_item", {
    path: "/venues",
    id: "b",
    fields: { name: "Acme Corporation", section: "south", stars: 4 },
  });
  await call("put_item", {
    path: "/venues",
    id: "c",
    fields: { name: "Blue Door", section: "north", stars: 2 },
  });
}

describe("put_item", () => {
  it("creates the collection and round-trips nested values", async () => {
    const fields = {
      name: "X",
      tags: ["a", "b"],
      where: { lat: 1.5, rows: [{ n: 1 }] },
    };
    const put = await call("put_item", {
      path: "/Things.json",
      id: "x",
      fields,
    });
    expect(put).toMatchObject({
      path: "/things",
      id: "x",
      rev: 1,
      created: true,
    });
    expect(put.url).toMatch(/\/data\/things\.json$/);
    expect(await call("get_item", { path: "/things", id: "x" })).toMatchObject({
      rev: 1,
      item: { id: "x", ...fields },
    });
  });

  it("needs the rev to update, and refuses a stale one", async () => {
    await call("put_item", { path: "/t", id: "x", fields: { n: 1 } });
    expect(await refusal(call("put_item", { path: "/t", id: "x", fields: { n: 2 } }))).toMatch(
      /^409 .*already exists at rev 1/,
    );
    expect(
      await call("put_item", {
        path: "/t",
        id: "x",
        fields: { n: 2 },
        if_rev: 1,
      }),
    ).toMatchObject({ rev: 2 });
    expect(await refusal(call("put_item", { path: "/t", id: "x", fields: { n: 3 }, if_rev: 1 }))).toMatch(
      /^409 .*has changed since you read it/,
    );
  });

  it("merges by default and replaces when merge is false", async () => {
    await call("put_item", { path: "/t", id: "x", fields: { a: 1, b: 2 } });
    await call("put_item", {
      path: "/t",
      id: "x",
      fields: { b: 3 },
      if_rev: 1,
    });
    expect((await call("get_item", { path: "/t", id: "x" })).item).toEqual({
      id: "x",
      a: 1,
      b: 3,
    });
    await call("put_item", {
      path: "/t",
      id: "x",
      fields: { c: 4 },
      merge: false,
      overwrite: true,
    });
    expect((await call("get_item", { path: "/t", id: "x" })).item).toEqual({
      id: "x",
      c: 4,
    });
  });
});

describe("list_items and list_collections", () => {
  it("projects fields and pages", async () => {
    await seed();
    const listed = await call("list_items", {
      path: "/venues",
      fields: ["name"],
      limit: 1,
      offset: 1,
    });
    expect(listed).toMatchObject({
      total: 3,
      offset: 1,
      items: [{ id: "b", item: { id: "b", name: "Acme Corporation" } }],
    });
    expect(Object.keys(listed.items[0].item)).toEqual(["id", "name"]);
    const { collections } = await call("list_collections", {});
    expect(collections).toMatchObject([{ path: "/venues", items: 3 }]);
  });
});

describe("count_items", () => {
  it("groups and filters, numbers included", async () => {
    await seed();
    expect(await call("count_items", { path: "/venues", group_by: ["section"] })).toMatchObject({
      total: 3,
      rows: [
        { section: "north", count: 2 },
        { section: "south", count: 1 },
      ],
    });
    const filter = "$[?@.stars == 4]";
    expect(
      await call("count_items", {
        path: "/venues",
        group_by: ["section"],
        filter,
      }),
    ).toMatchObject({
      total: 2,
      filter,
      rows: [
        { section: "north", count: 1 },
        { section: "south", count: 1 },
      ],
    });
    expect(
      await call("count_items", {
        path: "/venues",
        group_by: ["section"],
        filter: "$[?@.stars > 2 && @.section == 'north']",
      }),
    ).toMatchObject({ total: 1 });
  });

  it("refuses a filter that is not a query or selects less than an item", async () => {
    await seed();
    expect(
      await refusal(
        call("count_items", {
          path: "/venues",
          group_by: ["section"],
          filter: "$[?@.stars ==",
        }),
      ),
    ).toMatch(/^400 .*filter: unexpected/);
    expect(
      await refusal(
        call("count_items", {
          path: "/venues",
          group_by: ["section"],
          filter: "$[*].name",
        }),
      ),
    ).toMatch(/^400 .*is not a whole item/);
  });
});

describe("search_items and match_names", () => {
  it("search finds items across collections", async () => {
    await seed();
    const found = await call("search_items", {
      query: "section=north",
      fields: ["name"],
    });
    expect(found.total).toBe(2);
    expect(found.matches.map((m: { id: string }) => m.id)).toEqual(["a", "c"]);
  });

  it("match_names finds spelling variants within a partition", async () => {
    await seed();
    const matched = await call("match_names", {
      path: "/venues",
      names: ["Cafe Rouge", "Acme Corp."],
      filter: '$[?@.section == "north"]',
    });
    expect(matched.results[0].matches[0]).toMatchObject({ id: "a" });
    expect(matched.results[1].matches).toEqual([]);
  });
});

describe("delete_item and reorder_items", () => {
  it("reorders by naming the front", async () => {
    await seed();
    expect(await call("reorder_items", { path: "/venues", ids: ["c"] })).toEqual({
      path: "/venues",
      moved: ["c"],
      rest: 2,
    });
    const listed = await call("list_items", { path: "/venues" });
    expect(listed.items.map((i: { id: string }) => i.id)).toEqual(["c", "a", "b"]);
  });

  it("refuses to orphan a reference unless forced", async () => {
    await call("put_item", { path: "/kinds", id: "bar", fields: {} });
    await call("put_item", { path: "/drinks", id: "ale", fields: {} });
    await call("set_collection_refs", {
      path: "/drinks",
      refs: { kind: "/kinds" },
    });
    await call("put_item", {
      path: "/drinks",
      id: "ale",
      fields: { kind: "bar" },
      if_rev: 1,
    });
    expect(
      await refusal(
        call("put_item", {
          path: "/drinks",
          id: "gin",
          fields: { kind: "baar" },
        }),
      ),
    ).toMatch(/^400 .*is not an id in \/kinds\. Closest ids: bar/);
    expect(await refusal(call("delete_item", { path: "/kinds", id: "bar" }))).toMatch(/^400 .*would orphan 1 record/);
    const forced = await call("delete_item", {
      path: "/kinds",
      id: "bar",
      force: true,
    });
    expect(forced.orphaned).toMatchObject([{ path: "/drinks", field: "kind", count: 1 }]);
    expect(await call("check_refs", { path: "/drinks" })).toMatchObject({
      checked: 1,
      broken: [{ id: "ale", value: "bar" }],
    });
  });

  it("check_refs says when nothing was checked", async () => {
    await seed();
    expect(await call("check_refs", { path: "/venues" })).toMatchObject({
      checked: 0,
      warning: expect.any(String),
    });
  });
});

describe("a reference across a private path the caller cannot open", () => {
  type Call = (name: string, input: Record<string, unknown>) => Promise<any>;
  let write: Call;

  beforeEach(async () => {
    await call("put_item", { path: "/pub", id: "one", fields: {} });
    await call("put_item", { path: "/secret/people", id: "alice-secret", fields: {} });
    await call("put_item", { path: "/secret/links", id: "link-secret", fields: { to: "one" } });
    await call("set_collection_refs", { path: "/secret/links", refs: { to: "/pub" } });
    await call("set_privacy", { path: "/secret", private: true });
    // Someone who may write the site but was given nothing on a path the owner closed.
    const writer = await t.signUp("writer@example.com");
    await t.db.execute(sql`insert into access_grant (point_id, user_id, level) values ('site', ${writer.id}::uuid, 3)`);
    write = (name, input) => t.as(writer).call(name, input) as Promise<any>;
  });

  it("is refused by set_collection_refs as naming the path is, and nothing is declared", async () => {
    const refused = await refusal(write("set_collection_refs", { path: "/pub", refs: { who: "/secret/people" } }));
    expect(refused).toBe(await refusal(write("get_item", { path: "/secret/people", id: "x" })));
    expect(refused).toMatch(/^404 /);
    expect(refused).not.toMatch(/secret/);
    expect(await refusal(write("set_collection_refs", { path: "/pub", refs: { who: "/secret/none" } }))).toBe(refused);
    expect((await call("check_refs", { path: "/pub" })).refs_declared).toEqual({});
  });

  it("still holds in put_item when the owner declared it, naming neither the path nor an id", async () => {
    await call("set_collection_refs", { path: "/pub", refs: { who: "/secret/people" } });
    for (const who of ["zzz", "alice-secre"]) {
      const refused = await refusal(write("put_item", { path: "/pub", fields: { who } }));
      expect(refused).toMatch(/^400 Field "who" value .* is not an id in the collection it references/);
      expect(refused).not.toMatch(/\/secret|alice-secret/);
    }
    expect(await refusal(call("put_item", { path: "/pub", fields: { who: "zzz" } }))).toMatch(
      /is not an id in \/secret\/people\. Ids there include: alice-secret/,
    );
  });

  it("shows as declared but never named in list_collections and check_refs, and in full to the owner", async () => {
    await call("put_item", { path: "/pub", id: "two", fields: { who: "nobody", to: "nowhere" } });
    await call("put_item", { path: "/open", id: "o", fields: {} });
    await call("set_collection_refs", { path: "/pub", refs: { who: "/secret/people", to: "/open" } });
    const reader = t.as(await t.signUp("reader@example.com"));
    const read: Call = (name, input) => reader.call(name, input) as Promise<any>;

    for (const [as, who] of [[read, null], [write, null], [call, "/secret/people"]] as const) {
      const listed = await as("list_collections", {});
      const refs = { who, to: "/open" };
      expect(listed.collections.find((c: { path: string }) => c.path === "/pub").refs).toEqual(refs);
      const checked = await as("check_refs", { path: "/pub" });
      expect(checked).toEqual({
        path: "/pub",
        checked: 2,
        refs_declared: refs,
        broken: [
          { id: "two", field: "who", value: "nobody", references: who },
          { id: "two", field: "to", value: "nowhere", references: "/open" },
        ],
      });
      if (who === null) expect(JSON.stringify([listed, checked])).not.toContain("secret");
    }
  });

  it("is counted and never named by delete_item", async () => {
    await call("put_item", { path: "/open", id: "o", fields: { to: "one" } });
    await call("set_collection_refs", { path: "/open", refs: { to: "/pub" } });
    const refused = await refusal(write("delete_item", { path: "/pub", id: "one" }));
    expect(refused).toMatch(/^400 .*would orphan 2 records .*: 1 in \/open via to, 1 in collections you cannot open\./);
    expect(refused).not.toContain("secret");

    const forced = await write("delete_item", { path: "/pub", id: "one", force: true });
    expect(forced).toMatchObject({ orphaned: [{ path: "/open", field: "to", count: 1, ids: ["o"] }], orphaned_unseen: 1 });
    expect(JSON.stringify(forced)).not.toContain("secret");
  });

  it("is named in full to the owner", async () => {
    expect(await refusal(call("delete_item", { path: "/pub", id: "one" }))).toMatch(/: 1 in \/secret\/links via to\./);
    expect(await call("delete_item", { path: "/pub", id: "one", force: true })).toMatchObject({
      orphaned: [{ path: "/secret/links", ids: ["link-secret"] }],
      orphaned_unseen: 0,
    });
  });
});

describe("access", () => {
  it("lets anyone signed in read but only the owner write", async () => {
    await seed();
    const guest = await t.signUp("guest@example.com");
    expect(await t.as(guest).call("get_item", { path: "/venues", id: "a" })).toMatchObject({ id: "a" });
    expect(await refusal(t.as(guest).call("put_item", { path: "/venues", fields: { name: "x" } }))).toMatch(
      /^404 not found/,
    );
  });
});
