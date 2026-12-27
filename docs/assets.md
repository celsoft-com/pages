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

## Opening a file on its own

A file opens in the browser if the browser can show it: a photo, a video, a PDF, a drawing, a feed. Any other
downloads under the name it was uploaded with. A page can show one in a frame, and uses the rest as you would
expect: an SVG in an image, a stylesheet, a font, a script, or a script that runs as a worker.

An HTML, SVG or XML file can hold a script, and could act as whoever is signed in. So a new one that is opened or
framed runs cut off from your site:

- **No sign-in:** it has none of the reader's cookies, and can't act as them.
- **No storage:** `localStorage` and the like are refused.
- **No reaching across:** the page and the file can't touch each other, except by `postMessage`.
- **Only public files:** it can load your site's public files and data, and none that are private or hidden.

Claude tells you when a file does something this stops. Publish that one as a [page](pages.md) instead, where you can
allow it.

A file that was on your site before this existed works as it always did, and so does a new version of it at the
same path.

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

## Adding files

Ask Claude: "put this video on my trip page". Each file can be up to 100 MB. That ceiling is the
host's, not a setting, and a file can't be sent in pieces, so something bigger has to be made smaller
first. One over it is refused with both sizes: "trip.mp4 is 140 MB; this app takes files up to 100 MB".

How the file gets there is Claude's to work out:

- **Claude has the file and a shell**, as in Claude Code: it sends the file straight to the site.
- **Claude can't send it**, because the file is on your computer or phone, or its shell can't reach your
  site: it gives you a link. Open it, sign in if you're asked to, and choose your files or drop them on
  the page. Then tell Claude they're there, within the hour.

The link opens only for you, for 24 hours, and it only takes files. Nothing you add is on the site until
Claude publishes it, and a file nobody publishes is deleted.

You can also upload a file yourself in the admin, under **Assets**.

## Several files at once

Files uploaded together go live together. A page whose sounds and the list naming them both change never
serves the new list with the old sounds, and if one file is refused, none of them changes. A page already
kept at the edge can take about a second to catch up, as after any change.

## Reading one back

Claude can read a text file, such as a stylesheet, a script, an SVG or JSON, up to 256 KB, and only one
it could open at its URL. To change a stylesheet without readers seeing it first, ask for a
[layout draft](layout.md).

No tool hands back any other file, at either door. A reply is text in the calling agent's context, and a
three megabyte photograph spent there is one nobody can look at. To read one, fetch its URL over HTTP and
save it. `list_assets` gives every file's URL.
