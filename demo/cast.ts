/**
 * The CLI demo's renderer: scenes of real command output, laid out on a
 * fixed terminal, written as an asciicast v2 file and as an animated SVG
 * that a README can show inline. Pure: no process is run here
 * (demo/build.ts runs the commands). Typing and pauses are synthetic; the
 * output is whatever the commands printed.
 */

export interface Scene {
  /** Shown as a comment line before the command. */
  comment?: string;
  command: string;
  output: string;
  /** Pause after the output, for reading. */
  holdMs?: number;
}

export interface Layout {
  cols: number;
  rows: number;
}

export interface Chunk {
  t: number;
  text: string;
  cls?: 'prompt' | 'comment';
}

export interface Timeline {
  /** Every screen row ever written, in order, each revealed chunk by chunk. */
  lines: Chunk[][];
  /** [time, index of the top row]: when the view scrolls. */
  scroll: [number, number][];
  /** asciicast output events. */
  events: [number, string][];
  duration: number;
}

export const TIMING = { charMs: 22, chunkChars: 3, commentCharMs: 8, enterMs: 350, lineMs: 12, pageHoldMs: 2600, betweenMs: 700, endHoldMs: 4000 };

export function wrap(line: string, cols: number): string[] {
  const chars = [...line];
  if (!chars.length) return [''];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += cols) out.push(chars.slice(i, i + cols).join(''));
  return out;
}

const chunksOf = (s: string, n: number) => {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += n) out.push(chars.slice(i, i + n).join(''));
  return out;
};

export function timeline(scenes: Scene[], layout: Layout): Timeline {
  const T = TIMING;
  const lines: Chunk[][] = [];
  const scroll: [number, number][] = [];
  const events: [number, string][] = [];
  let t = 0;
  let top = 0;
  const row = (first: Chunk) => {
    lines.push([first]);
    if (lines.length - top > layout.rows) {
      top = lines.length - layout.rows;
      scroll.push([first.t, top]);
    }
  };
  const width = (r: Chunk[]) => r.reduce((n, c) => n + [...c.text].length, 0);
  // Typed text continues on the next row when it reaches the width, as a terminal wraps it.
  const type = (text: string, msPerChar: number, cls?: Chunk['cls']) => {
    for (const piece of chunksOf(text, T.chunkChars)) {
      t += [...piece].length * msPerChar;
      events.push([t, piece]);
      let rest = piece;
      while (rest) {
        const cur = lines[lines.length - 1]!;
        const room = layout.cols - width(cur);
        if (room <= 0) {
          row({ t, text: '' });
          continue;
        }
        const head = [...rest].slice(0, room).join('');
        cur.push({ t, text: head, ...(cls ? { cls } : {}) });
        rest = [...rest].slice(room).join('');
      }
    }
  };
  const prompt = () => {
    row({ t, text: '$ ', cls: 'prompt' });
    events.push([t, '$ ']);
  };
  const enter = (ms: number) => {
    t += ms;
    events.push([t, '\r\n']);
  };

  for (const sc of scenes) {
    if (sc.comment) {
      prompt();
      type(`# ${sc.comment}`, T.commentCharMs, 'comment');
      enter(T.enterMs / 2);
    }
    prompt();
    type(sc.command, T.charMs);
    enter(T.enterMs);
    const out = sc.output.replace(/\n$/, '');
    let emitted = 0;
    if (out) {
      const srcLines = out.split('\n');
      srcLines.forEach((line, i) => {
        const pieces = wrap(line, layout.cols);
        pieces.forEach((piece, j) => {
          t += T.lineMs;
          if (j === 0) events.push([t, line + '\r\n']);
          row({ t, text: piece });
          emitted++;
          const more = i < srcLines.length - 1 || j < pieces.length - 1;
          if (more && emitted % (layout.rows - 1) === 0) t += T.pageHoldMs;
        });
      });
    }
    t += sc.holdMs ?? 0;
    t += T.betweenMs;
  }
  t += T.endHoldMs;
  return { lines, scroll, events, duration: t };
}

export function castFile(tl: Timeline, layout: Layout, title: string): string {
  const head = { version: 2, width: layout.cols, height: layout.rows, title, env: { TERM: 'xterm-256color', SHELL: '/bin/sh' } };
  return [JSON.stringify(head), ...tl.events.map(([t, s]) => JSON.stringify([Math.round(t) / 1000, 'o', s]))].join('\n') + '\n';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function svg(tl: Timeline, layout: Layout, title: string): string {
  const cw = 7.8;
  const lh = 17;
  const pad = 14;
  const bar = 28;
  const W = Math.ceil(layout.cols * cw + 2 * pad);
  const H = Math.ceil(layout.rows * lh + 2 * pad + bar);
  const D = `${(tl.duration / 1000).toFixed(2)}s`;
  const pct = (t: number) => ((t / tl.duration) * 100).toFixed(3);
  const css: string[] = [
    'text{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;white-space:pre;fill:#d4d4d4}',
    '.p{fill:#7ee787}.c{fill:#8b949e}.t{fill:#8b949e;font-size:12px}',
  ];
  let n = 0;
  const body: string[] = [];
  tl.lines.forEach((line, i) => {
    const y = pad + bar + (i + 1) * lh - 4;
    const spans = line.map((c) => {
      const classes = [c.cls === 'prompt' ? 'p' : c.cls === 'comment' ? 'c' : ''];
      if (c.t > 0) {
        const k = `k${n++}`;
        css.push(`.${k}{animation:${k} ${D} step-end infinite}@keyframes ${k}{0%{opacity:0}${pct(c.t)}%{opacity:1}}`);
        classes.push(k);
      }
      const cls = classes.filter(Boolean).join(' ');
      return `<tspan${cls ? ` class="${cls}"` : ''}>${esc(c.text)}</tspan>`;
    });
    body.push(`<text x="${pad}" y="${y}">${spans.join('')}</text>`);
  });
  if (tl.scroll.length) {
    const frames = ['0%{transform:translateY(0px)}', ...tl.scroll.map(([t, top]) => `${pct(t)}%{transform:translateY(${-top * lh}px)}`)];
    css.push(`.s{animation:sc ${D} step-end infinite}@keyframes sc{${frames.join('')}}`);
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">`,
    `<title>${esc(title)}</title>`,
    `<style>${css.join('')}</style>`,
    `<rect width="${W}" height="${H}" rx="8" fill="#0d1117"/>`,
    `<circle cx="${pad + 6}" cy="${bar / 2 + 2}" r="5" fill="#ff5f57"/><circle cx="${pad + 24}" cy="${bar / 2 + 2}" r="5" fill="#febc2e"/><circle cx="${pad + 42}" cy="${bar / 2 + 2}" r="5" fill="#28c840"/>`,
    `<text class="t" x="${W / 2}" y="${bar / 2 + 6}" text-anchor="middle">${esc(title)}</text>`,
    `<clipPath id="screen"><rect x="0" y="${pad + bar - 4}" width="${W}" height="${layout.rows * lh + 8}"/></clipPath>`,
    `<g clip-path="url(#screen)"><g class="s">${body.join('')}</g></g>`,
    '</svg>',
  ].join('\n') + '\n';
}
