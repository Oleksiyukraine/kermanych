import { describe, expect, it } from "vitest";
import { errorFor } from "../src/lib/api";
import { DICTIONARIES, langOf, relativeTime, statusText, t } from "../src/lib/i18n";

describe("dictionaries", () => {
  it("have the same keys in both languages", () => {
    expect(Object.keys(DICTIONARIES.en).sort()).toEqual(Object.keys(DICTIONARIES.uk).sort());
  });

  it("have no empty text", () => {
    for (const dict of Object.values(DICTIONARIES)) for (const text of Object.values(dict)) expect(text.trim()).not.toBe("");
  });

  it("use the same {params} in both languages", () => {
    const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(DICTIONARIES.uk) as (keyof typeof DICTIONARIES.uk)[]) {
      expect(params(DICTIONARIES.en[key]), key).toEqual(params(DICTIONARIES.uk[key]));
    }
  });
});

describe("langOf", () => {
  it("is Ukrainian for uk and English for everything else", () => {
    expect(langOf("uk")).toBe("uk");
    expect(langOf("uk-UA")).toBe("uk");
    expect(langOf("en-US")).toBe("en");
    expect(langOf("pl")).toBe("en");
    expect(langOf(undefined)).toBe("en");
  });
});

describe("t / statusText / relativeTime", () => {
  it("interpolates params", () => {
    expect(t("composer.photoLimit", { n: 4 }, "uk")).toBe("Не більше 4 фото в одному повідомленні.");
  });

  it("words every status in both languages", () => {
    expect(statusText("waiting_input", "uk")).toBe("потрібна відповідь");
    expect(statusText("waiting_input", "en")).toBe("response needed");
  });

  it("counts minutes, hours and days", () => {
    const now = Date.parse("2026-11-24T12:00:00Z");
    expect(relativeTime("2026-11-24T11:59:30Z", now, "uk")).toBe("щойно");
    expect(relativeTime("2026-11-24T11:55:00Z", now, "uk")).toBe("5 хв тому");
    expect(relativeTime("2026-11-24T09:00:00Z", now, "en")).toBe("3 h ago");
    expect(relativeTime("2026-11-22T12:00:00Z", now, "en")).toBe("2 d ago");
    expect(relativeTime("never", now, "en")).toBe("");
  });
});

// The test runner has no navigator, so the phone's language here is English: a refusal must read
// in it whatever the computer's own (Ukrainian) message said.
describe("errorFor", () => {
  it("words a known reason, with its params", () => {
    expect(errorFor("bad_request", "images_too_many", { max: 10 }).message).toBe("At most 10 photos in one message.");
    expect(errorFor("failed", "questionnaire_closed").message).toBe("This questionnaire is already closed: the agent no longer waits for it.");
  });

  it("falls back to the code's wording, then to the generic one — never to the server's prose", () => {
    expect(errorFor("native_unsupported", undefined).message).toBe("An agent in a terminal is answered only on the computer.");
    expect(errorFor("bad_request", "some_new_reason").message).toBe("The computer did not understand the request.");
    expect(errorFor("failed", "pr_conflict_busy").message).toBe("The action failed.");
  });
});
