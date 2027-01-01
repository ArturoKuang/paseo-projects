import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { AgentPick, Project, RosterEntry } from "../shared/model";

// From the plugin SDK, because Paseo does not supply `@getpaseo/client` when it builds an installed plugin.
type PaseoApi = PluginServerContext["paseo"];

/** Starting guidance by model family. The user can replace any of it in project settings. */
const STRENGTHS: readonly [RegExp, string][] = [
  [/haiku/i, "Quick lookups, small mechanical edits and summaries. Fast and cheap."],
  [/fable/i, "The hardest and most ambiguous problems. Slow and expensive; use when others would struggle."],
  [/opus/i, "Large or ambiguous engineering, refactors across many files, architecture, careful writing and review."],
  [/sonnet/i, "Everyday implementation with a clear goal: features, fixes and tests at good speed."],
  [/orchestrator/i, "Long research or build tasks that split into many parts."],
  [/gemini|gemma/i, "Reading very large codebases or documents, web research, frontend and visual work, images and video."],
  [/gpt.*(mini|nano)/i, "Quick, well-specified edits. Fast and cheap."],
  [/gpt|codex|^o\d/i, "Precise, well-specified implementation, debugging, algorithms and backend work. A strong second opinion in code review."],
  [/grok/i, "Fast iteration and questions about current events."],
  [/mistral|devstral|codestral/i, "Fast, focused code edits."],
  [/deepseek|qwen|kimi|glm|minimax/i, "Cost-effective implementation of well-specified tasks."],
  [/muse/i, "General coding tasks."],
];
const FALLBACK = "General coding tasks.";

export function strengthsOf(model: string, label: string): string {
  return STRENGTHS.find(([pattern]) => pattern.test(model) || pattern.test(label))?.[1] ?? FALLBACK;
}

interface Window {
  label: string;
  remainingPct?: number | null;
  usedPct?: number | null;
  resetsAt?: string | null;
}

/** "Weekly · Fable" limits only Fable. A window with no model in its label limits every model. */
export function windowApplies(label: string, model: string): boolean {
  const scopes = label
    .split("·")
    .map((part) => part.trim())
    .filter((part) => !/^(session|weekly|daily|monthly|\d+\s*[hd]|.*hours?)$/i.test(part));
  if (scopes.length === 0) return true;
  const words = scopes.join(" ").toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length > 2 && w !== "and");
  return words.some((word) => model.toLowerCase().includes(word));
}

export function tightest(windows: readonly Window[], model: string) {
  let found: { remainingPct: number; resetsAt: string | null } | null = null;
  for (const window of windows) {
    if (!windowApplies(window.label, model)) continue;
    const left = window.remainingPct ?? (window.usedPct == null ? null : 100 - window.usedPct);
    if (left === null) continue;
    // A window whose reset time has passed is full again, even before the provider reports it.
    if (window.resetsAt && Date.parse(window.resetsAt) < Date.now()) continue;
    if (!found || left < found.remainingPct) found = { remainingPct: left, resetsAt: window.resetsAt ?? null };
  }
  return found;
}

/** Whose quota a model counts against. OpenCode and Pi can run on the Claude and Codex logins. */
export function usageSource(provider: string, model: string) {
  const vendor = model.includes("/") ? model.split("/")[0] : "";
  if (provider === "opencode" || provider === "pi") {
    if (vendor.startsWith("openai")) return "codex";
    if (provider === "pi" && vendor === "anthropic") return "claude";
    return vendor || provider;
  }
  return provider;
}

/**
 * When a refused turn can be tried again. `reset` is when the exhausted window resets, or null when
 * this reading shows none: Paseo's readings can be five minutes old. `guess` suits that case.
 */
export function retryAfter(windows: readonly Window[], model: string) {
  const limit = tightest(windows, model);
  // A minute of slack past the reset.
  const reset = limit && limit.remainingPct <= 2 && limit.resetsAt ? Date.parse(limit.resetsAt) + 60_000 : null;
  const resets = windows
    .filter((window) => windowApplies(window.label, model) && window.resetsAt)
    .map((window) => Date.parse(window.resetsAt ?? "") + 60_000)
    .filter((time) => time > Date.now());
  return { reset, guess: Math.min(Date.now() + 3600_000, ...resets) };
}

type Mode = { id: string; permissionTier?: string; isUnattended?: boolean };
const MODE_IDS = {
  auto: ["auto-review", "auto", "smart"],
  full: ["bypassPermissions", "full-access", "yolo", "full"],
  ask: ["default", "ask"],
};
const MODE_TIER = { auto: "moderate", full: "dangerous", ask: "safe" };

export function modeFor(modes: readonly Mode[], permission: Project["permission"], fallback?: string | null) {
  for (const id of MODE_IDS[permission]) if (modes.some((mode) => mode.id === id)) return id;
  return modes.find((mode) => mode.permissionTier === MODE_TIER[permission])?.id ?? fallback ?? undefined;
}

const MAX_MODELS = 6;

type Usage = Awaited<ReturnType<PaseoApi["providers"]["listUsage"]>>["providers"];
function windowsOf(usage: Usage, provider: string, model: string) {
  const source = usageSource(provider, model);
  return usage.filter((item) => item.providerId === source).flatMap((item) => item.windows);
}

export function createRoster(paseo: PaseoApi) {
  let usageCache: { at: number; value: Awaited<ReturnType<PaseoApi["providers"]["listUsage"]>> | null } = {
    at: 0,
    value: null,
  };

  async function usage() {
    if (Date.now() - usageCache.at > 60_000) {
      const value = await paseo.providers.listUsage().catch(() => null);
      usageCache = { at: Date.now(), value };
    }
    return usageCache.value?.providers ?? [];
  }

  /** Every agent that can take work now: the user's profiles, then each ready provider's models. */
  async function list(project: Project | null): Promise<RosterEntry[]> {
    const [catalog, limits, config] = await Promise.all([
      paseo.providers.waitForReady({ timeoutMs: 20_000 }).catch(() => paseo.providers.snapshot()),
      usage(),
      paseo.config.get().catch(() => null),
    ]);
    const permission = project?.permission ?? "auto";
    const entries: RosterEntry[] = [];
    const ready = catalog.entries.filter((entry) => entry.enabled && entry.status === "ready");

    function add(input: {
      id: string;
      label: string;
      provider: (typeof ready)[number];
      model: string;
      modeId?: string;
      thinkingOptionId?: string;
      profile: boolean;
      notes?: string;
    }) {
      const definition = input.provider.models?.find((model) => model.id === input.model);
      const limit = tightest(
        windowsOf(limits, input.provider.provider, input.model),
        input.model,
      );
      const defaultNotes = input.notes?.trim() || strengthsOf(input.model, definition?.label ?? input.label);
      const modes: readonly Mode[] = input.provider.modes ?? [];
      entries.push({
        id: input.id,
        label: input.label,
        provider: input.provider.provider,
        providerLabel: input.provider.label ?? input.provider.provider,
        model: input.model,
        // A profile's own mode is the user's choice, unless the project says to ask.
        modeId:
          input.modeId && permission !== "ask"
            ? input.modeId
            : modeFor(modes, permission, input.provider.defaultModeId),
        thinkingOptionId: input.thinkingOptionId,
        thinking: (definition?.thinkingOptions ?? []).map(({ id, label }) => ({ id, label })),
        profile: input.profile,
        notes: project?.agentNotes[input.id]?.trim() || defaultNotes,
        defaultNotes,
        excluded: project?.excludedAgents.includes(input.id) ?? false,
        remainingPct: limit ? Math.round(limit.remainingPct) : null,
        resetsAt: limit?.resetsAt ?? null,
      });
    }

    for (const profile of config?.config.agentProfiles ?? []) {
      const provider = ready.find((entry) => entry.provider === profile.provider);
      const model = profile.model ?? provider?.models?.find((item) => item.isDefault)?.id;
      if (!provider || !model) continue;
      add({
        id: `profile:${profile.id}`,
        label: profile.name,
        provider,
        model,
        modeId: profile.modeId,
        thinkingOptionId: profile.thinkingOptionId,
        profile: true,
        notes: profile.notes,
      });
    }
    for (const provider of ready) {
      const models = provider.models ?? [];
      const shown = models.filter((model) => provider.shownModels?.includes(model.id));
      for (const model of (shown.length > 0 ? shown : models).slice(0, MAX_MODELS)) {
        add({
          id: `${provider.provider}/${model.id}`,
          label: model.label,
          provider,
          model: model.id,
          profile: false,
        });
      }
    }
    return entries;
  }

  /** Finds what the coordinator or the user named: a roster ID, a model, a provider or a label. */
  function match(entries: readonly RosterEntry[], name: string): RosterEntry | null {
    const wanted = name.trim().toLowerCase();
    const allowed = entries.filter((entry) => !entry.excluded);
    return (
      allowed.find((entry) => entry.id.toLowerCase() === wanted) ??
      allowed.find((entry) => entry.label.toLowerCase() === wanted) ??
      allowed.find((entry) => entry.model.toLowerCase() === wanted) ??
      allowed.find((entry) => entry.provider === wanted || entry.providerLabel.toLowerCase() === wanted) ??
      null
    );
  }

  /** The mode and default for a pick saved in settings, which stores only what the user chose. */
  async function complete(pick: AgentPick, permission: Project["permission"]): Promise<AgentPick> {
    if (pick.modeId) return pick;
    const catalog = await paseo.providers.waitForReady({ timeoutMs: 20_000 }).catch(() => paseo.providers.snapshot());
    const provider = catalog.entries.find((entry) => entry.provider === pick.provider);
    return { ...pick, modeId: modeFor(provider?.modes ?? [], permission, provider?.defaultModeId) };
  }

  /** Reads the provider's usage again and says when a refused turn can be tried again. */
  async function retryTimes(provider: string, model: string) {
    usageCache.at = 0;
    return retryAfter(windowsOf(await usage(), provider, model), model);
  }

  return { list, match, complete, retryTimes };
}
export type Roster = ReturnType<typeof createRoster>;
