// Remote plans: Microsoft Planner or the Ondura Server, by the account of
// the plan (Ondura accounts have keys `u-…`). Both modules offer the same
// functions.

import * as ms from "./msplanner";
import * as ond from "./ondplanner";

export const backend = (source: string): typeof ms => (source.startsWith("u-") ? (ond as unknown as typeof ms) : ms);
