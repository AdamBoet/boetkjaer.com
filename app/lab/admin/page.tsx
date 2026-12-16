import { requirePage } from "@/lib/auth";
import { listUsers } from "@/lib/users";
import AdminDashboard from "./AdminDashboard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin" };

export default async function AdminPage() {
  await requirePage("admin");
  return <AdminDashboard initialUsers={await listUsers()} />;
}
