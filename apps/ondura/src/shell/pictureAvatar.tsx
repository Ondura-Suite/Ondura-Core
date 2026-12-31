// An avatar for a picture of lib/pictures.ts.

import { useState } from "react";
import { Avatar, type AvatarProps } from "@fluentui/react-components";

/** Shows the picture alone, nothing for the moment while the computer is
 *  asked (`undefined`), else the initials: they would otherwise flash up
 *  before each picture. */
export function PictureAvatar({ src, ...props }: AvatarProps & { src: string | null | undefined }) {
  // A picture that can't be drawn leaves the initials.
  const [broken, setBroken] = useState<string | null>(null);
  const empty = { initials: null, icon: null };
  if (src && src !== broken) return <Avatar color="colorful" {...props} {...empty} image={{ src, onError: () => setBroken(src) }} />;
  return <Avatar color="colorful" {...props} {...(src === undefined ? empty : {})} />;
}
