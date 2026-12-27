---
title: Pages
order: 30
---

# Pages

A page is a path and a body. The body is markdown or a whole HTML document, it is stored exactly as
written, and the next request serves it. Nothing is compiled, and there is no template to fill in.

## Markdown is themed, HTML is verbatim

Write markdown and the site wraps it in its own theme: the site title and description at the top,
the content below, a light and a dark scheme, and nothing else. There is no navigation bar, because
a site's links are its owner's business: a page that wants to link elsewhere says so in its own
words.

The wrapping is yours to replace. The site's chrome is a head, where your stylesheet link goes, and
a header and a footer, each of which is a [template](templates.md): an ordinary html page holding a
fragment, at a path such as `/root/chrome/header`, named in the settings and edited like any other
page. It sees the page it wraps, so a nav can mark where the reader is. Leave
the header or footer empty to keep the built-in one, or set the theme to none to drop the built-in
styles and chrome altogether, so the page is your head, your header, the content and your footer.
A nav on every page goes in the header template. Chrome is live on every markdown page the moment
it is saved, so a broken tag in it breaks all of them at once. Ask Claude to change it as a
[layout draft](layout.md) and look at it on your pages first. Moving a
template page does not update the name, and a name pointing at nothing falls back to the built-in
piece.

Write a full HTML document, starting `<!doctype html>` or `<html>`, and it is served byte for byte.
Your own CSS, your own scripts, a library from a CDN, a map, a canvas, whatever you like. The site
adds nothing to it and takes nothing out, which is also why it cannot give it a favicon tag or a
theme toggle: a verbatim document is verbatim.

A code block in markdown that names its language is highlighted as the page is served, so a reader
needs no script for it. The common languages are covered: TypeScript, JavaScript, TSX, JSON, YAML,
TOML, Python, shell, HTML, CSS, Markdown, diff, SQL, C, Rust, Go, XML, INI and Dockerfile. The
colours are CSS variables such as `--shiki-token-keyword`, which the built-in theme sets for light
and dark and a site with its own stylesheet sets for itself. A block in any other language is left
exactly as written, which is how a diagram meant for the page itself still arrives intact.

Which one you get is detected from the content unless you say. Ask Claude for "a plain page" and you
will get markdown; ask for something designed and you will get HTML.

## What a page's scripts can do

A script on your site could act as whoever is reading, you included. So a new page's scripts are held back until
you allow them:

- **An HTML page** runs in a sandbox. Its scripts work, and it can load your public files and data and anything
  else on the web. It can't use the reader's sign-in, save anything in the browser, such as `localStorage`, start
  a worker, or load files and data that are private or belong to a page not published yet.
- **A markdown page** looks and works as you would expect, private pictures included. A script or a form in its own
  text does nothing. Scripts in the site's head, header and footer run as always, apart from one that a template
  prints from a record, or that writes more scripts into the page.

When a page needs more, Claude tells you what won't work, and the admin's list marks the page **needs full access**.
To allow it, open the page in the admin and choose **Allow full access** under Scripts. Only you can, signed in:
Claude can't, and neither can an API token. Allow it only for a page whose every editor you trust, since whatever
they put in it runs as its reader.

A page keeps full access when it is edited or moved. A copy starts without it. Every page that was on your site
before this existed has full access already, so it works as it did. You can remove it on the same screen.

One thing works on no page, however old: a plain HTML form, one with no script, that posts to your own site's
API, such as `<form method="post" action="/api/v1/put_item">`. Whoever clicked it while signed in could change
your site without knowing, so it is refused with a 403 and nothing changes. If you made such a form on purpose,
have a script send it with `fetch`, on a page with full access. This changes nothing for a form that posts to
another site, such as a form service.

## The address

Paths are lowercased, and `.md`, `.markdown`, `.html` and `.htm` are stripped, so `/About.HTML` and
`/about` are the same page. A trailing `index` is dropped: `/docs/index` is `/docs`. Use lowercase
letters, numbers, dashes and slashes.

A page is served under `/p`, so the page at `/about` is read at `/p/about`.

A page's title is the first heading in its body, or the `<title>` of an HTML document, unless one is
given. The title is what the home page lists it as.

## Starting a page as a draft

A new page is live the moment it is published. To look before readers do, ask Claude to start it as
a draft, or press Save as draft in the admin. The page is then stored with nothing but its working
copy, at `/preview` followed by its path, and only someone who may write it can see it. To everyone
else the path is empty: it answers the same not-found page as a path nobody ever used, and the page
is in no listing and no template, and wraps nothing as a header or footer. A share link
finds nothing there either. The list of pages shows it to you marked as never published.

The [files under it](assets.md) are hidden with it, and the preview shows them to you. Two kinds are
missing from the preview until the page is published: one whose address a script puts together in the
browser, and one that a hidden stylesheet names by its full `/assets` address rather than a relative one.

Publish the draft and the page is live for the first time. Discard it and the page is gone, since a
draft was all it was. If files only it hides would be left behind, you are asked first whether to
delete them or make them public. Editing it never publishes it by accident: a change meant for the live page
is refused while there is none.

[Copying or moving](transfer.md) it keeps it a draft.

## Working on a live page

A published page can be revised without anyone seeing the half-finished version. Ask Claude to work
on a draft, and the change goes to the page's working copy while readers keep getting the live
page. The working copy is served at `/preview` followed by the page's
path, so `/about` previews at `/preview/about`, exactly as it would be served, templates and all. Only
someone who may write the page sees it; anybody else gets the same not-found page as a path with
nothing there, so nobody learns that a draft exists. Publish makes the working copy live, and
discard throws it away.

Look at the preview before publishing. Nothing builds the site, so the preview is the only place a
broken [template](templates.md) shows up before a reader finds it.

## Meta

A page can carry facts that are not its body: a date, a kind, a one-line summary. They sit beside
the body as `meta`, a set of names and text values, so the body stays exactly what you wrote and the
list of pages can report them without reading a single page.

Every value is text. A date written `2026-09-30` and a number written with its leading zeros both
sort correctly as text, and a value never changes type because it passed through the editor. A name
starts with a letter; `path` and `title` are refused, because the page already has both.

Changing one fact changes one name: the rest are kept, and the body is not sent again.

## The home page lives at /root

The home page is the page stored at `/root`, and it is served at `/`. Until you write one, `/` is
the contents of the site instead: a list of every public page, generated on every request, which
nobody has to keep current. Publish at `/root` and your page replaces the list; delete it and the
list comes back.

`/` itself is never a page path, because it would be a second name for the same page. The `/root`
folder is also where the [favicon](assets.md) lives. `/p/root` redirects to `/`, so the home page
has one address.

## Editing

Ask for a change and Claude replaces the part it is changing, leaving every other byte alone. That
is cheaper than rewriting the page, and safer: a hand-written HTML page survives an edit to one
paragraph.

To rename a page, move it rather than publishing it again at the new path: a new page at a new path
strands everything filed under the old one. See [copy, move and delete](transfer.md).

## Checking links

Nothing builds the site, so nothing stops a link to a page that has moved. Ask Claude to check the
links, or have it do so after a move or a delete, and every link a page wrote out whole is resolved
against the pages, [assets](assets.md) and [collections](collections.md) that exist: markdown links,
`href` and `src` attributes, and quoted `/data` and `/assets` URLs in a script. A link to a page that was never published is
listed as broken, as it is for a reader, and marked so you know that publishing the page mends it. So is a link
to a file hidden with such a page. A link that a
template or a script builds from pieces can't be seen, so the answer says how many links it checked
rather than promising there are no broken ones.

## A page that lists things should fetch them

If a page holds a list you will add to (products, posts, events, opening times), the list belongs
in a [collection](collections.md) and the page should fetch it. The page is then written once and
the list changes without it. This is the one piece of advice on this whole site that saves real
work, and it is easy to skip on the day the list has three things in it.
