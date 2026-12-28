import { testApp } from "@celsoft/platform/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import app from "./worker";

// A deploy gives the Worker Cloudflare's rate limiter, ten a minute for each key, and testApp gives it none.
// This one counts the same way over a minute that never ends.
const counts = new Map<string, number>();
const AUTH_LIMIT = {
  limit: async ({ key }: { key: string }) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: counts.get(key)! <= 10 };
  },
};

let t: Awaited<ReturnType<typeof testApp>>;
beforeAll(async () => {
  t = await testApp(app, { env: { AUTH_LIMIT } as unknown as Record<string, string> });
});
afterAll(() => t?.close());

it.each([
  ["change-password", (password: string) => ({ currentPassword: password, newPassword: "a new long password" })],
  ["verify-password", (password: string) => ({ password })],
])("holds %s to ten tries a minute from one client", async (route, body) => {
  const person = await t.signUp(`${route}@example.com`);
  const attempt = async (password: string, ip: string) => {
    const response = await t.as(person).fetch(`/api/auth/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify(body(password)),
    });
    return response.status;
  };

  for (let tries = 1; tries <= 10; tries++) expect(await attempt("a wrong password", "192.0.2.1"), `try ${tries}`).toBe(400);
  expect(await attempt("a wrong password", "192.0.2.1")).toBe(429);
  expect(await attempt(person.password, "192.0.2.1")).toBe(429);

  const session = (await (await t.as(person).fetch("/api/auth/get-session")).json()) as { user: { email: string } } | null;
  expect(session?.user.email).toBe(person.email);
  expect(await attempt(person.password, "192.0.2.2")).toBe(200);
});
