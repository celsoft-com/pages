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

const call = (name: string, input: Record<string, unknown>) => t.as(owner).call(name, input) as Promise<any>;
const upload = (path: string, content: string | Uint8Array<ArrayBuffer>, type = "text/css") =>
  call("upload_asset", { file: new File([content], path.split("/").pop()!, { type }), path });
const refusal = (promise: Promise<unknown>): Promise<string | null> =>
  promise.then(
    () => null,
    (error) => `${(error as { status: number }).status} ${(error as Error).message}`,
  );
// One transparent pixel.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const photo = () => new File(["JPEG"], "Photo.JPG", { type: "image/jpeg" });

it("refuses an upload over the limit with both sizes in MB", async () => {
  const video = new File([new Uint8Array(140 * 1024 * 1024)], "trip.mp4", { type: "video/mp4" });
  expect(await refusal(call("upload_asset", { file: video, path: "/trip.mp4" }))).toMatch(/the file is 140 MB; this takes files up to 100 MB/);
  expect(await call("list_assets", {})).toEqual({ assets: [] });
});

describe("list_assets", () => {
  it("lists nothing on a new site", async () => {
    expect(await call("list_assets", {})).toEqual({ assets: [] });
  });
});

describe("upload_asset", () => {
  it("files it at its path and serves the bytes there", async () => {
    const uploaded = await call("upload_asset", { file: photo(), path: "/Trip/Images/photo.jpg" });
    expect(uploaded).toMatchObject({
      path: "/trip/images/photo.jpg",
      filename: "Photo.JPG",
      content_type: "image/jpeg",
      bytes: 4,
    });
    expect(uploaded.url).toMatch(/\/assets\/trip\/images\/photo\.jpg$/);
    const served = await t.fetch("/assets/trip/images/photo.jpg");
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(await served.text()).toBe("JPEG");
    expect((await call("list_assets", {})).assets).toMatchObject([{ path: "/trip/images/photo.jpg", bytes: 4 }]);
  });

  it("takes a small PNG from an MCP client and stores it", async () => {
    const client = t.as(owner);
    const { result: listed } = (await client.mcp("tools/list")) as any;
    const tool = listed.tools.find((x: { name: string }) => x.name === "upload_asset");
    expect(tool.inputSchema.properties.file.anyOf).toMatchObject([
      { type: "object", properties: { name: { type: "string" }, type: { type: "string" }, base64: { type: "string" } } },
      { type: "object", properties: { upload: { type: "string" } } },
    ]);

    const reply = (await client.mcp("tools/call", {
      name: "upload_asset",
      arguments: { file: { name: "dot.png", type: "image/png", base64: PNG }, path: "/trip/dot.png" },
    })) as any;
    expect(reply.error).toBeUndefined();
    expect(reply.result.isError, JSON.stringify(reply.result)).toBeFalsy();

    const served = await t.fetch("/assets/trip/dot.png");
    expect([served.status, served.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(Buffer.from(await served.arrayBuffer()).toString("base64")).toBe(PNG);
    expect((await call("list_assets", {})).assets).toMatchObject([{ path: "/trip/dot.png", filename: "dot.png" }]);
  });

  it("stores a file with no path under a hash of its bytes", async () => {
    const uploaded = await call("upload_asset", { file: photo() });
    expect(uploaded.path).toBeNull();
    expect(uploaded.url).toMatch(/\/assets\/[0-9a-f]{32}\.jpg$/);
    expect(await (await t.fetch(new URL(uploaded.url).pathname)).text()).toBe("JPEG");
  });

  it("refuses a path holding ~, which its key spells /", async () => {
    await expect(call("upload_asset", { file: photo(), path: "/a~b.jpg" })).rejects.toMatchObject({ status: 400 });
    expect((await call("list_assets", {})).assets).toEqual([]);
  });

  it("keeps only the last part of a filename that is a path", async () => {
    const file = new File(["x"], "a/../../icons/play.svg", { type: "image/svg+xml" });
    expect(await call("upload_asset", { file, path: "/play.svg" })).toMatchObject({ filename: "play.svg", path: "/play.svg" });
  });

  it("refuses a filename holding a backslash or a control character, or naming a folder", async () => {
    for (const name of ["a\\b.jpg", "a\nb.jpg", "..", "a/..", "a/"])
      await expect(call("upload_asset", { file: new File(["x"], name, { type: "text/plain" }) })).rejects.toMatchObject({
        status: 400,
      });
    expect((await call("list_assets", {})).assets).toEqual([]);
  });

  it("refuses anyone who may not write there", async () => {
    const guest = await t.signUp("guest@example.com");
    await expect(t.as(guest).call("upload_asset", { file: photo(), path: "/x.jpg" })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("get_asset", () => {
  it("returns a text file, whole or in part", async () => {
    await upload("/root/site.css", "\uFEFFa {}\nb {}\n");
    expect(await call("get_asset", { path: "/root/site.css" })).toMatchObject({
      path: "/root/site.css",
      content_type: "text/css",
      content: "\uFEFFa {}\nb {}\n",
    });
    expect(await call("get_asset", { path: "/root/site.css", find: "b" })).toMatchObject({
      total: 3,
      lines: [{ line: 2, text: "b {}" }],
    });
    for (const [name, type] of [["a.js", "text/javascript"], ["a.svg", "image/svg+xml"], ["a.json", "application/json"], ["a.txt", "text/plain"]]) {
      await upload(`/${name}`, "x", type);
      expect((await call("get_asset", { path: `/${name}` })).content).toBe("x");
    }
  });

  it("refuses a binary file, whatever it calls itself, and one too long", async () => {
    await upload("/photo.png", new Uint8Array([137, 80, 78, 71]), "image/png");
    await upload("/fake.css", new Uint8Array([0xff, 0xfe, 0x00]));
    await upload("/big.css", "x".repeat(256 * 1024 + 1));
    expect(await refusal(call("get_asset", { path: "/photo.png" }))).toMatch(/^400 .*image\/png, not a text file/);
    expect(await refusal(call("get_asset", { path: "/fake.css" }))).toMatch(/^400 .*not a text file/);
    expect(await refusal(call("get_asset", { path: "/big.css" }))).toMatch(/^400 \/big\.css is 256 KB and 1 byte; a tool returns text up to 256 KB\. /);
    expect(await refusal(call("get_asset", { path: "/none.css" }))).toBe("400 No asset exists at /none.css");
  });

  it("refuses a private file the caller may not read, by its path and by its key", async () => {
    await upload("/trip/notes.txt", "secret", "text/plain");
    await call("set_privacy", { path: "/trip", private: true });
    const guest = t.as(await t.signUp("guest@example.com"));
    expect(await refusal(guest.call("get_asset", { path: "/trip/notes.txt" }))).toMatch(/^404 not found/);
    expect(await refusal(guest.call("get_asset", { path: "/trip~notes.txt" }))).toMatch(/^400 No asset exists/);
    expect((await call("get_asset", { path: "/trip/notes.txt" })).content).toBe("secret");
  });
});
