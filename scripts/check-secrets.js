'use strict';
// Deliberately narrow credential checks, not a claim of exhaustive secret detection.
const { execFileSync } = require('child_process');
const fs = require('fs');
const patterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:ghp_|github_pat_)[0-9A-Za-z_]{36,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxkeysib-[0-9a-f]{32,}\b/i,
  /\blive_[0-9A-Za-z]{30,}\b/,
  /"refresh_token"\s*:\s*"[^"]{20,}"/,
];
let failed = false;
const files = execFileSync('git', ['ls-files', '-z'], { encoding:'utf8' }).split('\0').filter(Boolean);
for (const file of files) {
  if (!fs.existsSync(file)) continue;
  const bytes = fs.readFileSync(file);
  if (bytes.includes(0)) continue;
  if (patterns.some(p => p.test(bytes.toString('utf8')))) {
    console.error('Potential credential in tracked file: ' + file); failed = true;
  }
}
if (process.argv.includes('--history')) {
  const history=execFileSync('git',['log','--all','-p','--format=','--no-ext-diff'], {encoding:'utf8',maxBuffer:128*1024*1024});
  // Never emit historical secret values, including in error logs.
  if(patterns.some(p=>p.test(history))) { console.error('Potential credential in Git history; inspect privately and rotate if confirmed.'); failed=true; }
}
if(failed) process.exitCode=1;
else console.log('No credentials matched the configured patterns.');
