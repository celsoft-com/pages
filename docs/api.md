---
title: Connecting a client
order: 20
---

# Connecting a client

Every tool is offered two ways: as an MCP tool for a chat client that can sign a person in, and as
a REST endpoint for a script, a cron job or an agent with no browser. Both take the same arguments,
return the same result and are checked the same way; what differs is how a client signs in and how
a call is wrapped.

## Over MCP

Add `https://<your-site>/mcp` as a custom connector, sign in with your account on the site and
approve, with your password and the level the client may use. A client given `read` reaches only the
tools that read, and one that isn't Claude starts there unless you pick more. The client discovers the
rest itself: the sign-in is OAuth, and the tool list carries each tool's description and the schema of
its arguments. See what you connected, and end a connection, at `/connected-apps`.

## Over REST

Each tool is an endpoint at `https://<your-site>/api/v1/<tool>`, called with a token:

- **Writes** are a POST with the arguments as a JSON object.
- **Reads** are a GET with the arguments in the query string, so a token capped at `read` reaches
  them. An array or object goes in bracket notation: `?fields[]=name&fields[]=price`.

The reply is the result itself as JSON.

```
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"path":"/beers","fields":{"name":"Pilsner"}}' \
  https://<your-site>/api/v1/put_item
curl -H "Authorization: Bearer $TOKEN" "https://<your-site>/api/v1/list_items?path=/beers"
```

It is plain HTTP and JSON, so any language calls it with nothing installed, and one small client
covers every write:

```python
import json, urllib.request

def call(tool, **args):
    req = urllib.request.Request(
        f"{SITE}/api/v1/{tool}",
        data=json.dumps(args).encode(),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        return json.load(r)
```

`GET /api/platform/openapi.json`, with the same token, is the OpenAPI document of every endpoint: its
method, path, arguments, result and the level it needs. The [tool reference](tools.md) draws the
same document as pages.

## Tokens

Make a token at `/tokens` while signed in, with your password, and give it a cap: `read`, `create`,
`write`, `delete` or `manage`. A token acts as you, never above its cap: a `read` token gets a 403 on anything but a
read, and is refused the reads that are for writing the site, such as your instructions and a
page's working copy. A call that names a path is checked on that path, and a cap too low for it answers 404, the
same as a path that is not there. Revoke a token on the same screen.

## When a call fails

A refused call is an HTTP status and a message saying what was wrong.

| Code | Meaning |
| ---- | ------- |
| 400 | The arguments were refused. The message says which and why. |
| 401 | No token, or one that is unknown, expired or revoked. |
| 403 | A `read` token asked for something other than a read, or a plain HTML form posted here with a reader's cookies: send it [with a script](pages.md). |
| 404 | Nothing at that path, or a path you may not reach: the two look the same. |
| 409 | A revision conflict: the `if_rev` you passed is stale. Re-read and reapply. |
| 413 | An upload larger than the ceiling, or a call over the size it may be, below. Refused unread. |
| 429 | Too many requests from one caller. `retry-after` says when to try again. |

409 exists so a service retrying on a schedule can tell a stale revision from a dead token without
reading the sentence.

### How much a call can send

Writing a page or a record, or saving a layout draft, takes up to 10 MB in one call. Any other call that
sends no file takes up to 1 MB. The limits are the same over MCP and REST. A page over 1 MB usually holds
pictures or data written into it: store those as [files](assets.md) and link to them, and it loads faster too.

## Bytes

No tool returns the contents of a file: a reply is text in the caller's context, and a photograph
spent there is one nobody can look at. Read a stored file by fetching its `/assets` URL over HTTP.
Uploads go the other way through `upload_asset`. A small file goes in the call itself: multipart form
data over REST, where `curl -F file=@photo.jpg -F path=/kitchens/photo.jpg` is the whole call, and
base64 from an MCP client.

### Large files, and several at once

A file over about 10 MB, or any but the smallest from an MCP client, is sent ahead of the call:

1. **Create:** `POST /api/platform/uploads`, or the `create_upload` tool over MCP, with each file's
   `name`, `type`, size in `bytes` and `sha256`. Each gets an `upload` id and a one-use `url`.
2. **Send:** `curl -T video.mp4 "<url>"` within 15 minutes. The URL needs no token, takes that exact
   file once and never gives anything back.
3. **Publish:** call `upload_asset` within the hour, as the same person, with `{"upload": "<id>"}` where a
   file goes. Nothing is on the site until this call.

```
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"files":[{"upload":"<id>"},{"upload":"<id>"}],"paths":["/tour/map.json","/tour/song.mp3"]}' \
  https://<your-site>/api/v1/upload_asset
```

`files` with `paths`, in the same order, go live together or not at all: at most 200 files, each up to
100 MB. Every path is checked before anything is stored, and each must end as its file's name does. When
the call is refused, the same ids work again.

Creating an upload takes someone who may write somewhere on the site; to anyone else it is a 404. A person
can have 200 files and 1 GB waiting at once, and the whole site 2,000 files and 10 GB.

### Files a person adds in their browser

An MCP client that can't send a file calls `create_drop_link` and gives its user the link. They sign in and
add files there, and the client reads which arrived with `get_dropped_files` and publishes them as above.
The link opens only for the user whose client made it. Reading the files back also takes the `key` that
came with the link, which the client keeps to itself: anything else acting as that user, such as a script on
a page they are reading, can't learn what they added.

See [images and files](assets.md).

## The owner's instructions

`get_instructions` returns how the owner wants this site written, and `set_instructions` replaces
it. A client should read them before it writes anything.

Only the owner may change them: `set_instructions` needs `manage`, so a token capped below it is
refused. Every change records who saved it and whether through a token, in `updated_by`, and is
unreviewed (`reviewed: false`) until the owner reads it in the admin, which calls
`review_instructions`. That endpoint is not an MCP tool and refuses every API token, so nothing but
the owner signed in can say a change was theirs.
