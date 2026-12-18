// The three pages the OAuth flow shows a person: sign in (or create an account),
// pick a company (only when they have more than one), and approve the client.
// Each page sends Better Auth the signed query it was opened with (oauth_query),
// then follows the { url } Better Auth answers with to the next step.

const SHARED_SCRIPT = `
const oauthQuery = location.search.slice(1);
async function post(path, body) {
  const res = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || "Request failed (" + res.status + ")");
  return data;
}
function follow(data) { if (data && data.url) location.href = data.url; }
function showError(e) { document.getElementById("error").textContent = e.message; }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Stockroom</title>
<style>body{font:16px system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem}
form{display:grid;gap:.5rem;margin-bottom:2rem}input,button{font:inherit;padding:.5rem}
#error{color:#b00020}</style></head><body><h1>${title}</h1>${body}<p id="error" role="alert"></p>
<script>${SHARED_SCRIPT}${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Our pages run only our own inline script, and can't be framed by another site.
      "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}

const signIn = () =>
  page(
    "Sign in",
    `<form id="sign-in"><input name="email" type="email" placeholder="Email" required autocomplete="email">
<input name="password" type="password" placeholder="Password" required autocomplete="current-password">
<button>Sign in</button></form>
<h2>New here? Create an account</h2>
<form id="sign-up"><input name="name" placeholder="Your name" required autocomplete="name">
<input name="email" type="email" placeholder="Email" required autocomplete="email">
<input name="password" type="password" placeholder="Password (8+ characters)" minlength="8" required autocomplete="new-password">
<button>Create account</button></form>`,
    `for (const id of ["sign-in", "sign-up"]) {
  document.getElementById(id).addEventListener("submit", (e) => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    post(id === "sign-in" ? "/sign-in/email" : "/sign-up/email", fields).then(follow, showError);
  });
}`,
  );

const selectCompany = () =>
  page(
    "Choose a company",
    `<p>Which company should this connection use?</p><form id="pick"></form>`,
    `fetch("/api/auth/organization/list").then((r) => r.json()).then((companies) => {
  const form = document.getElementById("pick");
  for (const c of companies) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = c.name; // textContent, so a company name can't inject HTML
    b.onclick = () => post("/organization/set-active", { organizationId: c.id })
      .then(() => post("/oauth2/continue", { postLogin: true }))
      .then(follow, showError);
    form.append(b);
  }
}, showError);`,
  );

const consent = () =>
  page(
    "Allow access?",
    `<p><strong id="client"></strong> wants to use your company's Stockroom sales data as you.</p>
<p>After you choose, you'll be sent to <strong id="dest"></strong>.</p>
<p>Permissions: <span id="scope"></span></p>
<form><button type="button" id="allow">Allow</button><button type="button" id="deny">Deny</button></form>`,
    `const q = new URLSearchParams(location.search);
document.getElementById("client").textContent = q.get("client_id") || "An app";
document.getElementById("scope").textContent = q.get("scope") || "(none)";
// Where the browser goes next, so a user can spot an app they don't recognise.
const dest = q.get("redirect_uri");
try { document.getElementById("dest").textContent = dest ? new URL(dest).host : "(unknown)"; }
catch { document.getElementById("dest").textContent = "(invalid address)"; }
document.getElementById("allow").onclick = () => post("/oauth2/consent", { accept: true }).then(follow, showError);
document.getElementById("deny").onclick = () => post("/oauth2/consent", { accept: false }).then(follow, showError);`,
  );

/** Returns the page for this path, or null if it isn't one of ours. */
export function authPage(pathname: string): Response | null {
  if (pathname === "/sign-in") return signIn();
  if (pathname === "/select-company") return selectCompany();
  if (pathname === "/consent") return consent();
  return null;
}
