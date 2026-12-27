---
title: Layout drafts
order: 36
---

# Layout drafts

The layout is what wraps your pages: the head, the header and footer, the theme, your stored
[templates](templates.md), and the stylesheets and scripts they load. A change to any of it shows on every
page at once. A layout draft lets you see the change on your real pages before a reader does.

## Drafting one

Ask Claude to change the layout as a draft. The site holds one layout draft, and everything changed goes
into it together: a new header, the stylesheet that goes with it and the line in the head that loads a
font. Readers keep getting the live layout.

Only someone who may change the site's settings can see the draft or tell that there is one. To anybody
else its address is the ordinary not-found page. If the draft changes a template or file on a private path,
only someone who may change things there is told of that part or can throw it away, and only they can publish
the draft while it holds it.

The site's title and description are not part of it, and nor is a page's own words. To rework a page, use
[a draft of the page](pages.md). A template is a page too, so it can have a page draft of its own. The two are
separate: the layout draft neither shows nor publishes the page draft, and Claude is told when a template
has both.

## Looking at it

The preview is your site at another address. Your home page is at `/preview-layout`, and any other page is
at `/preview-layout` followed by its usual address, so `/p/about` is at `/preview-layout/p/about`. It shows the
live page wearing the drafted layout, with the drafted stylesheets and scripts. Every file the draft does
not change is the live one, and a file [hidden with an unpublished page](assets.md) shows here too.

Look at more than one page: a header that suits a short page may not suit a long one. Links on the
preview lead to the live site. A file whose address a script puts together from pieces is the live one
too, since nothing can see that address in advance.

## When a template is broken

A template that can't be read, or that uses another one that isn't there, is reported as soon as it is
saved, with the template's name and the line. The draft keeps what you wrote, so it can be mended, and
it can't be published until it is. A mistake that only one page brings out shows on that page's preview,
so the preview is still worth a look.

## Publishing, and putting the old one back

Publish and the whole draft goes live in one step. If any part can't be written, all of it is put back
and the draft is kept.

If something in the draft was changed on the live site in the meantime, publishing stops and says what,
so nobody's work is lost by accident. Claude can go ahead anyway if you say so.

The layout you replaced is kept. Ask for it back and it returns in one step, with anything the publish had
added taken away. Ask again and you are on the newer one. Only the last publish can be undone this way, and
only what it changed.
