Fixed

- **SQL parameter checks consume a shared analysis context.** The rule family now receives file facts and effective parameter values without depending on the visual graph. Existing findings and fixes stay the same.

- **Pipeline upload checks report incomplete scans.** A new informational finding, `check_incomplete`, points at the pipeline library when upload checks stop after 2,000 files or cannot read a folder. A partial listing is not treated as evidence that every file is uploaded or supported. The folder is read once for the two upload checks.
