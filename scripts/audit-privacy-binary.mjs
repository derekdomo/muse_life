// L0.4 tracked-binary privacy audit.
//
// Read-only companion to audit-privacy-tree.mjs, which counted binary
// files without inspecting them. This scanner inspects every
// git-tracked binary file in two value-free ways:
//   1. Printable ASCII and UTF-16LE strings are checked against the
//      same identifier / secret shapes as the text audit.
//   2. Image metadata containers are inventoried by kind, offset and
//      byte length only (JPEG APP1/comment, PNG text/EXIF/time
//      chunks, WebP EXIF/XMP chunks).
// Matched values and metadata contents are never printed, returned,
// or written to evidence. A shape scan of embedded strings cannot
// prove that image pixels or non-string metadata carry no personal
// information, and historical file contents are not inspected (only
// author/committer identity emails are read, as in the text audit).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERNS, classify, readCommitIdentityEmails } from './audit-privacy-tree.mjs';

export function isBinary(data) {
  return data.subarray(0, 8192).includes(0);
}

export function extractStrings(data) {
  const latin1 = data.toString('latin1');
  const strings = [];
  for (const match of latin1.matchAll(/[\x20-\x7e]{8,}/g)) {
    strings.push({ text: match[0], offset: match.index, encoding: 'ascii', bytesPerChar: 1 });
  }
  for (const match of latin1.matchAll(/(?:[\x20-\x7e]\x00){8,}/g)) {
    strings.push({
      text: match[0].replace(/\x00/g, ''),
      offset: match.index,
      encoding: 'utf16le',
      bytesPerChar: 2,
    });
  }
  return strings;
}

// A UUID whose own embedded string names C2PA is a content-provenance
// asset identifier, classified by that context word (not by platform
// lookup), mirroring the text audit's build/inspection UUID rule.
export function classifyBinary(args) {
  if (args.category === 'uuid' && /c2pa/i.test(args.context)) return 'content_provenance_identifier';
  return classify(args);
}

export function scanBinaryStrings(file, data, commitEmail) {
  const findings = [];
  for (const entry of extractStrings(data)) {
    for (const [category, pattern] of Object.entries(PATTERNS)) {
      pattern.lastIndex = 0;
      for (const match of entry.text.matchAll(pattern)) {
        const context = entry.text.slice(
          Math.max(0, match.index - 160),
          match.index + match[0].length + 160,
        );
        findings.push({
          category,
          file,
          offset: entry.offset + match.index * entry.bytesPerChar,
          encoding: entry.encoding,
          classification: classifyBinary({ category, file, value: match[0], context, commitEmail }),
        });
      }
    }
  }
  return findings;
}

export function imageMetadata(file, data) {
  const segments = [];
  const add = (kind, offset, byteLength) => segments.push({ file, kind, offset, byteLength });
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= data.length && data[i] === 0xff) {
      const marker = data[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const length = data.readUInt16BE(i + 2);
      if (length < 2 || i + 2 + length > data.length) break;
      if (marker === 0xe1) {
        const header = data.subarray(i + 4, i + 10).toString('latin1');
        add(header.startsWith('Exif') ? 'jpeg_exif' : 'jpeg_app1_other', i, 2 + length);
      } else if (marker === 0xfe) {
        add('jpeg_comment', i, 2 + length);
      } else if (marker === 0xda) {
        break;
      }
      i += 2 + length;
    }
  } else if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    let i = 8;
    while (i + 8 <= data.length) {
      const length = data.readUInt32BE(i);
      const type = data.subarray(i + 4, i + 8).toString('latin1');
      if (i + 12 + length > data.length) break;
      if (['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME', 'caBX'].includes(type)) add(`png_${type}`, i, 12 + length);
      i += 12 + length;
    }
  } else if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') {
    let i = 12;
    while (i + 8 <= data.length) {
      const type = data.subarray(i, i + 4).toString('latin1').trim();
      const length = data.readUInt32LE(i + 4);
      if (i + 8 + length > data.length) break;
      if (['EXIF', 'XMP'].includes(type)) add(`webp_${type.toLowerCase()}`, i, 8 + length);
      i += 8 + length + (length % 2);
    }
  }
  return segments;
}

function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args[outIndex + 1] : null;
  const reportOnly = args.includes('--report-only');
  const labelIndex = args.indexOf('--run-label');
  const runLabel = labelIndex >= 0 ? args[labelIndex + 1] : null;
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const head = git('rev-parse', 'HEAD').trim();
  const commitEmail = readCommitIdentityEmails(git);
  const files = git('ls-files', '-z').split('\0').filter(Boolean);
  const findings = [];
  const metadataSegments = [];
  const binaryByExtension = {};
  let binaryFiles = 0;
  let stringsScanned = 0;
  for (const file of files) {
    const data = readFileSync(file);
    if (!isBinary(data)) continue;
    binaryFiles++;
    const extension = file.includes('.') ? file.slice(file.lastIndexOf('.')).toLowerCase() : '(none)';
    binaryByExtension[extension] = (binaryByExtension[extension] || 0) + 1;
    stringsScanned += extractStrings(data).length;
    findings.push(...scanBinaryStrings(file, data, commitEmail));
    metadataSegments.push(...imageMetadata(file, data));
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset || a.category.localeCompare(b.category));
  metadataSegments.sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset);
  const countBy = (rows, key) => rows.reduce((acc, row) => ((acc[row[key]] = (acc[row[key]] || 0) + 1), acc), {});
  const failures = findings.filter((f) => ['hard_failure', 'unreviewed'].includes(f.classification));
  const ownerDecision = findings.filter((f) => f.classification === 'local_absolute_path_needs_owner_decision');
  const evidence = {
    requirement: 'L0.4',
    runLabel,
    baselineHead: head,
    scope: 'git-tracked binary files at baseline; printable ASCII and UTF-16LE strings shape-scanned; image metadata containers inventoried by kind/offset/length; historical file contents not inspected; history author/committer identity emails read only to classify commit identity',
    valuesRecorded: false,
    trackedFiles: files.length,
    binaryFiles,
    binaryByExtension,
    stringsScanned,
    countsByCategory: countBy(findings, 'category'),
    countsByClassification: countBy(findings, 'classification'),
    failureCount: failures.length,
    ownerDecisionCount: ownerDecision.length,
    findings,
    metadataCountsByKind: countBy(metadataSegments, 'kind'),
    metadataSegments,
    limitations: [
      'Shape scanner only: embedded strings without a known identifier shape are not semantically reviewed.',
      'Image pixels are not inspected; metadata contents are inventoried, never read into evidence.',
      'Compressed or encoded payloads inside binaries are not decoded.',
      'Historical file contents are not scanned and history is not rewritten; only author/committer identity emails are read, so an author identity already in commit metadata classifies as commit_identity while any other email stays unreviewed.',
    ],
  };
  if (out) writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n');
  console.log(
    `L0.4 privacy binary audit: ${binaryFiles} binary of ${files.length} tracked, ${stringsScanned} strings, ` +
    `${findings.length} shape findings, ${failures.length} failures, ${ownerDecision.length} owner-decision, ` +
    `${metadataSegments.length} metadata segments. Values not printed.`,
  );
  if (!reportOnly && (failures.length || ownerDecision.length)) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
