/*
 * A workflow ends by reading its grouped events from the event bus, which with
 * Redis down never answers. The complaints workflows stage none that a
 * subscriber reads, so they skip that step: the book stays open (S2.3), and an
 * answer or a resend does not hang after it is stored or sent.
 */
export const WITHOUT_EVENT_GROUP = { preventReleaseEvents: true }
