/** A check can return findings while also explaining which work it could not complete. */
export interface AnalysisLimitation {
  reason: "file_limit" | "unreadable_directory";
  file: string;
  detail: string;
}

export interface AnalysisResult<T> {
  value: T;
  limitations: AnalysisLimitation[];
}
