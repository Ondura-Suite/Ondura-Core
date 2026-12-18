import { Button, Tooltip } from "@fluentui/react-components";
import { ArrowReset20Regular } from "@fluentui/react-icons";
import { tl } from "../lib/i18n";

/**
 * Button at the end of an editor's zoom bar in the status bar: back to the
 * zoom the document opened with. Greyed out while that zoom is shown.
 */
export function ZoomResetButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const label = tl("Zoom zurücksetzen");
  return (
    <Tooltip content={label} relationship="label" showDelay={500}>
      <Button size="small" appearance="transparent" icon={<ArrowReset20Regular />} style={{ minWidth: 24, padding: 0 }} disabled={disabled} onClick={onClick} />
    </Tooltip>
  );
}
