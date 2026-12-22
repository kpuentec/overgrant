import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Builds the trace viewer: one static HTML file holding the page, its
 * stylesheet, one inline script, and the sample sessions as data.
 *
 * The script is the CLI's compiled modules (dist/src), linked here rather
 * than by a bundler (the project has none and adds none). The linker is
 * small because it refuses what it does not handle: any import that is
 * not a relative path into the shared source is an error, and that is
 * the guarantee that nothing in the page reaches a Node built-in, or any
 * module that does. Each module becomes a function scope; its imports are
 * read from the modules before it, in dependency order.
 *
 * The page's Content-Security-Policy allows exactly this script and this
 * stylesheet, by hash, and no connection, image, font, frame or form
 * target of any kind.
 *
 *   npm run viewer    builds, then writes viewer/overgrant-viewer.html
 */

export const VIEWER_FILE = 'viewer/overgrant-viewer.html';

/** The examples, from the scored corpus. The first is the one shown on load. */
export const SAMPLE_CASES = ['headline-2-of-18', 'never-offered-tool', 'tools-added-mid-stream'];

const PROVENANCE: Record<string, string> = {
  real: 'a real recording through the real server; the files and values in it are invented',
  'synthetic-real-surface': 'synthetic: a test server serving a tools/list captured from the real server, so that the change could be staged',
};

const here = dirname(fileURLToPath(import.meta.url));
/** dist/viewer -> the repository. */
const repo = resolve(here, '..', '..');
/** dist/viewer -> dist/src, the compiled shared source. */
const sharedRoot = resolve(here, '..', 'src');

const IMPORT_NAMED = /^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm;
const EXPORT_FROM = /^export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm;
const EXPORT_LIST = /^export\s*\{([^}]*)\};?[ \t]*$/gm;
const EXPORT_DECL = /^export\s+((?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*))/gm;
const UNSUPPORTED: [RegExp, string][] = [
  [/^\s*import\s*[^{\s]/m, 'a default, namespace or side-effect import'],
  [/^\s*export\s+default\b/m, 'a default export'],
  [/^\s*export\s*\*/m, 'export *'],
  [/\bimport\.meta\b/, 'import.meta'],
  [/\bimport\s*\(/, 'a dynamic import'],
  [/\brequire\s*\(/, 'require'],
];

interface Spec {
  local: string;
  remote: string;
}

function specs(list: string): Spec[] {
  return list
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(x);
      if (!m) throw new Error(`viewer linker: cannot read import or export specifier "${x}"`);
      return { remote: m[1]!, local: m[2] ?? m[1]! };
    });
}

function dependencies(file: string, src: string): string[] {
  const out: string[] = [];
  for (const re of [IMPORT_NAMED, EXPORT_FROM]) {
    for (const m of src.matchAll(re)) {
      const spec = m[2]!;
      if (!spec.startsWith('./') && !spec.startsWith('../')) throw new Error(`viewer linker: ${file} imports ${spec}; the viewer may import only shared source`);
      const dep = resolve(dirname(file), spec);
      if (!dep.startsWith(sharedRoot + '/')) throw new Error(`viewer linker: ${file} imports ${spec}, outside the shared source`);
      out.push(dep);
    }
  }
  return out;
}

/** Link an ES module and everything it imports into one classic script body. The entry's exports are the value of the last module variable, returned as `entry`. */
export function linkModules(entry: string): string {
  const order: string[] = [];
  const names = new Map<string, string>();
  const sources = new Map<string, string>();
  const visiting = new Set<string>();
  const visit = (file: string, chain: string[]) => {
    if (names.has(file)) return;
    if (visiting.has(file)) throw new Error(`viewer linker: import cycle ${[...chain, file].join(' -> ')}`);
    visiting.add(file);
    const src = readFileSync(file, 'utf8').replace(/^\/\/# sourceMappingURL=.*$/m, '');
    for (const [re, what] of UNSUPPORTED) if (re.test(src.replace(IMPORT_NAMED, ''))) throw new Error(`viewer linker: ${file} uses ${what}`);
    sources.set(file, src);
    for (const dep of dependencies(file, src)) visit(dep, [...chain, file]);
    visiting.delete(file);
    names.set(file, `__og${names.size}`);
    order.push(file);
  };
  visit(resolve(entry), []);

  const parts = order.map((file) => {
    const v = names.get(file)!;
    const exported: string[] = [];
    const from = (spec: string) => names.get(resolve(dirname(file), spec))!;
    let body = sources.get(file)!;
    body = body.replace(IMPORT_NAMED, (_m, list: string, spec: string) => {
      const s = specs(list);
      return s.length ? `const { ${s.map((x) => (x.local === x.remote ? x.local : `${x.remote}: ${x.local}`)).join(', ')} } = ${from(spec)};` : '';
    });
    body = body.replace(EXPORT_FROM, (_m, list: string, spec: string) => {
      for (const x of specs(list)) exported.push(`${x.local}: ${from(spec)}.${x.remote}`);
      return '';
    });
    body = body.replace(EXPORT_LIST, (_m, list: string) => {
      for (const x of specs(list)) exported.push(x.local === x.remote ? x.local : `${x.local}: ${x.remote}`);
      return '';
    });
    body = body.replace(EXPORT_DECL, (_m, decl: string, name: string) => {
      exported.push(name);
      return decl;
    });
    if (/^\s*(import|export)\b/m.test(body)) throw new Error(`viewer linker: ${file} has an import or export the linker did not handle`);
    const rel = file.slice(sharedRoot.length + 1);
    return `// ---- ${rel}\nconst ${v} = (() => {\n${body.trim()}\nreturn { ${exported.join(', ')} };\n})();`;
  });
  return `${parts.join('\n')}\nconst entry = ${names.get(resolve(entry))};`;
}

interface Sample {
  id: string;
  title: string;
  description: string;
  files: { name: string; text: string }[];
}

function samples(): Sample[] {
  return SAMPLE_CASES.map((id) => {
    const dir = join(repo, 'corpus', 'cases', id);
    const meta = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')) as { description: string; provenance: string };
    const provenance = PROVENANCE[meta.provenance];
    if (!provenance) throw new Error(`viewer build: sample ${id} has provenance ${meta.provenance}, which the page cannot describe`);
    const files = readdirSync(join(dir, 'sessions'))
      .filter((f) => /^\d+\.jsonl$/.test(f))
      .sort()
      .map((f) => ({ name: f, text: readFileSync(join(dir, 'sessions', f), 'utf8') }));
    return { id, title: id, description: `${meta.description} Provenance: ${provenance}.`, files };
  });
}

/** JSON that is safe inside a script element. */
const scriptJson = (x: unknown) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('base64');

const CSS = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1a1a1a; --muted: #5c5c5c; --line: #d4d4d4; --panel: #f4f4f4;
  --used: #1d5fb4; --unused-fill: #ffffff; --unused-line: #8a8a8a; --bad: #a3190f; --warn: #7a5300; --ok: #1d6b2f; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #141414; --fg: #e8e8e8; --muted: #a3a3a3; --line: #3a3a3a; --panel: #1e1e1e;
    --used: #6ea8ff; --unused-fill: #141414; --unused-line: #8a8a8a; --bad: #ff8a80; --warn: #e0b45c; --ok: #7fcf8f; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
code { font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
.page { max-width: 1100px; margin: 0 auto; padding: 16px 24px 48px; }
.drop { min-height: 100vh; }
.drop.over { outline: 3px dashed var(--used); outline-offset: -8px; }
h1 { font-size: 20px; margin: 8px 0 0; }
h2 { font-size: 18px; margin: 32px 0 8px; border-top: 2px solid var(--fg); padding-top: 16px; }
h3 { font-size: 16px; margin: 28px 0 8px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
h4 { font-size: 14px; margin: 16px 0 6px; font-weight: 600; }
.tagline { margin: 2px 0 12px; color: var(--muted); }
.privacy { border: 2px solid var(--fg); padding: 10px 14px; margin: 12px 0; background: var(--panel); }
.privacy p { margin: 4px 0; }
.input { border: 1px solid var(--line); padding: 8px 14px; margin: 12px 0; }
.input p { margin: 6px 0; }
button { font: inherit; font-size: 13px; padding: 2px 10px; margin: 2px 4px 2px 0; border: 1px solid var(--line); background: var(--panel); color: var(--fg); cursor: pointer; }
button:hover { border-color: var(--fg); }
.source { color: var(--muted); margin: 20px 0 4px; }
.notice { border-left: 4px solid var(--warn); padding: 4px 12px; margin: 12px 0; background: var(--panel); }
.notice.bad { border-color: var(--bad); }
.hero { margin: 16px 0 8px; padding: 20px 0 12px; border-bottom: 2px solid var(--fg); }
.counts { display: flex; gap: 48px; align-items: baseline; margin-bottom: 14px; }
.count .num { font-size: 72px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
.count .lbl { font-size: 22px; margin-left: 10px; color: var(--muted); }
.count.used .num { color: var(--used); }
.cells { display: block; max-width: 100%; height: auto; margin: 4px 0 12px; }
.c-used { fill: var(--used); }
.c-unused { fill: var(--unused-fill); stroke: var(--unused-line); stroke-width: 1.5; }
.gap { font-size: 20px; margin: 6px 0; }
.alarm { font-size: 17px; color: var(--bad); font-weight: 600; margin: 6px 0; }
.fine { font-size: 13px; color: var(--muted); }
.muted { color: var(--muted); }
.bad { color: var(--bad); }
.warn { color: var(--warn); }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 16px; margin: 0; }
dt { color: var(--muted); }
dd { margin: 0; }
table { border-collapse: collapse; width: 100%; margin: 6px 0; font-size: 14px; }
th, td { text-align: left; vertical-align: top; padding: 5px 8px; border-bottom: 1px solid var(--line); }
th { font-weight: 600; font-size: 13px; color: var(--muted); }
.level, .rank, .grade, .kind { display: inline-block; font-size: 12px; padding: 0 6px; border: 1px solid currentColor; white-space: nowrap; }
.level-high, .grade-rug-pull-signal, .kind-unrelated { color: var(--bad); }
.level-medium, .kind-near-miss, .kind-vanished { color: var(--warn); }
.level-unknown, .level-low, .grade-update { color: var(--muted); }
.rank-settled { color: var(--ok); }
.rank-mixed { color: var(--warn); }
.rank-all-new { color: var(--bad); }
.rank-unrated { color: var(--muted); }
.claim { font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: nowrap; }
.claim.defaulted { color: var(--muted); }
.tool { margin: 4px 0 12px; }
.tool-row td { background: var(--panel); }
.alt { font-size: 13px; margin-top: 3px; }
.policy td:first-child { white-space: nowrap; }
footer { margin-top: 48px; border-top: 1px solid var(--line); }
`.trim();

export function buildViewer(): string {
  const version = (JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { version: string }).version;
  const linked = linkModules(join(sharedRoot, 'viewer', 'app.js'));
  const script = `\n"use strict";\n(() => {\nconst OG_SAMPLES = ${scriptJson(samples())};\n${linked}\nentry.start(document, OG_SAMPLES);\n})();\n`;
  if (/<\/script|<!--/i.test(script)) throw new Error('viewer build: the script contains a sequence that would end the script element');
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${sha256(script)}'`,
    `style-src 'sha256-${sha256(CSS)}'`,
    "img-src 'none'",
    "font-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>overgrant trace viewer</title>
<style>${CSS}</style>
</head>
<body>
<div id="og-drop" class="drop">
<div class="page">
<header>
<h1>overgrant trace viewer</h1>
<p class="tagline">What an MCP server granted, against what the agent used, from overgrant session logs.</p>
<div class="privacy" role="note">
<p><strong>Your session files never leave this computer.</strong> This page is a single file with no server behind it. It reads the files you give it with your browser's File API and computes the report inside this tab. It makes no network request: nothing is uploaded, there are no analytics, and no script, font or stylesheet comes from anywhere else. Its Content-Security-Policy (default-src 'none', connect-src 'none') makes the browser refuse any request the page might attempt, and lets no script run but its own.</p>
<p>Session logs hold file paths, hostnames and whatever redaction missed. Treat the files, and anything you copy out of this page, accordingly.</p>
</div>
<div class="input">
<p><label for="og-file">Drop session files (.jsonl, from ~/.overgrant/sessions) anywhere on this page, or choose them:</label> <input type="file" id="og-file" multiple accept=".jsonl,.json,.txt"></p>
<p>Or show an example from overgrant's test corpus: <span id="og-samples"></span></p>
</div>
</header>
<main id="og-main"><noscript><p>This page computes the report with JavaScript, in this tab. With JavaScript off it can show nothing.</p></noscript></main>
<footer>
<p class="fine">overgrant ${version}. The report, status and policy on this page are computed by the CLI's own modules (report/parse, report/build, report/status, policy/derive), compiled from the same TypeScript, not reimplemented. The policy is derived, never enforced or written: this page cannot write anything.</p>
</footer>
</div>
</div>
<script>${script}</script>
</body>
</html>
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(join(repo, VIEWER_FILE), buildViewer());
  process.stdout.write(`wrote ${VIEWER_FILE}\n`);
}
