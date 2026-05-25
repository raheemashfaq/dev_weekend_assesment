# Log Analyzer Assessment

A streaming command-line log analyzer for mixed-format web service logs. It reads a plain text log file, tolerates malformed or partial lines, understands both text and JSON log entries, and prints an on-call style report with parse health, anomalies, slow endpoints, error-prone endpoints, and slowest individual requests.

## Requirements

- Node.js 18 or newer
- No npm package install is required

## Run the Analyzer

```bash
node src/analyze.js path/to/server.log
```

For machine-readable output:

```bash
node src/analyze.js path/to/server.log --json
```

## Generate Sample Data

The assessment asks for a generator because no sample file is provided. This creates a representative log with normal text lines, alternate timestamp formats, JSON lines, extra quoted fields, missing status codes, different duration units, blank lines, stack trace fragments, and malformed writes.

```bash
node scripts/generate-sample.js --lines 1000 --out tmp/sample.log
```

Then run:

```bash
node src/analyze.js tmp/sample.log
```

Useful generator options:

- `--lines 5000` controls the number of lines
- `--out tmp/sample.log` controls the output file
- `--seed 123` changes the deterministic random sequence

## What the Report Shows

- Total, parsed, blank, and malformed line counts
- Malformed-line reasons instead of silent drops
- Counts by format, method, status, and status class
- Anomaly counts such as alternate timestamps, extra fields, and missing status codes
- Busiest endpoints with average and p95 response time
- Slowest endpoints by p95 latency
- Error-prone endpoints by error rate
- Ten slowest individual requests with source line numbers

## Notes

Endpoint paths are normalized for numeric IDs and UUIDs, so `/api/users/12` and `/api/users/47` are grouped as `/api/users/:id`. The analyzer streams input with `readline`, so it can handle large files without loading the full log into memory.
