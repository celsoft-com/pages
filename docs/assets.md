---
title: Images and files
order: 50
---

# Images and files

An asset is a stored file served at its own URL. Images on a page, a PDF, a GeoJSON line, a
stylesheet: anything a browser fetches and the site did not generate.

## Paths and URLs

Give a file a path when you upload it and it is served under `/assets` plus that path:

```
/kitchens/oak.jpg     →   https://<your-site>/assets/kitchens/oak.jpg
```

That also files it in the `/kitchens` [bundle](bundles.md), so it travels with the page when the
page moves.

A file uploaded without a path is stored under a hash of its bytes instead. Those URLs keep working
forever, but they sit in no bundle and cannot be moved, and no private path covers them, so anyone
with the URL can read one. Prefer a path, and for a file a private page shows, a path inside it.

## Files of a page that isn't published yet

A file under a page that was [never published](pages.md) is hidden with it. Its address answers the
same not-found page as a file that was never uploaded, and no listing shows it to anyone but someone
who may write it. Publish the page and its files are there for everyone at once. Until then you see
them in the page's preview, and `list_assets` gives a `preview_url` for each.

What counts is the nearest page at or above the file. With `/trip` published and `/trip/day2` still a
draft, `/trip/map.jpg` is served and `/trip/day2/map.jpg` is not.

- **Files a live page may be using:** when pages are already published under a path and you then start a
  draft at the path itself, the files that were there stay served. Files uploaded after that are hidden.
- **The `/root` folder:** its files are always served, since the icon and the stylesheets of the whole
  site live there. That includes pictures for a home page you haven't published yet.
- **A live page elsewhere that shows a hidden file:** readers get a broken picture until the draft is
  published. [Checking links](pages.md) finds it.

If a draft is discarded, deleted or moved on its own, its hidden files would be left for anyone to read.
So that is refused, naming them, until you say whether to delete them or make them public. Moving the
page with everything under it keeps them hidden.

## The site icon

An asset called `favicon.ico`, `.svg`, `.png`, `.webp` or `.jpg` in the `/root` folder is the site
icon, and the first of those names found wins. Uploading one is the whole of changing it: there is
no setting. Until you upload one, the site serves a built-in default, so a brand new site has an
icon before it has a page.

## Size

A file has a size ceiling: 10 MB over the REST API, where it goes as multipart form data, and 5 MB
from an MCP client, which sends it as base64. A file over it is refused before it is read. That
ceiling is the host's, not a setting, so there is no larger endpoint and no way to send a file in
pieces. Something bigger has to be made smaller first.

## Reading one back

Claude can read a text file, such as a stylesheet, a script, an SVG or JSON, up to 256 KB, and only one
it could open at its URL. To change a stylesheet without readers seeing it first, ask for a
[layout draft](layout.md).

No tool hands back any other file, at either door. A reply is text in the calling agent's context, and a
three megabyte photograph spent there is one nobody can look at. To read one, fetch its URL over HTTP and
save it. `list_assets` gives every file's URL.
