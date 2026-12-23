// The symbol of a file or folder by its type: what an app of the suite opens
// carries that app's logo, everything else a symbol in the same style (all
// drawn by scripts/logos.py). One mapping for every list of files (Drive,
// Sites libraries, the Ondura Drive browser of the office apps, cloud
// attachments in Mail, …).

import type { CSSProperties } from "react";

const KINDS: [picture: string, extensions: string[]][] = [
  ["pdf", ["pdf"]],
  ["text", ["docx", "docm", "doc", "odt", "rtf", "otx"]],
  ["sheets", ["xlsx", "xlsm", "xls", "ods", "csv", "osh"]],
  ["slides", ["pptx", "pptm", "ppt", "odp", "osl"]],
  ["diagram", ["drawio", "vsdx"]],
  ["mail", ["eml", "msg"]],
  ["symbols/calendar", ["ics"]],
  ["symbols/contacts", ["vcf"]],
  ["symbols/image", ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic", "tif", "tiff"]],
  ["symbols/video", ["mp4", "mov", "mkv", "avi", "webm"]],
  ["symbols/sound", ["mp3", "wav", "flac", "ogg", "m4a"]],
  ["symbols/zip", ["zip", "7z", "rar", "gz", "tar"]],
  ["symbols/board", ["whiteboard"]],
  ["symbols/code", ["js", "ts", "tsx", "rs", "java", "py", "json", "html", "css", "xml", "sh"]],
];
const PICTURES = new Map(KINDS.flatMap(([picture, extensions]) => extensions.map((e) => [e, picture])));

/** The picture (in `public/`, without its ending) for a file named `name`. */
export function filePicture(name: string): string {
  const e = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return PICTURES.get(e) ?? "symbols/file";
}

/**
 * The symbol of a list entry: `folder` for folders, `doc` for an Ondura
 * document (a shared/Sites page document, which opens in Ondura Text),
 * otherwise by the file name.
 */
export function FileIcon({ name, folder, doc, size = 20, className, style }: { name: string; folder?: boolean; doc?: boolean; size?: number; className?: string; style?: CSSProperties }) {
  const picture = folder ? "symbols/folder" : doc ? "symbols/doc" : filePicture(name);
  return <img className={className} src={`/${picture}.svg`} alt="" aria-hidden width={size} height={size} draggable={false} style={{ width: size, height: size, flexShrink: 0, ...style }} />;
}
