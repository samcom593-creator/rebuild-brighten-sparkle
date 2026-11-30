export const CLIENT_SERVICE_EVENTS = {
  "https://api.calendly.com/event_types/29a1efd9-07dc-430b-ae57-80077681087b": {
    intent: "policy", slug: "current-policy-review-with-sam",
  },
  "https://api.calendly.com/event_types/863b8df9-1d4e-4ed5-8862-4050b4c31b68": {
    intent: "application", slug: "finish-your-life-insurance-application",
  },
  "https://api.calendly.com/event_types/3bf7a5e6-8f95-4251-ade1-41f4c1c9effc": {
    intent: "coverage", slug: "life-insurance-coverage-review",
  },
  "https://api.calendly.com/event_types/2e17e1e6-59a4-40d5-9d07-89606ef5aad5": {
    intent: "policy", slug: "mortgage-review",
  },
} as const;

type CalendlyEvent = {
  event_type?: string | { uri?: string };
  uri?: string;
  start_time?: string;
  status?: string;
  cancellation?: { created_at?: string };
  location?: { location?: string };
};

type CalendlyInvitee = {
  uri?: string;
  name?: string;
  email?: string;
  phone?: string;
  text_reminder_number?: string;
  status?: string;
  cancellation?: { created_at?: string };
  old_invitee?: string;
  no_show?: unknown;
  tracking?: { utm_content?: string };
};

export const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function clientServiceEventType(event: CalendlyEvent) {
  const uri = typeof event.event_type === "string" ? event.event_type : event.event_type?.uri;
  if (!uri || !Object.hasOwn(CLIENT_SERVICE_EVENTS, uri)) return null;
  return uri as keyof typeof CLIENT_SERVICE_EVENTS;
}

export function clientServiceBooking(event: CalendlyEvent, invitee: CalendlyInvitee, canceled = false) {
  const uri = clientServiceEventType(event);
  if (!uri || !event.uri || !event.start_time || !invitee.uri) return null;
  const key = invitee.tracking?.utm_content ?? "";
  const isCanceled = canceled || invitee.status === "canceled" || event.status === "canceled";
  return {
    p_event_type_uri: uri,
    p_intent: CLIENT_SERVICE_EVENTS[uri].intent,
    p_event_uri: event.uri,
    p_invitee_uri: invitee.uri,
    p_scheduled_at: event.start_time,
    p_canceled_at: isCanceled ? invitee.cancellation?.created_at ?? event.cancellation?.created_at ?? new Date().toISOString() : null,
    p_no_show: Boolean(invitee.no_show && typeof invitee.no_show === "object"),
    p_old_invitee_uri: typeof invitee.old_invitee === "string" ? invitee.old_invitee : null,
    p_request_key: UUID_PATTERN.test(key) ? key : null,
    p_first_name: invitee.name ?? null,
    p_email: invitee.email ?? null,
    p_phone: invitee.phone ?? invitee.text_reminder_number ?? event.location?.location ?? null,
  };
}
