import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View } from "react-native";
import { z } from "zod";
import { EVENT, type Part, readEvents } from "../shared/events";
import type { Card } from "../shared/model";
import { answerApproval, applySetup, startSuggestions } from "../shared/rpc";
import { describeCron } from "./cron-text";
import { showThread, useCard, useThread } from "./store";
import { Button, Label, Press, StatusMark, statusText, Themed, useCall, useUi } from "./ui";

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
  const { colors, compact } = useUi();
  const item = useThread(part.kind === "report" ? part.thread : null);
  if (part.kind === "text") {
    return (
      <View style={{ alignSelf: "flex-end", maxWidth: "85%", backgroundColor: colors.surface2, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 9, marginVertical: 6 }}>
        <Label>{part.text}</Label>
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
