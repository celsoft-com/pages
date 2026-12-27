import { page, route } from "@celsoft/platform";
import { DROP_PATH } from "./drops";
import { escapeHtml } from "./render/theme";

// The page behind a drop link: one shell for every link and every visitor, open to anyone since it says
// nothing. What a link asks for, and whether it is this visitor's, its script learns from open_drop.
//
// It takes files on the word of whoever is signed in, so nothing else may stand around it: no page can frame
// it, no page of this site included, a page that opens it holds no handle to it, and the only scripts it runs
// are the app's own, never an uploaded one.
const BUNDLE = "/admin/assets";

const shell = (origin: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <link rel="icon" href="/favicon.ico">
  <title>Add your files</title>
  <link rel="stylesheet" href="${escapeHtml(origin)}${BUNDLE}/drop.css">
</head>
<body>
  <div id="app"></div>
  <script type="module" src="${escapeHtml(origin)}${BUNDLE}/drop.js"></script>
</body>
</html>
`;

const headers = (origin: string) => ({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": [
    "default-src 'none'",
    `script-src ${origin}${BUNDLE}/`,
    `style-src ${origin}${BUNDLE}/ https://fonts.googleapis.com`,
    "font-src https://fonts.gstatic.com",
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "cross-origin-opener-policy": "same-origin",
  // Also keeps the link out of navigation.entries() for a page opened after it in the same tab.
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
});

export const dropPage = page({
  path: DROP_PATH,
  routes: {
    "/:drop": route({ access: "anon" }, (_params, app) => {
      const origin = app.env.APP_URL as string;
      return new Response(shell(origin), { headers: headers(origin) });
    }),
  },
});
