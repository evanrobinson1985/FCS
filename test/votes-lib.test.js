const { test } = require("node:test");
const assert = require("node:assert/strict");
const votes = require("../lib/votes");

const H = 3600000, D = 86400000;
const T0 = Date.parse("2027-01-10T12:00:00Z");
const iso = (t) => new Date(t).toISOString();
const member = { username: "ann", status: "active" };

function makeVote(over = {}) {
  const c = votes.cleanVote({ title: "Budget", options: ["Yes", "No"], eligibility: "all", opensAt: iso(T0 - H), closesAt: iso(T0 + D), ...over }, { now: T0 - 2 * H });
  assert.ok(c.value, c.error);
  return { id: "v1", ...c.value, tally: {}, voters: [] };
}

test("a vote is shown while open and for its results window, then hides", () => {
  const v = makeVote({ resultsDays: 10 });
  assert.equal(votes.voteState(v, T0 - 2 * H), "scheduled");
  assert.equal(votes.visibleToMembers(v, T0 - 2 * H), false);
  assert.equal(votes.voteState(v, T0), "open");
  assert.equal(votes.visibleToMembers(v, T0), true);
  assert.equal(votes.visibleToMembers(v, T0 + 5 * D), true);
  assert.equal(votes.visibleToMembers(v, T0 + 12 * D), false);
  v.cancelled = true;
  assert.equal(votes.visibleToMembers(v, T0), false);
});

test("ballots are counted once, secretly, and only from eligible members", () => {
  const v = makeVote({ eligibility: "dues" });
  const [yes] = v.options;
  assert.equal(votes.castBallot(v, member, yes.id, "expired", T0).status, 403);
  assert.ok(votes.castBallot(v, member, yes.id, "paid", T0).ok);
  assert.equal(votes.castBallot(v, member, yes.id, "paid", T0).status, 409);
  assert.equal(votes.castBallot(v, { username: "bob", status: "active" }, "nope", "exempt", T0).status, 400);
  assert.ok(votes.castBallot(v, { username: "al", status: "active" }, yes.id, "due-soon", T0).ok);
  assert.deepEqual(v.voters, ["al", "ann"]); // sorted, so order says nothing
  assert.equal(v.tally[yes.id], 2);
  // totals stay hidden from members until it closes
  assert.equal(votes.memberView(v, { user: member, duesState: "paid", now: T0 }).results, undefined);
  assert.equal(votes.managerView(v, T0).results, undefined);
  assert.equal(votes.managerView(v, T0).turnout, 2);
  const after = votes.memberView(v, { user: member, duesState: "paid", now: T0 + 2 * D });
  assert.equal(after.results.ballots, 2);
  assert.equal(after.results.options.find((o) => o.text === "Yes").leading, true);
  assert.equal(votes.castBallot(v, { username: "cy", status: "active" }, yes.id, "paid", T0 + 2 * D).status, 409);
});

test("vote checks", () => {
  const bad = (b) => assert.ok(votes.cleanVote({ title: "t", options: ["a", "b"], eligibility: "all", opensAt: iso(T0), closesAt: iso(T0 + D), ...b }, { now: T0 - H }).error, JSON.stringify(b));
  bad({ title: "" });
  bad({ options: ["only"] });
  bad({ options: ["a", "A"] });
  bad({ eligibility: "everyone" });
  bad({ closesAt: iso(T0 - H) });
  bad({ resultsDays: 400 });
  const v = makeVote();
  v.voters = ["ann"];
  assert.ok(votes.cleanVote({ options: ["x", "y"] }, { existing: v, now: T0 }).error);
});

test("meetings: Jitsi room, own link, and when the join link is given out", () => {
  const c = votes.cleanMeeting({ title: "AGM", startsAt: iso(T0 + D), durationMinutes: 90, video: "jitsi" }, { now: T0 });
  assert.ok(c.value, c.error);
  const m = { id: "m1", ...c.value };
  assert.match(m.jitsiRoom, /^FCKS-[A-Za-z0-9]{16}$/);
  assert.equal(votes.meetingView(m, { now: T0 }).videoLink, undefined);
  assert.equal(votes.meetingView(m, { now: T0 + D - 10 * 60000 }).videoLink, "https://meet.jit.si/" + m.jitsiRoom);
  assert.ok(votes.meetingView(m, { now: T0, manager: true }).videoLink);
  assert.equal(votes.meetingListed(m, T0 + D + 4 * H), false);
  assert.ok(votes.cleanMeeting({ title: "x", startsAt: iso(T0 + D), video: "link", videoLink: "http://zoom.us/j/1" }, { now: T0 }).error);
  assert.ok(votes.cleanMeeting({ title: "x", startsAt: iso(T0 + D), video: "link", videoLink: "https://zoom.us/j/1" }, { now: T0 }).value);
  assert.ok(votes.cleanMeeting({ title: "x", startsAt: iso(T0 + D), video: "none" }, { now: T0 }).error, "needs a place or video");
});
