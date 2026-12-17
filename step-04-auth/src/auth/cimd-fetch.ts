import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Fetches a client's Client ID Metadata Document (for example ChatGPT's
// https://chatgpt.com/oauth/client.json) for the cimd() plugin.
// Why our own: @better-auth/cimd/node pins DNS with node:https, which the
// Workers runtime can't do. Workers' fetch() can't reach private networks,
// so we only need to insist on HTTPS and a hostname, and never follow redirects.
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") throw new Error("CIMD documents must be served over HTTPS");
  // A bare IP address or localhost could point the server at itself or a private host.
  const host = url.hostname.toLowerCase().replace(/\.$/, ""); // "localhost." is localhost
  if (
    /^[\d.]+$/.test(host) ||
    host.startsWith("[") ||
    !host.includes(".") ||
    /(^|\.)(localhost|local|internal|home\.arpa)$/.test(host)
  ) {
    throw new Error("CIMD documents must use a public hostname");
  }
  const response = await fetch(input, { ...init, redirect: "manual" });
  // A redirect could send us somewhere the client never proved it owns. Refuse it.
  // 304 Not Modified is fine: the plugin uses If-None-Match to revalidate its cache.
  if (REDIRECTS.has(response.status)) throw new Error("CIMD document redirected; redirects are refused");
  return response;
};
