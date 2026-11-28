import { blockDeploymentRefreshWhile, holdDeploymentSubmission } from "./deploymentRefresh";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type FieldValue = string | boolean;
type FieldDraft = { from: FieldValue; to: FieldValue };

const scopeSelector = "form,[data-deployment-form],[role=dialog]";
const fieldSelector = "input,textarea,select";
const submitted = new Map<HTMLFormElement, HTMLElement | null>();
const fields = new Map<Field, { scope: Element; initial: FieldValue }>();
let visited = new WeakSet<Element>();
let userId: string | null = null;
let installed = false;

export function setDeploymentDraftUser(id: string | null) {
  if (id === userId) return;
  fields.clear();
  submitted.clear();
  visited = new WeakSet<Element>();
  userId = id;
}

function storageKey(account: string, name: string) {
  return `galaxy.deployment.draft.${encodeURIComponent(account)}.${encodeURIComponent(name)}`;
}

export function readDeploymentDraft(account: string, name: string): unknown {
  try {
    const raw = window.sessionStorage.getItem(storageKey(account, name));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeDeploymentDraft(account: string, name: string, value: unknown) {
  try {
    const key = storageKey(account, name);
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A browser can disable storage. The in-memory dirty check still defers refresh.
    return;
  }
}

function scopeFor(field: Field) {
  if (field.closest("[role=search],[data-deployment-draft-managed]")) return null;
  const explicitScope = field.closest(scopeSelector);
  if (explicitScope) return explicitScope;
  const dashboard = /^\/(dashboard|admin)(?:\/|$)/.test(window.location.pathname);
  if (!dashboard || /\b(search|filter)\b/i.test(identity(field))) return null;
  return field.closest("main");
}

function controlValue(field: Field): FieldValue {
  if (field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type)) return field.checked;
  return field.value;
}

function initialValue(field: Field): FieldValue {
  if (field instanceof HTMLSelectElement) return field.options[0]?.value ?? "";
  return field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type)
    ? field.defaultChecked : field.defaultValue;
}

function editable(field: Field): boolean {
  return !(field instanceof HTMLInputElement && ["button", "submit", "reset", "search"].includes(field.type))
    && !field.closest("[role=search]");
}

function identity(field: Field): string {
  return field.name || field.getAttribute("aria-label") || field.getAttribute("placeholder") || "";
}

function draftIdentity(field: Field) {
  const key = identity(field);
  const privateType = field instanceof HTMLInputElement && ["password", "file", "hidden", "checkbox", "radio"].includes(field.type);
  const privateName = /password|secret|token|credential|authorization|routing|ssn|social.security|credit.card|api.key|bank.account/i
    .test([key, field.id, field.autocomplete].join(" "));
  return privateType || privateName || field.closest("[data-no-deployment-draft]") ? "" : key;
}

function scopeIdentity(scope: Element) {
  const heading = scope.querySelector("h1,h2,h3,[role=heading],legend")?.textContent?.trim();
  const label = scope.getAttribute("data-deployment-form") || (scope.id.includes(":") ? "" : scope.id) || scope.getAttribute("aria-label") || heading;
  const fieldNames = Array.from(scope.querySelectorAll<Field>(fieldSelector), identity).filter(Boolean);
  return `${window.location.pathname}:${label || fieldNames.join("|")}`;
}

function formDraft(scope: Element) {
  if (!userId) return;
  const draft: Record<string, FieldDraft> = Object.create(null);
  for (const [field, observed] of fields) {
    if (!field.isConnected || observed.scope !== scope) continue;
    const key = draftIdentity(field);
    const to = controlValue(field);
    if (key && to !== observed.initial && (typeof to !== "string" || to.length < 16_000)) {
      draft[key] = { from: observed.initial, to };
    }
  }
  writeDeploymentDraft(userId, scopeIdentity(scope), Object.keys(draft).length ? draft : null);
}

function restoreForm(scope: Element) {
  if (!userId || visited.has(scope)) return;
  visited.add(scope);
  const account = userId;
  const name = scopeIdentity(scope);
  const saved = readDeploymentDraft(account, name);
  if (!saved || typeof saved !== "object") return;
  const matches = [...scope.querySelectorAll<Field>(fieldSelector)].flatMap((field) => {
    const key = draftIdentity(field);
    const item = key && Object.prototype.hasOwnProperty.call(saved, key) ? (saved as Record<string, FieldDraft>)[key] : null;
    return item && typeof item.to === "string" && typeof item.from === "string" && controlValue(field) === item.from
      ? [{ field, item }] : [];
  });
  if (!matches.length) return;
  void import("sonner").then(({ toast }) => {
    if (!scope.isConnected || userId !== account) return;
    toast.message("Unsaved draft available", {
      action: {
        label: "Restore",
        onClick: () => {
          if (!scope.isConnected || userId !== account) return;
          for (const { field, item } of matches) {
            if (!field.isConnected || controlValue(field) !== item.from) continue;
            fields.set(field, { scope, initial: item.from });
            const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
            setter?.call(field, item.to);
            field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
          }
        },
      },
      cancel: { label: "Discard", onClick: () => writeDeploymentDraft(account, name, null) },
    });
  }).catch(() => {
    // Keep the draft available if the notification chunk is still updating.
    visited.delete(scope);
  });

}

function fieldFrom(event: Event): Field | null {
  const target = event.target;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
    ? target : null;
}

function dirtyForms() {
  let dirty = false;
  const cleanScopes = new Set<Element>();
  for (const [field, record] of fields) {
    if (!field.isConnected) {
      fields.delete(field);
    } else if (controlValue(field) !== record.initial) {
      dirty = true;
    } else {
      cleanScopes.add(record.scope);
    }
  }
  cleanScopes.forEach(formDraft);
  let submitting = false;
  for (const [form, button] of submitted) {
    if (form.isConnected && button?.matches(":disabled")) submitting = true;
    else submitted.delete(form);
  }
  return dirty || submitting || Boolean(document.querySelector(
    'form[aria-busy="true"],[data-deployment-form][aria-busy="true"],[role=dialog][aria-busy="true"]',
  ));
}

export function installDeploymentDrafts() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  blockDeploymentRefreshWhile(dirtyForms);

  document.addEventListener("focusin", (event) => {
    const field = fieldFrom(event);
    if (!field && event.target instanceof HTMLElement && event.target.matches('[role="combobox"]')) {
      const scope = event.target.closest(scopeSelector);
      for (const control of scope?.querySelectorAll<Field>("select") ?? []) {
        if (!fields.has(control) && scopeFor(control)) fields.set(control, { scope, initial: controlValue(control) });
      }
    }
    const scope = field && scopeFor(field);
    if (!field || !scope || !editable(field)) return;
    restoreForm(scope);
    const controls = field instanceof HTMLInputElement && field.type === "radio"
      ? [...scope.querySelectorAll<Field>('input[type="radio"]')].filter((control) => control.name === field.name)
      : [field];
    for (const control of controls) {
      if (!fields.has(control)) fields.set(control, { scope, initial: controlValue(control) });
    }
  }, true);

  function onEdit(event: Event) {
    const field = fieldFrom(event);
    const scope = field && scopeFor(field);
    if (!field || !scope || !editable(field)) return;
    if (!fields.has(field)) fields.set(field, { scope, initial: initialValue(field) });
    formDraft(scope);
  }
  document.addEventListener("input", onEdit, true);
  document.addEventListener("change", onEdit, true);

  document.addEventListener("submit", (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    submitted.set(event.target, event.submitter);
    formDraft(event.target);
    const release = holdDeploymentSubmission();
    release();
  }, true);
  document.addEventListener("reset", (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    for (const [field, record] of fields) {
      if (record.scope === event.target) fields.delete(field);
    }
    if (userId) writeDeploymentDraft(userId, scopeIdentity(event.target), null);
  }, true);
}
