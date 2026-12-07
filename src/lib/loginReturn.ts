export interface LoginReturnLocation {
  pathname?: string;
  search?: string;
  hash?: string;
}

export function readLoginReturn(from: LoginReturnLocation | undefined) {
  const pathname = from?.pathname;
  if (!pathname || !/^\/(?!\/)/.test(pathname) || /[\\?#]/.test(pathname)
    || pathname.split("/").some(part => part === "." || part === "..")
    || /^\/(login|agent-login|magic-login|reset-password)\b/.test(pathname)) return null;
  const anchor = /^#[a-z][\w-]*$/i.test(from?.hash ?? "") ? from!.hash : "";
  return { pathname, href: `${pathname}${from?.search?.startsWith("?") ? from.search : ""}${anchor}` };
}
