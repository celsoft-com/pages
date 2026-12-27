import { testApp } from "@celsoft/platform/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "../worker";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;

beforeEach(async () => {
  t = await testApp(app);
  owner = await t.signUp("owner@example.com");
});
afterEach(() => t.close());

const call = (who: typeof owner, name: string, args: object) => t.as(who).call(name as never, args as never) as Promise<any>;

// The gate reads a path once and the lookup behind it reads it again, so a path that comes out different the
// second time would be gated as one place and answered from another.
describe("a path spelled to be read twice", () => {
  it("reaches nothing private", async () => {
    const reader = await t.signUp("reader@example.com");
    await call(owner, "publish_page", { path: "/trip", title: "Trip", content: "secret words" });
    await call(owner, "put_item", { path: "/trip", item: { id: "a", note: "secret words" } });
    await call(owner, "upload_asset", { file: new File(["secret words"], "notes.txt", { type: "text/plain" }), path: "/trip/notes.txt" });
    await call(owner, "set_privacy", { path: "/trip", private: true });
    for (const trip of ["/trip", "/%74rip", "/%2574rip", "/%252574rip", "/%2574rip%2520", "/trip.md.md", "/trip.html.md", "/%2574rip.md"])
      for (const [tool, args] of [
        ["get_page", { path: trip }],
        ["list_items", { path: trip }],
        ["get_item", { path: trip, id: "a" }],
        ["get_asset", { path: `${trip}/notes.txt` }],
        ["get_asset", { path: `${trip}/notes.txt%20` }],
      ] as const) {
        const answer = await call(reader, tool, args).then(JSON.stringify, (error: Error) => error.message);
        expect.soft(answer, `${tool} ${trip}`).not.toContain("secret words");
      }
    for (const trip of ["trip", "%2574rip", "%252574rip", "trip.md.md", "%2574rip.md"])
      for (const url of [`/p/${trip}`, `/data/${trip}.json`, `/assets/${trip}/notes.txt`, `/preview/${trip}`, `/preview-assets/${trip}/notes.txt`]) {
        expect.soft(await (await t.fetch(url)).text(), url).not.toContain("secret words");
        expect.soft(await (await t.as(reader).fetch(url)).text(), url).not.toContain("secret words");
      }
  });

  it("replaces only the file it is checked as", async () => {
    const upload = (path: string, body: string) =>
      call(owner, "upload_asset", { file: new File([body], "x.txt", { type: "text/plain" }), path });
    await upload("/trip/x.txt", "first");
    expect((await upload("/%2574rip/x.txt", "second")).path).toBe("/trip/x.txt");
    expect((await call(owner, "list_assets", {})).assets).toHaveLength(1);
  });
});
