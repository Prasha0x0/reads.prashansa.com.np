import { createScorer } from "../lib/scorer.ts";
import type { ScoreRequest } from "../lib/scorer-protocol.ts";

const dispatch = createScorer(message => self.postMessage(message));
self.onmessage = (event: MessageEvent<ScoreRequest>) => { void dispatch(event.data); };
