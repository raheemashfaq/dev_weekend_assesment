# Assessment Answers

## 1. How to run

Install Node.js 18 or newer. No package install is required.

Generate a sample log:

```bash
node scripts/generate-sample.js --lines 1000 --out tmp/sample.log
```

Analyze a log file:

```bash
node src/analyze.js tmp/sample.log
```

Analyze any evaluator-provided file:

```bash
node src/analyze.js path/to/their-file.log
```

Optional JSON output:

```bash
node src/analyze.js path/to/their-file.log --json
```

## 2. Stack choice

I chose a small Node.js CLI using only built-in modules. That keeps the submission easy to run on a fresh machine, avoids dependency-install failures, and fits the task well because log analysis is mostly file streaming, parsing, grouping, and reporting. `readline` lets the analyzer process large files line by line instead of loading hundreds of thousands of lines into memory.

A worse choice would have been a web dashboard for this assessment. It could look nicer, but it would add setup friction, front-end state, a server, and browser testing around a problem that primarily needs robust parsing and trustworthy output.

## 3. One real edge case

The analyzer handles text log lines where the status code is missing entirely and the response time appears immediately after the path, for example:

```text
2024-03-15T14:23:01Z 192.168.1.42 GET /api/users 142ms
```

See `src/analyze.js`, lines 199-203. The parser detects that the first token after the path is not a valid status and treats it as the duration instead of throwing the line away. Without this handling, the response time would be lost, latency reports would undercount real requests, and the line could be misreported as malformed.

## 4. AI usage

I used OpenAI Codex in this workspace to read the assessment PDF, summarize the requirements, scaffold the Node.js CLI and generator, and draft the README and answers. Codex also helped spot a parser edge case around omitted status codes before the test run.

One thing I changed about the AI-assisted output: I removed the temporary `pdf-parse` dependency that was only used to extract the assessment text. The project itself does not need PDF parsing, so leaving that dependency would have made the submission heavier and the setup less honest.

## 5. Honest gap

The parser is intentionally heuristic. It handles the formats described in the prompt, but it does not support every real production log style, such as Apache combined logs with bracketed timestamps or nested JSON fields from structured logging frameworks. With another day I would add a focused test suite with fixture files for each supported format, then add parser adapters that can be extended without making the main parser harder to read.
