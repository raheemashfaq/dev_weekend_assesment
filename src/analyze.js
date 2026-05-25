#!/usr/bin/env node

const fs = require("fs");
const readline = require("readline");

const HTTP_METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

const MONTHS = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

function usage(exitCode = 0) {
  const message = [
    "Usage: node src/analyze.js <path-to-log> [--json]",
    "",
    "Produces an on-call friendly summary: parse health, status/method counts,",
    "slowest requests, noisy clients, and endpoint latency/error patterns.",
  ].join("\n");
  console.log(message);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) usage(0);

  const json = args.includes("--json");
  const filePath = args.find((arg) => !arg.startsWith("-"));

  if (!filePath) usage(1);
  return { filePath, json };
}

function tokenize(line) {
  const tokens = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match;
  while ((match = pattern.exec(line)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function parseTimestamp(tokens) {
  const first = tokens[0];
  const second = tokens[1];

  if (!first) return { timestamp: null, consumed: 0, format: "missing" };

  if (/^\d{10}$/.test(first) || /^\d{13}$/.test(first)) {
    const numeric = Number(first);
    const millis = first.length === 10 ? numeric * 1000 : numeric;
    const date = new Date(millis);
    return Number.isNaN(date.getTime())
      ? { timestamp: null, consumed: 0, format: "invalid" }
      : { timestamp: date, consumed: 1, format: "epoch" };
  }

  if (/^\d{4}-\d{2}-\d{2}T/.test(first)) {
    const date = new Date(first);
    return Number.isNaN(date.getTime())
      ? { timestamp: null, consumed: 0, format: "invalid" }
      : { timestamp: date, consumed: 1, format: "iso" };
  }

  if (/^\d{4}\/\d{2}\/\d{2}$/.test(first) && /^\d{2}:\d{2}:\d{2}$/.test(second ?? "")) {
    const date = new Date(`${first.replaceAll("/", "-")}T${second}Z`);
    return Number.isNaN(date.getTime())
      ? { timestamp: null, consumed: 0, format: "invalid" }
      : { timestamp: date, consumed: 2, format: "slash" };
  }

  const dayMonthYear = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(first);
  if (dayMonthYear && /^\d{2}:\d{2}:\d{2}$/.test(second ?? "")) {
    const [, day, monthName, year] = dayMonthYear;
    const month = MONTHS[monthName];
    if (month !== undefined) {
      const [hours, minutes, seconds] = second.split(":").map(Number);
      return {
        timestamp: new Date(Date.UTC(Number(year), month, Number(day), hours, minutes, seconds)),
        consumed: 2,
        format: "day-month",
      };
    }
  }

  return { timestamp: null, consumed: 0, format: "unrecognized" };
}

function parseDuration(value) {
  if (value === undefined || value === null || value === "-") return null;
  const raw = String(value).trim();
  const match = /^(\d+(?:\.\d+)?)(ms|s)?$/i.exec(raw);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  return match[2]?.toLowerCase() === "s" ? amount * 1000 : amount;
}

function toStatus(value) {
  if (value === undefined || value === null || value === "-") return null;
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function normalizePath(path) {
  if (!path) return "(unknown)";
  let pathname = path;
  try {
    pathname = new URL(path, "http://placeholder.local").pathname;
  } catch {
    pathname = path.split("?")[0];
  }

  return pathname
    .split("/")
    .map((part) => {
      if (/^\d+$/.test(part)) return ":id";
      if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(part)) return ":uuid";
      return part;
    })
    .join("/") || "/";
}

function parseJsonLine(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }

  const method = String(parsed.method ?? parsed.httpMethod ?? "").toUpperCase();
  const path = parsed.path ?? parsed.url ?? parsed.route ?? parsed.uri;
  const responseTimeMs = parseDuration(
    parsed.responseTime ?? parsed.response_time ?? parsed.duration ?? parsed.latency ?? parsed.ms
  );
  const status = toStatus(parsed.status ?? parsed.statusCode ?? parsed.code);
  const timestampValue = parsed.timestamp ?? parsed.time ?? parsed.date ?? parsed.ts;
  const timestamp = timestampValue === undefined ? null : new Date(timestampValue);

  if (!HTTP_METHODS.has(method) || !path) return { ok: false, reason: "json_missing_request_fields" };

  return {
    ok: true,
    format: "json",
    timestamp: timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : null,
    timestampFormat: timestamp ? "json" : "missing",
    ip: parsed.ip ?? parsed.remoteAddr ?? parsed.remote_addr ?? "(unknown)",
    method,
    path: String(path),
    status,
    responseTimeMs,
    extraFieldCount: Math.max(0, Object.keys(parsed).length - 6),
    issues: [
      status === null ? "missing_status" : null,
      responseTimeMs === null ? "missing_response_time" : null,
      !timestamp || Number.isNaN(timestamp.getTime()) ? "missing_timestamp" : null,
    ].filter(Boolean),
  };
}

function parseTextLine(line) {
  const tokens = tokenize(line);
  const timestamp = parseTimestamp(tokens);
  if (timestamp.consumed === 0) return { ok: false, reason: `timestamp_${timestamp.format}` };

  const rest = tokens.slice(timestamp.consumed);
  const methodIndex = rest.findIndex((token) => HTTP_METHODS.has(token.toUpperCase()));
  if (methodIndex === -1) return { ok: false, reason: "missing_http_method" };

  const method = rest[methodIndex].toUpperCase();
  const ip = methodIndex > 0 ? rest[methodIndex - 1] : "(unknown)";
  const path = rest[methodIndex + 1];
  if (!path) return { ok: false, reason: "missing_path" };

  const afterPath = rest.slice(methodIndex + 2);
  const status = toStatus(afterPath[0]);
  const statusTokenIsDash = afterPath[0] === "-";
  const durationToken = status === null && !statusTokenIsDash ? afterPath[0] : afterPath[1];
  const responseTimeMs = parseDuration(durationToken);

  const expectedTail = status === null && !statusTokenIsDash ? 1 : 2;
  const extraFieldCount = Math.max(0, afterPath.length - expectedTail);

  return {
    ok: true,
    format: "text",
    timestamp: timestamp.timestamp,
    timestampFormat: timestamp.format,
    ip,
    method,
    path,
    status,
    responseTimeMs,
    extraFieldCount,
    issues: [
      timestamp.format !== "iso" ? `timestamp_${timestamp.format}` : null,
      status === null ? "missing_status" : null,
      responseTimeMs === null ? "missing_response_time" : null,
      extraFieldCount > 0 ? "extra_fields" : null,
    ].filter(Boolean),
  };
}

function createStats() {
  return {
    totalLines: 0,
    blankLines: 0,
    parsedLines: 0,
    malformedLines: 0,
    malformedReasons: new Map(),
    formats: new Map(),
    anomalies: new Map(),
    methods: new Map(),
    statusClasses: new Map(),
    statuses: new Map(),
    clients: new Map(),
    endpoints: new Map(),
    slowest: [],
    firstTimestamp: null,
    lastTimestamp: null,
  };
}

function increment(map, key, by = 1) {
  map.set(key, (map.get(key) ?? 0) + by);
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function recordParsed(stats, parsed, lineNumber) {
  stats.parsedLines += 1;
  increment(stats.formats, parsed.format);
  increment(stats.methods, parsed.method);
  increment(stats.clients, parsed.ip);

  for (const issue of parsed.issues) increment(stats.anomalies, issue);

  const statusKey = parsed.status === null ? "missing" : String(parsed.status);
  increment(stats.statuses, statusKey);
  increment(stats.statusClasses, parsed.status === null ? "missing" : `${Math.floor(parsed.status / 100)}xx`);

  if (parsed.timestamp) {
    if (!stats.firstTimestamp || parsed.timestamp < stats.firstTimestamp) stats.firstTimestamp = parsed.timestamp;
    if (!stats.lastTimestamp || parsed.timestamp > stats.lastTimestamp) stats.lastTimestamp = parsed.timestamp;
  }

  const endpointKey = `${parsed.method} ${normalizePath(parsed.path)}`;
  const endpoint =
    stats.endpoints.get(endpointKey) ??
    {
      endpoint: endpointKey,
      requests: 0,
      errors: 0,
      missingStatus: 0,
      durations: [],
      maxMs: null,
    };

  endpoint.requests += 1;
  if (parsed.status === null) endpoint.missingStatus += 1;
  if (parsed.status !== null && parsed.status >= 400) endpoint.errors += 1;
  if (parsed.responseTimeMs !== null) {
    endpoint.durations.push(parsed.responseTimeMs);
    endpoint.maxMs = endpoint.maxMs === null ? parsed.responseTimeMs : Math.max(endpoint.maxMs, parsed.responseTimeMs);
    stats.slowest.push({
      line: lineNumber,
      method: parsed.method,
      path: parsed.path,
      status: parsed.status ?? "missing",
      responseTimeMs: parsed.responseTimeMs,
    });
    stats.slowest.sort((a, b) => b.responseTimeMs - a.responseTimeMs);
    stats.slowest.length = Math.min(stats.slowest.length, 10);
  }

  stats.endpoints.set(endpointKey, endpoint);
}

async function analyze(filePath) {
  const stats = createStats();
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    stats.totalLines += 1;
    const trimmed = line.trim();

    if (!trimmed) {
      stats.blankLines += 1;
      continue;
    }

    const parsed = trimmed.startsWith("{") ? parseJsonLine(trimmed) : parseTextLine(trimmed);
    if (!parsed || !parsed.ok) {
      stats.malformedLines += 1;
      increment(stats.malformedReasons, parsed?.reason ?? "unrecognized");
      continue;
    }

    recordParsed(stats, parsed, stats.totalLines);
  }

  return buildReport(stats);
}

function topEntries(map, limit = 10) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

function endpointSummaries(stats) {
  return [...stats.endpoints.values()]
    .map((endpoint) => {
      const totalDuration = endpoint.durations.reduce((sum, value) => sum + value, 0);
      return {
        endpoint: endpoint.endpoint,
        requests: endpoint.requests,
        errors: endpoint.errors,
        errorRate: endpoint.requests === 0 ? 0 : endpoint.errors / endpoint.requests,
        missingStatus: endpoint.missingStatus,
        avgMs: endpoint.durations.length === 0 ? null : totalDuration / endpoint.durations.length,
        p95Ms: percentile(endpoint.durations, 95),
        maxMs: endpoint.maxMs,
      };
    })
    .sort((a, b) => b.requests - a.requests || a.endpoint.localeCompare(b.endpoint));
}

function buildReport(stats) {
  const endpoints = endpointSummaries(stats);
  const parsedOrMalformed = stats.parsedLines + stats.malformedLines;

  return {
    generatedAt: new Date().toISOString(),
    lineHealth: {
      total: stats.totalLines,
      parsed: stats.parsedLines,
      malformed: stats.malformedLines,
      blank: stats.blankLines,
      parseRate: parsedOrMalformed === 0 ? 0 : stats.parsedLines / parsedOrMalformed,
    },
    timeRange: {
      first: stats.firstTimestamp ? stats.firstTimestamp.toISOString() : null,
      last: stats.lastTimestamp ? stats.lastTimestamp.toISOString() : null,
    },
    formats: Object.fromEntries(stats.formats),
    statusClasses: Object.fromEntries(stats.statusClasses),
    topStatuses: topEntries(stats.statuses, 8),
    topMethods: topEntries(stats.methods, 8),
    topClients: topEntries(stats.clients, 10),
    anomalies: topEntries(stats.anomalies, 10),
    malformedReasons: topEntries(stats.malformedReasons, 10),
    busiestEndpoints: endpoints.slice(0, 10),
    slowestEndpoints: [...endpoints]
      .filter((endpoint) => endpoint.p95Ms !== null)
      .sort((a, b) => b.p95Ms - a.p95Ms)
      .slice(0, 10),
    errorProneEndpoints: [...endpoints]
      .filter((endpoint) => endpoint.errors > 0)
      .sort((a, b) => b.errorRate - a.errorRate || b.errors - a.errors)
      .slice(0, 10),
    slowestRequests: stats.slowest,
  };
}

function formatMs(value) {
  return value === null || value === undefined ? "n/a" : `${value.toFixed(value >= 100 ? 0 : 1)}ms`;
}

function printTable(rows, columns) {
  if (rows.length === 0) {
    console.log("  none");
    return;
  }

  const widths = columns.map((column) =>
    Math.max(
      column.header.length,
      ...rows.map((row) => String(column.value(row)).length)
    )
  );
  console.log(`  ${columns.map((column, index) => column.header.padEnd(widths[index])).join("  ")}`);
  console.log(`  ${widths.map((width) => "-".repeat(width)).join("  ")}`);
  for (const row of rows) {
    console.log(`  ${columns.map((column, index) => String(column.value(row)).padEnd(widths[index])).join("  ")}`);
  }
}

function printReport(report) {
  const health = report.lineHealth;
  console.log("Log Analyzer Report");
  console.log("===================");
  console.log(`Lines: ${health.total} total, ${health.parsed} parsed, ${health.malformed} malformed, ${health.blank} blank`);
  console.log(`Parse rate: ${(health.parseRate * 100).toFixed(1)}%`);
  console.log(`Time range: ${report.timeRange.first ?? "n/a"} to ${report.timeRange.last ?? "n/a"}`);
  console.log("");

  console.log("Formats and Status Classes");
  console.log(`  formats: ${JSON.stringify(report.formats)}`);
  console.log(`  status classes: ${JSON.stringify(report.statusClasses)}`);
  console.log("");

  console.log("Anomalies");
  printTable(report.anomalies, [
    { header: "issue", value: (row) => row.name },
    { header: "count", value: (row) => row.count },
  ]);
  console.log("");

  console.log("Malformed Lines");
  printTable(report.malformedReasons, [
    { header: "reason", value: (row) => row.name },
    { header: "count", value: (row) => row.count },
  ]);
  console.log("");

  console.log("Busiest Endpoints");
  printTable(report.busiestEndpoints, [
    { header: "endpoint", value: (row) => row.endpoint },
    { header: "req", value: (row) => row.requests },
    { header: "err", value: (row) => row.errors },
    { header: "avg", value: (row) => formatMs(row.avgMs) },
    { header: "p95", value: (row) => formatMs(row.p95Ms) },
  ]);
  console.log("");

  console.log("Slowest Endpoints by p95");
  printTable(report.slowestEndpoints, [
    { header: "endpoint", value: (row) => row.endpoint },
    { header: "req", value: (row) => row.requests },
    { header: "p95", value: (row) => formatMs(row.p95Ms) },
    { header: "max", value: (row) => formatMs(row.maxMs) },
  ]);
  console.log("");

  console.log("Error-Prone Endpoints");
  printTable(report.errorProneEndpoints, [
    { header: "endpoint", value: (row) => row.endpoint },
    { header: "errors", value: (row) => row.errors },
    { header: "errorRate", value: (row) => `${(row.errorRate * 100).toFixed(1)}%` },
  ]);
  console.log("");

  console.log("Slowest Requests");
  printTable(report.slowestRequests, [
    { header: "line", value: (row) => row.line },
    { header: "method", value: (row) => row.method },
    { header: "path", value: (row) => row.path },
    { header: "status", value: (row) => row.status },
    { header: "time", value: (row) => formatMs(row.responseTimeMs) },
  ]);
}

async function main() {
  const { filePath, json } = parseArgs(process.argv);
  if (!fs.existsSync(filePath)) {
    console.error(`Log file not found: ${filePath}`);
    process.exit(1);
  }

  const report = await analyze(filePath);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Failed to analyze log: ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  analyze,
  parseTextLine,
  parseJsonLine,
  normalizePath,
};
