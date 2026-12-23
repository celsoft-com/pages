import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testApp } from "@celsoft/platform/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "./worker";

type Site = Awaited<ReturnType<typeof testApp>>;

let sites: Site[];
let servers: Server[];
let dir: string;

beforeEach(async () => {
  sites = [];
  servers = [];
  dir = await mkdtemp(join(tmpdir(), "pages-migrate-"));
});
afterEach(async () => {
  for (const server of servers) await new Promise((done) => server.close(done));
  for (const site of sites) await site.close();
  await rm(dir, { recursive: true, force: true });
});

// A site with an owner, a manage token and an address on this machine for the scripts to call.
async function site(alter: (path: string, body: string) => string = (_path, body) => body) {
  const t: Site = await testApp(app);
  sites.push(t);
  const owner = await t.signUp("owner@example.com");
  const minted = await t.as(owner).fetch("/api/auth/api-key/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "migrate", metadata: { cap: "manage" } }),
  });
  const { key } = (await minted.json()) as { key: string };
  const server = createServer(async (request, reply) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { authorization, "content-type": type } = request.headers;
    const response = await t.fetch(request.url!, {
      method: request.method,
      redirect: "manual",
      headers: { ...(authorization ? { authorization } : {}), ...(type ? { "content-type": type } : {}) },
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    });
    reply.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "text/plain" });
    reply.end(alter(request.url!, await response.text()));
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const call = (name: string, input: Record<string, unknown> = {}) => t.as(owner).call(name, input) as Promise<any>;
  return { t, call, key, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function run(script: string, args: string[], env: Record<string, string>): Promise<{ code: number; output: string }> {
  return new Promise((done) =>
    execFile(process.execPath, [`scripts/${script}`, ...args], { env: { ...process.env, ...env } }, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, output: out + err }),
    ),
  );
}

describe("a migration", () => {
  it("exports a never-published page and keeps it unpublished on the target, without rewriting it twice", async () => {
    const from = await site();
    await from.call("publish_page", { path: "/live", content: "# Live" });
    await from.call("publish_page", { path: "/hush", content: "# Hush", meta: { kind: "post" }, draft: true });
    expect(await run("migrate-content.mjs", ["--source", from.url, "--token-env", "FROM", "--export", dir], { FROM: from.key })).toMatchObject({ code: 0 });
    const { pages } = JSON.parse(await readFile(join(dir, "content.json"), "utf8"));
    expect(pages.find((p: { path: string }) => p.path === "/hush")).toMatchObject({ published: false, content: "" });

    const to = await site();
    const args = ["--source", dir, "--target", to.url, "--redirect-old-paths"];
    const first = await run("migrate-content.mjs", args, { TARGET_TOKEN: to.key });
    expect(first.code, first.output).toBe(0);
    expect((await to.t.fetch("/p/live")).status).toBe(200);
    expect((await to.t.fetch("/p/hush")).status).toBe(404);
    expect((await to.call("list_redirects")).redirects.map((r: { from: string }) => r.from)).toEqual(["/live"]);
    expect(await to.call("get_page", { path: "/hush", draft: true })).toMatchObject({
      content: "# Hush",
      title: "Hush",
      meta: { kind: "post" },
      published: false,
    });

    expect((await run("migrate-content.mjs", args, { TARGET_TOKEN: to.key })).output).toContain("nothing to write");
    const verified = await run("verify-content.mjs", ["--source", dir, "--target", to.url], { TARGET_TOKEN: to.key });
    expect(verified.code, verified.output).toBe(0);
    await to.call("publish_draft", { path: "/hush" });
    const differs = await run("verify-content.mjs", ["--source", dir, "--target", to.url], { TARGET_TOKEN: to.key });
    expect(differs).toMatchObject({ code: 1, output: expect.stringContaining("never published in the source") });
  });

  it("refuses a target that would publish it, and writes nothing", async () => {
    const from = await site();
    await from.call("publish_page", { path: "/live", content: "# Live" });
    await from.call("publish_page", { path: "/hush", content: "# Hush", draft: true });
    const old = await site((path, body) => {
      if (!path.startsWith("/api/platform/openapi.json")) return body;
      const document = JSON.parse(body);
      delete document.paths["/api/v1/publish_page"].post.requestBody.content["application/json"].schema.properties.draft;
      return JSON.stringify(document);
    });
    const { code, output } = await run(
      "migrate-content.mjs",
      ["--source", from.url, "--token-env", "FROM", "--target", old.url],
      { FROM: from.key, TARGET_TOKEN: old.key },
    );
    expect(code).toBe(1);
    expect(output).toMatch(/cannot keep a page unpublished.*\/hush/);
    expect((await old.call("list_pages")).pages).toEqual([]);
  });
});
