export interface TelegramReplyContext {
  reply(text: string): Promise<unknown>;
}

const USER_ERROR_MESSAGE = "در انجام درخواست خطایی رخ داد. چند لحظه بعد دوباره تلاش کن.";

export async function handleTelegramUpdateError(
  ctx: TelegramReplyContext,
  log: (message: string) => void = (message) => console.error(message),
): Promise<void> {
  log("Telegram bot update failed.");
  try {
    await ctx.reply(USER_ERROR_MESSAGE);
  } catch {
    log("Could not notify Telegram user about the failed update.");
  }
}
