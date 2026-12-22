export type Status = "real" | "partial" | "fake" | "missing" | "unproven";

export interface Claim { id: string; text: string; quote: string }
export interface Evidence { path: string; line: number; quote: string }
export interface CityFile { path: string; lines: number }

export interface Verdict {
  status: Status;
  reason: string;
  evidence: Evidence[];
  /** Citations the model gave that do not exist in the repo and were thrown away. */
  rejected: number;
  /** What the second model said about an accusation. */
  review: "upheld" | "overturned" | "not-needed" | "unavailable";
  reviewNote?: string;
  steps: number;
  model: string;
  reviewModel?: string;
}

/** The host's time limit was near. Ask again with this id and the work carries on. */
export type More = { type: "more"; id: string };

export type PlanEvent =
  | More
  | { type: "repo"; owner: string; repo: string; sha: string; subdir: string; files: CityFile[]; omitted: number }
  | { type: "claims"; claims: Claim[] }
  | { type: "error"; message: string };

export type VerifyEvent =
  | More
  | { type: "read"; path: string; from: number; to: number }
  | { type: "search"; query: string; hits: string[]; total: number }
  | { type: "challenge" }
  /** What follows is a replay of an earlier check of this same commit. */
  | { type: "saved"; at: string }
  | { type: "verdict"; verdict: Verdict }
  | { type: "error"; message: string };

/** A test written from the README's promise, before anyone writes the feature. */
export interface TestPlan { possible: boolean; why: string; contract: string; checks: string; test: string; model: string }
export type TestEvent = More | { type: "test"; plan: TestPlan } | { type: "error"; message: string };
export type BuildEvent =
  | More
  | { type: "saved"; at: string }
  | { type: "code"; text: string }
  | { type: "files"; files: Record<string, string>; model: string }
  | { type: "error"; message: string };
export type SourceReply = { files: Record<string, string> } | { why: string };
