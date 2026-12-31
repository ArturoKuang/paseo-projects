import { execCommand } from "@getpaseo/plugin/server";
import type { PullRequest } from "../shared/model";

const FIELDS =
  "number,url,title,state,isDraft,reviewDecision,statusCheckRollup,autoMergeRequest,mergeStateStatus,additions,deletions,headRefOid,comments,reviews";
/** People whose comments reach an agent. Anyone can comment on a public repository. */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

interface Check {
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
}
interface Remark {
  author?: { login?: string };
  authorAssociation?: string;
  body?: string;
  createdAt?: string;
  submittedAt?: string;
  state?: string;
}
export interface GhPullRequest {
  number: number;
  url: string;
  title: string;
  state: string;
  isDraft: boolean;
  reviewDecision?: string | null;
  statusCheckRollup?: Check[] | null;
  autoMergeRequest?: unknown;
  mergeStateStatus?: string;
  additions: number;
  deletions: number;
  headRefOid: string;
  comments?: Remark[];
  reviews?: Remark[];
}

function resultOf(check: Check): "success" | "failure" | "pending" {
  const value = (check.conclusion || check.state || check.status || "").toUpperCase();
  if (["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(value)) return "failure";
  if (["SUCCESS", "NEUTRAL", "SKIPPED", "CANCELLED", "STALE"].includes(value)) return "success";
  return "pending";
}

export function summarize(raw: GhPullRequest) {
  const checks = raw.statusCheckRollup ?? [];
  const failed = checks.filter((check) => resultOf(check) === "failure");
  const pending = checks.some((check) => resultOf(check) === "pending");
  const review = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", REVIEW_REQUIRED: "pending" } as const;
  const pr: PullRequest = {
    number: raw.number,
    url: raw.url,
    title: raw.title,
    state: raw.state === "MERGED" ? "merged" : raw.state === "CLOSED" ? "closed" : "open",
    draft: raw.isDraft,
    review: review[raw.reviewDecision as keyof typeof review] ?? null,
    checks: checks.length === 0 ? "none" : failed.length > 0 ? "failure" : pending ? "pending" : "success",
    landing: Boolean(raw.autoMergeRequest) || raw.mergeStateStatus === "QUEUED",
    additions: raw.additions,
    deletions: raw.deletions,
  };
  const remarks = [...(raw.comments ?? []), ...(raw.reviews ?? [])]
    .map((remark) => ({
      author: remark.author?.login ?? "someone",
      trusted: TRUSTED.has(remark.authorAssociation ?? ""),
      at: remark.createdAt ?? remark.submittedAt ?? "",
      text: remark.body?.trim() || (remark.state === "CHANGES_REQUESTED" ? "Requested changes (see inline comments)." : ""),
    }))
    .filter((remark) => remark.trusted && remark.text && remark.at);
  return {
    pr,
    head: raw.headRefOid,
    failed: failed.map((check) => ({
      name: check.name ?? check.context ?? "check",
      url: check.detailsUrl ?? check.targetUrl ?? "",
    })),
    remarks,
  };
}

/** The pull request of the branch checked out in `cwd`, or null when there is none. */
export async function readPullRequest(cwd: string) {
  try {
    const { stdout } = await execCommand("gh", ["pr", "view", "--json", FIELDS], { cwd, timeout: 20_000 });
    return summarize(JSON.parse(String(stdout)));
  } catch {
    // No pull request, no GitHub remote, or gh is not signed in. None of these is the thread's error.
    return null;
  }
}
