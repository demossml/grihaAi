/** W9.6: состояние попапа агенды дока календаря. */
export interface CaldockPopState {
  open: boolean;
  date: string;
}

export type CaldockPopEvent = { type: "toggle"; date: string } | { type: "open"; date: string } | { type: "close" } | { type: "escape" } | { type: "outside" };

export function caldockPopReducer(state: CaldockPopState, event: CaldockPopEvent): CaldockPopState {
  switch (event.type) {
    case "toggle":
      return { open: !state.open, date: event.date };
    case "open":
      return { open: true, date: event.date };
    case "close":
    case "escape":
    case "outside":
      return { open: false, date: state.date };
    default:
      return state;
  }
}
