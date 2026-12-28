import { readFileSync } from "node:fs";
import { testApp } from "@celsoft/platform/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "./worker";

// A script in a page from before this app held scripts back, or in one with full access, shares the site's
// address, so a window or a frame it holds on a screen is one it can read and press. Every screen that shows a
// secret or acts for the reader refuses both.
let t: Awaited<ReturnType<typeof testApp>>;
beforeAll(async () => {
  t = await testApp(app);
});
afterAll(() => t?.close());

const refusesBoth = (headers: Headers, path: string) => {
  expect(headers.get("cross-origin-opener-policy"), path).toBe("same-origin");
  expect(headers.get("content-security-policy"), path).toContain("frame-ancestors 'none'");
  expect(headers.get("x-frame-options"), path).toBe("DENY");
};

// The admin is a static file, whose headers Cloudflare reads from dist/_headers. testApp sends none of them, so
// this reads the file as Cloudflare does: a path, with * for anything, then its headers indented under it.
function staticHeaders(path: string): Headers {
  const headers = new Headers();
  let applies = false;
  for (const line of readFileSync("dist/_headers", "utf8").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) {
      const colon = line.indexOf(":");
      if (applies) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    } else {
      const [start, ...rest] = line.trim().split("*");
      applies = rest.length > 0 ? path.startsWith(start) : path === start;
    }
  }
  return headers;
}

describe("a screen no page on the site can hold", () => {
  it("is each of the platform's own, as this app serves them", async () => {
    const owner = await t.signUp("owner@example.com");
    for (const path of ["/login", "/signup", "/forgot", "/reset?token=x"]) refusesBoth((await t.fetch(path)).headers, path);
    for (const path of ["/tokens", "/invites", "/connected-apps"]) {
      const response = await t.as(owner).fetch(path);
      expect(response.status, path).toBe(200);
      refusesBoth(response.headers, path);
    }
  });

  it("is the admin", () => refusesBoth(staticHeaders("/admin/"), "/admin/"));

  it("is the drop page", async () => {
    const response = await t.fetch("/drop/any");
    expect(response.status).toBe(200);
    refusesBoth(response.headers, "/drop/any");
  });

  it("is not a page of the site, which opens windows and is framed as it always was", async () => {
    const response = await t.fetch("/");
    expect(response.headers.get("cross-origin-opener-policy")).toBeNull();
    expect(response.headers.get("x-frame-options")).toBeNull();
    expect([...staticHeaders("/robots.txt")]).toEqual([]);
  });
});
