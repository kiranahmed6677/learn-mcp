import type { App } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { orderFormSchema, type CreatedOrder, type NewOrderInput, type OrderFormData } from "../../src/ui/shapes";
import "../shared/base.css";
import { day, money, safeLocale, today, withCurrency } from "../shared/format";
import { useWidget } from "../shared/use-widget";
import { checkDraft, estimate, priceOf, readOutcome, startDraft, type Draft, type Problems } from "./draft";
import "./order-form.css";

function OrderForm() {
  const { app, result, problem } = useWidget("order-form");
  if (problem) return <p className="message error" role="alert">{problem}</p>;
  if (!app || !result) return <p className="message" role="status">Opening the form…</p>;

  const parsed = orderFormSchema.safeParse(result.structuredContent);
  if (result.isError || !parsed.success) {
    return <p className="message error" role="alert">The form couldn't be opened. Ask for it again in the chat.</p>;
  }
  if (app.getHostCapabilities()?.serverTools === undefined) {
    return <p className="message">This chat app can't save from a form. Write the order in the chat instead.</p>;
  }
  return <Steps app={app} data={parsed.data} />;
}

type View = { step: "write" } | { step: "review"; order: NewOrderInput } | { step: "saved"; order: CreatedOrder } | { step: "unknown" };

function Steps({ app, data }: { app: App; data: OrderFormData }) {
  const [draft, setDraft] = useState(() => startDraft(data, today()));
  const [problems, setProblems] = useState<Problems>({});
  const [view, setView] = useState<View>({ step: "write" });
  const [saving, setSaving] = useState(false);
  const [waitNote, setWaitNote] = useState("");
  // A second click can come before React has drawn the locked button.
  const sent = useRef(false);
  const locale = safeLocale(app.getHostContext()?.locale);

  function review() {
    const checked = checkDraft(draft, data);
    if ("problems" in checked) return setProblems(checked.problems);
    setProblems({});
    setWaitNote("");
    setView({ step: "review", order: checked.order });
  }

  async function save(order: NewOrderInput) {
    if (sent.current) return;
    sent.current = true;
    setSaving(true);
    setWaitNote("");
    try {
      // Goes to the chat app, which calls our server with the user's own token. So
      // the company is checked again there, and the price comes from its catalog.
      const outcome = readOutcome(await app.callServerTool({ name: "create_order", arguments: { ...order } }), order);
      if (outcome.kind === "saved") {
        setView({ step: "saved", order: outcome.order });
        tellModel(app, outcome.order);
      } else if (outcome.kind === "refused") {
        setProblems(outcome.problems);
        setView({ step: "write" });
      } else if (outcome.kind === "wait") {
        setWaitNote(`Not saved yet: too many changes in a short time. Wait ${outcome.seconds} seconds, then press Save order again.`);
      } else setView({ step: "unknown" });
    } catch {
      setView({ step: "unknown" }); // no answer: the order may still have been saved
    } finally {
      sent.current = false;
      setSaving(false);
    }
  }

  if (view.step === "saved") return <Saved order={view.order} currency={data.currency} locale={locale} />;
  if (view.step === "unknown") {
    return (
      <Screen title="We don't know if the order was saved">
        <p role="alert">Ask for your latest orders in the chat before you try again, so the order isn't recorded twice.</p>
        <div className="buttons">
          <button type="button" onClick={() => setView({ step: "write" })}>It isn't there: back to the form</button>
        </div>
      </Screen>
    );
  }
  if (view.step === "review") {
    const { order } = view;
    const total = estimate(data, order.items);
    return (
      <Screen title="Check the order">
        <Facts customer={order.customer} date={order.orderDate} locale={locale} />
        <Lines lines={order.items.map((item) => ({ ...item, unitPrice: priceOf(data, item.product) }))} total={total} currency={data.currency} locale={locale} />
        <p className="message">{total === null ? "Prices come from your catalog when you save." : "These are today's prices. The catalog price at the moment you save is used."}</p>
        {waitNote && <p className="message error" role="alert">{waitNote}</p>}
        <div className="buttons">
          <button type="button" onClick={() => !saving && setView({ step: "write" })} aria-disabled={saving}>Change</button>
          <button type="button" className="main" onClick={() => void save(order)} aria-disabled={saving}>{saving ? "Saving…" : "Save order"}</button>
        </div>
      </Screen>
    );
  }
  return <Fields draft={draft} data={data} problems={problems} locale={locale} onChange={setDraft} onReview={review} />;
}

/** So the model knows about the order and doesn't record it again. Only if the chat app offers it. */
function tellModel(app: App, order: CreatedOrder): void {
  if (app.getHostCapabilities()?.updateModelContext === undefined) return;
  const text = `The user saved this order with the form: ${order.orderId}, dated ${order.orderDate}, for ${order.customer}, total ${order.total.toFixed(2)}. It is recorded, so don't create it again.`;
  // The order is saved either way, so a failure here isn't the user's problem.
  app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
}

interface FieldsProps {
  draft: Draft;
  data: OrderFormData;
  problems: Problems;
  locale: string | undefined;
  onChange: (draft: Draft) => void;
  onReview: () => void;
}

// No <form> element: a chat app's locked frame may block submitting one.
function Fields({ draft, data, problems, locale, onChange, onReview }: FieldsProps) {
  const root = useRef<HTMLDivElement>(null);
  // Take the user to the first thing to correct.
  useEffect(() => {
    if (Object.keys(problems).length > 0) root.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [problems]);

  const setItem = (i: number, change: Partial<Draft["items"][number]>) =>
    onChange({ ...draft, items: draft.items.map((item, at) => (at === i ? { ...item, ...change } : item)) });

  return (
    <div ref={root}>
      <h1>New order</h1>
      <Field id="customer" label="Customer" problem={problems.customer} hint={data.moreCustomers ? "Your list is long: type the exact name or email if it isn't offered." : undefined}>
        {(props) => <input {...props} list="customers" autoComplete="off" value={draft.customer} onChange={(e) => onChange({ ...draft, customer: e.target.value })} />}
      </Field>
      <datalist id="customers">
        {data.customers.map((c) => (c.email ? <option key={c.email} value={c.email}>{c.name}</option> : <option key={c.name} value={c.name} />))}
      </datalist>

      {draft.items.map((item, i) => {
        const price = priceOf(data, item.product);
        return (
          <div className="item" key={i} role="group" aria-label={`Product ${i + 1}`}>
            <Field id={`product-${i}`} label="Product" problem={problems[`items.${i}.product`]} hint={price === null ? undefined : `${money(price, locale)}${data.currency ? ` ${data.currency}` : ""} each`}>
              {(props) => <input {...props} list="products" autoComplete="off" value={item.product} onChange={(e) => setItem(i, { product: e.target.value })} />}
            </Field>
            <Field id={`quantity-${i}`} label="Quantity" problem={problems[`items.${i}.quantity`]}>
              {(props) => <input {...props} type="number" inputMode="numeric" min={1} max={10000} step={1} value={item.quantity} onChange={(e) => setItem(i, { quantity: e.target.value })} />}
            </Field>
            {draft.items.length > 1 && (
              <button type="button" aria-label={`Remove product ${i + 1}`} onClick={() => onChange({ ...draft, items: draft.items.filter((_, at) => at !== i) })}>Remove</button>
            )}
          </div>
        );
      })}
      <datalist id="products">{data.products.map((p) => <option key={p.name} value={p.name} />)}</datalist>
      {problems.items && <p className="message error" role="alert">{problems.items}</p>}
      {draft.items.length < 50 && (
        <button type="button" className="add" onClick={() => onChange({ ...draft, items: [...draft.items, { product: "", quantity: "1" }] })}>Add a product</button>
      )}

      <Field id="date" label="Order date" problem={problems.orderDate}>
        {(props) => <input {...props} type="date" value={draft.orderDate} onChange={(e) => onChange({ ...draft, orderDate: e.target.value })} />}
      </Field>
      <div className="buttons">
        <button type="button" className="main" onClick={onReview}>Review order</button>
      </div>
    </div>
  );
}

interface FieldProps {
  id: string;
  label: string;
  problem: string | undefined;
  hint?: string | undefined;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string }) => ReactNode;
}

function Field({ id, label, problem, hint, children }: FieldProps) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, "aria-invalid": problem !== undefined, "aria-describedby": `${id}-note` })}
      <p id={`${id}-note`} className={problem ? "message error" : "message"}>{problem ?? hint}</p>
    </div>
  );
}

/** A step after the first. Its heading gets the focus, so a screen reader says what changed. */
function Screen({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      {children}
    </>
  );
}

function Saved({ order, currency, locale }: { order: CreatedOrder; currency: string | null; locale: string | undefined }) {
  return (
    <Screen title={`Order ${order.orderId} is saved`}>
      <Facts customer={order.customer} date={order.orderDate} locale={locale} />
      <Lines lines={order.lines} total={order.total} currency={currency} locale={locale} />
    </Screen>
  );
}

function Facts({ customer, date, locale }: { customer: string; date: string | undefined; locale: string | undefined }) {
  return <p>{customer}{date && `, ${day(date, locale)}`}</p>;
}

interface LinesProps {
  lines: { product: string; quantity: number; unitPrice: number | null }[];
  total: number | null;
  currency: string | null;
  locale: string | undefined;
}

function Lines({ lines, total, currency, locale }: LinesProps) {
  return (
    <div className="scroll" role="region" aria-label="Products" tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="number">Quantity</th>
            <th scope="col" className="number">{withCurrency("Price each", currency)}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.product}>
              <th scope="row" className="product">{line.product}</th>
              <td className="number">{line.quantity.toLocaleString(locale)}</td>
              <td className="number">{line.unitPrice === null ? "not known yet" : money(line.unitPrice, locale)}</td>
            </tr>
          ))}
        </tbody>
        {total !== null && (
          <tfoot>
            <tr>
              <th scope="row" colSpan={2}>{withCurrency("Total", currency)}</th>
              <td className="number">{money(total, locale)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
