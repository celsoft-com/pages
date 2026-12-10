#!/usr/bin/env node
// Says how a site answers a token, without printing the token: who it acts as and its cap, the
// version the site runs, and how each read a migration makes answers.
//
//   node scripts/probe-site.mjs --site <url> --token-env NAME
import { parseArgs, SiteError } from "./content-sites.mjs";

const USER_AGENT = "pages-migrate/1";
const READS = ["get_site", "list_pages", "list_collections", "list_assets", "get_instructions"];

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const url = options.site?.replace(/\/+$/, "");
  const token = process.env[options["token-env"] ?? ""];
  if (!url || !token) throw new SiteError("usage: probe-site.mjs --site <url> --token-env NAME, with NAME set");
  const headers = { authorization: `Bearer ${token}`, "user-agent": USER_AGENT };

  const get = async (path) => {
    const response = await fetch(`${url}${path}`, { headers });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const line = (label, { status, body }, detail = "") =>
    console.log(`  ${label}: ${status}${detail || (body.error ? ` ${typeof body.error === "string" ? body.error : JSON.stringify(body.error)}` : "")}`);

  console.log(url);
  const caller = await get("/api/platform/caller");
  line("caller", caller, caller.status === 200 ? ` ${caller.body.user?.email} (role ${caller.body.user?.role}), cap ${caller.body.cap}` : "");
  const api = await get("/api/platform/openapi.json");
  line("openapi.json", api, api.status === 200 ? ` version ${api.body.info?.version}, ${Object.keys(api.body.paths ?? {}).length} paths` : "");
  for (const read of READS) line(`GET ${read}`, await get(`/api/v1/${read}`));
}

main().catch((error) => {
  console.error(`probe: ${error instanceof SiteError ? error.message : error.stack}`);
  process.exit(1);
});
