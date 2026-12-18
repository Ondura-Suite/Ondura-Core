// The look of Ondura Meet's windows in the corner of the screen: the call
// coming in (RingWindow.tsx) and the notices of new messages and meetings
// (NoticeWindow.tsx). An Ondura surface with a stripe in the accent
// colour, the Meet logo and an X on top, the same for all of them.

import type { ReactNode } from "react";
import { Button, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { Dismiss16Regular } from "@fluentui/react-icons";
import { AppTile, suiteApp } from "../../suite";
import { tl } from "../../lib/i18n";

export const useCardStyles = makeStyles({
  root: {
    height: "100vh",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderLeft: `4px solid ${tokens.colorBrandBackground}`,
    overflow: "hidden",
    userSelect: "none",
    cursor: "default",
  },
  head: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 6px 0 12px", height: "32px", flexShrink: 0, boxSizing: "border-box" },
  tile: { display: "flex", pointerEvents: "none" },
  app: { flex: 1, color: tokens.colorNeutralForeground3, pointerEvents: "none" },
  close: { color: tokens.colorNeutralForeground3 },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** The top row of a card: Meet logo, "Ondura Meet", X. */
export function CardHead({ onClose, extra }: { onClose: () => void; extra?: ReactNode }) {
  const s = useCardStyles();
  const meet = suiteApp("meet");
  return (
    <div className={s.head} data-tauri-drag-region>
      {meet && (
        <span className={s.tile}>
          <AppTile app={meet} size={16} />
        </span>
      )}
      <Text size={200} className={s.app}>
        {meet?.name ?? tl("Ondura Meet")}
      </Text>
      {extra}
      <Tooltip content={tl("Schließen")} relationship="label">
        <Button appearance="subtle" size="small" className={s.close} icon={<Dismiss16Regular />} onClick={onClose} />
      </Tooltip>
    </div>
  );
}
