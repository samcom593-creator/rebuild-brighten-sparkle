const LINK_CHECK_TIMEOUT_MS = 10_000;

export async function checkPublicLink<T>(request: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("The link check took too long. Try the same link again."));
        controller.abort();
      }, LINK_CHECK_TIMEOUT_MS);
    });
    return await Promise.race([request(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
