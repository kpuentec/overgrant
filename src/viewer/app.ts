import { analyse, type InputFile } from './model.js';
import { esc, renderView } from './render.js';

/**
 * The page shell: the only module that touches the DOM. It reads files
 * the user drops or chooses with the File API (file.text(), which reads
 * from the local disk) and renders them. It has no other way in or out.
 *
 * The DOM surface it uses is declared here, minimally, rather than by
 * pulling the DOM library into a Node project's types. Tests drive it with
 * a fake document.
 */

export interface ViewerElement {
  innerHTML: string;
  textContent: string | null;
  files?: unknown;
  addEventListener(type: string, f: (e: unknown) => void): void;
  classList: { add(c: string): void; remove(c: string): void };
}

export interface ViewerDocument {
  getElementById(id: string): ViewerElement | null;
}

export interface Sample {
  id: string;
  title: string;
  description: string;
  files: InputFile[];
}

interface DroppedFile {
  name: string;
  text(): Promise<string>;
}

interface DragEventLike {
  preventDefault(): void;
  dataTransfer?: { files?: ArrayLike<DroppedFile>; dropEffect?: string } | null;
}

interface ClickEventLike {
  target?: { dataset?: { sample?: string } } | null;
}

async function read(list: ArrayLike<DroppedFile>): Promise<InputFile[]> {
  return Promise.all(Array.from(list).map(async (f) => ({ name: f.name, text: await f.text() })));
}

export function start(doc: ViewerDocument, samples: Sample[]): void {
  const el = (id: string): ViewerElement => {
    const e = doc.getElementById(id);
    if (!e) throw new Error(`page element #${id} is missing`);
    return e;
  };
  const main = el('og-main');
  const drop = el('og-drop');
  const picker = el('og-file');
  const list = el('og-samples');

  const show = (files: InputFile[], label: string, about?: string) => {
    try {
      main.innerHTML = renderView(analyse(files), label, about);
    } catch (e) {
      main.innerHTML = `<div class="notice bad"><p>These files could not be shown: ${esc(e instanceof Error ? e.message : String(e))}</p></div>`;
    }
  };
  const showSample = (s: Sample) => show(s.files, `the example ${s.title}`, s.description);
  const showDropped = (files: ArrayLike<DroppedFile> | undefined | null) => {
    if (!files || files.length === 0) return;
    read(files).then(
      (fs) => show(fs, fs.length === 1 ? `your file ${fs[0]!.name}` : `your ${fs.length} files`),
      (e: unknown) => {
        main.innerHTML = `<div class="notice bad"><p>The files could not be read: ${esc(e instanceof Error ? e.message : String(e))}</p></div>`;
      },
    );
  };

  list.innerHTML = samples.map((s) => `<button type="button" data-sample="${esc(s.id)}">${esc(s.title)}</button>`).join(' ');
  list.addEventListener('click', (e) => {
    const id = (e as ClickEventLike).target?.dataset?.sample;
    const s = samples.find((x) => x.id === id);
    if (s) showSample(s);
  });

  drop.addEventListener('dragover', (e) => {
    const d = e as DragEventLike;
    d.preventDefault();
    if (d.dataTransfer) d.dataTransfer.dropEffect = 'copy';
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    const d = e as DragEventLike;
    d.preventDefault();
    drop.classList.remove('over');
    showDropped(d.dataTransfer?.files);
  });
  picker.addEventListener('change', () => showDropped(picker.files as ArrayLike<DroppedFile> | undefined));

  if (samples[0]) showSample(samples[0]);
}
