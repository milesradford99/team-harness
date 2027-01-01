// The two kinds of events pushed over the Feishu long connection. Field names follow the Feishu documentation; only the
// ones in use are listed.

export type UserId = { open_id?: string; union_id?: string };
export type ReceiveEvent = {
  sender?: { sender_id?: UserId; sender_type?: string };
  message: {
    message_id: string;
    root_id?: string;
    parent_id?: string;
    thread_id?: string;
    chat_id: string;
    /** p2p is a private chat. */
    chat_type?: string;
    /** Timestamp in milliseconds. */
    create_time?: string;
    message_type: string;
    content: string;
    mentions?: { key: string; id: { open_id?: string }; name?: string }[];
  };
};
/** Someone clicked a card. */
export type CardEvent = {
  /**
   * The SDK flattens the event header into this; event_id stays the same when the platform pushes the same callback
   * again.
   */
  event_id?: string;
  operator?: UserId;
  action?: {
    value?: { th_card?: string; th_button?: string; th_thread?: string; th_field?: string };
    /** What was chosen in a form, by the name of each element. */
    form_value?: Record<string, unknown>;
    /** What was typed in an input outside a form. */
    input_value?: string;
  };
  context?: { open_chat_id?: string; open_message_id?: string };
};
