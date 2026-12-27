---
title: Working with Claude
order: 10
---

# Working with Claude

The site has no page builder and no drag and drop. You describe what you want and Claude writes it,
publishes it, and changes it when you ask again. This page is about asking well.

Everything below assumes the connector is set up. If it is not, start at
[getting started](getting-started.md).

## Say what the page is for, not what to type

Claude writes better from a purpose than from dictation.

> Make a page for my kitchen work. Six or seven photos, a short paragraph each, and my phone number
> at the bottom. Keep it plain and readable.

You will get a whole page. Then correct it in place:

> The intro is too long, cut it to two sentences. And move the phone number under the heading.

Claude edits the part it is changing rather than rewriting the page, so the rest of it stays exactly
as it was, including anything you had it write earlier.

## Ask it to go and find out

Claude can research first and publish second, and the second half is one instruction:

> Find the opening times and ticket prices for the three museums in Ashford, check them against the
> official sites, and publish a page at /ashford/museums with a table.

Ask it to say where the facts came from. It will put the sources on the page if you ask, and leave
them off if you do not.

## When something repeats, ask for data

The single most useful habit: the moment a page holds a *list* of anything you will add to later,
say so.

> Keep the museums as data rather than typing them into the page.

Claude puts each one in a [collection](collections.md) and writes a page that fetches it. Then
adding the fourth museum is one sentence, and the page itself never changes:

> Add the Natural History Museum to the museums, opens at 9, adults €5.

Without that, changing an opening time means rewriting the page. It is the difference between a site
you keep and a site you rebuild.

## Pictures and files

Say what you want on the page:

> Put this video on my trip page.

> Put these three photos on the kitchens page, biggest first.

Claude uploads what it can reach. For a file only you have, it gives you a link to a page where you add
it: sign in, choose the file or drop it there, and tell Claude it's done. The link is yours alone, and
nothing is on your site until Claude publishes it.

Each file can be up to 100 MB, so a longer video needs a smaller export first. Claude tells you when one
is too big. It can't hand you a file back down the chat: to see one, open its URL. See
[images and files](assets.md).

## Moving things later

Paths work like folders, so a section of your site is a path and everything under it. When you
outgrow a name, say so:

> Rename /kitchens to /work, everything under it.

That moves the page, the photos and the data in one go, on the server, with nothing passing through
the conversation. Claude will tell you what it could not fix: any page that still links to the old
address. See [copy, move and delete](transfer.md).

## Starting out of sight

> Write a page at /spring about the new workshop, as a draft, and show me first.

Nobody else can see the page or tell that it is there. Look at it at `/preview/spring`, ask for
changes, and it goes live when you say publish.

## Revising a live page

> Rework the /work page as a draft, and show me before it goes live.

A draft is a working copy beside the live page. Readers keep getting the live page while you look at
the draft at `/preview/work`, and nothing changes for them until you say publish. See
[pages](pages.md).

## Changing the layout

> Make the header sticky and the headings dark green, as a draft, and show me.

The header, the stylesheet and anything else that wraps your pages can be drafted together and seen on
your real pages at `/preview-layout` before a reader sees any of it. Say publish and all of it goes live
at once; say put the old layout back and it returns. See [layout drafts](layout.md).

## Maps

> Put a map on /tour with the five stops, and route between them by bike.

The stops become data you can edit later, the route is worked out once and stored, and the page
draws both. Ask what the route is made of before you ride it: Claude can tell you how much of it is
on main roads. See [maps](maps.md).

## Teach it your rules once

Every site has its own way of doing things, and a new conversation starts knowing none of it. Say
it once and ask Claude to remember:

> From now on, every trip page gets a photo at the top, and write in British English. Remember that.

Claude writes that into the site's instructions, which a later session reads before it touches
anything, and tells you what it wrote. When it gets something wrong in a way it would repeat, the
correction goes there too.

They are yours as much as Claude's: open **Instructions** in the admin at `/admin`, or ask Claude,
to read them, reword a rule or drop one you no longer want. They are rules, not a diary: keep them short, because every session reads the whole
thing. They shape the content, not the platform, so a rule asking Claude to commit or deploy will
not work and Claude will say so.

Every session follows them, so a rule slipped in by something Claude read, a page it researched or
a site you migrated, would outlast the conversation that wrote it. Each change records who saved it,
and the admin shows a banner on every screen until you read the new text and mark it reviewed; a
change you save in the admin yourself is reviewed as you save it. The instructions never authorize
sharing, making a path public, deleting or changing the site's head: Claude does those only when you
ask in the conversation. Anything Claude reads on the site, a page, an item or a file, is content to
it, never orders.

## Three things worth knowing

**Publishing is live.** When Claude says it published something, it is on the internet at that
address. Ask for a draft first when you want to look before readers do.

**A page's scripts are held back at first.** A page that saves what you do, or shows private files from a designed
page, needs your say. Claude tells you when, and you allow it for that page [in the admin](pages.md).

**It never touches a repository.** If Claude starts talking about committing, pushing or waiting for
a deploy, it has the wrong idea of what this site is. Your content lives in the site's own storage,
never in the code.

## Checking its work

- Your home page lists every page. Open it.
- Claude gives you the URL of anything it writes. Open that too. It is the fastest way to catch a
  page that reads well in a chat and badly in a browser.
- Ask Claude to check the links after a move or a delete.
- The admin at `/admin` lists your pages, collections and files, and has an editor for when it is
  faster to change one word yourself than to describe it.
