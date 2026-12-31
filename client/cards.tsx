import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, Markdown, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { z } from "zod";
import { EVENT, type Part, readEvents, READY, READY_TEXT } from "../shared/events";
import { type Card, type HistoryEntry, historyRow, type HistoryRow } from "../shared/model";
import { answerApproval, applySetup, readHistory, startSuggestions } from "../shared/rpc";
import { describeCron } from "./cron-text";
import { app, errorText, showThread, useCard, useThread } from "./store";
import { canHoldPlace, holdPlace } from "./web";
import { Button, Empty, Label, Loader, Press, StatusMark, statusText, Themed, useCall, useUi } from "./ui";

/** Tools whose result the user sees as a card or a thread, so the call itself is noise. */
const QUIET_TOOLS = new Set([
  "thread_start", "thread_message", "thread_list", "thread_read", "thread_update", "threads_suggest", "setup_recommend", "agents_available",
]);
function Frame({ children }: { children: React.ReactNode }) {
  const { colors } = useUi();
  return <View style={{ marginVertical: 6, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface1, overflow: "hidden" }}>{children}</View>;
}

function ThreadCard({ threadId }: { threadId: string }) {
  const item = useThread(threadId);
  const { compact, colors } = useUi();
  if (!item) return <Label tone="muted" size="small" style={{ marginVertical: 6 }}>This thread was deleted.</Label>;
  return (
    <Frame>
      <Press label={`Open thread ${item.title}`} onPress={() => showThread(item, compact)} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10 }}>
        <StatusMark thread={item} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Label bold lines={1}>{item.title}</Label>
          <Label tone="muted" size="small" lines={1}>{statusText(item)}</Label>
        </View>
        {item.pr ? <Label tone="muted" size="small">#{item.pr.number}</Label> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, maxWidth: compact ? 110 : 220 }}>
          <ProviderIcon provider={item.provider} size={14} color={colors.foregroundMuted} />
          <Label tone="muted" size="small" lines={1} style={{ flexShrink: 1 }}>{item.reason || item.model}</Label>
        </View>
        <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
      </Press>
    </Frame>
  );
}

function Suggestions({ card }: { card: Extract<Card, { kind: "suggestions" }> }) {
  const call = useCall();
  const { colors, compact } = useUi();
  const [busy, setBusy] = useState<string | null>(null);
  const open = card.items.filter((item) => !item.threadId);
  async function start(ids: string[], key: string) {
    setBusy(key);
    await call(startSuggestions, { cardId: card.id, itemIds: ids });
    setBusy(null);
  }
  return (
    <Frame>
      <Label tone="muted" size="small" style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4 }}>Suggested threads</Label>
      {card.items.map((item) => (
        <Press
          key={item.id}
          label={item.threadId ? `Open ${item.title}` : `Start ${item.title}`}
          disabled={busy !== null}
          onPress={() => (item.threadId ? showThread({ id: item.threadId, projectId: card.projectId }, compact) : void start([item.id], item.id))}
          style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 9 }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label lines={2}>{item.title}</Label>
            {item.reason ? <Label tone="muted" size="small" lines={1}>{item.reason}</Label> : null}
          </View>
          <Icon name={item.threadId ? "Check" : busy === item.id ? "LoaderCircle" : "ArrowRight"} size={16} color={item.threadId ? colors.statusSuccess : colors.foregroundMuted} />
        </Press>
      ))}
      {open.length > 1 ? (
        <View style={{ flexDirection: "row", padding: 10, paddingTop: 4 }}>
          <Button title={`Start all ${open.length}`} busy={busy === "all"} disabled={busy !== null} onPress={() => void start(open.map((item) => item.id), "all")} />
        </View>
      ) : null}
    </Frame>
  );
}

function Setup({ card }: { card: Extract<Card, { kind: "setup" }> }) {
  const call = useCall();
  const { colors } = useUi();
  const [off, setOff] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const chosen = card.applied ?? card.items.map((item) => item.id).filter((id) => !off.includes(id));
  async function apply() {
    setBusy(true);
    await call(applySetup, { cardId: card.id, itemIds: [...chosen] });
    setBusy(false);
  }
  return (
    <Frame>
      <View style={{ paddingHorizontal: 12, paddingTop: 10, gap: 2 }}>
        <Label bold>Setup recommendations</Label>
        {card.summary ? <Label tone="muted" size="small">{card.summary}</Label> : null}
      </View>
      {card.items.map((item) => {
        const on = chosen.includes(item.id);
        const [icon, title, detail] =
          item.kind === "repo" ? ["GitBranch", `Add ${item.path}`, item.why]
          : item.kind === "schedule" ? ["Clock", item.name, describeCron(item.cron)]
          : ["ScrollText", item.text, "Added to project instructions"];
        return (
          <Press key={item.id} label={title} disabled={card.applied !== null} onPress={() => setOff(on ? [...off, item.id] : off.filter((id) => id !== item.id))}
            style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 8 }}>
            <Icon name={icon} size={15} color={colors.foregroundMuted} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Label lines={3}>{title}</Label>
              <Label tone="muted" size="small" lines={2}>{detail}</Label>
            </View>
            <Icon name={on ? "SquareCheck" : "Square"} size={17} color={on ? colors.foreground : colors.foregroundMuted} />
          </Press>
        );
      })}
      <View style={{ flexDirection: "row", padding: 10, paddingTop: 4 }}>
        {card.applied ? <Label tone="muted" size="small">Setup updated</Label> : <Button title="Update setup" primary busy={busy} disabled={chosen.length === 0} onPress={() => void apply()} />}
      </View>
    </Frame>
  );
}

function Approval({ card }: { card: Extract<Card, { kind: "approval" }> }) {
  const call = useCall();
  const [busy, setBusy] = useState(false);
  async function answer(value: "once" | "always" | "deny") {
    setBusy(true);
    await call(answerApproval, { cardId: card.id, answer: value });
    setBusy(false);
  }
  const done = { once: "Allowed once", always: "Always allowed", deny: "Denied" };
  return (
    <Frame>
      <View style={{ padding: 12, gap: 8 }}>
        <Label bold>{card.title}</Label>
        <Label tone="muted" lines={12}>{card.detail}</Label>
        {card.answer ? <Label tone="muted" size="small">{done[card.answer]}</Label> : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button title="Allow once" primary disabled={busy} onPress={() => void answer("once")} />
            <Button title="Always allow" disabled={busy} onPress={() => void answer("always")} />
            <Button title="Deny" disabled={busy} onPress={() => void answer("deny")} />
          </View>
        )}
      </View>
    </Frame>
  );
}

function ProjectCard({ cardId }: { cardId: string }) {
  const card = useCard(cardId);
  if (!card) return null;
  if (card.kind === "suggestions") return <Suggestions card={card} />;
  if (card.kind === "setup") return <Setup card={card} />;
  return <Approval card={card} />;
}

function EventRow({ part }: { part: Part }) {
  const { colors, compact, theme, base } = useUi();
  const size = theme.fontSize?.content ?? base;
  const item = useThread(part.kind === "report" ? part.thread : null);
  if (part.kind === "text") {
    return (
      // The same look as a message that Paseo draws itself.
      <View style={{ alignSelf: "flex-end", maxWidth: "100%", backgroundColor: colors.surface2, borderRadius: 16, borderTopRightRadius: 2, padding: 16, marginVertical: 16 }}>
        <Text selectable style={{ color: colors.foreground, fontSize: size, lineHeight: Math.round(size * 1.4) }}>{part.text}</Text>
      </View>
    );
  }
  if (part.kind === "message") {
    return (
      <Frame>
        <View style={{ padding: 12, gap: 4 }}>
          <Label tone="muted" size="small">Message from {part.from}</Label>
          <Label>{part.text}</Label>
        </View>
      </Frame>
    );
  }
  if (part.kind === "note") return <Label tone="muted" size="small" style={{ marginVertical: 4 }}>{part.text}</Label>;
  const failed = part.kind === "report" && part.status === "failed";
  const title = part.kind === "pull" ? part.summary : `${item?.title ?? part.title} ${failed ? "failed" : "finished"}`;
  const row = (
    <>
      <Icon name={part.kind === "pull" ? "GitPullRequest" : failed ? "CircleAlert" : "CircleCheck"} size={14} color={failed ? colors.statusDanger : colors.foregroundMuted} />
      <Label tone="muted" size="small" lines={1} style={{ flexShrink: 1 }}>{title}</Label>
    </>
  );
  const style = { flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 4, paddingHorizontal: 6, marginLeft: -6, borderRadius: 6, alignSelf: "flex-start", maxWidth: "100%" } as const;
  return item ? <Press label={`Open ${title}`} style={style} onPress={() => showThread(item, compact)}>{row}</Press> : <View style={style}>{row}</View>;
}

function EarlierEntry({ entry }: { entry: HistoryEntry }) {
  if (entry.kind === "thread") return <ThreadCard threadId={entry.text} />;
  if (entry.kind === "card") return <ProjectCard cardId={entry.text} />;
  if (entry.kind === "reply") return <View style={{ paddingVertical: 10 }}><Markdown>{entry.text}</Markdown></View>;
  return <>{readEvents(entry.text).map((part, index) => <EventRow key={index} part={part} />)}</>;
}

interface Older { entries: HistoryEntry[]; more: boolean }
/** What the user loaded above each history row. The chat drops the row while it is out of view. */
const loaded = new Map<string, Older>();

/** The conversation as it was before its current agent took over, drawn like the chat around it. */
function Earlier({ data }: { data: HistoryRow }) {
  const call = useCall();
  const [older, setOlder] = useState<Older>(() => loaded.get(data.upTo) ?? { entries: [], more: data.more });
  const [busy, setBusy] = useState(false);
  const view = useRef<View>(null);
  const entries = [...older.entries, ...data.entries];
  async function load() {
    if (!canHoldPlace) return app().openScreen({ screenId: "history", params: { projectId: data.projectId, upTo: data.upTo, before: entries[0]?.id ?? "" } });
    setBusy(true);
    const page = await call(readHistory, { projectId: data.projectId, upTo: data.upTo, before: entries[0]?.id ?? "" });
    holdPlace(view.current);
    if (page) {
      const next = { entries: [...page.entries, ...older.entries], more: page.more };
      loaded.set(data.upTo, next);
      setOlder(next);
    }
    setBusy(false);
  }
  return (
    <View ref={view}>
      {older.more ? <View style={{ alignItems: "center", paddingVertical: 10 }}><Button title="Show earlier messages" busy={busy} onPress={() => void load()} /></View> : null}
      {entries.map((entry) => <EarlierEntry key={entry.id} entry={entry} />)}
    </View>
  );
}

/** The messages before the entry `before`, as a list that starts at the newest of them and loads more on the way up. */
export function EarlierList({ projectId, upTo, before }: { projectId: string; upTo: string; before: string }) {
  const pages = useInfiniteQuery({
    queryKey: ["projects-history", projectId, upTo, before],
    queryFn: ({ pageParam }) => app().rpc(readHistory, { projectId, upTo, before: pageParam }),
    initialPageParam: before,
    getNextPageParam: (page) => (page.more ? page.entries[0]?.id : undefined),
  });
  if (pages.isPending) return <Loader />;
  if (pages.isError) return <Empty icon="CircleAlert" title="The earlier messages could not load" body={errorText(pages.error)}><Button title="Try again" onPress={() => void pages.refetch()} /></Empty>;
  const newestFirst = pages.data.pages.flatMap((page) => [...page.entries].reverse());
  return (
    <FlatList
      inverted
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: 16 }}
      data={newestFirst}
      keyExtractor={(entry) => entry.id}
      renderItem={({ item }) => <EarlierEntry entry={item} />}
      onEndReached={() => void (pages.hasNextPage && !pages.isFetchingNextPage && pages.fetchNextPage())}
      ListFooterComponent={pages.isFetchingNextPage ? <Loader /> : null}
    />
  );
}

const eventSchema = z.object({ text: z.string() });
const threadSchema = z.object({ threadId: z.string() });
const cardSchema = z.object({ cardId: z.string() });

export function addTimeline(client: PluginClientContext) {
  const frame = <Data,>(Body: (props: { data: Data }) => React.ReactNode) =>
    function Row({ item, theme, layout }: PluginTimelineItemProps<Data>) {
      return <Themed theme={theme} compact={layout.compact}><Body data={item.data} /></Themed>;
    };
  client.addTimelineRenderer({ kind: "project-thread", version: 1, schema: threadSchema, Component: frame(({ data }) => <ThreadCard threadId={data.threadId} />) });
  client.addTimelineRenderer({ kind: "project-card", version: 1, schema: cardSchema, Component: frame(({ data }) => <ProjectCard cardId={data.cardId} />) });
  client.addTimelineRenderer({
    kind: "project-event", version: 1, schema: eventSchema,
    Component: frame(({ data }) => <>{readEvents(data.text).map((part, index) => <EventRow key={index} part={part} />)}</>),
  });
  client.addTimelineRenderer({ kind: "project-history", version: 1, schema: historyRow, Component: frame(({ data }) => <Earlier data={data} />) });
  client.addTimelineTransformer({
    id: "project-ready",
    query: { itemType: "assistant_message" },
    transform({ item, phase }) {
      const text = item.text.trim();
      const starts = phase === "streaming" && text.length > 8 && READY_TEXT.startsWith(text);
      return starts || READY.test(text) ? { items: [] } : undefined;
    },
  });
  client.addTimelineTransformer({
    id: "project-tools",
    query: { itemType: "tool_call" },
    transform({ item }) {
      if (item.status === "failed") return undefined;
      const server = item.mcp?.server ?? item.name;
      const tool = item.mcp?.tool ?? item.name.split(/__|[./:]/).at(-1) ?? "";
      return /paseo/i.test(server) && QUIET_TOOLS.has(tool) ? { items: [] } : undefined;
    },
  });
  client.addTimelineTransformer({
    id: "project-events",
    query: { itemType: "user_message" },
    transform({ item }) {
      if (!EVENT.test(item.text)) return undefined;
      const visible = readEvents(item.text).length > 0;
      return { items: visible ? [{ type: "plugin", kind: "project-event", version: 1, data: { text: item.text } }] : [] };
    },
  });
}
