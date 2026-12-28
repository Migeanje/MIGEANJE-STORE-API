/*
 * A workflow ends by reading its grouped events from the event bus, which with
 * Redis down never answers. The filing workflows stage none that a subscriber
 * reads, so they skip that step and the book stays open (S2.3).
 */
export const WITHOUT_EVENT_GROUP = { preventReleaseEvents: true }
