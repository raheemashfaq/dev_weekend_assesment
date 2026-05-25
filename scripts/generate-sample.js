#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PATHS = [
  "/api/users",
  "/api/users/12",
  "/api/users/47",
  "/api/login",
  "/api/orders",
  "/api/orders/9182",
  "/api/search?q=renewal",
  "/health",
  "/admin/reports",
];
const IPS = ["192.168.1.42", "10.0.0.7", "172.16.4.9", "203.0.113.21", "198.51.100.3"];
const USER_AGENTS = [
  "Mozilla/5.0 Assessment Browser",
  "curl/8.1.2",
  "Synthetic Health Check",
  "Mobile App 4.7",
];

function parseArgs(argv) {
  const args = argv.slice(2);
  const getValue = (name, fallback) => {
    const index = args.indexOf(name);
    return index === -1 ? fallback : args[index + 1];
  };

  return {
    lines: Number(getValue("--lines", "1000")),
    out: getValue("--out", path.join("tmp", "sample.log")),
    seed: Number(getValue("--seed", "42")),
  };
}

function createRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

function pick(random, values) {
  return values[Math.floor(random() * values.length)];
}

function statusFor(random, pathValue) {
  if (pathValue.includes("login") && random() < 0.25) return 401;
  if (pathValue.includes("admin") && random() < 0.35) return 403;
  if (random() < 0.06) return 500;
  if (random() < 0.08) return 404;
  return random() < 0.82 ? 200 : 201;
}

function durationFor(random, pathValue, status) {
  let base = pathValue.includes("reports") ? 650 : pathValue.includes("search") ? 260 : 85;
  if (status >= 500) base += 700;
  return Math.round(base + random() * 220);
}

function formatTimestamp(date, random) {
  const roll = random();
  if (roll < 0.72) return date.toISOString().replace(".000", "");
  if (roll < 0.82) {
    return `${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${String(date.getUTCDate()).padStart(2, "0")} ${date.toISOString().slice(11, 19)}`;
  }
  if (roll < 0.92) {
    return date.toUTCString().replace(/^\w{3}, /, "").replace(" GMT", "").replace(/ /, "-").replace(/ /, "-");
  }
  return String(Math.floor(date.getTime() / 1000));
}

function formatDuration(ms, random) {
  const roll = random();
  if (roll < 0.68) return `${ms}ms`;
  if (roll < 0.84) return `${(ms / 1000).toFixed(3)}s`;
  return String(ms);
}

function makeTextLine(random, date) {
  const method = pick(random, METHODS);
  const pathValue = pick(random, PATHS);
  const status = statusFor(random, pathValue);
  const timestamp = formatTimestamp(date, random);
  const duration = formatDuration(durationFor(random, pathValue, status), random);
  const statusValue = random() < 0.04 ? "-" : status;
  const line = `${timestamp} ${pick(random, IPS)} ${method} ${pathValue} ${statusValue} ${duration}`;

  if (random() < 0.12) {
    return `${line} "${pick(random, USER_AGENTS)}" "https://example.test/referrer with spaces"`;
  }

  return line;
}

function makeJsonLine(random, date) {
  const pathValue = pick(random, PATHS);
  const status = statusFor(random, pathValue);
  return JSON.stringify({
    timestamp: date.toISOString(),
    ip: pick(random, IPS),
    method: pick(random, METHODS),
    path: pathValue,
    status,
    responseTime: formatDuration(durationFor(random, pathValue, status), random),
    requestId: Math.floor(random() * 1_000_000),
  });
}

function makeMalformedLine(random) {
  return pick(random, [
    "",
    "partial write without enough fields",
    "Error: database timeout",
    "    at QueryRunner.run (query.js:41:13)",
    "2024-03-15T14:23:04Z GET",
    "{ this is not valid json",
  ]);
}

function main() {
  const options = parseArgs(process.argv);
  if (!Number.isFinite(options.lines) || options.lines < 1) {
    console.error("--lines must be a positive number");
    process.exit(1);
  }

  const random = createRandom(options.seed);
  const start = Date.UTC(2024, 2, 15, 14, 23, 1);
  const output = [];

  for (let index = 0; index < options.lines; index += 1) {
    const date = new Date(start + index * 1000);
    const roll = random();
    if (roll < 0.07) output.push(makeMalformedLine(random));
    else if (roll < 0.16) output.push(makeJsonLine(random, date));
    else output.push(makeTextLine(random, date));
  }

  fs.mkdirSync(path.dirname(options.out), { recursive: true });
  fs.writeFileSync(options.out, `${output.join("\n")}\n`);
  console.log(`Wrote ${options.lines} lines to ${options.out}`);
}

if (require.main === module) main();
