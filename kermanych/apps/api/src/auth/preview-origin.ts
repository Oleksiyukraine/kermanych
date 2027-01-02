// apps/api/src/auth/preview-origin.ts
// Who may drive a PREVIEW api — the throwaway second api a session's live preview starts (the
// Kermanych repository's .kermanych/preview.json sets KERMANYCH_PREVIEW). It has no sign-in, yet it
// runs as the operator: its terminal is their login shell and its file routes read their disk. So
// it accepts only what its own page sends, told by the Origin header: a browser sets it itself and
// a page cannot forge it. A secret would have to be built into the page's bundle, which the web
// service serves to anyone. A local process can send any Origin; it already runs as the operator
// (docs/specs/2027-01-02-restrict-preview-api-origin.md).
type Headers = Record<string, string | string[] | undefined>;

export function isPreviewApi(): boolean {
  return process.env.KERMANYCH_PREVIEW === "1";
}

// The preview page's origins, under both names of the loopback host. KERMANYCH_PREVIEW_WEB_PORT is
// the port of the preview's web service; without a usable one there is no origin to accept, and
// every request is refused.
export function previewOrigins(): string[] {
  const port = process.env.KERMANYCH_PREVIEW_WEB_PORT?.trim() ?? "";
  return /^\d+$/.test(port) ? [`http://localhost:${port}`, `http://127.0.0.1:${port}`] : [];
}

export function fromPreviewPage(headers: Headers): boolean {
  const { origin } = headers;
  return typeof origin === "string" && previewOrigins().includes(origin);
}

// Why a preview api refuses a request: the 401's message, and the line logged at start when no
// request can pass.
export function previewRefusal(): string {
  const [origin] = previewOrigins();
  return origin
    ? `a preview api accepts requests only from its own page: send the header "Origin: ${origin}"`
    : "this preview api refuses every request: KERMANYCH_PREVIEW_WEB_PORT does not hold the port of the preview's web service (.kermanych/preview.json)";
}
