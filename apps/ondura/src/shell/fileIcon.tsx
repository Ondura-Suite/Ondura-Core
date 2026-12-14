// The icon of a file or folder by its type, in the colours of the suite's
// apps. One mapping for every list of files (Drive, Sites libraries, the
// Ondura Drive browser of the office apps, cloud attachments in Mail, …).

import type { CSSProperties } from "react";
import { tokens } from "@fluentui/react-components";
import {
  Code24Regular,
  Diagram24Regular,
  Document24Regular,
  DocumentPdf24Regular,
  DocumentTable24Regular,
  DocumentText24Regular,
  Folder24Filled,
  FolderZip24Regular,
  Image24Regular,
  MusicNote224Regular,
  SlideText24Regular,
  Video24Regular,
} from "@fluentui/react-icons";
import { suiteApp } from "../suite";

type Icon = typeof Document24Regular;

const FOLDER = "#dcb04a";
const appColor = (id: string) => suiteApp(id)?.color ?? tokens.colorNeutralForeground2;

const ext = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** Icon and colour of a file named `name`. */
export function fileKind(name: string): [Icon, string] {
  const e = ext(name);
  if (e === "pdf") return [DocumentPdf24Regular, appColor("pdf")];
  if (["docx", "docm", "doc", "odt", "rtf", "otx"].includes(e)) return [DocumentText24Regular, appColor("text")];
  if (["xlsx", "xlsm", "xls", "ods", "csv", "osh"].includes(e)) return [DocumentTable24Regular, appColor("sheets")];
  if (["pptx", "pptm", "ppt", "odp", "osl"].includes(e)) return [SlideText24Regular, appColor("slides")];
  if (["drawio", "vsdx"].includes(e)) return [Diagram24Regular, appColor("diagram")];
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic", "tif", "tiff"].includes(e)) return [Image24Regular, "#8764b8"];
  if (["mp4", "mov", "mkv", "avi", "webm"].includes(e)) return [Video24Regular, "#ca5010"];
  if (["mp3", "wav", "flac", "ogg", "m4a"].includes(e)) return [MusicNote224Regular, "#ca5010"];
  if (["zip", "7z", "rar", "gz", "tar"].includes(e)) return [FolderZip24Regular, "#986f0b"];
  if (["js", "ts", "tsx", "rs", "java", "py", "json", "html", "css", "xml", "sh"].includes(e)) return [Code24Regular, tokens.colorNeutralForeground2];
  return [Document24Regular, tokens.colorNeutralForeground2];
}

/**
 * The icon of a list entry: `folder` for folders, `doc` for an Ondura
 * document (a shared/Sites page document, which opens in Ondura Text),
 * otherwise by the file name.
 */
export function FileIcon({ name, folder, doc, size = 20, className, style }: { name: string; folder?: boolean; doc?: boolean; size?: number; className?: string; style?: CSSProperties }) {
  const [Icon, color] = folder ? [Folder24Filled, FOLDER] : doc ? [DocumentText24Regular, appColor("sites")] : fileKind(name);
  return <Icon className={className} aria-hidden style={{ fontSize: size, width: size, height: size, color, flexShrink: 0, ...style }} />;
}
