import { testApp } from "@celsoft/platform/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "./worker";

// A page on another host of the same parent domain cannot set a __Host- cookie here, but it can set one named
// with an invisible character first, which a reader that trims the name takes for the site's own. It can also set
// one with a name from before __Host-, which has the platform rewrite every cookie of the request.
const DISGUISE = "\u00a0";
const OLD_NAME = "platform_link_x=1";

let t: Awaited<ReturnType<typeof testApp>>;
let owner: Awaited<ReturnType<typeof t.signUp>>;
let other: Awaited<ReturnType<typeof t.signUp>>;

beforeAll(async () => {
  t = await testApp(app, { env: { APP_URL: "https://pages.test" } });
  owner = await t.signUp("owner@example.com");
  other = await t.signUp("other@example.com");
});
afterAll(() => t?.close());

const each = (cookies: string, change: (cookie: string) => string) => cookies.split("; ").map(change).join("; ");
const disguised = (cookies: string) => each(cookies, (cookie) => DISGUISE + cookie);

const listShares = async (cookie: string) => (await t.fetch("/api/v1/list_shares", { headers: { cookie } })).status;
const signedInAs = async (cookie: string) => {
  const session = (await (await t.fetch("/api/auth/get-session", { headers: { cookie } })).json()) as { user: { email: string } } | null;
  return session?.user.email ?? null;
};

describe("a cookie disguised as the site's own", () => {
  it("is no session", async () => {
    expect(owner.cookie).toMatch(/^__Host-better-auth\.session_token=/);
    expect(await listShares(owner.cookie)).toBe(200);
    expect(await listShares(disguised(owner.cookie))).toBe(401);
    expect(await listShares(`${disguised(owner.cookie)}; ${OLD_NAME}`)).toBe(401);
  });

  it("leaves the real session beside it as it was, whichever comes first", async () => {
    for (const cookies of [
      [disguised(other.cookie), owner.cookie, OLD_NAME],
      [owner.cookie, disguised(other.cookie), OLD_NAME],
    ]) {
      expect(await signedInAs(cookies.join("; "))).toBe(owner.email);
      expect(await listShares(cookies.join("; "))).toBe(200);
    }
  });

  it("opens no private page, and an opened share link still does", async () => {
    await t.as(owner).call("publish_page", { path: "/trip", content: "# Trip" });
    await t.as(owner).call("set_privacy", { path: "/trip", private: true });
    const { link } = (await t.as(owner).call("share_path", { path: "/trip", label: "Ana" })) as { link: string };
    const kept = await t.fetch("/api/platform/link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ link: link.split("#link=")[1] }),
    });
    const cookie = kept.headers.getSetCookie()[0].split(";")[0];
    expect(cookie).toMatch(/^__Host-platform_link_/);
    const open = async (sent: string) => (await t.fetch("/p/trip", { headers: { cookie: sent } })).status;
    expect([await open(cookie), await open(disguised(cookie))]).toEqual([200, 404]);
    expect(await open(cookie.replace("__Host-", ""))).toBe(200);
  });

  it("does not sign out a browser holding the names from before __Host-", async () => {
    const older = each(owner.cookie, (cookie) => cookie.replace("__Host-", "__Secure-"));
    expect(await signedInAs(older)).toBe(owner.email);
    expect(await signedInAs(disguised(older))).toBeNull();
  });
});
