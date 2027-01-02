import { McpServer } from "@modelcontextprotocol/server";
import { skills } from "./skills/source";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompanyPlaybook } from "./tools/company-playbook";
import { registerCompanySettings } from "./tools/company-settings";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCreateOrder } from "./tools/create-order";
import { registerDraftOrder } from "./tools/draft-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerFindProducts } from "./tools/find-products";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerListOrders } from "./tools/list-orders";
import { registerManageMembers } from "./tools/manage-members";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerShowOrderForm } from "./tools/show-order-form";
import { registerWidgets } from "./ui/resources";

/**
 * The per-request factory. createMcpHandler calls this once for every request,
 * so each request gets its own McpServer and nothing is shared between users.
 * Business data lives in Neon Postgres (src/db/client.ts); sign-in data in D1;
 * each user's draft order in their own Durable Object (src/tenant/user-state.ts).
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-11",
    version: "1.0.0",
  });

  // Read-only sales tools. Each runs fixed SQL for the caller's company only;
  // none accepts SQL from the model.
  registerDescribeSchema(server);
  registerGetSalesSummary(server);
  registerListOrders(server);
  registerAnswerBusinessQuestion(server);
  registerCompareDesigns(server);

  // Search by meaning: they cite what they found, or say that nothing is close.
  registerSearchSalesPolicy(server);
  registerFindProducts(server);
  // Admin-only: adds or replaces a document, with its embeddings, in one transaction.
  registerAddPolicyDocument(server);

  // The form only opens; saving is a call to create_order, which writes in one transaction.
  registerShowOrderForm(server);
  registerCreateOrder(server);
  // An order built over several messages, kept in the user's own Durable Object until it is submitted.
  registerDraftOrder(server);

  // The user's companies, and this company's settings and playbook. Changing them is admin-only.
  registerListMyCompanies(server);
  registerCompanySettings(server);
  registerCompanyPlaybook(server);

  // Admin-only: each checks the caller's current role on every call.
  registerListCompanyMembers(server);
  registerManageMembers(server);

  // The pages that chat apps show for some tools. They hold no company data.
  registerWidgets(server);

  // Know-how for whole jobs (Skills over MCP): the monthly sales review, and the company's own playbook.
  skills.attach(server);

  return server;
}
