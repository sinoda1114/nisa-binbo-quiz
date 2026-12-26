import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("静的ファイルの CSP", () => {
  const csp = /Content-Security-Policy: (.+)/.exec(read("public/_headers"))?.[1] ?? "";
  const directives = new Map(csp.split(";").map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

  test("スクリプトは自分のサイトのファイルだけに限り、埋め込みを拒む", () => {
    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  });

  test("index.html に、CSP で止まるインラインのスクリプトとイベント属性を置かない", () => {
    const html = read("index.html");
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/i);
  });

  test("index.html が読む外部のスタイルシートを許可している", () => {
    const origins = [...read("index.html").matchAll(/rel="stylesheet"[^>]*href="(https:[^"]+)"/g)].map((m) => new URL(m[1]).origin);
    expect(origins.length).toBeGreaterThan(0);
    for (const origin of origins) expect(directives.get("style-src")).toContain(origin);
  });
});
