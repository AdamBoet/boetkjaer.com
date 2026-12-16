import { CARD_SOURCES, type CardSource } from "./card-fields";
import type { SessionUser } from "./pages";

// Random words and 成语 are built from Adam's own screenshots, so other
// users only have the two shared decks.
export const decksFor = (isAdmin: boolean): readonly CardSource[] => (isAdmin ? CARD_SOURCES : ["hanzi", "hsk3"]);

export const ownsDeck = (user: SessionUser, source: unknown): source is CardSource =>
  (decksFor(user.isAdmin) as readonly unknown[]).includes(source);
