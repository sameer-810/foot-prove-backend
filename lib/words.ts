// Plain-English names, states and progress shared by the list screens.
import { complete, date, type Job, type Row } from "./ledger";

export const initials = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((x) => x[0].toUpperCase())
    .join("");

export type State = ["ok" | "wait" | "need" | "off", string];

export function jobState(job: Row, warned = false): State {
  if (warned) return ["need", "Recalculation required"];
  if (job.stage === "Released") return ["off", "Released"];
  if (job.stage === "Approved") return ["ok", "Ready to release"];
  if (job.stage === "Review") return ["wait", "In review"];
  if (job.stage === "Returned") return ["need", "Returned"];
  return job.data.files.length
    ? ["wait", "In preparation"]
    : ["need", "Needs evidence"];
}

// Questions with an answer. The period comes from the request, the figures
// from a complete ledger, and the rest from the preparer's words.
export function answered(job: Row) {
  const j = job.data;
  if (["Review", "Approved", "Released"].includes(job.stage))
    return j.questions.length;
  const ready = complete(j);
  return j.questions.filter((_, i) =>
    i === 0 ? true : i < 4 ? ready : i === 4 ? !!j.answer : !!j.extra?.[i - 5],
  ).length;
}

export function waitingFor(
  job: Row,
  team: { id: string; name: string; role?: string }[],
  me: string,
) {
  const named = (id: string | undefined, role: string) =>
    !id ? role : id === me ? "You" : team.find((m) => m.id === id)?.name || role;
  if (job.stage === "Released") return "–";
  if (job.stage === "Approved")
    return team.some((m) => m.id === me && m.role === "Owner") ? "You" : "Owner";
  return job.stage === "Review"
    ? named(job.data.reviewer, "Reviewer")
    : named(job.data.assignee, "Preparer");
}

const phrases: Record<string, string> = {
  create: "created the request",
  assign: "changed who works on the request",
  refreshInputs: "reopened the request for a new calculation",
  upload: "uploaded evidence",
  sample: "added the 12 sample statements",
  saveLater: "saved values for later",
  entry: "confirmed statement values",
  aside: "set a file aside",
  distinct: "kept two similar files as different",
  resolveDuplicate: "set a duplicate aside",
  reuse: "reused approved evidence",
  adjustReuse: "reused approved evidence to adjust",
  rejectReuse: "rejected a reuse suggestion",
  addFuel: "added another fuel",
  estimate: "declared an estimate",
  submit: "sent the answers for review",
  approve: "approved every figure",
  figure: "approved an answer",
  return: "returned the request with a comment",
  returnField: "returned a value with a comment",
  release: "released the report",
  correct: "started a correction",
  read: "marked notifications as read",
  profile: "updated their settings",
  password: "changed their password",
  forgot: "asked for a password reset link",
};

// Turns a stored action code into words. Account events already read as text.
export function phrase(action: string) {
  if (phrases[action]) return phrases[action];
  const [first, ...rest] = action.split(" · ");
  if (first === "Approved") return "approved “" + rest.join(" · ") + "”";
  if (first.startsWith("Checked ")) return "checked a value read from a file";
  const setting: Record<string, string> = {
    company: "changed company settings",
    site: "saved a site",
    role: "changed a role",
    support: "answered a support request",
    suspend: "suspended a team member",
    restore: "restored a team member",
    close: "closed the company account",
    remind: "sent a reminder",
    invite: "invited a team member",
    reinvite: "sent an invitation again",
    cancel: "cancelled an invitation",
    finish: "set up an account",
  };
  if (setting[first])
    return setting[first] + (first === "site" ? " · " + rest.join(" · ") : "");
  // Settings changes are stored as "code · id".
  if (rest.length && phrases[first]) return phrases[first];
  // Account history stores internal ids for people; they mean nothing to a reader.
  return action.replace(/ [0-9a-f]{8}-[0-9a-f-]{27}/g, " a team member");
}

export const sentence = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

export const period = (j: Pick<Job, "start" | "end">) =>
  date(j.start) + " to " + date(j.end);

export const plural = (n: number, one: string, many = one + "s") =>
  n + " " + (n === 1 ? one : many);
