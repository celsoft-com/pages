export type ContentType = "markdown" | "html";

export interface Page {
  path: string;
  contentType: ContentType;
  title: string;
  body: string;
  meta: PageMeta;
  // False until the page is first published: it then has only a working copy, and its live fields are empty.
  published: boolean;
  // The working copy, when one is being written. Readers, listings and templates only ever see the
  // live fields; /preview shows this in their place to whoever may write the page, and publishing
  // copies it over.
  draft: PageDraft | null;
  // On a page never published: files under it uploaded before this time stay served, because live pages sat
  // under it as its draft began. Absent, it hides every file it is the nearest page to.
  servedBefore?: number;
  // Whether its scripts run as the site itself, reaching the reader's sign-in, storage and private files. Only
  // the owner sets it, in the admin; without it they are held back as render/policy.ts says.
  fullAccess: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PageDraft {
  contentType: ContentType;
  title: string;
  body: string;
  meta: PageMeta;
  updatedAt: number;
}

// Values are strings only: a type that changed when the admin form round-tripped it would be a
// fact changing without anyone asking. An ISO date and a zero-padded number both sort as text.
export type PageMeta = Record<string, string>;

export interface PageSummary {
  path: string;
  contentType: ContentType;
  title: string;
  meta: PageMeta;
  // False for a page never published, whose title, format and meta here are its working copy's.
  published: boolean;
  hasDraft: boolean;
  servedBefore?: number;
  // Words of prose in the body, so a listing can say how long a read is without opening it.
  words: number;
  updatedAt: number;
}

export interface Asset {
  key: string;
  // Where its bytes are in app.files. Absent on a file stored before each upload got a place of its own.
  file?: string;
  // Set only on rooted assets. Hash-keyed assets predate paths and are in no bundle.
  path?: string;
  filename: string;
  contentType: string;
  size: number;
  createdAt: number;
  // Set on a file first uploaded since files were isolated from the site. Absent, it is served as it was before;
  // see assets/headers.ts. A new version of a file keeps what the one it replaces had.
  isolated?: true;
}

// A file somebody added on a drop page: the platform's upload holding it, and what the browser said of it.
export interface DroppedFile {
  upload: string;
  name: string;
  type: string;
  bytes: number;
  addedAt: string;
}

export type Item = { id: string } & Record<string, unknown>;

export interface Collection {
  path: string;
  items: Item[];
  refs: Record<string, string>;
  rev: number;
  revs: Record<string, number>;
  createdAt: number;
  updatedAt: number;
}

export interface CollectionSummary {
  path: string;
  count: number;
  refs: Record<string, string>;
  rev: number;
  updatedAt: number;
}

export type Theme = "default" | "none";

// head is the owner's own HTML for every themed page's head. header and footer are paths of stored
// templates, pages whose bodies wrap the content; empty means the built-in one. theme none drops the
// built-in styles and chrome altogether.
export interface SiteSettings {
  title: string;
  description: string;
  head: string;
  header: string;
  footer: string;
  theme: Theme;
}

// A piece of the layout: one of the four settings, whose path is empty, or a stored template or text asset at a path.
export type LayoutPart = "head" | "header" | "footer" | "theme" | "template" | "asset";

// What a render reads its settings and templates from when it is not the live site: the layout draft.
export interface LayoutView {
  site: SiteSettings;
  page: (path: string) => Promise<Page | null>;
}
