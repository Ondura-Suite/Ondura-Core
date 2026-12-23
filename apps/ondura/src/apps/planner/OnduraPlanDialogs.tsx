// Dialogs for plans of an Ondura Server: a new plan (in which library, empty
// or from a saved template) and saving a plan as a template.

import { useEffect, useMemo, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, MessageBar, MessageBarBody, Option, OptionGroup, Spinner, Text } from "@fluentui/react-components";
import { Delete20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import * as ond from "./ondplanner";
import { today } from "./model";
import { builtinTemplates } from "./planTemplates";
import { askUser } from "../../shell/confirm";

export function NewOnduraPlanDialog({ account, library, onClose }: { account: string; library: string | null; onClose: (created: ond.PlanRef | null) => void }) {
  const [libs, setLibs] = useState<{ id: number; name: string }[] | null>(null);
  const [templates, setTemplates] = useState<ond.PlanTemplate[]>([]);
  const [drive, setDrive] = useState<number>(0);
  // 0: blank, a number: saved template, "b:<id>": built-in one.
  const [template, setTemplate] = useState<string>("0");
  const builtin = useMemo(() => builtinTemplates(), []);
  const [name, setName] = useState(tl("Neuer Plan"));
  const [start, setStart] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([ond.libraries(account), ond.templates(account).catch(() => [])]).then(
      ([l, t]) => {
        setLibs(l);
        setTemplates(t);
        setDrive(l.find((x) => String(x.id) === library)?.id ?? l[0]?.id ?? 0);
      },
      (e) => setError(errorMessage(e)),
    );
  }, [account, library]);
  const chosen = templates.find((t) => String(t.id) === template) ?? null;
  const chosenBuiltin = builtin.find((t) => `b:${t.id}` === template) ?? null;
  const create = async () => {
    setBusy(true);
    try {
      const spec = chosenBuiltin ? chosenBuiltin.spec : chosen ? chosen.id : null;
      onClose(await ond.createPlanIn(account, drive, name.trim(), spec, chosen?.hasDates || chosenBuiltin ? start : null));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const remove = async (t: ond.PlanTemplate) => {
    if (!(await askUser(tl("Vorlage „{0}“ löschen?", t.name)))) return;
    try {
      await ond.deleteTemplate(account, t.id);
      setTemplates((l) => l.filter((x) => x.id !== t.id));
      if (template === String(t.id)) setTemplate("0");
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(null)}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Neuer Plan")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {!libs && !error && <Spinner size="small" />}
            {libs?.length === 0 && <Text>{tl("Pläne gehören zu einer Bibliothek. Legen Sie zuerst eine Bibliothek in der Ondura-Web-App an.")}</Text>}
            {!!libs?.length && (
              <>
                <Field label={tl("Name")} required>
                  <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void create()} />
                </Field>
                <Field label={tl("Bibliothek")}>
                  <Dropdown value={libs.find((l) => l.id === drive)?.name ?? ""} selectedOptions={[String(drive)]} onOptionSelect={(_, d) => setDrive(Number(d.optionValue))}>
                    {libs.map((l) => (
                      <Option key={l.id} value={String(l.id)}>
                        {l.name}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
                <Field
                  label={tl("Vorlage")}
                  hint={
                    chosen
                      ? tl("{0} Buckets, {1} Aufgaben · aus „{2}“", chosen.buckets, chosen.tasks, chosen.library)
                      : chosenBuiltin
                        ? tl(
                            "{0} Buckets, {1} Aufgaben",
                            chosenBuiltin.spec.buckets.length,
                            chosenBuiltin.spec.buckets.reduce((n, b) => n + b.cards.length, 0),
                          )
                        : undefined
                  }
                >
                  <div style={{ display: "flex", gap: 6 }}>
                    <Dropdown style={{ flex: 1, minWidth: 0 }} value={chosen?.name ?? chosenBuiltin?.name ?? tl("Leerer Plan")} selectedOptions={[template]} onOptionSelect={(_, d) => setTemplate(d.optionValue ?? "0")}>
                      <Option value="0">{tl("Leerer Plan")}</Option>
                      <OptionGroup label={tl("Vorlagen von Ondura")}>
                        {builtin.map((t) => (
                          <Option key={t.id} value={`b:${t.id}`} text={t.name}>
                            {t.name}
                          </Option>
                        ))}
                      </OptionGroup>
                      {templates.length > 0 && (
                        <OptionGroup label={tl("Gespeicherte Vorlagen")}>
                          {templates.map((t) => (
                            <Option key={t.id} value={String(t.id)} text={t.name}>
                              {t.name}
                            </Option>
                          ))}
                        </OptionGroup>
                      )}
                    </Dropdown>
                    {chosen?.canDelete && <Button icon={<Delete20Regular />} aria-label={tl("Vorlage löschen")} title={tl("Vorlage löschen")} onClick={() => void remove(chosen)} />}
                  </div>
                </Field>
                {(chosen?.hasDates || chosenBuiltin) && (
                  <Field label={tl("Beginn des Plans")} hint={tl("Die Termine der Vorlage werden ab diesem Tag gerechnet.")}>
                    <Input type="date" value={start} onChange={(_, d) => setStart(d.value)} />
                  </Field>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !libs?.length || !name.trim() || !drive} onClick={() => void create()}>
              {tl("Erstellen")}
            </Button>
            <Button onClick={() => onClose(null)}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function SaveTemplateDialog({ account, plan, name: initial, onClose }: { account: string; plan: string; name: string; onClose: (saved: boolean) => void }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      await ond.saveTemplate(account, plan, name.trim());
      onClose(true);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(false)}>
      <DialogSurface style={{ maxWidth: 440 }}>
        <DialogBody>
          <DialogTitle>{tl("Als Vorlage speichern")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Text>{tl("Die Buckets, Aufgaben, Checklisten und Bezeichnungen des Plans werden als Vorlage in seiner Bibliothek gespeichert. Zuweisungen und Fortschritt gehören nicht dazu.")}</Text>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Name der Vorlage")} required>
              <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void save()} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !name.trim()} onClick={() => void save()}>
              {tl("Speichern")}
            </Button>
            <Button onClick={() => onClose(false)}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
