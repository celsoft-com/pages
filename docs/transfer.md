---
title: Copy, move and delete
order: 80
---

# Copy, move and delete

Twelve tools, one engine, one reply. Reorganizing a site runs on the server, so nothing is read out
and written back, and nothing is lost on the way.

## Why it runs on the server

Reorganizing a site must never mean reading records out through a client and writing them back. That round
trip is slow, and it is lossy in a way a server-side operation is not: ids, array order, revs and declared
refs survive only if the client reproduces them exactly, and every string is a chance to mistype an umlaut
or drop a nested field.

Moving six collections by hand costs roughly 500 tool calls and passes every stored
byte through a language model twice.

## Three verbs, four levels

Twelve tools, one engine, one reply shape.

| | page | collection | asset | bundle |
|---|---|---|---|---|
| copy | `copy_page` | `copy_collection` | `copy_asset` | `copy_bundle` |
| move | `move_page` | `move_collection` | `move_asset` | `move_bundle` |
| delete | `delete_page` | `delete_collection` | `delete_asset` | `delete_bundle` |

- **A delete is a transfer with no target.** That is why all twelve share arguments and reply.
- **Copy and move take `from` and `to`. Delete takes `path`.**
- **`overwrite` on copy and move**, default false. **`confirm` on the bundle verbs.** **`if_rev` on the
  collection verbs.**
- **The level says what travels.** `move_collection` leaves the page that renders it behind;
  `move_page` leaves its data behind; `move_bundle` takes the page, its collections and its assets together.

Item-level operations stay out of scope: `put_item` and `delete_item` already change one item at a time.

## What is preserved

- **Item ids and array order, exactly.** Order is the collection order and pages rely on it.
- **Every field value byte for byte**, including nested objects and arrays of objects.
- **Item revs on a move.** A copy is a new collection and starts at fresh revs; both are stated in the reply.
- **Bytes on an asset copy or move**, with the filename and content type intact.
- **Page bodies verbatim.** A copied page keeps the URLs written into it, so it still fetches the original's
  data until someone edits it. See [page content is never rewritten](#page-content-is-never-rewritten).

Replacing an occupied target always bumps the rev past what that target held, so no rev a client is holding
is ever reused for different content.

## Declared references

- **Carried to the target.** A copy or move never silently drops a declaration.
- **Rewritten inside the operation.** A ref pointing at a collection moving in the same call follows it, so
  `move_bundle('/trip', '/gf')` leaves `/gf/items` declaring `group` against `/gf/filters`.
- **Left alone outside it.** Cross-bundle references are legitimate, so they are never rewritten.
- **Reported when broken.** A move takes the source path away just as a delete does, so refs from outside
  the operation are listed in `breaks` rather than being refused or silently repointed.

## Collisions, and what happens when one fails

- **Refuses an occupied target**, naming what is there, unless `overwrite: true`.
- **Refuses a no-op** where `from` and `to` normalize to the same path.
- **Refuses a bundle target nested in its own source**, which would consume itself. A single-resource move
  to a nested path is fine and allowed, because nothing recurses.
- **Refuses `/` at either end of a bundle verb.** `/` is not a bundle; see [bundles](bundles.md) for why.
  Refuses `/_collections` as a bundle path and as a collection path.
- **Normalizes both paths by kind.** Assets use `normalizeAssetPath` so a filename survives; pages and
  collections use `normalizePath`, and a trailing `.json` on a collection is ignored.
- **Atomic.** Every source is read before anything is written; each write carries its own undo and a failure
  unwinds in reverse. A file that moves keeps its stored bytes, so even a large one moves at once. A partially populated target is never observable.
- **A bundle verb always asks twice.** Without `confirm: true` it changes nothing and returns the inventory
  it would write or remove.

## A page that was never published

A [draft that was never published](pages.md) stays one wherever it is copied or moved, on its own or
with its bundle, and its entry in the reply carries `published: false` and the address of its
preview. Landing on a live page with `overwrite: true`, it never takes that page off the site: it
becomes that page's working copy, in place of any draft there, and the live page stays up until the
draft is published. Deleting one removes it.

The [files it hides](assets.md) stay hidden when `move_bundle` takes them along. `move_page`,
`delete_page` and `discard_draft` would leave them behind for anyone to read, so they are refused, naming
the files, unless `hidden_files` says `delete` or `make_public`. A hidden file you copy or move on its own
to a path that isn't hidden is public there, and the reply says so under `privacy_changes`.

## Page content is never rewritten

Pages hardcode the URLs they fetch. There is no reliable way to tell which strings in arbitrary HTML are a
URL, so no operation edits a page.

Instead every move and delete reports `pages_to_update`: each page path with the matching lines and line
numbers. The scan matches a collection's `/data` URL and its parent prefix, which is what finds a
`const BASE = "/data/trip/"`, an asset's `/assets` URL the same way, and a page path on segment boundaries
so a link to `/trip` is not reported for `/tripwire`.

A URL a page assembles from pieces cannot be found at all. That is why the reply reports lines to read
rather than promising a clean result, and why a client that cannot break a page even briefly should copy,
repoint the page, confirm it renders, then delete the source.

## Old addresses keep working

A move leaves a redirect behind from each old address to the new one: the page's `/p` URL, the
collection's `/data` URL and the file's `/assets` URL. A bookmark or a link from another site still
arrives, with a 301. The reply lists them under `redirects`. A redirect only answers an address
nothing else does, so publishing something new at the old path takes it back. A copy leaves none.

A redirect from inside a [private path](privacy.md) is private too: it sends on only someone the
path lets in, and anyone else gets the same 404 as for a missing address, so it never shows where
private content went. Moving something from a public address into a private path leaves no redirect
at all, since anyone following it would learn the new name; the reply says so.

A page that was never published leaves no redirect either, for the same reason: it had no address
anyone could follow, and a redirect would show that it is there. The same goes for a file hidden with one.

Links on the site's own pages are not redirected around: they are listed in `pages_to_update`, as
below, because a page should link to where things are.

## The reply

Every tool returns the same envelope: `operation`, `scope`, `from`, `to`, `applied`, `resources`, `breaks`,
`pages_to_update`, `notes`, and `rest_of_bundle` on a page verb. Each resource carries its kind, both paths,
the target URL and whether it replaced something, plus item count, rev and refs for a collection and size for
an asset. A page that lands on `/root`, named outright or carried there by a bundle verb, becomes the home page.

That is enough to verify the result without a follow-up call.

## What it does not do

It never edits a page, under any flag. It does not move or merge individual items between
collections, since those already change one at a time, and it does not rename or reshape fields on
the way past. Nothing here runs on a schedule: a transfer happens because somebody asked for one.
