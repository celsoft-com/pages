import type { testApp } from "@celsoft/platform/testing";

type Site = Awaited<ReturnType<typeof testApp>>;
type Person = Awaited<ReturnType<Site["signUp"]>>;

// A person's own API token, made as the /tokens screen makes one, password and all.
export async function tokenFor(t: Site, person: Person, cap: string): Promise<string> {
  const minted = await t.as(person).fetch("/api/auth/api-key/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: cap, metadata: { cap }, password: person.password }),
  });
  if (!minted.ok) throw new Error(`no token was made: ${minted.status} ${await minted.text()}`);
  return ((await minted.json()) as { key: string }).key;
}

// The platform's own pages carry a new script nonce in every answer, in the page and its CSP header, so two
// that are otherwise the same compare equal only without it.
export const withoutNonce = (text: string): string => text.replace(/\bnonce(-|=")[A-Za-z0-9+/]+=*/g, "nonce$1");
