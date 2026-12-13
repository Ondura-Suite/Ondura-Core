// Sender addresses for the composer's From field: besides each mail
// account's own address, the aliases, shared mailboxes and catch-all domains
// its Ondura Server allows it to send from (`GET /api/v1/me`). Any other
// address can be typed; the server checks it when the message is sent.

import { useEffect, useState } from "react";
import { onduraApi, onduraFor } from "../../lib/ondura";
import type { Account, Address } from "../../lib/types";

export interface SenderOptions {
  /** Addresses besides the account's own, with the name to send under. */
  addresses: Address[];
  /** Domains with a catch-all alias: every free address there is allowed. */
  catchAll: string[];
}

interface Me {
  email: string;
  addresses?: string[];
  catchAll?: string[];
  mailboxes?: { email: string; name: string }[];
}

const cache = new Map<string, { at: number; value: Promise<SenderOptions | null> }>();

async function fetchSenders(account: Account): Promise<SenderOptions | null> {
  const o = await onduraFor(account.email);
  if (!o || !o.mail) return null;
  const me = await onduraApi<Me>(o.key, "GET", "/me");
  const own = account.email.toLowerCase();
  const names = new Map((me.mailboxes ?? []).map((m) => [m.email.toLowerCase(), m.name]));
  const seen = new Set([own]);
  const addresses: Address[] = [];
  for (const a of me.addresses ?? []) {
    const k = a.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    // Another mailbox goes out under its own name, an alias under the account's.
    addresses.push({ email: a, name: names.get(k) || account.displayName || null });
  }
  return { addresses, catchAll: (me.catchAll ?? []).map((d) => d.toLowerCase()) };
}

/** The sender options of an account (kept for five minutes). */
export function senderOptions(account: Account): Promise<SenderOptions | null> {
  const hit = cache.get(account.id);
  if (hit && Date.now() - hit.at < 300_000) return hit.value;
  const value = fetchSenders(account).catch(() => {
    cache.delete(account.id);
    return null;
  });
  cache.set(account.id, { at: Date.now(), value });
  return value;
}

/** Sender options per account id, filled in as the servers answer. */
export function useSenderOptions(accounts: Account[]): Record<string, SenderOptions> {
  const [map, setMap] = useState<Record<string, SenderOptions>>({});
  const ids = accounts.map((a) => a.id).join("\n");
  useEffect(() => {
    let live = true;
    for (const a of accounts) {
      void senderOptions(a).then((o) => {
        if (live && o) setMap((m) => ({ ...m, [a.id]: o }));
      });
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  return map;
}

/** "Name <mail>", or just the address when there is no other name. */
export function senderLabel(a: Address): string {
  return a.name && a.name.trim().toLowerCase() !== a.email.toLowerCase() ? `${a.name} <${a.email}>` : a.email;
}

export const isAddress = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);

/**
 * The account a typed sender address goes out through: the account it
 * belongs to, the one with a catch-all for its domain, one on the same
 * domain, else the current one. `alias` is null for the account's own address.
 */
export function resolveSender(typed: Address, accounts: Account[], options: Record<string, SenderOptions>, current: string): { accountId: string; alias: Address | null } {
  const email = typed.email.toLowerCase();
  const domain = email.split("@")[1] ?? "";
  const own = accounts.find((a) => a.email.toLowerCase() === email);
  if (own) return { accountId: own.id, alias: null };
  const withName = (a: Account, known?: Address): Address => ({ email: typed.email, name: typed.name || known?.name || a.displayName || null });
  for (const a of accounts) {
    const known = options[a.id]?.addresses.find((x) => x.email.toLowerCase() === email);
    if (known) return { accountId: a.id, alias: withName(a, known) };
  }
  const prefer = (list: Account[]) => list.find((a) => a.id === current) ?? list[0];
  const byCatchAll = prefer(accounts.filter((a) => options[a.id]?.catchAll.includes(domain)));
  const byDomain = prefer(accounts.filter((a) => a.email.toLowerCase().endsWith(`@${domain}`)));
  const a = byCatchAll ?? byDomain ?? accounts.find((x) => x.id === current) ?? accounts[0];
  return { accountId: a.id, alias: withName(a) };
}
