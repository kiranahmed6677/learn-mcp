import { StrictMode, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { salesSummarySchema, type SalesSummary } from "../../src/ui/shapes";
import "../shared/base.css";
import { compact, money, monthName, safeLocale, today, withCurrency } from "../shared/format";
import { useWidget } from "../shared/use-widget";
import { axisTicks, bestAndLowest, everyMonth, type Month } from "./data";
import "./sales-chart.css";

const HEIGHT = 220;
const TOP = 24; // room for the label above the highest column
const BOTTOM = 24; // room for the months

function SalesChart() {
  const { app, result, problem } = useWidget("sales-chart");
  if (problem) return <p className="message error" role="alert">{problem}</p>;
  if (!app || !result) return <p className="message" role="status">Loading sales…</p>;

  const parsed = salesSummarySchema.safeParse(result.structuredContent);
  if (result.isError || !parsed.success) {
    return <p className="message error" role="alert">The sales couldn't be loaded. Ask for them again in the chat.</p>;
  }
  const summary = parsed.data;
  if (summary.rows.length === 0) return <p className="message" role="status">No sales in this period.</p>;

  const locale = safeLocale(app.getHostContext()?.locale);
  const { totals, currency } = summary;
  return (
    <>
      <dl className="totals">
        <div><dt>{withCurrency("Revenue", currency)}</dt><dd>{money(totals.revenue, locale)}</dd></div>
        <div><dt>Orders</dt><dd>{totals.orders.toLocaleString(locale)}</dd></div>
        <div><dt>{withCurrency("Average order", currency)}</dt><dd>{money(totals.averageOrderValue, locale)}</dd></div>
      </dl>
      {summary.groupBy === "month" ? <Months summary={summary} locale={locale} /> : <Ranking summary={summary} by={summary.groupBy} locale={locale} />}
    </>
  );
}

interface ViewProps {
  summary: SalesSummary;
  locale: string | undefined;
}

function Months({ summary, locale }: ViewProps) {
  const { months, cut } = everyMonth(summary, today());
  const marked = bestAndLowest(months);
  const title = withCurrency("Revenue by month", summary.currency);
  return (
    <>
      <h1>{title}</h1>
      <Columns months={months} marked={marked} title={title} locale={locale} />
      {marked && (
        <p className="message">
          Highest: {monthName(months[marked.best]!.month, locale)}. Lowest: {monthName(months[marked.lowest]!.month, locale)}.
        </p>
      )}
      {cut && <p className="message">Only the latest {months.length} months are shown. The totals above cover the whole period.</p>}
      <Numbers
        head={["Month", "Orders", withCurrency("Revenue", summary.currency)]}
        rows={months.map((m) => [monthName(m.month, locale) + (m.partial ? " (part)" : ""), m.orders.toLocaleString(locale), money(m.revenue, locale)])}
      />
    </>
  );
}

function Columns({ months, marked, title, locale }: { months: Month[]; marked: ReturnType<typeof bestAndLowest>; title: string; locale: string | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  // Drawn at its real size, so the text stays readable on a phone.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const ticks = axisTicks(Math.max(...months.map((m) => m.revenue)));
  const tickText = ticks.map((t) => compact(t, locale));
  const left = Math.max(...tickText.map((t) => t.length)) * 7 + 10;
  const slot = (width - left) / months.length;
  const barWidth = Math.max(2, Math.min(24, slot - 2));
  const y = (value: number) => HEIGHT - BOTTOM - (value / (ticks.at(-1) || 1)) * (HEIGHT - TOP - BOTTOM);
  const middle = (i: number) => left + slot * (i + 0.5);
  const every = Math.max(1, Math.ceil(56 / slot)); // name only as many months as fit
  const shown = active === null ? null : months[active]!;

  return (
    <div
      ref={box}
      className="plot"
      role="group"
      aria-label={`${title}. Use the left and right arrow keys to read each month.`}
      tabIndex={0}
      onKeyDown={(event) => moveWithKeys(event, active, months.length, setActive, "ArrowLeft", "ArrowRight")}
      onBlur={() => setActive(null)}
      onPointerLeave={() => setActive(null)}
    >
      {/* Takes its height before it is measured, so the chat doesn't jump. */}
      {width === 0 ? <div style={{ height: HEIGHT }} /> : (
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {ticks.map((tick, i) => (
            <g key={tick}>
              <line className="grid" x1={left} x2={width} y1={y(tick)} y2={y(tick)} />
              <text x={left - 6} y={y(tick) + 4} textAnchor="end">{tickText[i]}</text>
            </g>
          ))}
          {months.map((m, i) => (
            <g key={m.month} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
              {/* The whole slot reacts, so a short column is as easy to reach as a tall one. */}
              <rect className="hit" x={left + slot * i} y={0} width={slot} height={HEIGHT} />
              {m.revenue > 0 && <path className={i === active ? "bar active" : "bar"} d={column(middle(i) - barWidth / 2, y(m.revenue), barWidth, y(0))} />}
              {(months.length - 1 - i) % every === 0 && (
                <text x={Math.min(middle(i), width - 26)} y={HEIGHT - 6} textAnchor="middle">{monthName(m.month, locale, true)}</text>
              )}
            </g>
          ))}
          {marked &&
            [marked.best, marked.lowest].map((i) => (
              <text key={i} className="value" x={Math.max(left + 20, Math.min(middle(i), width - 22))} y={y(months[i]!.revenue) - 6} textAnchor="middle">
                {compact(months[i]!.revenue, locale)}
              </text>
            ))}
        </svg>
      )}
      <div className="tip-row" role="status">
        {shown && (
          <Tip value={money(shown.revenue, locale)}>
            {monthName(shown.month, locale)}, {shown.orders.toLocaleString(locale)} {shown.orders === 1 ? "order" : "orders"}
            {shown.partial && ", part of the month"}
          </Tip>
        )}
      </div>
    </div>
  );
}

/** A column with its two top corners rounded and its foot flat on the axis. */
function column(x: number, top: number, width: number, foot: number): string {
  const r = Math.min(4, width / 2, foot - top);
  return `M${x},${foot}V${top + r}q0,${-r} ${r},${-r}h${width - 2 * r}q${r},0 ${r},${r}V${foot}Z`;
}

const DETAILS = {
  product: { title: "Revenue by product", name: "Product", extra: "category", extraHead: "Category", count: "units", countHead: "Units" },
  customer: { title: "Revenue by customer", name: "Customer", extra: "city", extraHead: "City", count: "orders", countHead: "Orders" },
} as const;

function Ranking({ summary, by, locale }: ViewProps & { by: "product" | "customer" }) {
  const [active, setActive] = useState<number | null>(null);
  const detail = DETAILS[by];
  const title = withCurrency(detail.title, summary.currency);
  const items = summary.rows.map((row) => ({
    name: String(row[by] ?? ""),
    extra: String(row[detail.extra] ?? ""),
    count: Number(row[detail.count] ?? 0).toLocaleString(locale),
    revenue: Number(row.revenue ?? 0),
  }));
  const highest = Math.max(...items.map((item) => item.revenue)) || 1;
  const shown = active === null ? null : items[active]!;
  return (
    <>
      <h1>{title}</h1>
      <div
        className="plot"
        role="group"
        aria-label={`${title}, highest first. Use the up and down arrow keys to read each one.`}
        tabIndex={0}
        onKeyDown={(event) => moveWithKeys(event, active, items.length, setActive, "ArrowUp", "ArrowDown")}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        <div className="ranking" aria-hidden="true">
          {items.map((item, i) => (
            <div key={i} className={i === active ? "rank active" : "rank"} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
              <span className="name">{item.name}</span>
              <span className="track">
                <span className="fill" style={{ width: `${(item.revenue / highest) * 100}%` }} />
                <span className="amount">{compact(item.revenue, locale)}</span>
              </span>
            </div>
          ))}
        </div>
        <div className="tip-row" role="status">
          {shown && <Tip value={money(shown.revenue, locale)}>{shown.name}, {shown.extra}, {shown.count} {detail.count}</Tip>}
        </div>
      </div>
      {summary.moreRows && <p className="message">Only the top {items.length} are shown. The totals above cover all of them.</p>}
      <Numbers
        head={[detail.name, detail.extraHead, detail.countHead, withCurrency("Revenue", summary.currency)]}
        rows={items.map((item) => [item.name, item.extra, item.count, money(item.revenue, locale)])}
        textColumns={2}
      />
    </>
  );
}

/** The exact numbers of the month or bar under the pointer, or reached with the arrow keys. */
function Tip({ value, children }: { value: string; children: ReactNode }) {
  return <p className="tip"><strong>{value}</strong> <span>{children}</span></p>;
}

function moveWithKeys(event: KeyboardEvent, active: number | null, count: number, set: (i: number) => void, back: string, on: string) {
  if (event.key !== back && event.key !== on) return;
  event.preventDefault(); // don't scroll the chat
  if (active === null) return set(event.key === on ? 0 : count - 1);
  set(Math.max(0, Math.min(count - 1, active + (event.key === on ? 1 : -1))));
}

/** The same numbers as a table, for screen readers and for anybody who wants them exactly. */
function Numbers({ head, rows, textColumns = 1 }: { head: string[]; rows: string[][]; textColumns?: number }) {
  const kind = (i: number) => (i < textColumns ? undefined : "number");
  return (
    <details>
      <summary>Show the numbers</summary>
      <div className="scroll" role="region" aria-label="The numbers" tabIndex={0}>
        <table>
          <thead><tr>{head.map((h, i) => <th key={h} scope="col" className={kind(i)}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((cells, r) => (
              <tr key={r}>
                {cells.map((cell, i) => (i === 0 ? <th key={i} scope="row">{cell}</th> : <td key={i} className={kind(i)}>{cell}</td>))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
