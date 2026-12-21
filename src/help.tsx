import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, BookOpen, Check, CheckCircle2, Copy, Edit3, EyeOff, Inbox, Loader2, MessageSquareWarning, Plus, RotateCcw, Search, X } from "lucide-react";

// In-app Help & support centre. Articles come from the studio server (help/ plus the host's help-custom/ edits),
// so the host can fix confusing wording for everyone without a new app version.

export type HelpMeta = { id: string; title: string; category: string; audience: "everyone" | "host" | "guest"; summary: string; keywords: string; order: number; source: "built-in" | "custom" | "edited"; updated: number; hidden?: boolean; snippet?: string };
export type HelpArticle = HelpMeta & { body: string };
export type ReportContext = { roomId?: string; invite?: string; peerId?: string; token?: string } | null;
type Report = { id: number; created: number; name: string; role: string; category: string; message: string; details: string; status: "open" | "resolved"; note: string };
type View = { type: "home" } | { type: "article"; id: string } | { type: "edit"; id: string | null; draft: Partial<HelpArticle> } | { type: "reports" } | { type: "report"; category?: string };

const CATEGORIES = ["Getting started", "The studio, part by part", "Files and recordings", "How it works", "Troubleshooting", "For the host"];
const REPORT_TOPICS = ["Can’t hear someone", "Echo", "Sound quality", "Microphone or camera", "Joining", "Recording or files", "Video", "Other"];
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "article";

// ---------- Safe Markdown (a small subset; text is never inserted as HTML) ----------
function inline(text: string, go: (id: string) => void, key = ""): ReactNode[] {
  const out: ReactNode[] = []; const re = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\s][^*]*)\*)/g; let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[2]) out.push(<strong key={k}>{inline(m[2], go, k)}</strong>);
    else if (m[3]) out.push(<code key={k}>{m[3]}</code>);
    else if (m[4]) {
      const href = m[5];
      if (href.startsWith("#help/")) out.push(<a key={k} href={href} onClick={e => { e.preventDefault(); go(href.slice(6)); }}>{m[4]}</a>);
      else if (/^https?:\/\//.test(href)) out.push(<a key={k} href={href} target="_blank" rel="noopener noreferrer">{m[4]}</a>);
      else out.push(m[4]);
    } else if (m[6]) out.push(<em key={k}>{m[6]}</em>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
export function Markdown({ text, go }: { text: string; go: (id: string) => void }) {
  const blocks: ReactNode[] = []; const lines = text.replace(/\r\n/g, "\n").split("\n"); let i = 0, n = 0;
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
  while (i < lines.length) {
    const line = lines[i], k = `b${n++}`;
    if (!line.trim()) { i++; continue; }
    if (line.startsWith("```")) { const code: string[] = []; i++; while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]); i++; blocks.push(<pre key={k}><code>{code.join("\n")}</code></pre>); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { const level = h[1].length, content = inline(h[2], go, k); blocks.push(level === 1 ? <h2 key={k}>{content}</h2> : level === 2 ? <h3 key={k}>{content}</h3> : <h4 key={k}>{content}</h4>); i++; continue; }
    if (line.startsWith(">")) { const quote: string[] = []; while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, "")); blocks.push(<div className="help-tip" key={k}>{inline(quote.join(" "), go, k)}</div>); continue; }
    if (line.trim().startsWith("|") && lines[i + 1]?.trim().match(/^\|?[\s:|-]+\|?$/)) {
      const head = cells(line); i += 2; const rows: string[][] = []; while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      blocks.push(<div className="help-table" key={k}><table><thead><tr>{head.map((c, j) => <th key={j}>{inline(c, go, `${k}h${j}`)}</th>)}</tr></thead><tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j}>{inline(c, go, `${k}r${ri}${j}`)}</td>)}</tr>)}</tbody></table></div>); continue;
    }
    const bullet = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d+\./.test(line), items: { text: string; sub: string[] }[] = [];
      while (i < lines.length && bullet.test(lines[i])) {
        const [, indent, , content] = bullet.exec(lines[i])!;
        if (indent.length >= 2 && items.length) items[items.length - 1].sub.push(content); else items.push({ text: content, sub: [] }); i++;
      }
      const list = items.map((it, j) => <li key={j}>{inline(it.text, go, `${k}${j}`)}{it.sub.length > 0 && <ul>{it.sub.map((s, si) => <li key={si}>{inline(s, go, `${k}${j}s${si}`)}</li>)}</ul>}</li>);
      blocks.push(ordered ? <ol key={k}>{list}</ol> : <ul key={k}>{list}</ul>); continue;
    }
    const para: string[] = []; while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|>|\s*([-*]|\d+\.)\s|\|)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    blocks.push(<p key={k}>{inline(para.join(" "), go, k)}</p>);
  }
  return <div className="help-body">{blocks}</div>;
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

export default function HelpCenter({ start, onClose, isHost, reportContext, name, details, shareOrigin }: {
  start: string; onClose: () => void; isHost: boolean; reportContext: ReportContext; name: string; details: () => string; shareOrigin: string;
}) {
  const [view, setView] = useState<View>(start === "reports" && isHost ? { type: "reports" } : start === "report" ? { type: "report" } : start ? { type: "article", id: start } : { type: "home" });
  const [list, setList] = useState<HelpMeta[]>([]), [query, setQuery] = useState(""), [results, setResults] = useState<HelpMeta[] | null>(null), [error, setError] = useState<string | null>(null);
  const [article, setArticle] = useState<HelpArticle | null>(null), [showHost, setShowHost] = useState(isHost), [copied, setCopied] = useState(false), [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<Report[]>([]), [sent, setSent] = useState<string | null>(null);
  const [form, setForm] = useState({ category: REPORT_TOPICS[0], message: "", name });
  const scroller = useRef<HTMLDivElement>(null);
  const go = (id: string) => setView({ type: "article", id });

  const loadList = () => api<{ articles: HelpMeta[] }>(`/api/help${isHost ? "?all=1" : ""}`).then(d => setList(d.articles)).catch(e => setError(e.message));
  useEffect(() => { void loadList(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // search as you type
    if (!query.trim()) { setResults(null); return; }
    const timer = setTimeout(() => api<{ articles: HelpMeta[] }>(`/api/help?q=${encodeURIComponent(query)}`).then(d => setResults(d.articles)).catch(() => setResults([])), 220);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    setError(null); setSent(null); scroller.current?.scrollTo(0, 0);
    if (view.type === "home" && location.hash.startsWith("#help/")) history.replaceState(null, "", `${location.pathname}${location.search}#help`);
    if (view.type === "article") { setArticle(null); api<HelpArticle>(`/api/help/article/${view.id}${isHost ? "?all=1" : ""}`).then(setArticle).catch(e => setError(e.message)); if (!location.hash || location.hash.startsWith("#help")) history.replaceState(null, "", `${location.pathname}${location.search}#help/${view.id}`); }
    if (view.type === "reports") api<{ reports: Report[] }>("/api/help/reports").then(d => setReports(d.reports)).catch(e => setError(e.message));
  }, [view]);
  useEffect(() => { const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && view.type !== "edit") onClose(); }; addEventListener("keydown", onKey); return () => removeEventListener("keydown", onKey); }, [view, onClose]);

  const visible = useMemo(() => list.filter(a => showHost || a.audience !== "host"), [list, showHost]);
  const grouped = CATEGORIES.map(c => [c, visible.filter(a => a.category === c)] as const).filter(([, items]) => items.length);
  const canReport = isHost || !!reportContext;

  async function save(draft: Partial<HelpArticle>, id: string | null) {
    const target = id || slug(draft.id || draft.title || ""); setBusy(true);
    try { const saved = await api<HelpArticle>(`/api/help/article/${target}`, { title: draft.title, category: draft.category, audience: draft.audience, summary: draft.summary, keywords: draft.keywords, order: draft.order, body: draft.body }); await loadList(); setView({ type: "article", id: saved.id }); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t save."); } finally { setBusy(false); }
  }
  async function articleAction(id: string, action: "delete" | "revert") {
    setBusy(true); try { await api(`/api/help/article/${id}`, { action }); await loadList(); if (action === "delete") setView({ type: "home" }); else { setArticle(null); setView({ type: "article", id }); } } catch (e) { setError(e instanceof Error ? e.message : "Failed."); } finally { setBusy(false); }
  }
  async function sendReport() {
    setBusy(true); setError(null);
    try { await api("/api/help/report", { ...(reportContext || {}), name: form.name, category: form.category, message: form.message, details: details() }); setSent(isHost ? "Saved in your Problem reports inbox." : "Sent to your host. Thank you! They’ll see it in their studio."); setForm({ ...form, message: "" }); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t send."); } finally { setBusy(false); }
  }
  async function updateReport(r: Report, change: Partial<Report>) {
    const next = { ...r, ...change }; setReports(reports.map(x => x.id === r.id ? next : x));
    try { await api(`/api/help/reports/${r.id}`, { status: next.status, note: next.note }); } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update."); }
  }
  const card = (a: HelpMeta) => <button key={a.id} className="help-card" onClick={() => go(a.id)}><strong>{a.title}{a.hidden && <span className="help-badge">hidden</span>}{a.source !== "built-in" && <span className="help-badge">{a.source === "edited" ? "edited" : "yours"}</span>}{a.audience !== "everyone" && <span className="help-badge subtle">{a.audience === "host" ? "for host" : "for guests"}</span>}</strong><small>{a.snippet || a.summary}</small></button>;

  return <div className="help-overlay" role="dialog" aria-modal="true" aria-label="Help and support">
    <div className="help-panel">
      <header className="help-header">
        {view.type !== "home" ? <button className="icon-button" aria-label="Back to Help home" onClick={() => setView({ type: "home" })}><ArrowLeft size={18} /></button> : <span className="help-mark"><BookOpen size={18} /></span>}
        <div><strong>Help & support</strong><small>{isHost ? "Edit any article; guests see changes straight away." : "Answers for using the studio"}</small></div>
        <div className="help-header-actions">
          {isHost && <button className={`button small secondary ${view.type === "reports" ? "active" : ""}`} onClick={() => setView({ type: "reports" })}><Inbox size={14} /> Problem reports</button>}
          {canReport && <button className="button small secondary" onClick={() => setView({ type: "report" })}><MessageSquareWarning size={14} /> Report a problem</button>}
          <button className="icon-button" aria-label="Close help" onClick={onClose}><X size={18} /></button>
        </div>
      </header>
      <div className="help-scroll" ref={scroller}>
        {error && <p className="help-error" role="alert">{error}</p>}

        {view.type === "home" && <>
          <label className="help-search"><Search size={16} /><input autoFocus placeholder="Search help: e.g. echo, can’t hear, final video…" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search help" /></label>
          <div className="help-toolbar">{isHost ? <button className="button small secondary" onClick={() => setView({ type: "edit", id: null, draft: { title: "", category: "Troubleshooting", audience: "everyone", summary: "", keywords: "", body: "## What you’ll notice\n\n## How to fix it\n1. \n" } })}><Plus size={14} /> New article</button> : <label className="help-check"><input type="checkbox" checked={showHost} onChange={e => setShowHost(e.target.checked)} /> Show articles for the host</label>}</div>
          {results ? <section className="help-section"><h3>{results.length ? `Results for “${query}”` : `Nothing found for “${query}”`}</h3>{results.filter(a => showHost || a.audience !== "host").map(card)}{!results.length && canReport && <p className="help-muted">Try other words, or <button className="inline-link" onClick={() => setView({ type: "report" })}>report the problem</button> so your host can help.</p>}</section>
            : grouped.map(([category, items]) => <section className="help-section" key={category}><h3>{category}</h3><div className="help-grid">{items.map(card)}</div></section>)}
          {!list.length && !error && <p className="help-muted"><Loader2 size={14} className="spin" /> Loading…</p>}
        </>}

        {view.type === "article" && (article ? <article className="help-article">
          <p className="help-crumb">{article.category}{article.hidden ? " · hidden" : article.source === "edited" ? " · edited by host" : article.source === "custom" ? " · written by host" : ""}</p>
          <h1>{article.title}</h1>
          <div className="help-article-actions">
            <button className="button small secondary" onClick={async () => { try { await navigator.clipboard.writeText(`${shareOrigin}/#help/${article.id}`); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setError(`${shareOrigin}/#help/${article.id}`); } }}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? "Link copied" : "Copy link"}</button>
            {isHost && <><button className="button small secondary" onClick={() => setView({ type: "edit", id: article.id, draft: article })}><Edit3 size={14} /> Edit</button>
              {article.hidden ? <button className="button small secondary" disabled={busy} onClick={() => void articleAction(article.id, "revert")}><RotateCcw size={14} /> Show again (original)</button>
                : article.source === "edited" && <button className="button small secondary" disabled={busy} onClick={() => void articleAction(article.id, "revert")}><RotateCcw size={14} /> Revert to original</button>}
              {!article.hidden && <button className="button small secondary" disabled={busy} onClick={() => void articleAction(article.id, "delete")}><EyeOff size={14} /> {article.source === "custom" ? "Delete" : "Hide"}</button>}</>}
          </div>
          {article.hidden && <p className="help-tip">Hidden: guests can’t see this article. “Show again” brings back the original.</p>}
          <Markdown text={article.body} go={go} />
          {canReport && <div className="help-feedback">Didn’t solve it? <button className="inline-link" onClick={() => setView({ type: "report", category: article.category === "Troubleshooting" ? undefined : "Other" })}>Report a problem</button></div>}
        </article> : !error && <p className="help-muted"><Loader2 size={14} className="spin" /> Loading…</p>)}

        {view.type === "edit" && <Editor key={view.id || "new"} initial={view.draft} isNew={!view.id} busy={busy} onCancel={() => setView(view.id ? { type: "article", id: view.id } : { type: "home" })} onSave={draft => void save(draft, view.id)} go={go} />}

        {view.type === "report" && <section className="help-form">
          <h1>Report a problem</h1>
          {!canReport ? <p className="help-muted">Open Help from your invitation link to send a report to your host.</p> : sent ? <p className="help-sent"><CheckCircle2 size={18} /> {sent}</p> : <>
            <p className="help-muted">{isHost ? "Keep a note of an issue (yours or one a guest told you about)." : "Your host will see this in their studio, with your device and browser type so they can help."}</p>
            <label className="field-label" htmlFor="report-topic">WHAT’S IT ABOUT?</label><select id="report-topic" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>{REPORT_TOPICS.map(t => <option key={t}>{t}</option>)}</select>
            <label className="field-label" htmlFor="report-message">WHAT HAPPENED?</label><textarea id="report-message" rows={5} maxLength={4000} placeholder="e.g. I can hear the host but they can’t hear me. I’m on an iPhone." value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} />
            <label className="field-label" htmlFor="report-name">YOUR NAME</label><input id="report-name" maxLength={60} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <details className="help-details"><summary>What else is sent</summary><pre>{details()}</pre></details>
            <button className="button lime" disabled={busy || form.message.trim().length < 3} onClick={() => void sendReport()}>{busy ? <Loader2 size={15} className="spin" /> : <MessageSquareWarning size={15} />} Send report</button>
          </>}
        </section>}

        {view.type === "reports" && <section className="help-form">
          <h1>Problem reports</h1>
          <p className="help-muted">Reports from your guests and you. Turn a common problem into a help article so the next person finds the answer themselves.</p>
          {!reports.length && !error && <p className="help-muted">No reports yet.</p>}
          {reports.map(r => <div className={`report-card ${r.status}`} key={r.id}>
            <div className="report-head"><strong>{r.name}</strong><span className="help-badge subtle">{r.role}</span><span className="help-badge subtle">{r.category}</span><span className={`help-badge ${r.status === "open" ? "warn" : ""}`}>{r.status}</span><small>{new Date(r.created).toLocaleString()}</small></div>
            <p className="report-message">{r.message}</p>
            <details className="help-details"><summary>Device details</summary><pre>{r.details || "None"}</pre></details>
            <textarea rows={2} placeholder="Your note (what you told them, what fixed it)…" defaultValue={r.note} onBlur={e => { if (e.target.value !== r.note) void updateReport(r, { note: e.target.value }); }} />
            <div className="problem-actions">
              <button className="button small secondary" onClick={() => void updateReport(r, { status: r.status === "open" ? "resolved" : "open" })}>{r.status === "open" ? <><Check size={14} /> Mark resolved</> : <><RotateCcw size={14} /> Reopen</>}</button>
              <button className="button small secondary" onClick={() => setView({ type: "edit", id: null, draft: { title: `${r.category}: ${r.message.slice(0, 60)}`, category: "Troubleshooting", audience: "everyone", summary: r.message.slice(0, 140), keywords: r.category.toLowerCase(), body: `## What you’ll notice\n${r.message}\n\n## How to fix it\n1. \n\n${r.note ? `> ${r.note}\n` : ""}` } })}><Plus size={14} /> Turn into article</button>
            </div>
          </div>)}
        </section>}
      </div>
    </div>
  </div>;
}

function Editor({ initial, isNew, busy, onCancel, onSave, go }: { initial: Partial<HelpArticle>; isNew: boolean; busy: boolean; onCancel: () => void; onSave: (draft: Partial<HelpArticle>) => void; go: (id: string) => void }) {
  const [draft, setDraft] = useState<Partial<HelpArticle>>({ category: "Troubleshooting", audience: "everyone", ...initial }), [preview, setPreview] = useState(false), [idTouched, setIdTouched] = useState(false);
  const set = (change: Partial<HelpArticle>) => setDraft(d => ({ ...d, ...change, ...(isNew && !idTouched && change.title !== undefined ? { id: slug(change.title) } : {}) }));
  return <section className="help-form">
    <h1>{isNew ? "New help article" : "Edit article"}</h1>
    <p className="help-muted">Saved on this computer (help-custom folder). Guests see the change the next time they open Help.</p>
    <label className="field-label" htmlFor="help-title">TITLE</label><input id="help-title" maxLength={120} value={draft.title || ""} onChange={e => set({ title: e.target.value })} />
    {isNew && <><label className="field-label" htmlFor="help-id">LINK NAME</label><input id="help-id" maxLength={60} value={draft.id || ""} onChange={e => { setIdTouched(true); setDraft({ ...draft, id: slug(e.target.value) }); }} /><small className="help-muted">Used in links: /#help/{draft.id || "…"}</small></>}
    <div className="help-row"><div><label className="field-label" htmlFor="help-cat">SECTION</label><select id="help-cat" value={draft.category} onChange={e => set({ category: e.target.value })}>{CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></div>
      <div><label className="field-label" htmlFor="help-aud">WHO IT’S FOR</label><select id="help-aud" value={draft.audience} onChange={e => set({ audience: e.target.value as HelpArticle["audience"] })}><option value="everyone">Everyone</option><option value="host">Host only</option><option value="guest">Guests</option></select></div></div>
    <label className="field-label" htmlFor="help-sum">SHORT SUMMARY</label><input id="help-sum" maxLength={200} value={draft.summary || ""} onChange={e => set({ summary: e.target.value })} />
    <label className="field-label" htmlFor="help-kw">EXTRA SEARCH WORDS</label><input id="help-kw" maxLength={200} placeholder="e.g. robotic choppy cutting out" value={draft.keywords || ""} onChange={e => set({ keywords: e.target.value })} />
    <div className="help-row-between"><label className="field-label" htmlFor="help-body">TEXT</label><button className="text-button" onClick={() => setPreview(p => !p)}>{preview ? "Edit text" : "Preview"}</button></div>
    {preview ? <div className="help-preview"><Markdown text={draft.body || ""} go={go} /></div> : <textarea id="help-body" className="help-editor" rows={18} value={draft.body || ""} onChange={e => set({ body: e.target.value })} />}
    <p className="help-muted">Formatting: <code>## Heading</code> · <code>- bullet</code> · <code>1. step</code> · <code>**bold**</code> · <code>`code`</code> · <code>[link](#help/article-id)</code> · <code>&gt; Tip box</code></p>
    <div className="problem-actions"><button className="button lime" disabled={busy || !draft.title?.trim() || !draft.body?.trim() || (isNew && !draft.id)} onClick={() => onSave(draft)}>{busy ? <Loader2 size={15} className="spin" /> : <Check size={15} />} Save</button><button className="button secondary" onClick={onCancel}>Cancel</button></div>
  </section>;
}
