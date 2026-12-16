import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import Sidebar from "../components/Sidebar";
import MobileNav from "../components/MobileNav";
import { UserProvider } from "../components/UserContext";
import { ReviewingProvider } from "../components/ReviewingContext";

export default async function LabLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect("/login");
  return (
    <UserProvider user={user}>
    <ReviewingProvider>
      <div className="flex min-h-screen">
        <Sidebar user={user} />
        <MobileNav user={user} />
        <main className="flex-1 min-w-0 px-4 sm:px-8 pb-4 sm:pb-8 pt-20 md:pt-8">{children}</main>
      </div>
    </ReviewingProvider>
    </UserProvider>
  );
}
