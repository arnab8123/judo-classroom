import { useEffect, useRef, useState, type RefObject } from 'react';
import { FileText, ShieldCheck } from 'lucide-react';
import { deleteNote, getNotes, saveNote, type PersonalNote, type RoomSession } from '../api';

type Draft = PersonalNote & { isNew: boolean };
type SaveStatus = 'loading' | 'saved' | 'saving' | 'unsaved' | 'error';

const inFlight = new Map<string, { draft: Draft; promise: Promise<PersonalNote> }>();
const memoryDrafts = new Map<string, Draft>();

function createNoteId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function listDrafts(prefix: string) {
  const drafts = new Map<string, Draft>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const draft = JSON.parse(localStorage.getItem(key) || 'null') as Draft | null;
      if (draft?.id && typeof draft.content === 'string' && typeof draft.title === 'string') drafts.set(draft.id, draft);
    }
  } catch { /* Private browsing or a full storage area can prevent local recovery. */ }
  for (const [key, draft] of memoryDrafts) {
    if (key.startsWith(prefix)) drafts.set(draft.id, draft);
  }
  return drafts;
}

function rememberDraft(key: string, draft: Draft) {
  memoryDrafts.set(key, draft);
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch { return false; }
}

function forgetDraft(key: string, draft: Draft) {
  if (memoryDrafts.get(key) === draft) memoryDrafts.delete(key);
  try {
    if (localStorage.getItem(key) === JSON.stringify(draft)) localStorage.removeItem(key);
  } catch { /* In-memory recovery is still available until the tab closes. */ }
}

function uploadDraft(key: string, draft: Draft, token: string) {
  const prior = inFlight.get(key);
  if (prior && JSON.stringify(prior.draft) === JSON.stringify(draft)) return prior.promise;

  const send = () => saveNote({
    ...(draft.isNew ? { draftId: draft.id } : { id: draft.id }),
    title: draft.title,
    content: draft.content,
  }, token);
  const save = prior ? prior.promise.then(send, send) : send();
  const promise = save.then(({ note }) => {
    forgetDraft(key, draft);
    return note;
  }).finally(() => {
    if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
  });
  inFlight.set(key, { draft, promise });
  return promise;
}

export default function NotesPanel({ session, flushRef }: {
  session: RoomSession;
  flushRef: RefObject<(() => Promise<void>) | null>;
}) {
  const prefix = `judo:note-draft:${session.notesOwnerId}:`;
  const defaultTitle = `${session.room.language} class notes`;
  const [drafts] = useState(() => listDrafts(prefix));
  const timers = useRef(new Map<string, number>());
  const mounted = useRef(false);
  const [notes, setNotes] = useState<PersonalNote[]>([]);
  const [activeId, setActiveId] = useState('');
  const active = useRef('');
  const [title, setTitle] = useState(defaultTitle);
  const [content, setContent] = useState('');
  const [status, setStatus] = useState<SaveStatus>('loading');
  const [filter, setFilter] = useState('');
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [deleting, setDeleting] = useState(false);

  function select(note?: PersonalNote) {
    active.current = note?.id || '';
    setActiveId(active.current);
    setTitle(note?.title ?? defaultTitle);
    setContent(note?.content ?? '');
    setStatus(note && drafts.has(note.id) ? 'unsaved' : 'saved');
  }

  async function flush(id: string) {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    const draft = drafts.get(id);
    if (!draft) return;
    if (mounted.current && active.current === id) setStatus('saving');
    try {
      const note = await uploadDraft(prefix + id, draft, session.sessionToken);
      if (drafts.get(id) !== draft) return;
      drafts.delete(id);
      if (mounted.current) {
        setNotes((list) => [note, ...list.filter((item) => item.id !== id)]);
        if (active.current === id) setStatus('saved');
      }
    } catch {
      if (mounted.current && active.current === id && drafts.get(id) === draft) setStatus('error');
    }
  }

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    const savedDrafts = Array.from(drafts.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (savedDrafts.length) { setNotes(savedDrafts); select(savedDrafts[0]); }
    getNotes(session.sessionToken).then(({ notes: loaded }) => {
      if (cancelled) return;
      setNotes((list) => {
        const merged = new Map(loaded.map((note) => [note.id, note]));
        for (const note of list) merged.set(note.id, note);
        return Array.from(merged.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      if (!savedDrafts.length && !active.current) select(loaded[0]);
    }).catch(() => {
      if (!cancelled) {
        setLoadError(true);
        if (!active.current) setStatus('saved');
      }
    });
    const flushAll = async () => {
      await Promise.all(Array.from(drafts.keys(), (id) => flush(id)));
    };
    const saveOnExit = () => { void flushAll(); };
    flushRef.current = flushAll;
    window.addEventListener('pagehide', saveOnExit);
    window.addEventListener('online', saveOnExit);
    if (savedDrafts.length) void flushAll();

    return () => {
      mounted.current = false;
      cancelled = true;
      if (flushRef.current === flushAll) flushRef.current = null;
      window.removeEventListener('pagehide', saveOnExit);
      window.removeEventListener('online', saveOnExit);
      void flushAll();
    };
  }, [prefix, session.sessionToken, flushRef]);

  function update(nextTitle: string, nextContent: string) {
    const id = active.current || createNoteId();
    const existing = drafts.get(id);
    const draft: Draft = {
      id, title: nextTitle, content: nextContent,
      updatedAt: new Date().toISOString(),
      isNew: existing?.isNew ?? !active.current,
    };
    active.current = id;
    setActiveId(id);
    setTitle(nextTitle);
    setContent(nextContent);
    setStorageAvailable(rememberDraft(prefix + id, draft));
    drafts.set(id, draft);
    setNotes((list) => [draft, ...list.filter((note) => note.id !== id)]);
    setStatus('unsaved');
    window.clearTimeout(timers.current.get(id));
    timers.current.set(id, window.setTimeout(() => { void flush(id); }, 900));
  }

  function switchNote(note?: PersonalNote) {
    void flush(active.current);
    select(note);
  }

  async function removeNote() {
    const id = active.current;
    if (!id || !window.confirm('Delete this private note permanently?')) return;
    setDeleting(true);
    try {
      await flush(id);
      if (drafts.has(id)) throw new Error('The note could not be synced.');
      await deleteNote(id, session.sessionToken);
      const remaining = notes.filter((note) => note.id !== id);
      setNotes(remaining);
      select(remaining[0]);
    } catch {
      setStatus('error');
    } finally {
      setDeleting(false);
    }
  }

  function download(format: 'txt' | 'md') {
    const blob = new Blob([format === 'md' ? `# ${title}\n\n${content}` : `${title}\n\n${content}`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'class-notes'}.${format}`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const statusText = {
    loading: 'Loading notes…', saving: 'Saving…', saved: 'Saved privately',
    unsaved: storageAvailable ? 'Draft saved on this device' : 'Unsaved changes',
    error: storageAvailable && drafts.has(activeId) ? 'Sync failed · Draft kept on this device' : 'Could not save or delete the note',
  }[status];
  const filteredNotes = notes.filter((note) => `${note.title} ${note.content}`.toLowerCase().includes(filter.toLowerCase()));
  const editingDisabled = status === 'loading' || deleting;

  return (
    <div className="notes-panel-content">
      <div className="notes-privacy-line"><ShieldCheck size={15} /> <span>Private notes and unsynced drafts are kept under your identity on this device.</span></div>
      {loadError && <p role="status">Could not load your saved notes. You can still write a new note.</p>}
      <div className="notes-toolbar">
        <span role="status" className={`note-save-status note-${status}`}><span className="save-dot" />{statusText}</span>
        {status === 'error' && drafts.has(activeId) && <button className="button button-quiet button-xs" onClick={() => void flush(activeId)}>Retry sync</button>}
        <button className="button button-quiet button-xs" disabled={editingDisabled} onClick={() => switchNote()}>+ New note</button>
      </div>
      {notes.length > 0 && (
        <>
          {notes.length > 1 && <input className="note-search" aria-label="Search my notes" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Search my notes…" />}
          <div className="notes-history-list">
            {filteredNotes.slice(0, 5).map((note) => (
              <button className={`note-history-item ${activeId === note.id ? 'note-history-active' : ''}`} key={note.id} disabled={editingDisabled} onClick={() => switchNote(note)}>
                <FileText size={14} /><span>{note.title || 'Class notes'}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="note-editor">
        <input className="note-title-input" aria-label="Note title" value={title} onChange={(event) => update(event.target.value, content)} placeholder="Note title" maxLength={120} disabled={editingDisabled} />
        <div className="note-format-row">
          <span>PERSONAL NOTEBOOK</span>
          <div>
            <button disabled={editingDisabled} onClick={() => update(title, content ? `${content}\n- ` : '- ')} title="Add bullet list">• List</button>
            <button disabled={editingDisabled} onClick={() => update(title, content ? `${content}\n## ` : '## ')} title="Add heading">H</button>
          </div>
        </div>
        <textarea className="note-editor-textarea" aria-label="Note content" value={content} onChange={(event) => update(title, event.target.value)} maxLength={100000} disabled={editingDisabled} placeholder="Vocabulary, useful phrases, grammar notes…" />
        <div className="note-export-row"><button onClick={() => download('txt')}>Download .TXT</button><button onClick={() => download('md')}>Download .MD</button></div>
      </div>
      {activeId && <button className="button button-danger-quiet button-wide delete-note-button" disabled={editingDisabled} onClick={() => void removeNote()}>Delete this note</button>}
      <p className="note-recovery-hint">Guest notes are tied to this browser. Download a copy to keep them on another device.</p>
    </div>
  );
}
