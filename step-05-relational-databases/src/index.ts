import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { env as workerEnv } from "cloudflare:workers";
import { auth } from "./auth/auth";
import { loadIdentity } from "./auth/identity";
import { authPage } from "./auth/pages";
import { createServer } from "./server";

// Built once per isolate. The handler holds only the factory and its options,
// never anything about a request: every request gets a fresh McpServer from
// createServer(). The MCP endpoint is served at /mcp (Streamable HTTP).
//
// The handler's notify controls publish list-changed notifications to the
// subscriptions/listen streams this handler holds open. The factory reads
// mcpHandler only when a request arrives, after it has been assigned.
const mcpHandler: StatelessMcpHandler = createMcpHandler(() => createServer(mcpHandler.notify), {
  route: "/mcp",
});

// Every /mcp request must carry a valid access token. requireMcpAuth checks its
// signature (against our JWKS), issuer, expiry and audience: a token minted for
// any other server is refused. Without a valid token it answers 401 with
// WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp",
// which is how Claude and ChatGPT find out where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // Who is calling: user and company from the token, role from D1 right now.
    const result = await loadIdentity(claims, workerEnv.AUTH_DB);
    if (!result.ok) return forbidden(result.reason);

    const token = request.headers.get("authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
    // authInfo is the MCP SDK's standard way to hand a verified caller to tools:
    // they read it as ctx.http.authInfo (see requireIdentity).
    return mcpHandler.fetch(request, {
      authInfo: {
        token,
        clientId: result.identity.clientId,
        scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
        extra: { identity: result.identity },
      },
    });
  },
  { resource: `${workerEnv.BETTER_AUTH_URL}/mcp` },
);

// 403, not 401: the token is fine, but this user may not use this company any more.
// A 401 would make the client sign in again and land in the same place.
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status: 403 });
}

// A Worker's default export is an object whose fetch method handles every request.
export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    // Better Auth answers its own API and the OAuth discovery documents
    // (/.well-known/oauth-authorization-server and /.well-known/oauth-protected-resource).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    // The sign-in, company-picker and consent pages.
    const page = authPage(pathname);
    if (page) return page;
    if (pathname === "/mcp") {
      // A browser's CORS preflight carries no token by design; the MCP handler answers it.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      return protectedMcp(request);
    }
    // Any other path: the MCP handler answers 404.
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
