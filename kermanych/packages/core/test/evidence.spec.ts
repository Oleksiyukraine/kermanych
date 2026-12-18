import { expect, test } from "vitest";
import { evidenceMarkdown, shotMimeType } from "../src/evidence";

// docs/specs/2026-12-18-agent-screenshots.md, decision 5.
test("each marked screenshot is a heading and an image; a caption cannot close the image early", () => {
  const md = evidenceMarkdown([{ caption: "До: [кнопка]\nнеактивна", url: "https://x/a.png" }, { caption: "Після", url: "/uploads/b.png" }], true);
  expect(md).toBe(
    [
      "## Screenshots",
      "Screenshots the agent took while working on this change, marked as evidence in Kermanych.",
      "### До: [кнопка] неактивна\n\n![До: \\[кнопка\\] неактивна](https://x/a.png)",
      "### Після\n\n![Після](/uploads/b.png)",
    ].join("\n\n"),
  );
  // A GitHub artifact is titled by its name: no heading of its own.
  expect(evidenceMarkdown([{ caption: "A", url: "u" }], false).startsWith("Screenshots the agent took")).toBe(true);
});

test("a shot's type comes from its extension", () => {
  expect(shotMimeType("0123456789abcdef.jpg")).toBe("image/jpeg");
  expect(shotMimeType("0123456789abcdef.png")).toBe("image/png");
});
