import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AskChat, AskChatSummary, AskExchange, AskRooms, ExchangeBase } from "./ask-chat.js";

/**
 * A person's Ask your rooms chat: one file, chat.json, in a folder this store
 * owns alone; New chat puts it aside in history/ until it is opened again or
 * deleted. On the desktop that folder is
 * ask-your-rooms/ in the app's state folder; on a shared server it is the one
 * the askChatFolder slot names, and without the slot nothing is kept
 * (memory-routes.ts decides which).
 *
 * Every write reads the file, changes it and writes it back through a
 * temporary copy in the same folder, renamed over it, all in one synchronous
 * step, so two requests never interleave and a write cut halfway leaves the
 * old file whole. A stray copy can only be left in this folder, and New chat
 * removes every file in it but the history before it writes the empty chat.
 *
 * A question is `asking` only while this server is answering it: after a
 * restart, or once the model's time is long past, it reads as cut.
 *
 * Each write bumps `version`, so a page can ask whether anything changed.
 * `chatId` changes only at New chat: a question or an answer that names
 * another chat is dropped, so New chat always wins.
 */

export const ASK_CHAT_FILENAME = "chat.json";
/** The chat's id before anything was ever kept; New chat gives a random one. */
export const FIRST_CHAT_ID = "first";
/** The most questions one chat holds; past it, a question is refused before any model call. */
export const ASK_CHAT_MAX_EXCHANGES = 200;
/** A question still being answered after this long was cut (the route gives a model 60 seconds). */
export const ASK_EXCHANGE_CUT_MS = 2 * 60_000;

/**
 * What sits at the path: a chat (an empty first one when there is no file), or
 * something this build can't read. `newlyCut` says a question the file keeps
 * as asking reads as cut: the file is behind what a page should see.
 * `partial` says a question this build can't read was left out: the chat is
 * shown without it, and never written back.
 */
export type StoredAskChat = { state: "kept"; chat: AskChat; newlyCut: boolean; partial: boolean } | { state: "unreadable" };

/** How a question ends, as the exchange keeps it. */
export type AskOutcome = Omit<Extract<AskExchange, { state: "answered" }>, keyof ExchangeBase> | Omit<Extract<AskExchange, { state: "failed" }>, keyof ExchangeBase>;

export type AskStart =
	| { is: "started"; chat: AskChat; exchangeId: string }
	| { is: "stale"; chat: AskChat }
	| { is: "full" }
	| { is: "unreadable" };

/** The questions this server is answering now. */
const answeringHere = new Set<string>();

const emptyChat = (chatId: string, version: number): AskChat => ({ chatId, version, rooms: "all", exchanges: [] });

export function askChatPath(folder: string): string {
	return path.join(folder, ASK_CHAT_FILENAME);
}

const strings = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : []);

/** One kept exchange, read leniently: one this build can't read is left out, never the whole chat. */
function readExchange(raw: unknown, now: number): AskExchange | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const e = raw as Record<string, unknown>;
	if (typeof e.id !== "string" || typeof e.question !== "string" || typeof e.askedAt !== "number") return undefined;
	const base: ExchangeBase = { id: e.id, question: e.question, askedAt: e.askedAt };
	// A later write keeps a cut question as cut.
	if (e.state === "cut" || (e.state === "asking" && (!answeringHere.has(base.id) || now - base.askedAt > ASK_EXCHANGE_CUT_MS))) return { ...base, state: "cut" };
	if (e.state === "asking") return { ...base, state: "asking" };
	if (e.state === "answered" && typeof e.answer === "string") {
		return { ...base, state: "answered", answer: e.answer, sources: strings(e.sources), provider: typeof e.provider === "string" ? e.provider : "", ...(typeof e.note === "string" ? { note: e.note } : {}) };
	}
	if (e.state === "failed" && typeof e.message === "string") return { ...base, state: "failed", message: e.message };
	return undefined;
}

/** The chat as kept. Never throws: no file is the empty first chat; anything else this build can't read is `unreadable`. */
export function readAskChat(folder: string, now = Date.now()): StoredAskChat {
	return readChatAt(askChatPath(folder), now);
}

function readChatAt(file: string, now: number): StoredAskChat {
	let raw: string;
	try {
		// Only a regular file is read: a pipe or a device would block the server.
		if (!fs.statSync(file).isFile()) return { state: "unreadable" };
		raw = fs.readFileSync(file, "utf-8");
	} catch (error) {
		const code = String((error as { code?: unknown } | null)?.code ?? "");
		if (code === "ENOENT" && !somethingSitsAt(file)) return { state: "kept", chat: emptyChat(FIRST_CHAT_ID, 0), newlyCut: false, partial: false };
		return { state: "unreadable" };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { state: "unreadable" };
	}
	const doc = (parsed ?? {}) as Record<string, unknown>;
	if (typeof doc.chatId !== "string" || !doc.chatId || typeof doc.version !== "number" || !Array.isArray(doc.exchanges)) return { state: "unreadable" };
	const rooms: AskRooms = doc.rooms === "all" ? "all" : strings(doc.rooms);
	const read = doc.exchanges.map((e) => readExchange(e, now));
	const newlyCut = read.some((e, i) => e?.state === "cut" && (doc.exchanges as Array<{ state?: unknown } | null>)[i]?.state === "asking");
	const exchanges = read.filter((e): e is AskExchange => e !== undefined);
	return { state: "kept", chat: { chatId: doc.chatId, version: doc.version, rooms, exchanges }, newlyCut, partial: exchanges.length < read.length };
}

/**
 * The chat for a page. A question newly read as cut is written as cut, with
 * a new version, so a page that has the chat with that question still asking
 * hears of it. Should that write fail, the new version is still answered.
 */
export function readAskChatForPage(folder: string, now = Date.now()): StoredAskChat {
	const stored = readAskChat(folder, now);
	if (stored.state !== "kept" || !stored.newlyCut || stored.partial) return stored;
	const chat: AskChat = { ...stored.chat, version: stored.chat.version + 1 };
	try {
		writeAskChat(folder, chat);
	} catch { /* the next read tries again */ }
	return { state: "kept", chat, newlyCut: false, partial: false };
}

function somethingSitsAt(file: string): boolean {
	try {
		fs.lstatSync(file);
		return true;
	} catch {
		return false;
	}
}

/** Through a temporary copy in the store's own folder, renamed over the file; a failed copy is removed when it can be. */
function writeAskChat(folder: string, chat: AskChat): void {
	writeChatAt(folder, askChatPath(folder), chat);
}

function writeChatAt(dir: string, file: string, chat: AskChat): void {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
	try {
		fs.writeFileSync(tmp, `${JSON.stringify({ schemaVersion: 1, ...chat })}\n`, { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch (error) {
		try { fs.rmSync(tmp, { force: true }); } catch { /* keep the write's own error */ }
		throw error;
	}
}

/**
 * A question begins. In one synchronous step: refused when the page's chat is
 * not the kept one (it gets the kept one back), when the chat is full, or when
 * it can't be read whole; otherwise the question is kept with the rooms it asks, as `asking`,
 * or, for a question refused before any model call, already with its outcome.
 */
export function startAskExchange(folder: string, chatId: string, rooms: AskRooms, question: string, outcome?: AskOutcome, now = Date.now()): AskStart {
	const stored = readAskChat(folder, now);
	if (stored.state === "unreadable" || stored.partial) return { is: "unreadable" };
	const kept = stored.chat;
	if (kept.chatId !== chatId) return { is: "stale", chat: kept };
	if (kept.exchanges.length >= ASK_CHAT_MAX_EXCHANGES) return { is: "full" };
	const id = crypto.randomUUID();
	const exchange: AskExchange = outcome ? { id, question, askedAt: now, ...outcome } : { id, question, askedAt: now, state: "asking" };
	const chat: AskChat = { ...kept, version: kept.version + 1, rooms, exchanges: [...kept.exchanges, exchange] };
	writeAskChat(folder, chat);
	if (!outcome) answeringHere.add(id);
	return { is: "started", chat, exchangeId: id };
}

/**
 * A question ends. Kept only when its chat is still the kept one and the
 * question still waits there; otherwise (New chat came first, or the file
 * can't be read whole) nothing is written and null comes back.
 */
export function endAskExchange(folder: string, chatId: string, exchangeId: string, outcome: AskOutcome, now = Date.now()): AskChat | null {
	answeringHere.delete(exchangeId);
	const stored = readAskChat(folder, now);
	if (stored.state === "unreadable" || stored.partial || stored.chat.chatId !== chatId) return null;
	const at = stored.chat.exchanges.findIndex((e) => e.id === exchangeId && (e.state === "asking" || e.state === "cut"));
	if (at < 0) return null;
	const exchanges = [...stored.chat.exchanges];
	const { id, question, askedAt } = exchanges[at]!;
	exchanges[at] = { id, question, askedAt, ...outcome };
	const chat: AskChat = { ...stored.chat, version: stored.chat.version + 1, exchanges };
	writeAskChat(folder, chat);
	return chat;
}

/**
 * New chat: the kept chat, when it holds a question, is moved to the history
 * first; then every other file in the store's folder (but the history) is
 * removed (the kept chat stays until its replacement is renamed over it), and
 * the empty chat is written under a new id. A throw means it was not cleared;
 * the old chat may still be there, and the page must keep showing it.
 */
export function clearAskChat(folder: string): AskChat {
	const before = readAskChat(folder);
	if (before.state === "kept" && !before.partial) archiveChat(folder, before.chat);
	return emptyKeptChat(folder, before.state === "kept" ? before.chat.version + 1 : 1);
}

/** The empty chat under a new id, written over the kept one, with every other file but the history gone first. */
function emptyKeptChat(folder: string, version: number): AskChat {
	const file = askChatPath(folder);
	const history = historyFolder(folder);
	let names: string[] = [];
	try {
		names = fs.readdirSync(folder);
	} catch (error) {
		if (String((error as { code?: unknown }).code) !== "ENOENT") throw error;
	}
	for (const name of names) {
		const entry = path.join(folder, name);
		if (entry !== file && entry !== history) fs.rmSync(entry, { recursive: true, force: true });
	}
	// A folder at the file's own path can't be renamed over: it goes too.
	if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) fs.rmSync(file, { recursive: true, force: true });
	const chat = emptyChat(crypto.randomUUID(), version);
	writeAskChat(folder, chat);
	return chat;
}

// Earlier chats: each one New chat put aside, in history/<chatId>.json, until
// it is opened again (it is the kept chat then) or deleted.
export const ASK_HISTORY_FOLDER = "history";
/** How much of a chat's first question names it in the list. */
const TITLE_CHARS = 80;

const historyFolder = (folder: string) => path.join(folder, ASK_HISTORY_FOLDER);
/** Only an id this store gives (a UUID, or the first chat's) names a file: never a path. */
const historyFile = (folder: string, chatId: string) => (/^[A-Za-z0-9-]{1,64}$/.test(chatId) ? path.join(historyFolder(folder), `${chatId}.json`) : null);

/** A chat that holds a question goes to the history; an empty one is dropped. */
function archiveChat(folder: string, chat: AskChat): void {
	const file = historyFile(folder, chat.chatId);
	if (chat.exchanges.length === 0 || !file) return;
	writeChatAt(historyFolder(folder), file, chat);
}

function summaryOf(chat: AskChat): AskChatSummary {
	const first = chat.exchanges[0]!.question.replace(/\s+/g, " ").trim();
	return { chatId: chat.chatId, title: first.length > TITLE_CHARS ? `${first.slice(0, TITLE_CHARS - 1)}…` : first, at: chat.exchanges.at(-1)!.askedAt };
}

/** The kept chat (when it holds a question) and the ones put aside, newest first. One that can't be read is left out. */
export function listAskChats(folder: string, now = Date.now()): AskChatSummary[] {
	const chats: AskChatSummary[] = [];
	const kept = readAskChat(folder, now);
	if (kept.state === "kept" && kept.chat.exchanges.length > 0) chats.push(summaryOf(kept.chat));
	let names: string[] = [];
	try {
		names = fs.readdirSync(historyFolder(folder));
	} catch { /* no history yet */ }
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const stored = readChatAt(path.join(historyFolder(folder), name), now);
		if (stored.state === "kept" && stored.chat.exchanges.length > 0 && !chats.some((c) => c.chatId === stored.chat.chatId)) chats.push(summaryOf(stored.chat));
	}
	return chats.sort((a, b) => b.at - a.at);
}

/**
 * An earlier chat becomes the kept one again: the kept chat goes to the history
 * first, then the earlier one is written as the kept chat and its history file
 * removed. Null when there is no such chat to open.
 */
export function openAskChat(folder: string, chatId: string, now = Date.now()): AskChat | null {
	const kept = readAskChat(folder, now);
	if (kept.state === "kept" && kept.chat.chatId === chatId) return kept.chat;
	const file = historyFile(folder, chatId);
	const stored = file ? readChatAt(file, now) : null;
	if (!file || !stored || stored.state !== "kept" || stored.chat.chatId !== chatId) return null;
	if (kept.state === "kept" && !kept.partial) archiveChat(folder, kept.chat);
	// A version past the kept one's, so a page holding either reads it as new.
	const chat: AskChat = { ...stored.chat, version: Math.max(stored.chat.version, kept.state === "kept" ? kept.chat.version : 0) + 1 };
	writeAskChat(folder, chat);
	fs.rmSync(file, { force: true });
	return chat;
}

/**
 * A chat deleted, its words in no file: one put aside, its file removed; the
 * kept one, replaced by an empty chat, as New chat did before there was a
 * history. Answers the kept chat after it.
 */
export function deleteAskChat(folder: string, chatId: string, now = Date.now()): AskChat {
	const kept = readAskChat(folder, now);
	const file = historyFile(folder, chatId);
	if (file) fs.rmSync(file, { force: true });
	if (kept.state === "kept" && kept.chat.chatId !== chatId) return kept.chat;
	return emptyKeptChat(folder, kept.state === "kept" ? kept.chat.version + 1 : 1);
}
