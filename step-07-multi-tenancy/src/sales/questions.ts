// The ten business questions answer_business_question can run. Each is a fixed
// query written and reviewed here: the model picks a question by name and may
// pass a date range and a limit, but never SQL.
//
// Every query takes the same parameters:
//   $1  the company (org_id), always from forTenant (the verified token), never from input
//   $2  first day to include, or NULL for no lower bound
//   $3  last day to include, or NULL for no upper bound
//   $4  how many rows (only for questions with limited: true)
//
// Money is rounded to cents and returned as a number; counts as integers.

// The company's order lines in the date range, with each line's amount.
// Every join below also matches org_id, so it stays inside one company.
const LINES = `
  WITH lines AS (
    SELECT o.order_id, o.order_date, o.customer_id, i.product_id, i.quantity,
           i.quantity * i.unit_price AS amount
    FROM sales.orders o
    JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
  )`;

export interface BusinessQuestion {
  /** One line for the model and the user: what the answer shows. */
  description: string;
  /** True when the query takes a row limit ($4). */
  limited: boolean;
  sql: string;
}

export const QUESTIONS = {
  monthly_revenue: {
    description: "Revenue and number of orders for each month.",
    limited: false,
    sql: `${LINES}
      SELECT to_char(order_date, 'YYYY-MM') AS month,
             count(DISTINCT order_id)::int AS orders,
             round(sum(amount), 2)::float8 AS revenue
      FROM lines GROUP BY 1 ORDER BY 1`,
  },
  average_order_value: {
    description: "Total orders, total revenue, the average order value and the average number of lines per order.",
    limited: false,
    sql: `${LINES}
      SELECT count(DISTINCT order_id)::int AS orders,
             coalesce(round(sum(amount), 2), 0)::float8 AS revenue,
             coalesce(round(sum(amount) / nullif(count(DISTINCT order_id), 0), 2), 0)::float8 AS average_order_value,
             coalesce(round(count(*)::numeric / nullif(count(DISTINCT order_id), 0), 2), 0)::float8 AS average_lines_per_order
      FROM lines`,
  },
  top_products: {
    description: "The best-selling products by revenue, with units sold and category.",
    limited: true,
    sql: `${LINES}
      SELECT p.name AS product, c.name AS category,
             sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      JOIN sales.products p ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN sales.categories c ON c.org_id = $1 AND c.category_id = p.category_id
      GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  slow_products: {
    description: "The products that sold the fewest units (including products that didn't sell at all), with when each last sold.",
    limited: true,
    sql: `${LINES}
      SELECT p.name AS product, c.name AS category,
             coalesce(sum(l.quantity), 0)::int AS units,
             max(l.order_date)::text AS last_sold
      FROM sales.products p
      JOIN sales.categories c ON c.org_id = $1 AND c.category_id = p.category_id
      LEFT JOIN lines l ON l.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.name, c.name ORDER BY units, product LIMIT $4`,
  },
  revenue_by_category: {
    description: "Revenue, units and share of total revenue for each product category.",
    limited: false,
    sql: `${LINES}
      SELECT c.name AS category, sum(l.quantity)::int AS units,
             round(sum(l.amount), 2)::float8 AS revenue,
             round(100 * sum(l.amount) / sum(sum(l.amount)) OVER (), 1)::float8 AS share_percent
      FROM lines l
      JOIN sales.products p ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN sales.categories c ON c.org_id = $1 AND c.category_id = p.category_id
      GROUP BY c.name ORDER BY revenue DESC`,
  },
  top_customers: {
    description: "The customers who spent the most, with their city and number of orders.",
    limited: true,
    sql: `${LINES}
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      JOIN sales.customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_city: {
    description: "Revenue, customers and orders for each customer city.",
    limited: false,
    sql: `${LINES}
      SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      JOIN sales.customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.city ORDER BY revenue DESC`,
  },
  largest_orders: {
    description: "The biggest single orders by value, with date, customer and number of lines.",
    limited: true,
    sql: `${LINES}
      SELECT l.order_id, min(l.order_date)::text AS order_date, cu.name AS customer,
             count(*)::int AS lines, round(sum(l.amount), 2)::float8 AS total
      FROM lines l
      JOIN sales.customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY l.order_id, cu.name ORDER BY total DESC, l.order_id LIMIT $4`,
  },
  inactive_customers: {
    description:
      "Customers who haven't ordered for the longest time (including any who never ordered), with their last order date and days since then, counted up to the latest order in the data.",
    limited: true,
    sql: `${LINES}
      SELECT cu.name AS customer, cu.city, max(l.order_date)::text AS last_order,
             ((SELECT max(order_date) FROM lines) - max(l.order_date))::int AS days_since_last_order
      FROM sales.customers cu
      LEFT JOIN lines l ON l.customer_id = cu.customer_id
      WHERE cu.org_id = $1
      GROUP BY cu.name, cu.city ORDER BY max(l.order_date) NULLS FIRST, customer LIMIT $4`,
  },
  sales_by_weekday: {
    description: "Orders and revenue for each day of the week, Monday first.",
    limited: false,
    sql: `${LINES}
      SELECT to_char(order_date, 'FMDay') AS weekday,
             count(DISTINCT order_id)::int AS orders, round(sum(amount), 2)::float8 AS revenue
      FROM lines GROUP BY 1, extract(isodow FROM order_date) ORDER BY extract(isodow FROM order_date)`,
  },
} satisfies Record<string, BusinessQuestion>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];
