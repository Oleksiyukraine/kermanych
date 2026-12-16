// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): the word check over a guide
// (decision 5) and the model review's parser (decision 6).
import { describe, expect, it } from "vitest";
import {
  envHosts,
  findLeaks,
  identifyingTerms,
  manifestName,
  parsePortGuideReview,
  portGuideFixAsk,
  portGuideTitle,
  remoteParts,
} from "../src/feature-port";

const facts = {
  workspace: "Platinum Commerce",
  projects: ["BE", "FE", "[FS]BE", "Extension"],
  remotes: ["https://github.com/Platinum-Commerce/plat-back-end.git", "git@github.com:faynosoftua/fs-admin.git"],
  folders: ["plat-back-end", "fs-admin"],
  manifests: ["@platinum/web", "admin"],
  hosts: ["admin.dev.platinumcommerce.com", "api.openai.com", "127.0.0.1"],
  members: [{ name: "Oleksii Motornyi", email: "oleksii@example.com" }],
};

describe("identifyingTerms", () => {
  const terms = identifyingTerms(facts).map((t) => t.term);

  it("takes names, remotes, manifests, hosts and members, dropping generic and short ones", () => {
    expect(terms).toEqual(
      expect.arrayContaining([
        "Platinum Commerce",
        "[FS]BE",
        "plat-back-end",
        "faynosoftua",
        "fs-admin",
        "platinum",
        "admin.dev.platinumcommerce.com",
        "Oleksii Motornyi",
        "oleksii",
      ]),
    );
    for (const generic of ["BE", "FE", "Extension", "admin", "web", "FS"]) expect(terms).not.toContain(generic);
  });

  it("skips public hosts and keeps one term per squashed form", () => {
    expect(terms.some((t) => t.includes("openai"))).toBe(false);
    expect(terms.some((t) => t.startsWith("127"))).toBe(false);
    // `Platinum Commerce`, `Platinum-Commerce` and `platinumcommerce` are one word.
    expect(terms.filter((t) => t.toLowerCase().replace(/[^a-z]/g, "") === "platinumcommerce")).toHaveLength(1);
  });
});

describe("findLeaks", () => {
  const terms = identifyingTerms(facts);

  it("finds a word whatever its case and separators, and names the heading it is under", () => {
    const guide = ["# Інструкція", "", "Вступ.", "", "## Деплой", "Збери образ для platinum commerce і для PLATINUM_COMMERCE.", "", "## Фронт", "Як у fs_admin."].join("\n");
    const hits = findLeaks(guide, terms);
    const pc = hits.find((h) => h.term === "Platinum Commerce");
    expect(pc).toMatchObject({ count: 2, headings: ["Деплой"] });
    expect(hits.find((h) => h.term === "fs-admin")).toMatchObject({ count: 1, headings: ["Фронт"] });
  });

  it("does not hit inside a longer word, nor on a generic project name", () => {
    const hits = findLeaks("A platinumcommercial tool; the BE and FE repositories; the admin panel.", terms);
    expect(hits).toEqual([]);
  });

  it("counts a place once, for the longest word that covers it", () => {
    const nested = identifyingTerms({ ...facts, projects: ["Acme Web"], remotes: ["git@github.com:acme-shop/acme-web.git"], hosts: ["api.acme-shop.io"] });
    const hits = findLeaks("Як у Acme Shop: ключ з api.acme-shop.io, код у acme-web.", nested);
    expect(hits.map((h) => [h.term, h.count]).sort()).toEqual([
      ["Acme Web", 1],
      ["acme-shop", 1],
      ["api.acme-shop.io", 1],
    ]);
  });

  it("counts a hit before the first heading under an empty heading", () => {
    expect(findLeaks("Made at Platinum Commerce.\n\n# Title", terms)[0]).toMatchObject({ headings: [""] });
  });

  it("ignores headings inside a code fence when placing a hit", () => {
    const guide = ["## Код", "```sh", "# not a heading", "deploy plat-back-end", "```"].join("\n");
    expect(findLeaks(guide, terms)[0]).toMatchObject({ term: "plat-back-end", headings: ["Код"] });
  });
});

describe("the identifying facts' readers", () => {
  it("reads owner and repository from https and ssh remotes", () => {
    expect(remoteParts("https://github.com/Platinum-Commerce/plat-back-end.git")).toEqual({ owner: "Platinum-Commerce", repo: "plat-back-end" });
    expect(remoteParts("git@gitlab.com:acme/shop.git")).toEqual({ owner: "acme", repo: "shop" });
  });

  it("reads host names from env values without keeping the values", () => {
    const env = ["API_URL=https://api.acme.io/v1", "DB=postgres://u:secret@db.acme.internal:5432/x", "# HOST=commented.io", "TOKEN=abc123", "EMPTY="].join("\n");
    expect(envHosts(env)).toEqual(["api.acme.io", "db.acme.internal"]);
  });

  it("reads a manifest's name", () => {
    expect(manifestName("package.json", '{"name":"@acme/web"}')).toBe("@acme/web");
    expect(manifestName("pyproject.toml", '[project]\nname = "acme-api"')).toBe("acme-api");
    expect(manifestName("go.mod", "module github.com/acme/svc\n")).toBe("github.com/acme/svc");
    expect(manifestName("package.json", "{broken")).toBeUndefined();
  });

  it("titles a guide by its first heading", () => {
    expect(portGuideTitle("Вступ\n# Завдання: голос\n## Далі")).toBe("Завдання: голос");
    expect(portGuideTitle("Без заголовка\nтекст")).toBe("Без заголовка");
  });
});

describe("parsePortGuideReview", () => {
  const guide = "Для ресторану «Ситна тарель» поріг 0.42 і таблиця orders.";

  it("keeps verbatim quotes and drops invented ones", () => {
    const answer = 'Here: {"notes":[{"quote":"«Ситна тарель»","why":"a client name"},{"quote":"Sytna","why":"paraphrase"},{"quote":"«Ситна тарель»","why":"twice"}]}';
    expect(parsePortGuideReview(answer, guide)).toEqual([{ quote: "«Ситна тарель»", why: "a client name" }]);
  });

  it("refuses an answer that is not JSON", () => {
    expect(() => parsePortGuideReview("nothing found", guide)).toThrow(/JSON/);
  });
});

describe("portGuideFixAsk", () => {
  it("lists the hits with their headings and the reviewer's notes", () => {
    const ask = portGuideFixAsk({
      version: 2,
      hits: [{ term: "fs-admin", source: "remote", count: 3, headings: ["", "Фронт"] }],
      review: { state: "done", notes: [{ quote: "Ситна тарель", why: "a client" }] },
    });
    expect(ask).toContain("guide version 2");
    expect(ask).toContain("- «fs-admin» ×3 (under: Фронт)");
    expect(ask).toContain("- «Ситна тарель» — a client");
    expect(ask).toContain("`submit_port_guide`");
  });
});
