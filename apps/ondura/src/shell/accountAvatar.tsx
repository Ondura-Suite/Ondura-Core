// Profile picture of a signed-in account (Ondura or Microsoft), with the
// initials if there is none.

import { cloud, type CloudAccount } from "../lib/cloud";
import { usePicture } from "../lib/pictures";
import { PictureAvatar } from "./pictureAvatar";

export function AccountAvatar({ a, size }: { a: CloudAccount; size: 28 | 32 | 40 | 48 | 64 }) {
  const photo = usePicture(`account:${a.key}`, (kept) => cloud.photo(a.key, kept));
  return <PictureAvatar src={photo} name={a.name || a.email} size={size} />;
}
