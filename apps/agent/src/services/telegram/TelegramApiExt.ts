/**
 * Typed wrappers for Telegram Bot API 10.x methods.
 * The raw caller is injected so tests run without network and production can
 * fall back to legacy sendMessage when a method is unavailable.
 */
export type TelegramRawCall = (
  method: string,
  payload: Record<string, unknown>,
) => Promise<unknown>;

export interface TelegramDraftOptions {
  messageThreadId?: number;
  canStop?: boolean;
  keepOnStop?: boolean;
}

export interface TelegramEphemeralOptions {
  receiverUserId?: number;
  callbackQueryId?: string;
  replaceCallbackQueryMessage?: boolean;
  messageThreadId?: number;
  parseMode?: "HTML";
  replyMarkup?: unknown;
}

export interface TelegramWidgetExtra {
  messageThreadId?: number;
  width?: number;
  height?: number;
  caption?: string;
  allowQueries?: boolean;
  isShared?: boolean;
  publicData?: string;
  chatData?: string;
  protectContent?: boolean;
  showCaptionAboveMedia?: boolean;
  replyMarkup?: unknown;
}

export interface TelegramWidgetSendResult {
  messageId: number;
  widgetId?: string;
}

export interface TelegramBotSettings {
  supportsInlineQueries?: boolean;
  inlineQueryPlaceholder?: string;
  needsInlineQueryLocation?: boolean;
  inlineFeedbackShareDenominator?: number;
  canJoinGroups?: boolean;
  canReadAllGroupMessages?: boolean;
  canConnectToBusiness?: boolean;
  canManageBots?: boolean;
  supportsGuestQueries?: boolean;
  supportsJoinRequestQueries?: boolean;
  hasTopicsEnabled?: boolean;
  allowsUsersToCreateTopics?: boolean;
  hasTopicSidebar?: boolean;
  canCommunicateWithBots?: boolean;
  callbackQueryMode?: "default" | "auto" | "inline";
}

export interface TelegramPollOptionInput {
  text: string;
  media?: unknown;
}

export interface TelegramPollInput {
  question: string;
  options: Array<string | TelegramPollOptionInput>;
  isAnonymous?: boolean;
  type?: "regular" | "quiz";
  allowsMultipleAnswers?: boolean;
  allowsRevoting?: boolean;
  shuffleOptions?: boolean;
  allowAddingOptions?: boolean;
  hideResultsUntilCloses?: boolean;
  membersOnly?: boolean;
  countryCodes?: string[];
  correctOptionIds?: number[];
  explanation?: string;
  openPeriod?: number;
  closeDate?: number;
  isClosed?: boolean;
  description?: string;
  messageThreadId?: number;
  disableNotification?: boolean;
  protectContent?: boolean;
}

export class TelegramApiExt {
  constructor(private readonly rawCall?: TelegramRawCall) {}

  get available(): boolean {
    return Boolean(this.rawCall);
  }

  private async call(method: string, payload: Record<string, unknown>): Promise<unknown> {
    if (!this.rawCall) throw new Error("raw Telegram API unavailable");
    return this.rawCall(method, payload);
  }

  /** Streaming draft (private chats only); the same draft_id replaces the previous text. */
  async sendMessageDraft(
    chatId: number,
    draftId: number,
    text: string,
    extra: TelegramDraftOptions = {},
  ): Promise<void> {
    await this.call("sendMessageDraft", {
      chat_id: chatId,
      draft_id: draftId,
      text,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.canStop !== undefined ? { can_stop: extra.canStop } : {}),
      ...(extra.keepOnStop !== undefined ? { keep_on_stop: extra.keepOnStop } : {}),
    });
  }

  /** Rich message (InputRichMessage with exactly one of html/markdown/blocks). */
  async sendRichMessage(
    chatId: number,
    rich: Record<string, unknown>,
    extra: { messageThreadId?: number; businessConnectionId?: string } = {},
  ): Promise<void> {
    await this.call("sendRichMessage", {
      chat_id: chatId,
      rich_message: rich,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.businessConnectionId
        ? { business_connection_id: extra.businessConnectionId }
        : {}),
    });
  }

  async sendRichMessageDraft(
    chatId: number,
    draftId: number,
    rich: Record<string, unknown>,
    extra: TelegramDraftOptions = {},
  ): Promise<void> {
    await this.call("sendRichMessageDraft", {
      chat_id: chatId,
      draft_id: draftId,
      rich_message: rich,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.canStop !== undefined ? { can_stop: extra.canStop } : {}),
      ...(extra.keepOnStop !== undefined ? { keep_on_stop: extra.keepOnStop } : {}),
    });
  }

  /** Ephemeral message (10.3+): params live under ephemeral_message_parameters. */
  async sendEphemeralMessage(
    chatId: number,
    text: string,
    extra: TelegramEphemeralOptions = {},
  ): Promise<void> {
    const ephemeral: Record<string, unknown> = {};
    if (extra.receiverUserId !== undefined) ephemeral.receiver_user_id = extra.receiverUserId;
    if (extra.callbackQueryId !== undefined) ephemeral.callback_query_id = extra.callbackQueryId;
    if (extra.replaceCallbackQueryMessage !== undefined) {
      ephemeral.replace_callback_query_message = extra.replaceCallbackQueryMessage;
    }
    await this.call("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: extra.parseMode ?? "HTML",
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(Object.keys(ephemeral).length > 0 ? { ephemeral_message_parameters: ephemeral } : {}),
      ...(extra.replyMarkup !== undefined ? { reply_markup: extra.replyMarkup } : {}),
    });
  }

  async editEphemeralMessageText(
    chatId: number,
    receiverUserId: number,
    ephemeralMessageId: number,
    text: string,
    extra: { parseMode?: "HTML"; replyMarkup?: unknown } = {},
  ): Promise<void> {
    await this.call("editEphemeralMessageText", {
      chat_id: chatId,
      receiver_user_id: receiverUserId,
      ephemeral_message_id: ephemeralMessageId,
      text,
      ...(extra.parseMode ? { parse_mode: extra.parseMode } : {}),
      ...(extra.replyMarkup !== undefined ? { reply_markup: extra.replyMarkup } : {}),
    });
  }

  async editEphemeralMessageReplyMarkup(
    chatId: number,
    receiverUserId: number,
    ephemeralMessageId: number,
    replyMarkup: unknown,
  ): Promise<void> {
    await this.call("editEphemeralMessageReplyMarkup", {
      chat_id: chatId,
      receiver_user_id: receiverUserId,
      ephemeral_message_id: ephemeralMessageId,
      reply_markup: replyMarkup,
    });
  }

  async deleteEphemeralMessage(
    chatId: number,
    receiverUserId: number,
    ephemeralMessageId: number,
  ): Promise<void> {
    await this.call("deleteEphemeralMessage", {
      chat_id: chatId,
      receiver_user_id: receiverUserId,
      ephemeral_message_id: ephemeralMessageId,
    });
  }

  async sendWidget(
    chatId: number,
    html: string,
    extra: TelegramWidgetExtra = {},
  ): Promise<TelegramWidgetSendResult> {
    const result = (await this.call("sendWidget", {
      chat_id: chatId,
      html,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.width !== undefined ? { width: extra.width } : {}),
      ...(extra.height !== undefined ? { height: extra.height } : {}),
      ...(extra.caption !== undefined ? { caption: extra.caption } : {}),
      ...(extra.allowQueries !== undefined ? { allow_queries: extra.allowQueries } : {}),
      ...(extra.isShared !== undefined ? { is_shared: extra.isShared } : {}),
      ...(extra.publicData !== undefined ? { public_data: extra.publicData } : {}),
      ...(extra.chatData !== undefined ? { chat_data: extra.chatData } : {}),
      ...(extra.protectContent !== undefined ? { protect_content: extra.protectContent } : {}),
      ...(extra.showCaptionAboveMedia !== undefined
        ? { show_caption_above_media: extra.showCaptionAboveMedia }
        : {}),
      ...(extra.replyMarkup !== undefined ? { reply_markup: extra.replyMarkup } : {}),
    })) as { message_id?: number; widget?: { id?: string } } | undefined;
    const messageId = Number(result?.message_id ?? 0);
    const widgetId = result?.widget?.id;
    return { messageId, ...(widgetId ? { widgetId } : {}) };
  }

  async sendSharedWidget(
    chatId: number,
    widgetId: string,
    extra: TelegramWidgetExtra = {},
  ): Promise<TelegramWidgetSendResult> {
    const result = (await this.call("sendSharedWidget", {
      chat_id: chatId,
      widget_id: widgetId,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.caption !== undefined ? { caption: extra.caption } : {}),
      ...(extra.chatData !== undefined ? { chat_data: extra.chatData } : {}),
      ...(extra.showCaptionAboveMedia !== undefined
        ? { show_caption_above_media: extra.showCaptionAboveMedia }
        : {}),
      ...(extra.replyMarkup !== undefined ? { reply_markup: extra.replyMarkup } : {}),
    })) as { message_id?: number; widget?: { id?: string } } | undefined;
    const messageId = Number(result?.message_id ?? 0);
    const resolvedWidgetId = result?.widget?.id ?? widgetId;
    return { messageId, widgetId: resolvedWidgetId };
  }

  async answerWidgetQuery(widgetQueryId: string, data?: string): Promise<void> {
    await this.call("answerWidgetQuery", {
      widget_query_id: widgetQueryId,
      ...(data !== undefined ? { data } : {}),
    });
  }

  async editMessageWidgetData(
    chatId: number,
    messageId: number,
    data: { chatData?: string; publicData?: string },
  ): Promise<void> {
    await this.call("editMessageWidgetData", {
      chat_id: chatId,
      message_id: messageId,
      ...(data.chatData !== undefined ? { chat_data: data.chatData } : {}),
      ...(data.publicData !== undefined ? { public_data: data.publicData } : {}),
    });
  }

  async editSharedWidgetData(
    widgetId: string,
    data: { publicData?: string; cacheTime?: number },
  ): Promise<void> {
    await this.call("editSharedWidgetData", {
      widget_id: widgetId,
      ...(data.publicData !== undefined ? { public_data: data.publicData } : {}),
      ...(data.cacheTime !== undefined ? { cache_time: data.cacheTime } : {}),
    });
  }

  async sendPoll(
    chatId: number,
    input: TelegramPollInput,
    extra: { businessConnectionId?: string } = {},
  ): Promise<{ messageId: number; pollId?: string }> {
    const options = input.options.map((option) =>
      typeof option === "string" ? { text: option } : option,
    );
    const result = (await this.call("sendPoll", {
      chat_id: chatId,
      question: input.question,
      options,
      ...(input.isAnonymous !== undefined ? { is_anonymous: input.isAnonymous } : {}),
      ...(input.type ? { type: input.type } : {}),
      ...(input.allowsMultipleAnswers !== undefined
        ? { allows_multiple_answers: input.allowsMultipleAnswers }
        : {}),
      ...(input.allowsRevoting !== undefined ? { allows_revoting: input.allowsRevoting } : {}),
      ...(input.shuffleOptions !== undefined ? { shuffle_options: input.shuffleOptions } : {}),
      ...(input.allowAddingOptions !== undefined
        ? { allow_adding_options: input.allowAddingOptions }
        : {}),
      ...(input.hideResultsUntilCloses !== undefined
        ? { hide_results_until_closes: input.hideResultsUntilCloses }
        : {}),
      ...(input.membersOnly !== undefined ? { members_only: input.membersOnly } : {}),
      ...(input.countryCodes !== undefined ? { country_codes: input.countryCodes } : {}),
      ...(input.correctOptionIds !== undefined
        ? { correct_option_ids: input.correctOptionIds }
        : {}),
      ...(input.explanation !== undefined ? { explanation: input.explanation } : {}),
      ...(input.openPeriod !== undefined ? { open_period: input.openPeriod } : {}),
      ...(input.closeDate !== undefined ? { close_date: input.closeDate } : {}),
      ...(input.isClosed !== undefined ? { is_closed: input.isClosed } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.messageThreadId !== undefined ? { message_thread_id: input.messageThreadId } : {}),
      ...(input.disableNotification !== undefined
        ? { disable_notification: input.disableNotification }
        : {}),
      ...(input.protectContent !== undefined ? { protect_content: input.protectContent } : {}),
      ...(extra.businessConnectionId
        ? { business_connection_id: extra.businessConnectionId }
        : {}),
    })) as { message_id?: number; poll?: { id?: string } } | undefined;
    return {
      messageId: Number(result?.message_id ?? 0),
      ...(result?.poll?.id ? { pollId: result.poll.id } : {}),
    };
  }

  async setMySettings(settings: TelegramBotSettings): Promise<void> {
    const payload: Record<string, unknown> = {};
    if (settings.supportsInlineQueries !== undefined) {
      payload.supports_inline_queries = settings.supportsInlineQueries;
    }
    if (settings.inlineQueryPlaceholder !== undefined) {
      payload.inline_query_placeholder = settings.inlineQueryPlaceholder;
    }
    if (settings.needsInlineQueryLocation !== undefined) {
      payload.needs_inline_query_location = settings.needsInlineQueryLocation;
    }
    if (settings.inlineFeedbackShareDenominator !== undefined) {
      payload.inline_feedback_share_denominator = settings.inlineFeedbackShareDenominator;
    }
    if (settings.canJoinGroups !== undefined) payload.can_join_groups = settings.canJoinGroups;
    if (settings.canReadAllGroupMessages !== undefined) {
      payload.can_read_all_group_messages = settings.canReadAllGroupMessages;
    }
    if (settings.canConnectToBusiness !== undefined) {
      payload.can_connect_to_business = settings.canConnectToBusiness;
    }
    if (settings.canManageBots !== undefined) payload.can_manage_bots = settings.canManageBots;
    if (settings.supportsGuestQueries !== undefined) {
      payload.supports_guest_queries = settings.supportsGuestQueries;
    }
    if (settings.supportsJoinRequestQueries !== undefined) {
      payload.supports_join_request_queries = settings.supportsJoinRequestQueries;
    }
    if (settings.hasTopicsEnabled !== undefined) {
      payload.has_topics_enabled = settings.hasTopicsEnabled;
    }
    if (settings.allowsUsersToCreateTopics !== undefined) {
      payload.allows_users_to_create_topics = settings.allowsUsersToCreateTopics;
    }
    if (settings.hasTopicSidebar !== undefined) {
      payload.has_topic_sidebar = settings.hasTopicSidebar;
    }
    if (settings.canCommunicateWithBots !== undefined) {
      payload.can_communicate_with_bots = settings.canCommunicateWithBots;
    }
    if (settings.callbackQueryMode !== undefined) {
      payload.callback_query_mode = settings.callbackQueryMode;
    }
    await this.call("setMySettings", payload);
  }

  async getBotFullInfo(): Promise<Record<string, unknown>> {
    const result = await this.call("getMe", {});
    return (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  }

  async getManagedBotToken(botId: string): Promise<string | undefined> {
    const result = await this.call("getManagedBotToken", { bot_id: botId });
    return typeof result === "string" ? result : undefined;
  }

  async sendBusinessMessage(
    chatId: number,
    businessConnectionId: string,
    text: string,
    extra: { parseMode?: "HTML"; replyMarkup?: unknown } = {},
  ): Promise<void> {
    await this.call("sendMessage", {
      chat_id: chatId,
      business_connection_id: businessConnectionId,
      text,
      ...(extra.parseMode ? { parse_mode: extra.parseMode } : {}),
      ...(extra.replyMarkup !== undefined ? { reply_markup: extra.replyMarkup } : {}),
    });
  }

  async answerGuestQuery(queryId: string, result: Record<string, unknown>): Promise<void> {
    await this.call("answerGuestQuery", {
      guest_query_id: queryId,
      result,
    });
  }

  async sendLivePhoto(
    chatId: number,
    photo: string,
    livePhoto: string,
    extra: { caption?: string; messageThreadId?: number } = {},
  ): Promise<void> {
    await this.call("sendLivePhoto", {
      chat_id: chatId,
      photo,
      live_photo: livePhoto,
      ...(extra.caption ? { caption: extra.caption } : {}),
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
    });
  }

  async deleteMessageReaction(
    chatId: number,
    messageId: number,
    userId?: number,
  ): Promise<void> {
    await this.call("deleteMessageReaction", {
      chat_id: chatId,
      message_id: messageId,
      ...(userId !== undefined ? { user_id: userId } : {}),
    });
  }

  async deleteAllMessageReactions(chatId: number, messageId: number): Promise<void> {
    await this.call("deleteAllMessageReactions", {
      chat_id: chatId,
      message_id: messageId,
    });
  }
}
