import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import type { AgentPick, RosterEntry } from "../shared/model";
import { getRoster } from "../shared/rpc";
import { app } from "./store";
import { AgentIcon, Label, Menu, type MenuItem, Press, useUi } from "./ui";

export function useRoster(projectId: string | null) {
  return useQuery({
    queryKey: ["projects-roster", projectId],
    queryFn: async () => (await app().rpc(getRoster, { projectId })).agents,
    staleTime: 60_000,
  });
}

export function agentItems(agents: readonly RosterEntry[], onPick: (entry: RosterEntry) => void, current?: string): MenuItem[] {
  return agents.map((entry) => ({
    label: entry.profile ? `${entry.label} (profile)` : entry.label,
    leading: <AgentIcon provider={entry.provider} size={15} />,
    hint: [entry.providerLabel, entry.remainingPct === null ? null : `${entry.remainingPct}% usage left`].filter(Boolean).join(" · "),
    checked: entry.id === current,
    onPress: () => onPick(entry),
  }));
}

/** Picks a provider, model and reasoning level, for the coordinator or for every thread. */
export function AgentPicker({ projectId, value, onChange }: { projectId: string; value: AgentPick; onChange(pick: AgentPick): void }) {
  const { colors } = useUi();
  const agents = useRoster(projectId).data ?? [];
  const models = agents.filter((entry) => !entry.profile);
  const current = models.find((entry) => entry.provider === value.provider && entry.model === value.model);
  const thinking = current?.thinking ?? [];
  const box = { flexDirection: "row", alignItems: "center", gap: 7, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 } as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Menu label="Model" items={() => agentItems(models, (entry) => onChange({ provider: entry.provider, model: entry.model }), current?.id)}>
        {(open) => (
          <Press label="Choose a model" onPress={open} style={box}>
            <AgentIcon provider={value.provider} size={15} />
            <Label>{current?.label ?? value.model}</Label>
            <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
          </Press>
        )}
      </Menu>
      {thinking.length > 0 ? (
        <Menu label="Effort" items={() => [
          { label: "Default effort", checked: !value.thinkingOptionId, onPress: () => onChange({ provider: value.provider, model: value.model }) },
          ...thinking.map((option) => ({ label: option.label, checked: option.id === value.thinkingOptionId, onPress: () => onChange({ provider: value.provider, model: value.model, thinkingOptionId: option.id }) })),
        ]}>
          {(open) => (
            <Press label="Choose the effort" onPress={open} style={box}>
              <Label>{thinking.find((option) => option.id === value.thinkingOptionId)?.label ?? "Default effort"}</Label>
              <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
            </Press>
          )}
        </Menu>
      ) : null}
    </View>
  );
}
