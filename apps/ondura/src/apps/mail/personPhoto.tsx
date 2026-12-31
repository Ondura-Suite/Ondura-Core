// Profile pictures of people in Ondura Mail. Ondura Server keeps a picture
// per mailbox; the engine asks the servers of the accounts and keeps the
// answer on the computer (lib/pictures.ts). Other account types simply have
// none and show initials. For mail whose sender passed DMARC
// (`senderVerified`), the BIMI logo of the sender's domain stands in for a
// missing picture.

import type { AvatarProps } from "@fluentui/react-components";
import { api } from "../../lib/api";
import { forgetPictures, usePicture } from "../../lib/pictures";
import { PictureAvatar } from "../../shell/pictureAvatar";

/** Asks again for the picture of `email` after changing the own one, which
 *  also stands for the account in the title bar. */
export function forgetPersonPhoto(email: string) {
  const key = `person:${email.trim().toLowerCase()}`;
  forgetPictures((k) => k === key || k.startsWith("account:"));
}

function usePhoto(email: string | null | undefined, verified: boolean): string | null | undefined {
  const address = email?.trim().toLowerCase() ?? "";
  const domain = address.split("@")[1] ?? "";
  const photo = usePicture(address.includes("@") ? `person:${address}` : null, (kept) => api.personPhoto(address, kept));
  const logo = usePicture(verified && photo === null && domain.includes(".") ? `logo:${domain}` : null, (kept) => api.senderLogo(domain, kept));
  return photo ?? (photo === null ? logo : undefined);
}

/** The person's picture as `data:` URL; with `verified`, else the sender
 *  domain's BIMI logo. */
export const usePersonPhoto = (email: string | null | undefined, verified = false): string | null => usePhoto(email, verified) ?? null;

/** Avatar with the person's picture where the server has one; `verified`
 *  (mail that passed DMARC) falls back to the sender domain's BIMI logo. */
export function PersonAvatar({ email, verified, ...props }: AvatarProps & { email: string | null | undefined; verified?: boolean }) {
  return <PictureAvatar {...props} src={usePhoto(email, !!verified)} />;
}
