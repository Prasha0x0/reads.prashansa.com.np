import type { ScorerInput, ScorerOutput } from "./types.ts";

/** The store assigns one increasing req to each message sent to the scorer. */
export type ScoreCommand =
  | (Extract<ScorerInput, { type: "init" }> & { seed?: number })
  | (Extract<ScorerInput, { type: "similar" | "vibe" }> & { built?: string })
  | Exclude<ScorerInput, { type: "init" | "similar" | "vibe" }>;

export type ScoreRequest = ScoreCommand & { req: number };

export type ScoreBody = ScorerOutput | { type: "ready" } | { type: "feedback" };

/** built is null only for a failure before a manifest could be opened. */
export type ScoreReply = ScoreBody & { req: number; built: string | null };
