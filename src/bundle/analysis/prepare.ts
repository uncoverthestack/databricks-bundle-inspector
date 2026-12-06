/** Evaluate migrated families once; presentation consumers reuse the retained results. */
import type { AnalysisFacts, PreparedAnalysis } from "./snapshot.js";
import { analyzeSqlParameters } from "./sqlParameters.js";

export function prepareAnalysis(facts: AnalysisFacts): PreparedAnalysis {
  return { ...facts, sqlParameters: analyzeSqlParameters(facts) };
}
