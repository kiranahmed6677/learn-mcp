import type { App } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { ordersPageSchema, type OrdersPage } from "../../src/ui/shapes";
import "../shared/base.css";
import { day, money, safeLocale, withCurrency } from "../shared/format";
import { useWidget } from "../shared/use-widget";
import "./orders-table.css";
import { nextArguments, rangeLabel } from "./paging";

function OrdersTable() {
  const { app, input, result, problem } = useWidget("orders-table");
  if (problem) return <p className="message error" role="alert">{problem}</p>;
  if (!app || !result) return <p className="message" role="status">Loading orders…</p>;

  // Never trust the shape of what arrives: a chat app may cut a long result short.
  const first = ordersPageSchema.safeParse(result.structuredContent);
  if (result.isError || !first.success) {
    return <p className="message error" role="alert">The orders couldn't be loaded. Ask for them again in the chat.</p>;
  }
  if (first.data.orders.length === 0) return <p className="message" role="status">No orders match.</p>;
  // The key starts the pages afresh if the app ever sends another result to this same screen.
  const { orders, nextCursor } = first.data;
  return <Pages key={`${orders[0]!.orderId} ${nextCursor}`} app={app} input={input} first={first.data} />;
}

function Pages({ app, input, first }: { app: App; input: Record<string, unknown> | null; first: OrdersPage }) {
  const [pages, setPages] = useState([first]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const page = pages[index]!;
  const locale = safeLocale(app.getHostContext()?.locale);
  const canCallTools = app.getHostCapabilities()?.serverTools !== undefined;
  const hasNext = index < pages.length - 1 || page.nextCursor !== null;

  async function next() {
    if (loading) return;
    setFailed(false);
    if (index < pages.length - 1) return setIndex(index + 1); // already loaded
    if (page.nextCursor === null) return;
    setLoading(true);
    try {
      // Goes to the chat app, which calls our server with the user's own token.
      // So the company is checked again, and there is none to send from here.
      const answer = await app.callServerTool({ name: "list_orders", arguments: nextArguments(input, page.nextCursor) });
      const loaded = ordersPageSchema.safeParse(answer.structuredContent);
      if (answer.isError || !loaded.success) return setFailed(true);
      setPages([...pages, loaded.data]);
      setIndex(index + 1);
    } catch {
      setFailed(true); // the rows on the screen stay
    } finally {
      setLoading(false);
    }
  }

  function back() {
    if (loading || index === 0) return;
    setFailed(false);
    setIndex(index - 1);
  }

  return (
    <>
      <div className="scroll" role="region" aria-label="Orders" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col" className="wide">Date</th>
              <th scope="col">Customer</th>
              <th scope="col" className="number wide">Products</th>
              <th scope="col" className="number">{withCurrency("Total", page.currency)}</th>
            </tr>
          </thead>
          <tbody>
            {page.orders.map((order) => (
              <tr key={order.orderId}>
                {/* On a phone, two columns move under their neighbours, so the total stays in view. */}
                <th scope="row">
                  {order.orderId}
                  <small className="narrow">{day(order.orderDate, locale)}</small>
                </th>
                <td className="wide date">{day(order.orderDate, locale)}</td>
                <td>
                  {order.customer}
                  <small className="narrow">{order.lines === 1 ? "1 product" : `${order.lines} products`}</small>
                </td>
                <td className="number wide">{order.lines}</td>
                <td className="number">{money(order.total, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* aria-disabled, not disabled: a disabled button would lose the keyboard's place. */}
      <div className="pager">
        <p className="message" role="status">{loading ? "Loading more orders…" : rangeLabel(pages, index, input?.cursor === undefined)}</p>
        {canCallTools && (pages.length > 1 || hasNext) && (
          <div className="buttons">
            <button type="button" onClick={back} aria-disabled={loading || index === 0}>Back</button>
            <button type="button" onClick={() => void next()} aria-disabled={loading || !hasNext}>Next</button>
          </div>
        )}
      </div>
      {failed && <p className="message error" role="alert">The next orders couldn't be loaded. Press Next to try again.</p>}
      {!canCallTools && hasNext && <p className="message">There are more. Ask for the next page in the chat.</p>}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
