// A site's conversations (channels): the list with unread counts, new channels
// for editors and deleting for owners. A channel opens in Ondura Meet,
// where the chat itself lives.

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Input, MessageBar, MessageBarBody, Spinner, Text, Tooltip, mergeClasses } from "@fluentui/react-components";
import { Add20Regular, ChatMultiple20Regular, Delete20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import { openChatInMeet } from "../../lib/ondura";
import { canWrite, type SiteChannel, type SiteDetails, type SitesApi } from "./api";
import { Confirm, fmtDate, useSiteStyles } from "./ui";

export function ChannelsView({ api, site }: { api: SitesApi; site: SiteDetails }) {
  const s = useSiteStyles();
  const [channels, setChannels] = useState<SiteChannel[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [remove, setRemove] = useState<SiteChannel | null>(null);
  const id = site.site.id;
  const load = useCallback(
    () =>
      api.channels(id).then(
        (c) => (setChannels(c), setError(null)),
        (e) => setError(errorMessage(e)),
      ),
    [api, id],
  );
  useEffect(() => {
    void load();
    // Unread counts change while the window is in the background.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  const create = async () => {
    const n = name.trim();
    if (!n) return;
    try {
      const chat = await api.createChannel(id, n);
      setName("");
      await load();
      void openChatInMeet(chat);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <div className={s.narrow} style={{ maxWidth: 800 }}>
      <Text size={600} weight="semibold">
        {tl("Unterhaltungen")}
      </Text>
      <Text className={s.muted}>{tl("Kanäle der Website für Gespräche im Team. Alle Mitglieder können mitlesen und schreiben; geöffnet werden sie in Ondura Meet.")}</Text>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {canWrite(site.role) && (
        <section className={s.card}>
          <div className={s.row}>
            <Input value={name} placeholder={tl("Name des neuen Kanals")} onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && void create()} style={{ flex: 1, minWidth: 220 }} />
            <Button appearance="primary" icon={<Add20Regular />} disabled={!name.trim()} onClick={() => void create()}>
              {tl("Kanal hinzufügen")}
            </Button>
          </div>
        </section>
      )}
      {!channels && !error && <Spinner />}
      {channels?.length === 0 && <Text className={s.muted}>{tl("Diese Website hat noch keine Kanäle.")}</Text>}
      {!!channels?.length && (
        <section className={s.card} data-list="channels" style={{ gap: 0, padding: "6px 0" }}>
          {channels.map((c) => (
            <div key={c.id} data-row={c.id} className={`${s.row} ${s.rowLink}`} style={{ flexWrap: "nowrap", padding: "8px 18px" }} onClick={() => void openChatInMeet(c.id)}>
              <ChatMultiple20Regular />
              <div className={`${s.railText} ${s.grow}`}>
                <Text weight={c.unread ? "bold" : "semibold"}># {c.name}</Text>
                {c.last && !c.last.deleted && (
                  <Text size={200} className={mergeClasses(s.muted, s.ellipsis)}>
                    {c.last.author}: {c.last.body || tl("Datei")} · {fmtDate(c.last.created)}
                  </Text>
                )}
              </div>
              {c.unread > 0 && (
                <Badge appearance="filled" data-pop={c.unread}>
                  {c.unread}
                </Badge>
              )}
              {site.role === "owner" && (
                <Tooltip content={tl("Kanal löschen")} relationship="label">
                  <Button
                    appearance="subtle"
                    icon={<Delete20Regular />}
                    onClick={(e) => {
                      e.stopPropagation();
                      setRemove(c);
                    }}
                  />
                </Tooltip>
              )}
            </div>
          ))}
        </section>
      )}
      <Confirm
        text={remove ? tl("Kanal „{0}“ mit allen Nachrichten und Dateien löschen?", remove.name) : null}
        action={tl("Löschen")}
        onAnswer={(yes) => {
          const c = remove;
          setRemove(null);
          if (yes && c)
            api.deleteChannel(c.id).then(
              () => void load(),
              (e) => setError(errorMessage(e)),
            );
        }}
      />
    </div>
  );
}
