import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { copyToClipboard, windowsText } from "./clipboard.js";
import { tempDir } from "./test-helpers.js";

it("encodes text for clip.exe as UTF-16LE with a byte-order mark", () => {
  const bytes = windowsText("✓ “done”");
  expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
  expect(bytes.subarray(2).toString("utf16le")).toBe("✓ “done”");
});

it.runIf(process.platform === "darwin")("gives pbcopy a UTF-8 locale and the exact text", () => {
  const dir = tempDir("bin");
  writeFileSync(join(dir, "pbcopy"), `#!/bin/sh\nprintf '%s' "$LC_ALL|$LC_CTYPE" > '${dir}/locale'\ncat > '${dir}/text'\n`);
  chmodSync(join(dir, "pbcopy"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  try {
    expect(copyToClipboard("✓ “done”")).toBe(true);
  } finally {
    process.env.PATH = path;
  }
  expect(readFileSync(join(dir, "text"), "utf8")).toBe("✓ “done”");
  expect(readFileSync(join(dir, "locale"), "utf8")).toBe("|UTF-8");
});
