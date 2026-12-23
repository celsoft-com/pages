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
