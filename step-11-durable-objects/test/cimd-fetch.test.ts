import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch";

const DOC = "https://client.example.com/oauth/client.json";

/** Makes the next fetch() answer with this status, without leaving the test. */
function stubFetch(status: number) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(status === 200 ? '{"client_id":"x"}' : null, {
      status,
      headers: status >= 300 && status < 400 && status !== 304 ? { location: "https://elsewhere.example/doc.json" } : {},
    }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CIMD fetcher", () => {
  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    stubFetch(status);
    await expect(fetchClientMetadataResource(DOC)).rejects.toThrow("redirects are refused");
  });

  it("lets 304 Not Modified through, so the plugin can revalidate its cache", async () => {
    stubFetch(304);
    const response = await fetchClientMetadataResource(DOC, { headers: { "if-none-match": '"v1"' } });
    expect(response.status).toBe(304);
  });

  it("returns a normal 200 document", async () => {
    stubFetch(200);
    expect((await fetchClientMetadataResource(DOC)).status).toBe(200);
  });

  it("never lets fetch follow a redirect on its own", async () => {
    const spy = stubFetch(200);
    await fetchClientMetadataResource(DOC, { redirect: "follow" });
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  it.each([
    "http://client.example.com/client.json",
    "https://127.0.0.1/client.json",
    "https://[::1]/client.json",
    "https://localhost/client.json",
    "https://localhost./client.json",
    "https://app.localhost/client.json",
    "https://printer.local/client.json",
    "https://intranet/client.json",
  ])("refuses %s before making any request", async (url) => {
    const spy = stubFetch(200);
    await expect(fetchClientMetadataResource(url)).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
});
