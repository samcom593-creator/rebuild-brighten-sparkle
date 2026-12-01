import { withRequestDeadline } from "./requestDeadline";

export function checkPublicLink<T>(request: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  return withRequestDeadline(10_000, "The link check took too long. Try the same link again.", request);
}
