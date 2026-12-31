// Shared gate for Sam's private dashboard tools. Database RLS remains authoritative.
export const SAM_EMAILS = new Set<string>([
  "sam.com593@gmail.com",
  "sam@galaxyfinancial.org",
]);

export function isSamEmail(email?: string | null): boolean {
  return Boolean(email && SAM_EMAILS.has(email.toLowerCase()));
}

// The dialer's active seat can be on either owner login. The RPCs still enforce access.
export function isDialerOwner(userId: string | undefined, isAdmin: boolean): boolean {
  return isAdmin && (userId === "71826bba-5577-4810-a226-1f6f2ad5288a" ||
    userId === "811fc5f4-05f4-446e-a916-445ce7fd051f");
}
