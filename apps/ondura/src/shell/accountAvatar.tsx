// Profile picture of a signed-in account (Ondura or Microsoft), with the
// initials as long as there is no picture (or none can be loaded).

import { useEffect, useState } from "react";
import { Avatar } from "@fluentui/react-components";
import { cloud, type CloudAccount } from "../lib/cloud";

export function useAccountPhoto(key: string | undefined) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!key) return;
    let live = true;
    void cloud.photo(key).then((p) => live && setSrc(p));
    return () => {
      live = false;
    };
  }, [key]);
  return src;
}

export function AccountAvatar({ a, size }: { a: CloudAccount; size: 28 | 32 | 40 | 48 | 64 }) {
  const photo = useAccountPhoto(a.key);
  return <Avatar name={a.name || a.email} image={photo ? { src: photo } : undefined} size={size} color="colorful" />;
}
