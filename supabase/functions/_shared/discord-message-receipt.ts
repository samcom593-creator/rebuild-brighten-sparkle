export function isDiscordMessageId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{16,19}$/.test(value);
}

// A successful webhook request can already be visible in the channel.
export class DiscordReceiptMissingError extends Error {
  constructor() {
    super("Discord accepted the request without a message ID. Check the channel before resending.");
    this.name = "DiscordReceiptMissingError";
  }
}

export function checkDiscordNotificationReceipt(response: Record<string, unknown>): void {
  if (response.terminal === "receipt_missing") throw new DiscordReceiptMissingError();
  if (response.ok === true && !response.suppressed && !response.error && !isDiscordMessageId(response.provider_message_id)) {
    throw new DiscordReceiptMissingError();
  }
}
