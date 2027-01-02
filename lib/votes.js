// Member votes and meeting announcements: the rules, kept apart from the
// routes in server.js so they can be tested on their own.
//
// Votes are secret ballots. A vote stores how many ballots each choice has
// (tally) and, separately, which accounts have voted (voters, kept sorted
// so their order says nothing about who voted when). Nothing links an
// account to its choice. Totals are only shown once voting has closed.
const crypto = require("crypto");

const MAX_TITLE = 150;
const MAX_TEXT = 5000;
const MAX_OPTION = 200;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 12;
const MAX_RESULTS_DAYS = 90;
const ELIGIBILITY = ["all", "dues"];
// dues states that count as "dues paid" (lib/dues.js)
const DUES_OK = new Set(["paid", "due-soon", "exempt"]);

const str = (v) => (typeof v === "string" ? v.trim() : "");
const isTime = (v) => typeof v === "string" && !isNaN(Date.parse(v));

// open: voting now; scheduled: not yet open; closed: finished (results
// shown until resultsUntil); cancelled: called off by a webmaster
function voteState(vote, now = Date.now()) {
  if (vote.cancelled) return "cancelled";
  if (now < Date.parse(vote.opensAt)) return "scheduled";
  if (now < Date.parse(vote.closesAt)) return "open";
  return "closed";
}

function resultsUntil(vote) {
  return new Date(Date.parse(vote.closesAt) + (vote.resultsDays || 0) * 86400000).toISOString();
}

// Members see a vote while it's open, and its results for resultsDays after
function visibleToMembers(vote, now = Date.now()) {
  const s = voteState(vote, now);
  if (s === "open") return true;
  return s === "closed" && now < Date.parse(resultsUntil(vote));
}

// Can this account vote in this vote? { ok, reason }
function eligibility(vote, user, duesState) {
  if (!user || user.status !== "active") return { ok: false, reason: "Only active member accounts can vote." };
  if (vote.eligibility === "dues" && !DUES_OK.has(duesState)) {
    return { ok: false, reason: "This vote is open to members whose dues are paid up. Once your dues are paid you can vote." };
  }
  return { ok: true, reason: null };
}

// Checks a new vote (or the fields of an edit) from a webmaster. Returns
// { error } or { value } with the cleaned fields.
function cleanVote(body, { existing = null, now = Date.now() } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (!existing || has("title")) {
    const t = str(b.title);
    if (!t || t.length > MAX_TITLE) return { error: `Give the vote a title (up to ${MAX_TITLE} characters).` };
    out.title = t;
  }
  if (!existing || has("description")) {
    if (b.description !== undefined && typeof b.description !== "string") return { error: "The description must be text." };
    const d = str(b.description);
    if (d.length > MAX_TEXT) return { error: `Keep the description to ${MAX_TEXT} characters.` };
    out.description = d;
  }
  if (!existing || has("options")) {
    if (existing && existing.voters && existing.voters.length) return { error: "The choices can't be changed once members have voted." };
    if (!Array.isArray(b.options)) return { error: "List the choices members pick from." };
    const opts = b.options.map(str).filter(Boolean);
    if (opts.length < MIN_OPTIONS || opts.length > MAX_OPTIONS) return { error: `A vote needs ${MIN_OPTIONS} to ${MAX_OPTIONS} choices.` };
    if (opts.some((o) => o.length > MAX_OPTION)) return { error: `Keep each choice to ${MAX_OPTION} characters.` };
    if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) return { error: "Two of the choices are the same." };
    out.options = opts.map((text) => ({ id: crypto.randomBytes(6).toString("hex"), text }));
  }
  if (!existing || has("eligibility")) {
    if (!ELIGIBILITY.includes(b.eligibility)) return { error: "Choose who can vote: all active members, or members with dues paid." };
    out.eligibility = b.eligibility;
  }
  if (!existing || has("resultsDays")) {
    const n = b.resultsDays === undefined ? 30 : Number(b.resultsDays);
    if (!Number.isInteger(n) || n < 0 || n > MAX_RESULTS_DAYS) return { error: `Results can be shown for 0 to ${MAX_RESULTS_DAYS} days after the vote closes.` };
    out.resultsDays = n;
  }
  if (!existing || has("opensAt") || has("closesAt")) {
    const opensAt = has("opensAt") ? b.opensAt : existing ? existing.opensAt : undefined;
    const closesAt = has("closesAt") ? b.closesAt : existing ? existing.closesAt : undefined;
    if (!isTime(opensAt) || !isTime(closesAt)) return { error: "Set when voting opens and closes." };
    const o = Date.parse(opensAt), c = Date.parse(closesAt);
    if (c <= o) return { error: "Voting has to close after it opens." };
    if (c - o < 10 * 60000) return { error: "Leave at least 10 minutes for voting." };
    if (c - o > 120 * 86400000) return { error: "A vote can stay open for at most 120 days." };
    // a vote that's already open can't be moved to open later (members may have voted)
    if (existing && voteState(existing, now) !== "scheduled" && has("opensAt") && Date.parse(existing.opensAt) !== o) {
      return { error: "The opening time can't change once voting has started." };
    }
    if (!existing && c <= now) return { error: "That closing time has already passed." };
    if (has("opensAt") || !existing) out.opensAt = new Date(o).toISOString();
    if (has("closesAt") || !existing) out.closesAt = new Date(c).toISOString();
  }
  return { value: out };
}

// Final totals, largest first, with the winner(s) marked
function results(vote) {
  const tally = vote.tally || {};
  const total = vote.options.reduce((n, o) => n + (tally[o.id] || 0), 0);
  const top = Math.max(0, ...vote.options.map((o) => tally[o.id] || 0));
  return {
    ballots: total,
    options: vote.options.map((o) => ({ id: o.id, text: o.text, votes: tally[o.id] || 0, leading: total > 0 && (tally[o.id] || 0) === top })),
  };
}

// What a member's browser gets for one vote
function memberView(vote, { user, duesState, now = Date.now() }) {
  const state = voteState(vote, now);
  const elig = eligibility(vote, user, duesState);
  const out = {
    id: vote.id, title: vote.title, description: vote.description,
    options: vote.options.map(({ id, text }) => ({ id, text })),
    opensAt: vote.opensAt, closesAt: vote.closesAt, eligibility: vote.eligibility,
    state, voted: !!user && (vote.voters || []).includes(user.username),
    canVote: state === "open" && elig.ok && !(vote.voters || []).includes(user && user.username),
    reason: elig.reason,
  };
  if (state === "closed") { out.results = results(vote); out.resultsUntil = resultsUntil(vote); }
  return out;
}

// What a webmaster's browser gets: everything but the totals of a vote
// still open (only how many have voted, so the count can't sway anyone)
function managerView(vote, now = Date.now()) {
  const state = voteState(vote, now);
  const out = {
    id: vote.id, title: vote.title, description: vote.description,
    options: vote.options.map(({ id, text }) => ({ id, text })),
    opensAt: vote.opensAt, closesAt: vote.closesAt, eligibility: vote.eligibility, resultsDays: vote.resultsDays,
    state, turnout: (vote.voters || []).length, createdBy: vote.createdBy, created: vote.created, cancelled: !!vote.cancelled,
    resultsUntil: resultsUntil(vote),
  };
  if (state === "closed") out.results = results(vote);
  return out;
}

// Records one ballot. Returns { error, status } or { ok: true }. The caller saves.
function castBallot(vote, user, optionId, duesState, now = Date.now()) {
  if (voteState(vote, now) !== "open") return { error: "This vote isn't open.", status: 409 };
  const elig = eligibility(vote, user, duesState);
  if (!elig.ok) return { error: elig.reason, status: 403 };
  vote.voters = vote.voters || [];
  if (vote.voters.includes(user.username)) return { error: "You've already voted in this one.", status: 409 };
  if (!vote.options.some((o) => o.id === optionId)) return { error: "That isn't one of the choices.", status: 400 };
  vote.tally = vote.tally || {};
  vote.tally[optionId] = (vote.tally[optionId] || 0) + 1;
  vote.voters.push(user.username);
  vote.voters.sort();
  return { ok: true };
}

// ---- Meetings ---------------------------------------------------------------
const MAX_LOCATION = 300;
const MAX_LINK = 500;
// how long before the start the "Join" button appears, and how long a
// meeting stays listed after it ends
const JOIN_EARLY_MS = 15 * 60000;
const LISTED_AFTER_MS = 2 * 3600000;

// A private Jitsi room name: long and random, so it can't be guessed
function jitsiRoom() {
  return "FCKS-" + crypto.randomBytes(12).toString("base64url").replace(/[-_]/g, "x");
}
function jitsiLink(room) { return `https://meet.jit.si/${room}`; }

function cleanLink(v) {
  const s = str(v);
  if (!s) return { value: "" };
  if (s.length > MAX_LINK) return { error: "That video link is too long." };
  let u;
  try { u = new URL(s); } catch { return { error: "The video link must be a full web address (https://...)." }; }
  if (u.protocol !== "https:") return { error: "The video link must start with https://" };
  return { value: u.toString() };
}

function cleanMeeting(body, { existing = null, now = Date.now() } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const has = (k) => b[k] !== undefined;
  const out = {};
  if (!existing || has("title")) {
    const t = str(b.title);
    if (!t || t.length > MAX_TITLE) return { error: `Give the meeting a title (up to ${MAX_TITLE} characters).` };
    out.title = t;
  }
  if (!existing || has("details")) {
    if (b.details !== undefined && typeof b.details !== "string") return { error: "The details must be text." };
    const d = str(b.details);
    if (d.length > MAX_TEXT) return { error: `Keep the details to ${MAX_TEXT} characters.` };
    out.details = d;
  }
  if (!existing || has("location")) {
    if (b.location !== undefined && typeof b.location !== "string") return { error: "The place must be text." };
    const l = str(b.location);
    if (l.length > MAX_LOCATION) return { error: `Keep the place to ${MAX_LOCATION} characters.` };
    out.location = l;
  }
  if (!existing || has("startsAt")) {
    if (!isTime(b.startsAt)) return { error: "Set when the meeting starts." };
    const t = Date.parse(b.startsAt);
    if (!existing && t < now - 3600000) return { error: "That start time has already passed." };
    out.startsAt = new Date(t).toISOString();
  }
  if (!existing || has("durationMinutes")) {
    const n = b.durationMinutes === undefined ? 60 : Number(b.durationMinutes);
    if (!Number.isInteger(n) || n < 10 || n > 720) return { error: "A meeting can last 10 minutes to 12 hours." };
    out.durationMinutes = n;
  }
  // video: none, a Jitsi room made here, or a link the webmaster pastes
  if (!existing || has("video")) {
    const v = b.video === undefined ? "none" : b.video;
    if (!["none", "jitsi", "link"].includes(v)) return { error: "Choose how members join by video: none, a Jitsi room, or your own link." };
    out.video = v;
    if (v === "link") {
      const l = cleanLink(b.videoLink);
      if (l.error) return { error: l.error };
      if (!l.value) return { error: "Paste the video meeting link (Zoom, Google Meet, Teams, Jitsi...)." };
      out.videoLink = l.value;
    } else out.videoLink = "";
    if (v === "jitsi") out.jitsiRoom = (existing && existing.jitsiRoom) || jitsiRoom();
  }
  if ((existing ? (out.video || existing.video) : out.video) === "none" && !(out.location !== undefined ? out.location : existing && existing.location)) {
    return { error: "Say where the meeting is, or add a video link (or both)." };
  }
  return { value: out };
}

function meetingTimes(m) {
  const start = Date.parse(m.startsAt);
  return { start, end: start + m.durationMinutes * 60000 };
}

// Members see a meeting from when it's announced until a while after it ends
function meetingListed(m, now = Date.now()) {
  if (m.cancelled) return now < meetingTimes(m).start; // a called-off meeting stays up (marked) until its time
  return now < meetingTimes(m).end + LISTED_AFTER_MS;
}

function meetingView(m, { now = Date.now(), manager = false } = {}) {
  const { start, end } = meetingTimes(m);
  const joinOpen = !m.cancelled && now >= start - JOIN_EARLY_MS && now < end + LISTED_AFTER_MS / 2;
  const link = m.video === "jitsi" ? jitsiLink(m.jitsiRoom) : m.video === "link" ? m.videoLink : "";
  const out = {
    id: m.id, title: m.title, details: m.details, location: m.location,
    startsAt: m.startsAt, durationMinutes: m.durationMinutes, video: m.video,
    cancelled: !!m.cancelled, state: m.cancelled ? "cancelled" : now < start ? "upcoming" : now < end ? "now" : "ended",
    joinOpensAt: new Date(start - JOIN_EARLY_MS).toISOString(),
  };
  // the room link goes out only around meeting time (to everyone signed in),
  // or any time to a webmaster
  if (link && (joinOpen || manager)) out.videoLink = link;
  if (manager) { out.createdBy = m.createdBy; out.created = m.created; if (m.video === "link") out.customLink = m.videoLink; }
  return out;
}

module.exports = {
  voteState, visibleToMembers, eligibility, cleanVote, results, memberView, managerView, castBallot, resultsUntil,
  cleanMeeting, meetingListed, meetingView, meetingTimes, jitsiLink,
  ELIGIBILITY, JOIN_EARLY_MS,
};
