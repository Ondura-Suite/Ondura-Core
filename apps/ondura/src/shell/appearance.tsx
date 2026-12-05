// Appearance: light, dark or as the system, and the accent colour of
// Ondura Mail and the shell (Hilfe › Darstellung and the Mail settings).
// Changes apply at once, also to the other open windows.

import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Radio, RadioGroup, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { Checkmark16Filled } from "@fluentui/react-icons";
import { tl } from "../lib/i18n";
import { ACCENTS, type ThemeChoice, useThemeMode } from "./theme";

const useStyles = makeStyles({
  swatches: { display: "flex", gap: "10px", flexWrap: "wrap", paddingTop: "4px" },
  swatch: {
    width: "30px",
    height: "30px",
    minWidth: "30px",
    padding: 0,
    borderRadius: "50%",
    border: `2px solid transparent`,
    color: "#fff",
    display: "grid",
    placeItems: "center",
    cursor: "pointer",
    boxShadow: `inset 0 0 0 1px rgba(255, 255, 255, 0.25), 0 1px 2px rgba(0, 0, 0, 0.2)`,
    outlineOffset: "2px",
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  on: { boxShadow: `0 0 0 2px ${tokens.colorNeutralBackground1}, 0 0 0 4px currentColor` },
});

export function AppearancePicker() {
  const s = useStyles();
  const { choice, setChoice, accent, setAccent } = useThemeMode();
  return (
    <>
      <Field label={tl("Darstellung")}>
        <RadioGroup layout="horizontal" value={choice} onChange={(_, d) => setChoice(d.value as ThemeChoice)}>
          <Radio value="system" label={tl("Wie im System")} />
          <Radio value="light" label={tl("Hell")} />
          <Radio value="dark" label={tl("Dunkel")} />
        </RadioGroup>
      </Field>
      <Field label={tl("Akzentfarbe")}>
        <div className={s.swatches} role="radiogroup" aria-label={tl("Akzentfarbe")}>
          {ACCENTS.map((a) => (
            <Tooltip key={a.id} content={tl(a.name)} relationship="label">
              <button
                type="button"
                role="radio"
                aria-checked={accent === a.id}
                className={`${s.swatch} ${accent === a.id ? s.on : ""}`}
                style={{ background: a.color, color: a.color }}
                onClick={() => setAccent(a.id)}
              >
                {accent === a.id && <Checkmark16Filled style={{ color: "#fff" }} />}
              </button>
            </Tooltip>
          ))}
        </div>
      </Field>
    </>
  );
}

export function AppearanceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <DialogBody>
          <DialogTitle>{tl("Darstellung")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <AppearancePicker />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {tl("Schließen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
