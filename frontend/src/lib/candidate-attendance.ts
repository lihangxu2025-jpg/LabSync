/**
 * Reply status for one project member, as returned in the `members` field of GET /calendar/candidates.
 */
export type MemberStatus = { userId: string; name: string; hasSubmitted: boolean };
export type CandidateAttendance = { availableUserIds: string[]; unavailableUserIds: string[] };
export type AttendanceGroup = {
  kind: "available" | "unavailable" | "notReplied";
  label: string;
  members: MemberStatus[];
};

/**
 * Group one candidate's invitees for its result card. `members` must come from the same candidates response
 * as the candidate, so reply status and attendance describe the same database snapshot. An invitee who could
 * not attend is "Not yet replied" when they had no submission for the week, and "Unavailable for this time"
 * when they had one, including an empty one. Names follow the order of `members` (by name).
 */
export function groupCandidateMembers(candidate: CandidateAttendance, members: readonly MemberStatus[]): AttendanceGroup[] {
  const byId = new Map(members.map((member) => [member.userId, member]));
  const ordered = (ids: readonly string[]) => {
    const wanted = new Set(ids);
    return members.filter(({ userId }) => wanted.has(userId)).concat(ids.filter((id) => !byId.has(id))
      .map((id) => ({ userId: id, name: "Unknown member", hasSubmitted: true })));
  };
  const unavailable = ordered(candidate.unavailableUserIds);
  return [
    { kind: "available", label: "Can attend the full meeting", members: ordered(candidate.availableUserIds) },
    { kind: "unavailable", label: "Unavailable for this time", members: unavailable.filter(({ hasSubmitted }) => hasSubmitted) },
    { kind: "notReplied", label: "Not yet replied", members: unavailable.filter(({ hasSubmitted }) => !hasSubmitted) },
  ];
}
