import { size as platformSize, sizeBeside } from "../node_modules/@celsoft/platform/dist/runtime/size.js";
import { expect, it } from "vitest";
import { size, sizeOver, tooBig } from "./size";

const KB = 1024;
const MB = 1024 * KB;
const LIMIT = 100 * MB;

it("says a size as the framework does", () => {
  for (const bytes of [0, 1, 2, 1023, KB, 1536, MB - 1, MB, 4.25 * MB, LIMIT, 1024 * MB, 5000 * MB])
    expect(size(bytes)).toBe(platformSize(bytes));
  for (const bytes of [LIMIT + 1, LIMIT + 3 * KB, 101 * MB, 140 * MB])
    expect(sizeOver(bytes, LIMIT)).toBe(sizeBeside(bytes, LIMIT));
});

it("gives both sizes on the drop page for a file over the limit only", () => {
  expect(tooBig(140 * MB, LIMIT)).toBe("It is 140 MB; this site takes files up to 100 MB.");
  expect(tooBig(LIMIT + 1, LIMIT)).toBe("It is 100 MB and 1 byte; this site takes files up to 100 MB.");
  expect(tooBig(LIMIT, LIMIT)).toBe("");
});
