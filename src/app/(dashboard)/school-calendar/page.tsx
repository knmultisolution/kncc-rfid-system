import { redirect } from "next/navigation";

/** School calendar has been retired; its historical database data is preserved. */
export default function RetiredSchoolCalendarPage() {
  redirect("/reports");
}
