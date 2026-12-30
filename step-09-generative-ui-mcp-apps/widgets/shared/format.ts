// Dates and amounts as the user's own chat app writes them.

/** The language the chat app reports, or undefined (the browser's) if it isn't a real one. */
export function safeLocale(locale: string | undefined): string | undefined {
  try {
    return locale && Intl.getCanonicalLocales(locale)[0];
  } catch {
    return undefined; // such as "en_US": using it would throw and leave the page blank
  }
}

/** 1250.5 as "1,250.50". The currency goes in the heading, once. */
export function money(amount: number, locale?: string): string {
  return amount.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** "2026-03-01" as "1 Mar 2026". In UTC, so no time zone moves it to another day. */
export function day(isoDate: string, locale?: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "Total (PKR)", or just "Total" when the company hasn't set a currency. */
export function withCurrency(label: string, currency: string | null): string {
  return currency ? `${label} (${currency})` : label;
}
