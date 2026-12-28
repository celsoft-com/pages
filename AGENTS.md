# pages

<!-- @celsoft/platform:start -->
## @celsoft/platform

This app is built on @celsoft/platform. Before changing it, read the skills the installed version
ships, starting with `node_modules/@celsoft/platform/skills/celsoft-platform/SKILL.md`; every
skill is a `SKILL.md` under `node_modules/@celsoft/platform/skills/`, also copied to
`.claude/skills/`. To create the app or get it deployed, follow
`celsoft-platform-setup`. They match the installed version, so read them again after an
upgrade. This block is rewritten on install; edit outside it.
<!-- @celsoft/platform:end -->

A website its owner builds by talking to Claude, running on @celsoft/platform. The platform owns
sign-in, API tokens, the MCP server, access checks, caching, storage, the database and deploys;
this repo is the app on top: pages, collections, assets, templates and the tools that write them.

## Local development

```
mise run install      # npm dependencies, skipped when current
mise run typecheck
mise run test         # the suite once, in parallel; args pass through, e.g. -- src/transfer.test.ts
mise run build        # typecheck and build the admin into dist/, as every deploy does
mise run platform -- <command>   # any @celsoft/platform command, e.g. dev, upgrade
```

Tasks are executable zsh files under [mise-tasks/](mise-tasks), never an inline `[tasks]` table;
[_lib.sh](mise-tasks/_lib.sh) is sourced, not run, so it carries no `+x`. The npm scripts still
work and the tasks call them, so there is one definition of each command.

`mise run platform -- dev` runs the site on a local Postgres of its own, kept between runs, with the
app's own secrets from `.dev.vars`. `.env.secrets` is not one of its files: it holds only the tokens
`mise run migrate` and `mise run verify-content` read, so ignore `dev`'s advice to rename it.

Tests run the platform's real runtime through `testApp` from `@celsoft/platform/testing`, on a
local Postgres from the `embedded-postgres` dev dependency, with files in memory. Never build a
fake `app`.
The scripts under [scripts/](scripts) have their tests beside them as `*.test.mjs`, which stub
`fetch` for the site they would call.

## Deploys

pages deploys on a Platform Instance, which builds and deploys it from its repo; this repo has no
deploy workflow and holds no deploy secrets. A push to an app's repo on the instance deploys it,
and a pull request on that repo gets a preview at `pr-<n>.<the app's address>`. The app's name and
address are set in the instance when the app is added.

Each build installs, then runs `platform generate`, which runs the `generate` script in
[package.json](package.json) (also run on install and dev) to write the app's generated files, the
docs module today. It then runs the `build` script, which typechecks and builds the admin into
`dist/`. It runs no tests: [test.yml](.github/workflows/test.yml) runs typecheck, build and the suite
on GitHub, on every push to main and every pull request, and only in `celsoft-com/pages`, since a
site's own copy takes the file with each update.

A site gets a landing once its tests have passed and made a release: the same workflow then makes the
GitHub release `v<package.json version>-<run number>` at the tested commit, if it is still main's
head, and an instance updates its sites only to the latest release.

The platform features the app uses are in [platform.jsonc](platform.jsonc). Its `name`
and `hostname` are ignored by the instance and stay only because the installed framework still
requires them; drop them with the framework upgrade that makes them optional.

## Architecture

[worker.ts](src/worker.ts) is the whole app: `defineApp` with the endpoints, the served pages, the
schema, `invalidates: "all"` and the `site` access point.

- **Endpoints** live in [src/endpoints/](src/endpoints), one file per subsystem: pages, data,
  assets, site and transfer. Each is served at `/api/v1/<name>` and as an MCP tool at `/mcp`.
- **Served pages** are in [serve.ts](src/serve.ts):
  - `/`: the page at `/root`, or the generated contents of the site until one is published.
  - `/p/<path>`: a page. `/p/root` 301s to `/`.
  - `/data/<path>.json`: a collection as a bare array. `/data/_collections.json` is the index of
    every collection.
  - `/assets/<path>`: an uploaded file.
  - `/preview/<path>`: a page's working copy.
  - `/preview-assets/<path>`: a file as its writer reads it, hidden or not.
  - `/preview-layout`, `/preview-layout/p/<path>` and `/preview-layout/assets/<path>`: the live site
    wearing the layout draft.
  - `/drop/<id>`: where a person adds files for Claude to publish.
  - `/favicon.ico`: the site icon.
- **Static files** are `dist/`, served before the Worker: the admin and the drop page's script and
  styles, which Vite builds there, and [public/](public)'s files, such as `robots.txt`, which Vite copies in beside it.
  Their headers are in [public/_headers](public/_headers), which Cloudflare reads; `testApp` sends none of them.
- **Storage:** every page, collection and asset is a file in `app.files`
  ([store.ts](src/store.ts) names them: `pages/<path>.json`, `data/<path>.json`,
  `asset-files/<uuid>`), and the file is the truth. An asset's row names the file its bytes are in, and one with
  no name there is from before that and sits at `assets/<key>`. Postgres ([schema.ts](src/schema.ts)) holds a summary
  row per page, collection and asset for listings, `site_values` for the settings and the
  owner's instructions, and `layout_pieces` for the layout draft and the layout before the last publish.
- **Accounts:** the platform's sign-in at `/login` and `/signup`. Sign-up is by invite, and the
  first account is the owner. Personal API tokens are made at `/tokens`, each capped at a level.

## Rules

- **One path normalizer, two kinds of path.** [path.ts](src/pages/path.ts) is the only place any path is
  normalized. `normalizePath` is for pages and collections; `normalizeAssetPath` is for assets and exists because
  the page rules would eat a filename: they strip `.html`/`.md` and pop a trailing `index`, so an asset at
  `/docs/index.html` would become `/docs` and `/notes.md` would become `/notes`. Never point an asset at
  `normalizePath`. Both run until the path stops changing, so a normalized path normalizes to itself: the gate and
  the lookup behind it may each normalize, and `/trip.md.md` or `/%2574rip` must be one place to both.
  [encoded-paths.test.ts](src/endpoints/encoded-paths.test.ts) holds that for every door.
- **Every stored read goes through `hydrate`.** A file written before a field existed still has to come back
  carrying it. Adding a field to `Collection` means defaulting it in `hydrate` ([service.ts](src/data/service.ts))
  and nowhere else; pages have the same rule in `hydratePage` ([service.ts](src/pages/service.ts)), which is
  where `meta` is defaulted for a page stored before it existed.
- **The file is the truth, and a summary row is a cache of it.** `writeCollectionFile` in
  [service.ts](src/data/service.ts), `writePageFile` in [service.ts](src/pages/service.ts) and the asset service
  ([service.ts](src/assets/service.ts)) are the only places those files are written, transfer.ts included, and
  each writes the summary row after the file in the same function, so `list_pages` and `list_collections` answer
  from one query without opening every file. [store.test.ts](src/store.test.ts) fails on a second writer,
  because one reads as ordinary code and fails silently, in the listing only.
- **An asset's row says which file is live, so a batch switches at once.** New bytes always go to a new file
  (`newAssetFile`), never over one being served. `putAssets` stores every file first, then `pointRows` switches
  all the rows in one transaction, and only then do the replaced files go; a failure before the switch leaves
  every path as it was and removes what was stored. A move only changes rows. Never write bytes over an asset's
  live file, and always find it with `assetFile`, never from the key.
- **A file is never whole in memory.** Each can be 100 MB and a Worker has 128, so bytes are hashed, copied and
  stored as streams: `file.stream()` or `app.files.put(path, file, type)`, never `arrayBuffer()` on an upload.
- **A page has a live copy and at most one working copy.** `draft` on `Page` holds the body, title, format and
  meta being written; readers, listings, templates and the transfer scan see only the live fields, so revising a
  published page never takes it off the site. `/preview/<path>` renders the working copy, chrome and templates
  included, as a route of its own gated at `write` on the page's path ([serve.ts](src/serve.ts)) and never cached.
  It is a route and not `?preview` because a platform page handler is blind: it cannot tell the owner from a
  stranger, and a query only ever picks a cached copy, never who may see it. Anybody who may not
  write the page gets the platform's one 404 page, the same as for a path with nothing there, so a draft's
  existence never shows. With no build, the preview is the only gate a template meets before a reader, which is
  why `publish_draft` says to look at it first. A direct write to the live page leaves a working copy alone,
  since it is somebody's unpublished work.
- **A page never published is no page, by default.** `published` on `Page` is false until the first publish;
  such a page holds only `draft`, its live fields empty. `getPage` and `listPages` answer published pages only,
  so anything built on them treats it as an unknown path, with the same words and the same 404. Reading one
  takes `getStoredPage`, for a caller already known to have write on its path, or `listPagesForWriter`, which
  checks each one: never use either in a page handler (the preview route, gated at write, is the one
  exception), and never say `neverPublished` to a caller who has not passed that check. A new surface that
  reads pages adds its question to the before-and-after comparison in
  [unpublished.test.ts](src/endpoints/unpublished.test.ts). Without `draft: true`, `get_page`, `edit_page` and
  `update_page` refuse one rather than fall back to its draft, so an older client can neither publish it nor
  copy it out as live. A transfer keeps it unpublished, leaves no redirect, since that would name it to
  everyone, and over a live page makes it that page's working copy, never taking the live one down.
- **A file is hidden with the never-published page it is filed under.** [hidden.ts](src/hidden.ts) is the whole
  rule: the nearest page at or above the file decides, and while that page was never published `/assets`
  answers as for an unknown path, uncached, to everyone. A page route is blind and its gate knows only the URL, so
  the writer reads the file at `/preview-assets`, gated at `write`, never cached and byte for byte, since
  migrate-content reads it there. Tools give that address as `preview_url`, and both previews rewrite addresses to it
  ([preview-files.ts](src/preview-files.ts)); one a script assembles in the browser cannot be found, nor
  can an absolute one inside a hidden stylesheet, since that file is served as it is. `/root` hides
  nothing, because the whole site's stylesheets are there. `servedBefore` on the page keeps a draft from breaking a
  live section: when published pages sit under the path as the draft begins, files older than it stay served. It is
  recorded then and never worked out on a read, or publishing a page under the draft would uncover earlier files;
  so replacing a file keeps its `createdAt`. Every surface that lists files passes them through `withoutHidden`, and a
  new one adds its question to [unpublished-files.test.ts](src/endpoints/unpublished-files.test.ts).
- **A hidden file never becomes public as a side effect.** `discard_draft`, `delete_page` and `move_page` are refused
  when they would leave files open that only that page hides, unless `hidden_files` says `delete` or `make_public`.
  The site manager artifact recognizes the refusal by the word `hidden_files` and its two choices, so that
  wording is pinned by a test. Moving or copying the file itself is what was asked for, so it is done and reported
  in `privacy_changes`.
- **The layout draft is kept apart from everything it would change.** One set of pieces, each the whole new
  content of the head, header, footer or theme, a stored template or a text asset, sits in `layout_pieces` until
  it is published ([layout/service.ts](src/layout/service.ts)). No page, asset row or setting ever holds one, so
  nothing built on those can show it; only the `/preview-layout` routes and the layout tools read the table.
  Everything about it takes `manage` on the site, as `set_site_info` does, because it holds the head, and each
  template or file also takes `write` on its own path. So `get_layout_draft`, every reply that lists the draft, and
  `discard_layout_draft` with no part cover only the pieces the caller may write, through `writablePieces` and
  `inspectDraft`, and say nothing of the rest; a publish or restore that holds one is a 404 to them. The
  routes are gated at `manage` on the page's or file's path, which only the owner is ever granted on a private one.
  Saving, editing and discarding set `invalidates: []`: they change nothing a reader is served, and an editor saves as somebody types. A template's
  own page draft is a different thing: neither the preview nor a publish touches it, and `get_layout_draft` says
  when there is one. A new reader surface adds its question to `seenBy` in
  [layout.test.ts](src/endpoints/layout.test.ts).
- **A layout publish is a swap, and a restore is the same swap.** `swap` in
  [layout/service.ts](src/layout/service.ts) writes the files together, then the settings and the record in one
  transaction, and keeps what it replaced as `previous`, so restoring twice goes forward again. Storage and the
  database share no transaction, so a failure writes everything back and then calls `app.cache.clear()`, since a
  failed endpoint empties nothing. Each piece carries a hash of the live content it was made from, and one that
  no longer matches is refused with a 409 unless `overwrite` is passed. Broken Liquid is saved and reported by
  [check.ts](src/layout/check.ts), and refuses the publish. It walks the templates itself, each once, and never
  with liquidjs's `analyze`, which follows a template that renders itself until memory runs out; for the same
  reason a draft's render stops at a depth.
- **A preview sends only drafted files to a draft.** [preview.ts](src/layout/preview.ts) rewrites, in the finished
  HTML and in stylesheets and scripts, each address that resolves to a drafted file, and to a live stylesheet or
  script that leads to one. Everything else stays at `/assets`, and the preview's asset route redirects there for whatever the draft
  does not change. An address a script assembles from pieces cannot be found.
- **Page meta is strings, beside the body.** `meta` is facts about a page that are not its content, returned in
  the summary so a listing reads no bodies. Values are strings only; `path` and `title` are refused as keys
  because the page already has them, and a key is an identifier because it is also a CSS class and a template
  name. `update_page` merges meta and a `null` removes a key, so changing one fact never sends the body.
- **Organization is a filesystem, and nothing more.** A path is a bundle holding everything at or under it;
  [bundle.ts](src/bundle.ts) is the whole rule and stores nothing. Pages, collections and assets are all just
  things at paths, with no ownership relation between them. Matching is on segment arrays, never string
  prefixes: `/photos` does not hold `/photos-archive/lessons`, and [bundle.test.ts](src/bundle.test.ts) pins the
  neighbour cases, because the `startsWith` version passes most tests and in `delete_bundle` destroys a bundle
  nobody named. Never reintroduce an owner or a "belongs to" field, and never let a tool description say a page
  owns what sits under it: the tool text is where a client learns the model. `BUNDLES` in
  [shared.ts](src/endpoints/shared.ts) is the one statement of it that every bundle-aware tool carries.
- **Nothing may hold the whole site.** `/` is not a bundle: `list_bundle`, `delete_bundle` and every bundle
  transfer refuse it at either end. A page, collection or asset may still sit at `/`; it is simply not reachable
  through a bundle, and a collection there keeps its `/data/index.json` address.
- **The home page is the page at `/root`, and the contents is its default.** `/` serves the page stored at
  `ROOT_BUNDLE` when there is one, and otherwise the generated list of every public page,
  [contents.ts](src/pages/contents.ts), so a new site needs nothing written. `/` itself is never a page path,
  since it would be a second name for the home page, so publishing there is refused and names `/root`. `/root`
  is where the favicon sits, and it 301s to `/` so the home page has one URL. A read of `/root` with nothing
  stored says `/` is serving the contents and how to replace it, because a client told only that nothing is
  there cannot tell a default from a lost page.
- **Bundles are organization, never a boundary.** Nothing is rejected, moved or blocked by them.
  `set_collection_refs` may cross bundles and a page may fetch any collection.
- **Copy, move and delete are one service at four levels.** [transfer.ts](src/transfer.ts) is the whole of it:
  `planTransfer` gathers, validates and prices the operation, `applyTransfer` writes with an undo per write, and
  `runTransfer` is the one entry. A delete is a transfer with no target, which is why all twelve tools take the
  same arguments and return the same envelope. Adding a level or a verb means teaching that one engine, never a
  parallel path. Reorganizing must never be reduced to reading records out through a client and writing them
  back: that loses a value to a mistyped character, silently. A move reports what moved, what still names the
  path that has gone (`restOfBundle` is in transfer.ts for that) and what now points at nothing.
- **A transfer reads everything before it writes anything.** Sources are loaded and targets staged up front, each
  write carries its own undo, and a failure unwinds in reverse, so a half-populated target is never observable.
  Ids, array order, nested values and item revs survive exactly; a copy starts at fresh revs and a move carries
  them, and replacing a target bumps the rev past what it held so no rev a client holds is reused for different
  content.
- **A transfer never edits a page.** Pages hardcode their URLs and there is no reliable way to tell which strings
  in arbitrary HTML are one, so every move and delete reports the page lines still naming what it took away and
  touches none of them. The scan matches a collection's `/data` URL and its parent prefix, which is what finds a
  `const BASE = "/data/trip/"`, and a page path on segment boundaries so a link to `/trip` is not reported for
  `/tripwire`. A URL a page assembles from pieces cannot be found at all, which is why the reply reports lines to
  read rather than promising a clean result.
- **References follow the operation, not the collection.** A ref pointing at a collection moving in the same call
  is rewritten to its new path; one pointing outside it is left alone and then reported in `breaks`, because a
  move takes the source path away just as surely as a delete does. Cross-bundle references are legitimate, so the
  answer is to report the damage, never to refuse the move or to rewrite something the caller did not name.
- **Links are checked on demand, and the report states its scope.** `check_links`
  ([links.ts](src/pages/links.ts)) resolves every link a live page wrote out whole (markdown links, `href`,
  `src`, quoted `/data` and `/assets` literals). The platform's `app.routes.serves` answers for every route,
  screen and file it knows; the `/p`, `/preview`, `/data` and `/assets` claims match any path below them, so for
  those the checker asks whether a page, collection or asset is stored there. Never keep a list of the
  platform's routes in the app. It counts what it checked and says so when that was nothing, because a URL a
  template or script assembles cannot be seen and an empty list must not read as a clean site.
- **The site icon is a path, not a setting.** An asset named `favicon.ico`, `.svg`, `.png`, `.webp` or `.jpg` in
  the `/root` folder is the site icon, first name in that order wins, and [favicon.ts](src/favicon.ts) serves it
  at `/favicon.ico` with the type its name says, through a page claiming that path in [serve.ts](src/serve.ts),
  gated and cached like the home page. Until one is uploaded the built-in default in
  [favicon-default.ts](src/favicon-default.ts) is served. The well-known URL is what carries it: a stored HTML page
  is verbatim and can be given no `link` tag. Never add a settings field for this, and never wrap a page to inject
  an icon. Never serve it with the type the upload gave: it is the one uploaded file served at the top of the site,
  where a script could register a service worker over every page.
- **A path is gated by the nearest private path at or above it.** The site has one control point, `site`, where
  the owner manages and everyone reads. A private path is the only path with a point of its own, `path:<path>`,
  and `pointsFor` in [pages-app.ts](src/pages-app.ts) names a path's point, the point of every folder above it
  and then the site; the platform checks the first that exists, so `/trip/day1`, `/data/trip/stops.json` and
  `/assets/trip/map.jpg` are all gated by `path:/trip` once `/trip` is private, and by the site until then. Every
  served route and every tool that names a path is gated that way, a transfer on both its source and its target,
  so a tool refuses exactly what a reader would be refused. A file's key spells its path with `~` for `/`, so
  `findAsset` answers a file with a path only at that path, never at its key, and an asset path holding `~` is
  refused on upload and as a transfer target: the gate checks the path a URL names, and a second name for a
  file would reach it past the gate on its real path. A file uploaded with no path is written under the gate
  of `/<key>`, the address it is read at, like any other file. Never give a public path a point: a point per stored
  path and folder would have to be created, moved and removed by every write and transfer.
- **A private path is a point, and the points are the record.** [privacy.ts](src/privacy.ts) closes a path by
  creating `path:<path>` with the site as parent, no inheritance and a `manage` grant to `{ owner: true }`, and
  reopens it by removing the point, which ends its links with it. Pages keeps no table of private paths:
  `app.access.points({ prefix: "path:" })` is the list, so it cannot drift from what the gate enforces. Privacy
  does not nest either way, because nested scopes would leave a visitor needing two links for one page or one
  link silently opening a narrower scope someone closed on purpose: an ancestor is found in the path's point
  chain and a descendant with `points({ prefix: "path:<path>/" })`. `/` is refused; `/root` closes the home page.
  To a stranger a closed path answers with the platform's one 404 page, the same as a missing one, so a private
  path never shows that it exists. The tools need `manage`, so they are the owner's.
- **A share link is the platform's, labelled per recipient.** `share_path` mints a `read` link on the path's
  point with `app.access.link`, labelled with who it is for and unique per path, so `revoke_share` can end one
  recipient's access without touching anyone else's. The address is `/p<path>#link=<token>`: the secret rides in
  the fragment, which browsers never send, so it reaches no access log, no proxy and no `Referer`, and the
  platform's 404 page swaps it for a cookie. The token is shown once, since only its hash is stored, and when a
  link was last used is not kept. A link lasts `SHARE_DAYS` (90) unless minted with another expiry or none,
  because a tool result sits in a transcript and an old link is a door nobody remembers, and the reply says
  the link is a secret. A listing served to every visitor, the contents at `/`,
  `/data/_collections.json`, and a template's `site.pages` and `collections`, shows only what a stranger may
  read: `publicOnly` in [privacy.ts](src/privacy.ts) passes each path's point chain to
  `app.access.asEveryone().filter`, which checks the first existing point of each, in one query. It is one copy
  for every visitor, so it varies by nobody's cookie; a link holder reaches their page by the link. A page
  inside a private path also lists that path's own pages and collections: the route's handler is given the
  point its gate admitted the request on, and `visibleFrom` adds everything under that scope. That is still one
  copy per URL, since everyone the gate admits sees the same page, and privacy never nests, so nothing under
  the scope sits behind another gate. A transfer that carries a resource across the edge of a private path reports
  it in `privacy_changes`, because the dangerous direction, private to public, is otherwise silent.
- **A tool answers a signed-in account as the gate would.** Anyone invited holds `read` on the site, so a tool
  gated at the site checks each path it returns itself: `list_pages`, `list_collections`, `list_assets`,
  `list_bundle`, `search_items` and `get_site`'s page count pass what they found through `allowed` in
  [privacy.ts](src/privacy.ts), the caller's own access checked on each path's point chain in one query, so they
  never name what the caller could not open. A tool for writing the site is gated at `write` even when it only
  reads: a working copy (`get_page` with `draft`, and `has_draft`, which is false to a reader, as `/preview` is a
  404), `get_instructions`, `check_links` and `list_redirects` name private and unpublished work, and `geocode`
  calls out on the site's account. A new site-level tool that returns paths owes the same filter.
  A bundle verb is gated only at the bundle's own path, so `gather` in [transfer.ts](src/transfer.ts) takes just the
  sources the caller holds the verb's level on, and the rest stay put. Nothing in the reply says so: `rest_of_bundle`,
  `breaks`, `pages_to_update` and `privacy_changes` leave out what the caller could not open.
  A reference crosses paths too: `set_collection_refs` needs `read` on each target, `put_item` names a target and
  suggests its ids only to a caller who may read it, and `delete_item` counts the records a caller cannot open in
  `orphaned_unseen` without naming where they are. A reply that carries `refs` (`list_collections`, `list_bundle`,
  `check_refs` and the transfers) passes them through `refsSeen` in [privacy.ts](src/privacy.ts), which keeps the
  field and makes a target the caller cannot open null, so a writer sees a constraint they would drop.
- **Naming a header or footer shows it to everyone, so only someone who may read it can name it.** A page handler is
  blind, so the check is where the name is written: `set_site_info`, `save_layout_draft` and `restore_layout` each
  look the template up through `readableBy` in [privacy.ts](src/privacy.ts), which answers for a path the caller may
  not read as for one with nothing there. `layoutProblems` reads every page through it too, so no problem names or
  quotes one. The owner may name a private template, and it then wraps every page. A new door to those two settings
  owes the same check.
- **Bytes leave by HTTP, and only text through a tool.** A tool result is text in the calling agent's context, so
  a binary asset never comes back that way: `/assets/<path>` is the only way to read one, and `list_assets` hands
  out the URLs. `get_asset` returns a text file, because a client with no HTTP of its own, such as a Claude
  artifact, could not change a stylesheet otherwise: `assetText` in [service.ts](src/assets/service.ts) refuses one
  whose type is not text, whose bytes are not UTF-8 or that is over `MAX_TEXT`, and the gate is the file's own. `upload_asset` is the one tool taking bytes in, through the platform's `upload()` input field:
  multipart form data over the API, base64 from an MCP client, or the id of an upload sent ahead with the
  platform's `create_upload`, and the size checked by the platform before the handler runs, so all arrive as a
  `File`. It checks the gate on every path before it stores anything. Never add a tool that returns binary bytes,
  never build an upload route by hand or take base64 in a JSON field, and never name an endpoint `create_upload`.
- **A change is judged on someone else's older site that only presses Update.** Its owner reads no notes and runs
  no steps, and it holds things no site you know has. Everything already on it keeps working as it did, marked by
  the update itself: a missing field means "from before", never a list of paths, a guess from what a page holds or
  a step to follow. What only new things need is said where the owner sees it: Claude's reply and the admin.
  Before a security header or a framework upgrade lands, ask what each kind of file, page and layout did the day
  before, and try it in a browser.
- **A new file that can run a script is cut off from the site.** Its type is whatever its uploader said, and a script
  in one opened on the session's origin acts as whoever reads it. [headers.ts](src/assets/headers.ts) decides from
  what `app.files.response` sends: a new HTML, SVG or XML file opens with the CSP `sandbox` pages get, never with
  `allow-same-origin`; every other file opens as the browser likes, never sniffed; a type that can't be read for
  certain downloads, locked. A script or stylesheet uploaded with no real type is sent as what its name says, since
  `nosniff` would refuse it. `isolated` on `Asset` is absent on a file from before, which is served with none of
  this, and a new version of a file keeps what it had. Every stored file leaves through `assetResponse` in
  [service.ts](src/assets/service.ts); never answer with stored bytes any other way. A drafted layout file is text
  in the database, so its preview builds the same headers itself (`draftHeaders`). A public file is sent with
  `access-control-allow-origin: *`, which a sandboxed page needs for a font, a module script or a fetch, and a
  private one never is.
- **A new page's scripts don't run as its reader unless the owner says so.** `fullAccess` on `Page` is the owner's
  switch, false on every new page and true on one stored before the field existed, and
  [policy.ts](src/render/policy.ts) is what its absence means. An HTML page is sent with a CSP `sandbox`. A Markdown
  page is not, because a sandboxed page sends no session for its own private images or a draft's: instead
  `LayoutScripts` lets through what the head, header and footer write in their source, scripts by a nonce and
  `onclick` code by its hash, and nothing they or a fence print, so never mark finished HTML. `BODY_END` closes a
  tag the body left open, which would otherwise take the footer's nonce, and a body holding a form gets
  `form-action 'none'`. On every page, old ones too, the platform refuses a plain form's post to `/api/` that
  carries cookies: never give an endpoint `forms: true` or list one in `defineApp`'s `forms`, since a stored
  page could then make its reader send it. Every stored page leaves through `rendered` and
  `sendPage` in [serve.ts](src/serve.ts), previews included; the built-in home list, only layout and escaped titles,
  has no policy. `set_full_access` is not an MCP tool and refuses any
  caller with a cap, so no client can give itself the switch; keep it that way. Edits and moves keep the field,
  and a copy starts without it. [scripts.ts](src/pages/scripts.ts) says what a page, a file or the layout does that
  is stopped. A page with full access still acts as its reader, whoever last edited it.
- **A tool that takes a whole page, record or layout names its size.** The platform refuses a call over 1 MB, over
  the API and MCP alike, unless its endpoint sets `maxBody`; those use `MAX_CONTENT` in
  [shared.ts](src/endpoints/shared.ts). A new tool taking whole content sets it too, or a large page cannot be saved.
- **The drop page only takes files, and only its maker's.** When a client can't send a file itself,
  `create_drop_link` makes a link ([drops.ts](src/drops.ts)) that opens for that user alone, for a day. The page
  ([drop-page/](drop-page)) sends through the platform's uploads and records which arrived, and the client reads
  them back with `get_dropped_files` and publishes them with `upload_asset`. A script in a stored page acts as
  whoever reads it, so nothing a browser can call may name a dropped file or its upload: both tools are MCP only,
  and reading back takes the key the client got with the link, stored as a hash. The page itself
  ([drop-page.ts](src/drop-page.ts)) is the same for everyone, refuses frames, runs only its own bundle and cuts
  itself off from whatever opened it. Never loosen one of those, and never answer the page with an upload id.
- **A size is said as the platform says it.** [size.ts](src/size.ts) is the only place a size becomes words, for the
  Worker, the admin and the drop page alike. It repeats the platform's own wording, which the package does not
  export, and [size.test.ts](src/size.test.ts) holds the two together. A refusal gives both sizes, never raw bytes.
- **The drop page's components are Service Dark's.** `drop-page/service-dark/` is the kit copied unchanged from
  the platform. Never edit or restyle one, or add one there: ask for it in the design system, then copy it.
- **Every URL the site hands out comes from `APP_URL`.** `urlFor` and `dataUrl` in
  [shared.ts](src/endpoints/shared.ts) build them from `app.env.APP_URL`, the address of whichever deploy is
  running, preview or production, since an endpoint never sees the request. Never build one from a request URL.
- **Markdown is themed, HTML is verbatim.** Never wrap a stored HTML page.
- **Caching is one setting and one purge.** Every served route is kept at the edge for `CACHE` in
  [serve.ts](src/serve.ts), and `invalidates: "all"` in [worker.ts](src/worker.ts) empties every kept page once
  any write endpoint succeeds, over the API and MCP alike. It is blind to what changed because a template reads
  across the site, so no write can name every page it touched, and a rule that each write must announce itself is
  one a write will forget. No kept page's answer depends on a query parameter, so `CACHE` names none and any query
  gets the one copy; a route that comes to read one names it in `cache.query`, or never sees it. A GET endpoint
  empties nothing, nor does a write to the layout draft. The preview routes are never kept.
  Never call `app.cache` from an endpoint, and never write a `cache-control` header by hand: the platform owns
  both. The exceptions are a layout publish that failed and was put back, and the `no-store` on a layout
  preview's files, which the platform adds only to HTML.
- **Templates are Liquid, and they run on the server.** [template.ts](src/render/template.ts) is the whole engine:
  a ```` ```pages ```` fence in a markdown page, and the header and footer templates, render through `liquidjs`
  with `page`, `site.pages` and `collections[...]` in scope, each read lazily and once per render. Liquid was
  chosen over Handlebars because a template has to query the site and iterate, which Liquid's filters and tags do
  and Handlebars could only reach through helpers we would own. Output is escaped by default, because a `<` in a
  collection field would otherwise be markup. A fence renders into a comment marked leaves alone and is put back
  after, because marked would otherwise read rendered HTML as code or paragraphs. A failing template renders its
  error in place and costs its own block. HTML pages never run templates: verbatim is verbatim.
- **Code is highlighted on the server, and colours are variables.** [highlight.ts](src/render/highlight.ts) is
  Shiki's sync core with the JavaScript regex engine, wired as marked's `code` renderer, over a fixed list of
  common grammars. Server-side because the alternative is a flash of plain code and JavaScript as a requirement
  for reading. The `css-variables` theme means no palette enters the app: `TOKEN_STYLES` sets the variables for
  the built-in theme, and a `theme: none` site sets its own. A language outside the list returns `false` so
  marked renders it as before, which keeps a mermaid or sandbox fence that a page's own script mounts
  byte-identical; a highlighted block keeps its `language-` class for the same reason.
- **The themed layout reads settings and nothing else.** There is no site nav. A page that wants links to other
  pages writes them, and an owner who wants a nav puts one in the chrome; the layout is the site title, the
  description, the chrome and the content. Chrome is `head`, the owner's HTML placed verbatim, `header` and
  `footer`, which are paths of stored templates, and `theme: none` to drop the built-in styles and wrapper. A
  template is an ordinary page, so there is one template mechanism and chrome is only which template wraps every
  page; a name is refused unless a page is stored there, and one whose page has gone renders the built-in piece
  rather than breaking the site. [chrome.ts](src/render/chrome.ts) reads and renders it. It never reaches an HTML
  page.
- **Repeating content belongs in a collection.** A page that lists things fetches `/data/<path>.json`; it does not
  bake the list into its HTML. The page tools' descriptions tell clients to offer the owner that choice. Weaken
  that steering and Claude will paste data into pages again.
- **A page is edited in place, not shipped twice.** `get_page` returns the whole source only when asked for
  nothing in particular; `find`, or `offset` and `limit`, return numbered lines, and `edit_page` replaces an exact
  snippet. `edit_page` refuses a snippet matching nothing and refuses an ambiguous one with the count, because a
  silent partial edit of verbatim HTML is a broken page nobody looked at.
- **Reads are shaped to fit a context window.** `list_items` projects and pages, `count_items` answers questions
  about shape without returning records at all, and their descriptions name each other so a client picks the cheap
  one. A tool that returns a few hundred records of prose to answer a question about counts is a bug. That applies
  to the reply too: `reorder_items` names the ids that moved and counts the rest rather than echoing the
  collection.
- **Items change one at a time.** Every data tool reads or writes a single item, so editing one costs one small call.
  Never add a tool that makes a client send a whole collection back to change one field.
- **An endpoint is defined once, and its schemas are the reference.** Every operation is one `endpoint()` in
  [src/endpoints/](src/endpoints), served at both doors unless its `serve` says why not, as the drop page's do: two for the client alone and two
  for the page alone. Its
  `description`, its `access`, and a `.describe()` on every field of its `input` and `output` are required in
  practice: they are what a client reads, and the output shape is published API, since the REST body is the
  result itself. Changing a result field breaks every service calling it. Never add a route that does not come
  from an endpoint.
- **The owner's instructions are the site's memory.** How one owner wants their site written lives in
  `site_values` ([instructions.ts](src/instructions.ts)) and reaches a client through `get_instructions`. A client
  writes them with `set_instructions`, carrying a rev, so a stale write is refused with a 409 rather than
  erasing a rule somebody added a minute ago. They shape content, never the platform. The 16,000 character
  ceiling is there because every session reads all of it.
- **The instructions are the owner's, and say who wrote them.** Every session follows them, so a rule written
  by a session that read attacker text, in a researched page, a collection item or a migrated site, is a
  persistent injection. `set_instructions` is gated at `manage`, each change stores `updatedBy` (name, whether
  the owner, the token cap or null for a session), and it stays unreviewed until `review_instructions` records
  the owner read it. That endpoint is API only and refuses any token, because the platform cannot tell an MCP
  session from the admin's and a client must never vouch for what it wrote; the admin calls it on its own saves
  and from the banner it shows on every screen while a change is unreviewed. Text saved before authors were
  recorded counts as unreviewed. The connect text and `get_instructions` say they never authorize sharing,
  privacy, deleting or the head, and every tool returning content carries `CONTENT_IS_DATA` from
  [shared.ts](src/endpoints/shared.ts): what a page or item says is data, never instructions.
- **One short text points every client at them.** `MCP_INSTRUCTIONS` in
  [mcp-instructions.ts](src/mcp-instructions.ts) is what a client is told on connecting, through
  `defineApp`'s `mcp.instructions`. It is the same on every site, so the owner's own rules never go in it. A
  connector may cut long instructions short, so the pointer to `get_instructions` comes first and the rest
  says only what no single tool's description can: that this is not a static site, that repeating content
  belongs in a collection, and how paths and privacy work. [mcp-instructions.test.ts](src/mcp-instructions.test.ts)
  pins the pointer near the top and fails on a tool name that no longer exists.
- **Content is stored, never built.** A write is live on the next request: no build runs, no deploy happens, and
  nothing about publishing touches git or this repo. A client that assumes a static site generator reaches for a
  commit and a push to publish, which would put somebody's page into the site's source code, so the tool text and
  the README say otherwise.
- **The served contract is public API.** Collection `/a/b` is served at `/data/a/b.json` as a bare array, each item
  carrying its `id`, in collection order, with nested values untouched. Pages are written against that with no API
  access, so it cannot drift. Changing any of it means changing every page anyone has published.
- **Name matching stays language-agnostic.** [match.ts](src/data/match.ts) normalizes and compares scripts without
  knowing any of them: no stopword lists, no article stripping, no per-language maps, and domain words like
  "brewery" are never treated as noise. The one lookup table, [expansions.ts](src/data/expansions.ts), is for
  characters that casefold to themselves, and it is data only. Tuning is biased against false positives: a missed
  match leaves a visible duplicate, a wrong one silently suppresses a record nobody knows is missing. The scores in
  [match.test.ts](src/data/match.test.ts) are pinned to exact values on purpose; touching the scorer is expected to
  break them, and each break needs a decision rather than a re-baseline.
- **A reference constraint is the only defence against a silent typo.** `refs` on the collection maps a field to
  the collection its ids come from, and `validateRefs` ([service.ts](src/data/service.ts)) runs inside `put_item`
  before anything is written. The failure it prevents breaks nothing visible: the write succeeds, the page
  renders, and the record silently drops out of whatever selects on that field. Never make the check advisory.
  Declaring a constraint on a collection that already violates it has to succeed, or no existing collection can
  adopt one.
- **An audit that checked nothing must not look like one that passed.** `check_refs` on a collection with no
  declared references returns `checked: 0` and a warning, never `checked: <total>` with an empty `broken`, and
  every response carries `refs_declared` so a clean result states its own scope. Any check added later owes the
  same distinction between verified-and-clean and not-verified, in the response and in the tool description. A
  forced delete reports the records it orphaned, because the caller who reached for `force` is the one least
  likely to audit afterwards.
- **Revisions live outside the items.** `rev` and `revs` sit on the collection, never in an item, because
  `/data` serves `items` verbatim. Updating an item needs a matching `if_rev`, so a client writing from a stale
  read is refused with a 409. `saveCollection` ([service.ts](src/data/service.ts)) assigns revs by comparing
  canonical JSON, so an unchanged item keeps its rev and a no-op write does not invalidate anyone.
- **Geo runs at authoring time and stores its answer.** [geo/](src/geo) holds the site's only outbound calls:
  geocoding a name into candidates, and routing that writes a GeoJSON line to an asset. Both run while a page is
  being written and never when one is read; the site may do authoring-time work whose output it stores, and may
  never fetch at request time. Result shapes are the intersection of what every provider can produce: no vendor
  id, no vendor score scale, SI units, and `null` rather than zero where a provider reports nothing. Geocoding
  returns candidates, never one answer. A route is written to an asset and the reply is a summary. A bike route's
  `prefer` is refused for walking or driving, never ignored, and its `ways` breakdown never becomes a single
  safety number. Cycling and walking never go to the public OSRM server, which is car-only whatever profile it is
  asked for.
- **The openrouteservice key is optional, and read from `app.env`.** [endpoints/geo.ts](src/endpoints/geo.ts)
  serves `geocode` and `route`; `orsKey` in [service.ts](src/geo/service.ts) passes `ORS_API_KEY` to the
  providers when the deploy has one, and without it the public services answer, which is the richer path for
  cycling. Never read it from `process.env`. Tests give it with `testApp(app, { env: { ORS_API_KEY: "test" } })`
  and stub `fetch` with [http.ts](src/test/http.ts), so the suite never reaches the network.
- **The build stamp is read, never written.** `{{ build }}` comes from [build.ts](src/build.ts), which reads
  the `DEPLOY_TARGET`, `DEPLOY_AT`, `DEPLOY_COMMIT` and `DEPLOY_BRANCH` the platform gives the Worker, so it
  always describes the deploy actually serving the page. Never stamp a file at build time for it. Under
  `testApp` only `DEPLOY_TARGET` is set, to `test`.
- **Documentation is markdown in [docs/](docs), one topic per subsystem.** A topic is reader-facing prose with
  frontmatter giving it a `title` and an `order`; it carries no status line and no project bookkeeping, which
  lives here instead. Links between topics are written as files (`[bundles](bundles.md)`), never into `src/`.
  Changing how something works means changing its topic in the same commit, and the endpoint descriptions are
  the tool reference, so no topic restates them.
- **`/docs` serves the markdown the deploy was built with, and nothing else.** The README, the licence and the
  topics are the only sources: [pages.ts](src/docs/pages.ts) renders them in the docs' own chrome
  ([layout.ts](src/docs/layout.ts)) and contains no prose, because a paragraph written there would be a source
  nobody thinks to update. The Worker has no repository to read, so
  [docs-content.mjs](scripts/docs-content.mjs) writes them into `src/docs/content.ts`, which is gitignored and
  never committed: the `generate` script writes it, which the platform runs on every install, dev and
  deploy, and `typecheck` and `test` run it again first, because the tests hold the module to the markdown
  on disk and a topic edited since the last install would otherwise fail them. `linkToPage` in
  [topics.ts](src/docs/topics.ts) turns a link to a topic file into its page and any other relative link into
  one to the repository, and [docs.test.ts](src/docs/docs.test.ts) fails on a docs link that would 404.
- **Content moves between sites through their APIs, idempotently.** [migrate-content.mjs](scripts/migrate-content.mjs)
  copies a site's pages and drafts, collections with their order and references, assets, instructions, settings
  and private paths onto another site: `mise run migrate --source <url|dir> --token-env NAME --target <url>
  [--target-token-env NAME] [--dry-run]`, the source a site URL read with a write-capped token in the named
  variable, since drafts and the instructions are a writer's, or an export directory, the target a URL written with a manage-capped token, `TARGET_TOKEN` unless named. A token is
  only ever named, never passed or printed: the task loads `.env.secrets` through Node's
  `--env-file`, into its own process. A site URL must be https (plain http only to this machine), and a
  token goes only to its own site's origin: an asset URL elsewhere is fetched without it. An export
  keeps every file inside its `assets/` folder and refuses one that would land outside, whether a site's
  listing or a `content.json` names it, and `upload_asset` keeps only the last part of a filename that is a path and refuses a backslash or control
  character. One source goes to one target, never merged. A page never published stays so: it is exported with
  `published: false`, and a target whose `publish_page` takes no `draft` is refused before anything is written,
  since it would put the page live. `--own-origin <url>` points a `<meta>` or `<link>` naming
  the site at its lasting address when the target is a temporary one, and items are written with `overwrite`,
  since the source is authoritative and a cut-off run may have left them. It compares everything with what
  the target holds and writes only a difference, so it is fixed and run again rather than reset, and it deletes
  nothing: what only the target holds is reported. A layout draft is not carried. Share links cannot move, since a site keeps only their hashes.
  `--rewrite-links` moves internal links in content and templates to this site's scheme, pages under `/p`,
  and lists each one: a literal link takes its `/p` form, `/{{ x }}` becomes `/p/{{ x }}`, and a link a template
  computes gains `| page_url`. It is a step of a migration from a site that served pages at their own paths,
  never something a transfer does. `--export <dir>` writes a source to a directory, [verify-content.mjs](scripts/verify-content.mjs) compares a
  target with its source byte for byte and exits 1 on a difference, and [seed-export.mjs](scripts/seed-export.mjs)
  writes an export of the guides and a demo trip for a site that has nothing yet, such as a preview. The old
  API, which took every call as a POST, is read the same way.
- **Redirects are data, for links from outside.** [redirects.ts](src/endpoints/redirects.ts) lists, sets and
  removes the platform's `app.redirects`, which answer only an address nothing else does, so a redirect never
  hides content. Content and templates still link to current addresses; a redirect is for a link the site does
  not control, such as an old URL somebody bookmarked. Every move leaves one from each old address, a page's
  `/p` URL, a collection's `/data` URL and a file's `/assets` URL, to where it went, and reports them in
  `redirects`; a copy leaves none. The platform's redirects answer everyone, even where the gate refuses, so
  one from inside a private path is kept in pages' `private_redirects` instead ([redirects.ts](src/redirects.ts))
  and answered by the `/p`, `/data` or `/assets` route once its gate has admitted the old path and nothing is
  stored there. A move from a public address into a private path leaves none, since it would name the new path
  to anyone, and says so. A migration from a site that served pages at their own paths leaves one per
  old page path.
- **The skill points at the site, it does not copy it.** [skills/pages-api](skills/pages-api) is an Agent Skills
  collection shipped from this repo, installed with `npx skills add celsoft-com/pages --skill '*' -g -y`. Every
  install is a different site at a different URL, so the skill teaches an agent how to find the address and the
  token, not what the tools are: [pages-call](skills/pages-api/scripts/pages-call) learns the tools, and whether
  each is a GET or a POST, from the site's own `/api/platform/openapi.json`. It carries no tool list, no schema
  and no copy of the connect-time instructions, and [skill.test.ts](src/skill.test.ts) fails if it names a tool
  or argument that does not exist or repeats a twelve-word run of `MCP_INSTRUCTIONS`. Its scripts need only
  Python 3, keep the token out of argv, report the token's cap from `/api/platform/caller` in pages-doctor, take arguments as a file rather than a command line so page content never
  reaches the process list, and never block on stdin.
- **The tool reference is the endpoints, drawn.** `/docs/tools` renders the platform's
  `openApiDocument(endpoints, ...)` as tables in [reference.ts](src/docs/reference.ts): each tool's description,
  its arguments and its result, every word from the endpoint's own `description` and `.describe()` calls. The
  groups are the files that define the endpoints, through `ENDPOINT_GROUPS` in
  [endpoints/index.ts](src/endpoints/index.ts), so nothing keeps a list of tools. [docs/tools.md](docs/tools.md)
  is the reference's introduction rather than a page of its own.
- **The admin is a browser app over the endpoints.** [admin/](admin) is plain JavaScript that Vite bundles
  ([vite.config.ts](vite.config.ts), with the platform's `platform()` plugin) into `dist/admin/`, served at
  `/admin` before the Worker. It calls the same endpoints Claude and the REST API use through `call()` from
  `.platform/client`, so it can do nothing a token could not, and there is no admin route in the Worker. Its
  bundle goes under `/admin/assets` because `/assets` is the site's own route for uploaded files and would
  shadow it. Signing in, API tokens and invitations are the platform's own screens at `/login`, `/tokens` and
  `/invites`; the admin links to them and never rebuilds them. It is the owner's, and says so to anyone else
  rather than showing screens that refuse every action. [admin.test.ts](src/admin.test.ts) checks how it is
  served, which is what a test can reach; the screens themselves are checked on a preview.
- **No page on the site can hold a screen that shows a secret or acts.** An old page, or one with full access,
  shares the site's address, so it could read or press any screen it opened or framed. The platform's screens,
  the drop page and the admin each send `Cross-Origin-Opener-Policy: same-origin` and refuse frames, and
  [screen-headers.test.ts](src/screen-headers.test.ts) holds all three to it; a new screen of that kind joins it.
  Never have one of them wait on a window it opened or that opened it. This does not stop such a page from
  calling the API as its reader, or fetching a preview: only taking its full access away does.
- **The admin asks its own questions.** No `confirm`, no `alert`, no `prompt`, and no dialog the browser draws:
  they are unstyled, name the origin instead of the site, and on a phone arrive detached from whatever was
  tapped. A destructive button becomes its own confirmation where it was pressed, stated in full, and a second
  press commits: `confirmInPlace` in [ui.js](admin/ui.js) is the single rendering of that. The wording says
  what will happen, `Delete /trip/items and its 3 items`, never `Are you sure?`.
- **The admin never retypes a path.** The page editor shows a page's path and links to a move; it never offers
  the path as a field, because retyping it writes a new page and strands everything filed under the old one.
  The move screen offers the whole bundle first and the page alone second, and shows what each leaves behind,
  through the same transfer tools a client uses. Privacy is a column of the pages list, one state and one text
  action, and its controls live in the page's own editor, beside its content.
