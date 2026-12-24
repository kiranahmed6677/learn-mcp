import { cimd } from "@better-auth/cimd";
import { mcp, type McpOptions } from "@better-auth/mcp";
import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

export function buildAuthOptions(config: {
  baseURL: string; // where this Worker runs (BETTER_AUTH_URL)
  secret: string; // signs cookies and encrypts the JWT private keys (BETTER_AUTH_SECRET)
  database: BetterAuthOptions["database"]; // D1 in the Worker, node:sqlite in the CLI
  companyPicker?: McpOptions["postLogin"]; // only the Worker needs it; the schema doesn't
}) {
  return {
    baseURL: config.baseURL,
    secret: config.secret,
    database: config.database,
    // All of Better Auth's own routes live under /api/auth.
    basePath: "/api/auth",
    // Your choice 1: users sign in with email and password.
    emailAndPassword: { enabled: true },
    // Turns off the plain session-JWT endpoint, so only the OAuth flow mints MCP tokens.
    disabledPaths: ["/token"],
    plugins: [
      // Signs access tokens with an Ed25519 key, and publishes the public half (JWKS)
      // so the token check can verify them. No JWT header on ordinary web sessions.
      jwt({ disableSettingJwtHeader: true }),
      // Companies (tenants), members and roles. Your choice 2: the creator is "admin".
      organization({
        creatorRole: "admin",
        // An invitation can be accepted only with a verified email. The server
        // sends no email yet, so see TENANCY.md for how an address gets verified.
        requireEmailVerificationOnInvitation: true,
        // It would delete the company here and leave all its rows behind in Neon.
        disableOrganizationDeletion: true,
      }),
      mcp({
        // The token audience: tokens are minted only for this server's /mcp.
        resource: `${config.baseURL}/mcp`,
        // Our own pages (batch 2) for signing in and approving a client.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Your choice 4: DCR stays on as the spec's fallback for clients without CIMD.
        // Unauthenticated, because Claude registers as a public client with no
        // credentials beforehand; a user must still sign in and consent.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Only the user-facing grants. No client_credentials: every token here
        // must belong to a signed-in user and a company.
        grantTypes: ["authorization_code", "refresh_token"],
        // Your choice 3: pick a company after sign-in, only when there's more than one.
        postLogin: config.companyPicker,
        // Puts the company chosen at consent into the token, so tools read it
        // from the verified token, never from a tool argument (prompt 5).
        customAccessTokenClaims: ({ referenceId }) => ({ org_id: referenceId }),
      }),
      // Advertises client_id_metadata_document_supported and fetches CIMD documents,
      // checked against the MCP 2026-07-28 profile this bootcamp follows.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  } satisfies BetterAuthOptions;
}
