import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import { useWidget } from "../shared/use-widget";

// Part 1: a tiny page that proves the build and the connection work. The real
// table comes in part 2, and only then does list_orders point to this page.
function OrdersTable() {
  const { result, problem } = useWidget("orders-table");
  if (problem) return <p className="message error" role="alert">{problem}</p>;
  if (!result) return <p className="message" role="status">Waiting for the orders…</p>;
  const { orders } = (result.structuredContent ?? {}) as { orders?: unknown };
  return <p className="message" role="status">Connected. {Array.isArray(orders) ? orders.length : 0} orders arrived.</p>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
