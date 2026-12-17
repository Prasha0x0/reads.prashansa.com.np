import { createScorer } from "../lib/scorer.ts";
import type { ScorerInput } from "../lib/types.ts";

const dispatch = createScorer(message => self.postMessage(message));
self.onmessage = (event: MessageEvent<ScorerInput>) => { void dispatch(event.data); };
