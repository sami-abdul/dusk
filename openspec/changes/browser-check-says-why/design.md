## Decisions

Save the first failure in the browser result file. Replace the file with a rename so an interruption cannot truncate it. Report an unfinished retry separately from a test that failed twice. Use the existing error parser so the raw browser log stays on the runner.
