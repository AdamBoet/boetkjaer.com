import { requirePage } from "@/lib/auth";
import type { Metadata } from "next";
import HanziDashboard from "./HanziDashboard";
import { fetchMandarinData } from "./fetch-mandarin-data";
import { fetchRecentReviews } from "@/lib/review-log";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mandarin",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Mandarin",
  },
};

export default async function HanziPage() {
  const user = await requirePage("mandarin");
  // Today's reviews come along so the deck list can show New and Due at once.
  // The study day starts at 02:00 where the user is, which the server doesn't
  // know, so this covers the longest one possible (25 hours, when the clocks
  // change) and the browser picks out today. Failing is fine: it asks again.
  const [{ stats, cards, wordsPhrases, hsk3Coverage }, recentReviews] = await Promise.all([
    fetchMandarinData(user),
    fetchRecentReviews(user.id, new Date(Date.now() - 25 * 3600_000).toISOString()).catch(() => null),
  ]);

  return (
    <HanziDashboard
      initialStats={stats}
      initialCards={cards}
      hsk3Coverage={hsk3Coverage}
      wordsPhrases={wordsPhrases}
      recentReviews={recentReviews}
    />
  );
}
