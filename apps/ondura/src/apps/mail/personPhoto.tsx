// Profile pictures of people in Ondura Mail. Ondura Server keeps a picture
// per mailbox; the engine asks the servers of the accounts and caches the
// answer. Other account types simply have none and show initials. For mail
// whose sender passed DMARC (`senderVerified`), the BIMI logo of the sender's
// domain stands in for a missing picture.

import { useEffect, useState } from "react";
import { Avatar, type AvatarProps } from "@fluentui/react-components";
import { api } from "../../lib/api";

const cache = new Map<string, Promise<string | null>>();
const listeners = new Set<(email: string) => void>();

const keyOf = (email: string) => email.trim().toLowerCase();

/** Picture of `email` as `data:` URL, or `null` without one. */
export function personPhoto(email: string): Promise<string | null> {
  const key = keyOf(email);
  if (!key.includes("@")) return Promise.resolve(null);
  let p = cache.get(key);
  if (!p) {
    p = api.personPhoto(key).catch(() => null);
    cache.set(key, p);
  }
  return p;
}

const logos = new Map<string, Promise<string | null>>();

/** BIMI logo of the domain of `email` as `data:` URL, or `null`. */
export function senderLogo(email: string): Promise<string | null> {
  const domain = keyOf(email).split("@")[1] ?? "";
  if (!domain.includes(".")) return Promise.resolve(null);
  let p = logos.get(domain);
  if (!p) {
    p = api.senderLogo(domain).catch(() => null);
    logos.set(domain, p);
  }
  return p;
}

/** Drops the cached picture of `email` (after changing one's own). */
export function forgetPersonPhoto(email: string) {
  const key = keyOf(email);
  cache.delete(key);
  for (const l of listeners) l(key);
}

/** The person's picture; with `verified`, else the sender domain's BIMI logo. */
export function usePersonPhoto(email: string | null | undefined, verified = false): string | null {
  const [src, setSrc] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!email) return;
    const key = keyOf(email);
    const onChange = (changed: string) => changed === key && setVersion((v) => v + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, [email]);
  useEffect(() => {
    setSrc(null);
    if (!email) return;
    let live = true;
    void personPhoto(email)
      .then((p) => p ?? (verified ? senderLogo(email) : null))
      .then((p) => live && setSrc(p));
    return () => {
      live = false;
    };
  }, [email, version, verified]);
  return src;
}

/** Avatar with the person's picture where the server has one; `verified`
 *  (mail that passed DMARC) falls back to the sender domain's BIMI logo. */
export function PersonAvatar({ email, verified, ...props }: AvatarProps & { email: string | null | undefined; verified?: boolean }) {
  const photo = usePersonPhoto(email, verified);
  return <Avatar color="colorful" {...props} image={photo ? { src: photo } : undefined} />;
}
