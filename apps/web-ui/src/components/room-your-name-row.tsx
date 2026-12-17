// The person's name in a room, on Room settings, General: changed as Rename changes the room's,
// a preview of the memory lines that mention the old name first (persistent-agent-rename.ts).
import { type ReactNode, useState } from "react";
import type { PersistentAgentRenameMemoryMention, PersistentAgentStatus, PersistentAgentUserRenameResponse } from "../types";
import { renamePersistentRoomUser } from "../persistent-room-management-api";
import { trimHumanText } from "../../../web-server/src/room-name";

/** What the room calls the person: the name's first word, as when the room was made. */
const calledOf = (name: string): string => name.split(/\s+/)[0] || name;

// The server matches whole names, case and all; the preview bolds the same occurrences.
const boundary = (char: string | undefined) => char === undefined || !/[\p{L}\p{N}]/u.test(char);
function highlightNames(text: string, names: readonly string[]): ReactNode {
	const parts: ReactNode[] = [];
	let from = 0;
	for (let at = 0; at < text.length; ) {
		const name = names.find((one) => one && text.startsWith(one, at) && boundary(text[at - 1]) && boundary(text[at + one.length]));
		if (!name) { at += 1; continue; }
		if (at > from) parts.push(text.slice(from, at));
		parts.push(<b key={parts.length}>{name}</b>);
		at += name.length;
		from = at;
	}
	if (from < text.length) parts.push(text.slice(from));
	return parts;
}

export function RoomYourNameRow({ status, canChange, onRefresh }: { status: PersistentAgentStatus; canChange: boolean; onRefresh: () => void }) {
	const current = trimHumanText(status.userName ?? "");
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notes, setNotes] = useState<string[]>([]);
	const [preview, setPreview] = useState<{ name: string; lines: PersistentAgentRenameMemoryMention[] } | null>(null);
	if (!current) return null;
	const next = trimHumanText(draft);
	function start(): void {
		setDraft(current);
		setError(null);
		setNotes([]);
		setPreview(null);
		setEditing(true);
	}
	function cancel(): void {
		setEditing(false);
		setPreview(null);
		setError(null);
	}
	function finish(response: PersistentAgentUserRenameResponse): void {
		setEditing(false);
		setPreview(null);
		const said = [`The room calls you ${calledOf(response.userName)} from now on.`];
		if (!response.constitutionUpdated) said.push("The room's constitution was customized, so its own description keeps the old name; the room is told the new one with every message.");
		setNotes(said);
		onRefresh();
	}
	async function submit(): Promise<void> {
		if (!next || busy) return;
		if (next === current) return cancel();
		setBusy(true);
		setError(null);
		try {
			// Preview first: the memory lines that would change, before anything is touched.
			const dry = await renamePersistentRoomUser(status.id, next, { dryRun: true });
			if (dry.memoryMentions.count === 0) finish(await renamePersistentRoomUser(status.id, next));
			else setPreview({ name: next, lines: dry.memoryMentions.lines.filter((line, at, all) => all.findIndex((other) => other.line === line.line) === at) });
		} catch (e) {
			setError((e as Error).message || "Failed to change your name.");
		} finally {
			setBusy(false);
		}
	}
	async function apply(): Promise<void> {
		if (!preview || busy) return;
		setBusy(true);
		setError(null);
		try {
			finish(await renamePersistentRoomUser(status.id, preview.name));
		} catch (e) {
			setError((e as Error).message || "Failed to change your name.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="settings-rows">
			<div className="settings-row room-your-name-row">
				<div className="settings-row-main">
					<span className="settings-row-label">Your name</span>
					<span className="settings-row-sub">The room calls you {calledOf(current)}.</span>
				</div>
				{editing ? (
					<form className="room-settings-rename-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (preview) setPreview(null); else cancel(); } }}>
						<input className="room-settings-rename-input" type="text" value={draft} autoFocus aria-label="Your name" disabled={busy || preview !== null} onChange={(e) => setDraft(e.target.value)} />
						{preview === null && (
							<>
								<button className="rs-btn rs-btn-primary" type="submit" disabled={!next || busy}>{busy ? "Checking…" : "Save"}</button>
								<button className="rs-btn" type="button" disabled={busy} onClick={cancel}>Cancel</button>
							</>
						)}
					</form>
				) : (
					<div className="settings-row-value">
						<span className="room-name">{current}</span>
						{canChange && <button type="button" className="rs-btn" aria-label="Change your name" onClick={start}>Change</button>}
					</div>
				)}
			</div>
			{(preview !== null || error || notes.length > 0) && (
				<div className="settings-row" role="status">
					{preview !== null && (
						<div className="room-settings-rename-preview">
							<p className="room-settings-rename-preview-lead">
								Change your name from <b>{current}</b> to <b>{preview.name}</b>. This also updates {preview.lines.length} {preview.lines.length === 1 ? "line" : "lines"} in the room's memory:
							</p>
							<ul className="room-settings-rename-preview-lines">
								{preview.lines.map((line) => <li key={line.line}>{highlightNames(line.text, [current, calledOf(current)])}</li>)}
							</ul>
							<div className="room-settings-rename-preview-actions">
								<button className="rs-btn" type="button" disabled={busy} onClick={() => void apply()}>{busy ? "Applying…" : "Apply"}</button>
								<button className="rs-btn" type="button" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
							</div>
						</div>
					)}
					{error && <div className="workspaces-error room-settings-rename-message">{error}</div>}
					{notes.map((note) => <p key={note} className="room-settings-meta room-settings-rename-message">{note}</p>)}
					{notes.length > 0 && <button className="rs-btn" type="button" onClick={() => setNotes([])}>OK</button>}
				</div>
			)}
		</div>
	);
}
