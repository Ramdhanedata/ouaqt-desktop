import { apiOrigin } from "./network";

/*
 * The shop made from Diwan itself (2026-11-30). The website now only asks
 * the trade and offers its download; on first start Diwan asks the shop's
 * details, the owner's phone and a password, and ouaqt.com makes the account
 * and the shop (/api/builder/register). Its answer is the shop's serial,
 * which the app then activates with exactly as if it had been typed, so the
 * trial, the licence and the devices go the way they always have.
 *
 * Used by the computer (electron/main.ts) and the phone (web/phone/main.ts):
 * plain fetch, nothing else.
 */

export type ShopDetails = {
  pack: string;
  language: "fr" | "ar" | "en";
  nameLatin: string;
  nameArabic?: string;
  address?: string;
  phone: string;
  password: string;
  /* A new account, or the shop he already has. */
  create: boolean;
  logo?: { colour: string; mono: string };
};

export type Registered = { ok: true; serial: string } | { ok: false; error: string };

const clean = (value: string | undefined) => (value && value.trim() ? value.trim() : undefined);

export async function registerShop(details: ShopDetails, origin = apiOrigin()): Promise<Registered> {
  try {
    const response = await fetch(`${origin}/api/builder/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        account: { phone: details.phone, password: details.password, create: details.create },
        pack: details.pack,
        language: details.language,
        business: {
          nameLatin: details.nameLatin.trim(),
          ...(clean(details.nameArabic) ? { nameArabic: clean(details.nameArabic) } : {}),
          /* The phone he signs in with is also the one on his receipts, as on the website. */
          phone: details.phone.trim(),
          ...(clean(details.address) ? { address: clean(details.address) } : {}),
        },
        ...(details.logo ? { logo: details.logo } : {}),
      }),
      signal: AbortSignal.timeout(60_000), // not-a-rule: a logo to upload on a slow connection
    });
    const json = (await response.json().catch(() => null)) as { serial?: string; error?: string } | null;
    if (response.ok && json?.serial) return { ok: true, serial: json.serial };
    const error = json?.error ?? (response.status === 404 || response.status >= 500 ? "service_unavailable" : `status_${response.status}`);
    return { ok: false, error: error === "invalid_request" ? "invalid" : error };
  } catch {
    return { ok: false, error: "no_network" };
  }
}

const TRADES = ["pharmacy", "shop", "restaurant", "bakery", "warehouse", "hotel", "transport", "wash", "general"];

/* The trade chosen on the website before this download, when the website can tell (a note against the connection). */
export async function downloadedTrade(platform: "windows" | "mac" | null, origin = apiOrigin()): Promise<string | null> {
  try {
    const response = await fetch(`${origin}/api/builder/download-intent${platform ? `?platform=${platform}` : ""}`, { signal: AbortSignal.timeout(10_000) });
    const json = (await response.json().catch(() => null)) as { pack?: unknown } | null;
    return typeof json?.pack === "string" && TRADES.includes(json.pack) ? json.pack : null;
  } catch {
    return null;
  }
}
