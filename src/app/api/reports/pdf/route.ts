import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAttendancePdf, type PdfColumn } from "@/lib/pdf-report";
import { defaultPermissionEnabled } from "@/lib/permissions";
import type { UserRole } from "@/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Kind = "present" | "absent" | "daily" | "monthly" | "grade" | "class" | "student" | "scans";
type Row = Record<string, any>;

function slDate() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (key: string) => parts.find((part) => part.type === key)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function slTime() {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (key: string) => parts.find((part) => part.type === key)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

function daysInMonth(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from({ length: last }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

function isValidIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isValidMonth(value: string) {
  if (!/^\d{4}-\d{2}$/.test(value)) return false;
  const monthNumber = Number(value.slice(5, 7));
  return monthNumber >= 1 && monthNumber <= 12;
}

function addOneDay(date: string) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function passedAbsentCutoff(day: string, today: string, now: string) {
  return day < today || (day === today && now >= "08:35");
}

async function fetchAll(makeQuery: () => any): Promise<Row[]> {
  const all: Row[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await makeQuery().range(offset, offset + 999);
    if (error) throw error;
    const page = (data ?? []) as Row[];
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

function displayTime(value?: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

export async function GET(request: NextRequest) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to download reports." }, { status: 401 });

  const { data: profile, error: profileError } = await supabase
    .from("profiles").select("id, role, status").eq("id", user.id).maybeSingle();
  if (profileError) return NextResponse.json({ error: profileError.message }, { status: 500 });
  if (!profile || profile.status !== "approved" || !profile.role) {
    return NextResponse.json({ error: "An approved account is required." }, { status: 403 });
  }

  const role = profile.role as UserRole;
  if (role !== "super_admin") {
    const { data: permission, error } = await supabase.from("role_permissions")
      .select("enabled").eq("role", role).eq("permission_key", "reports.export").maybeSingle();
    if (error) return NextResponse.json({ error: "Could not verify your report export permissions." }, { status: 503 });
    if (permission ? !permission.enabled : !defaultPermissionEnabled(role, "reports.export")) {
      return NextResponse.json({ error: "Your account cannot export reports." }, { status: 403 });
    }
  }

  const params = request.nextUrl.searchParams;
  const kind = (params.get("kind") || "daily") as Kind;
  const allowedKinds: Kind[] = ["present", "absent", "daily", "monthly", "grade", "class", "student", "scans"];
  if (!allowedKinds.includes(kind)) return NextResponse.json({ error: "Unsupported report type." }, { status: 400 });

  const date = params.get("date") || slDate();
  const month = params.get("month") || date.slice(0, 7);
  const gradeId = params.get("gradeId") || "";
  const classId = params.get("classId") || "";
  const studentId = params.get("studentId") || "";
  if ((kind === "monthly" || kind === "student") ? !isValidMonth(month) : !isValidIsoDate(date)) {
    return NextResponse.json({ error: "Invalid report date." }, { status: 400 });
  }
  if (kind === "student" && !studentId) return NextResponse.json({ error: "Choose a student first." }, { status: 400 });

  const today = slDate();
  const now = slTime();
  const rangeStart = kind === "monthly" || kind === "student" ? `${month}-01` : date;
  const rangeEnd = kind === "monthly" || kind === "student" ? daysInMonth(month).at(-1)! : date;
  if (rangeStart > today || ((kind !== "monthly" && kind !== "student") && date > today)) {
    return NextResponse.json({ error: "Future reports are not available." }, { status: 400 });
  }

  try {
    let studentQuery = () => {
      let query = supabase.from("students")
        .select("id, full_name, index_number, student_code, grade_id, division_id, class_id, registration_date, status, archived_at, grade:grades(name), division:divisions(name)")
        .order("full_name", { ascending: true });
      if (kind !== "student") query = query.eq("status", "active").is("archived_at", null);
      if (gradeId) query = query.eq("grade_id", gradeId);
      if (classId) query = query.eq("class_id", classId);
      if (studentId) query = query.eq("id", studentId);
      return query;
    };
    const students = await fetchAll(studentQuery);
    const studentIds = students.map((student) => student.id);

    const records = studentIds.length ? await fetchAll(() => supabase.from("attendance_records")
      .select("id, student_id, attendance_date, scan_time, attendance_type, status, absence_generated, is_manual_edit, edit_reason")
      .gte("attendance_date", rangeStart).lte("attendance_date", rangeEnd)
      .in("student_id", studentIds)
      .order("attendance_date", { ascending: true }).order("scan_time", { ascending: true })) : [];

    const recordMap = new Map<string, Row>();
    const exitMap = new Map<string, Row>();
    for (const record of records) {
      const key = `${record.student_id}|${record.attendance_date}`;
      if (record.attendance_type === "entry") recordMap.set(key, record);
      if (record.attendance_type === "exit") exitMap.set(key, record);
    }

    const roster = students.filter((student) => !student.registration_date || student.registration_date <= rangeEnd);
    if (kind === "student" && roster.length === 0) {
      return NextResponse.json({ error: "The selected student is not available in your permitted report scope." }, { status: 404 });
    }
    const buildDaily = (day: string) => roster.filter((student) => !student.registration_date || student.registration_date <= day).map((student) => {
      const record = recordMap.get(`${student.id}|${day}`);
      const status = record?.status ?? (passedAbsentCutoff(day, today, now) ? "absent" : "pending");
      return { student, record, status };
    });

    let title = "Daily Attendance";
    let subtitle = `Date: ${date} | All days are treated as working days | Late after 08:30 | Auto-absent after 08:35 (Asia/Colombo)`;
    let columns: PdfColumn[] = [];
    let rows: Array<Array<string | number>> = [];
    let summary = "";

    if (["present", "absent", "daily", "grade", "class"].includes(kind)) {
      const daily = buildDaily(date);
      const present = daily.filter((row) => row.status === "present" || row.status === "late");
      const late = daily.filter((row) => row.status === "late");
      const absent = daily.filter((row) => row.status === "absent");
      const chosen = kind === "present" ? present : kind === "absent" ? absent : daily;
      summary = `Students: ${daily.length} | Present (including Late): ${present.length} | Late: ${late.length} | Absent: ${absent.length}`;

      if (kind === "grade" || kind === "class") {
        title = kind === "grade" ? "Grade-wise Attendance Summary" : "Class-wise Attendance Summary";
        const buckets = new Map<string, { name: string; total: number; present: number; late: number; absent: number; pending: number }>();
        for (const row of daily) {
          const gradeName = row.student.grade?.name || "Unassigned grade";
          const className = `${gradeName} - ${row.student.division?.name || "Unassigned class"}`;
          const key = kind === "grade" ? gradeName : className;
          const bucket = buckets.get(key) ?? { name: key, total: 0, present: 0, late: 0, absent: 0, pending: 0 };
          bucket.total++;
          if (row.status === "present") bucket.present++;
          else if (row.status === "late") bucket.late++;
          else if (row.status === "absent") bucket.absent++;
          else bucket.pending++;
          buckets.set(key, bucket);
        }
        columns = [
          { label: kind === "grade" ? "Grade" : "Grade / Class", width: 3 },
          { label: "Students", width: 1 }, { label: "Present incl. Late", width: 2 },
          { label: "Late", width: 1 }, { label: "Absent", width: 1 }, { label: "Pending", width: 1 },
        ];
        rows = Array.from(buckets.values()).sort((a, b) => a.name.localeCompare(b.name)).map((bucket) => [bucket.name, bucket.total, bucket.present + bucket.late, bucket.late, bucket.absent, bucket.pending]);
      } else {
        title = kind === "present" ? "Present Attendance (Present + Late)" : kind === "absent" ? "Absent Students" : "Daily Attendance Register";
        columns = [
          { label: "No.", width: 0.5 }, { label: "Index No.", width: 1 }, { label: "Student Name", width: 3 },
          { label: "Grade", width: 1 }, { label: "Class", width: 1 }, { label: "Entry", width: 1 }, { label: "Status", width: 1 },
        ];
        rows = chosen.map((row, index) => [
          index + 1,
          row.student.index_number,
          row.student.full_name,
          row.student.grade?.name || "—",
          row.student.division?.name || "—",
          row.record?.absence_generated ? "—" : displayTime(row.record?.scan_time),
          row.status.toUpperCase(),
        ]);
      }
    } else if (kind === "monthly") {
      title = "Monthly Attendance Summary";
      subtitle = `Month: ${month} | Seven-day working schedule | Late counts as attended`;
      const dates = daysInMonth(month).filter((day) => day <= today);
      columns = [
        { label: "Index No.", width: 1 }, { label: "Student Name", width: 3 }, { label: "Grade / Class", width: 2 },
        { label: "Days", width: 0.8 }, { label: "Present incl. Late", width: 1.1 }, { label: "Late (included)", width: 1 },
        { label: "Absent", width: 0.8 }, { label: "Pending", width: 0.8 }, { label: "Attendance %", width: 1 },
      ];
      rows = roster.map((student) => {
        const eligible = dates.filter((day) => !student.registration_date || student.registration_date <= day);
        let presentCount = 0, lateCount = 0, absentCount = 0, pendingCount = 0;
        for (const day of eligible) {
          const record = recordMap.get(`${student.id}|${day}`);
          if (record?.status === "present") presentCount++;
          else if (record?.status === "late") lateCount++;
          else if (record?.status === "absent") absentCount++;
          else if (passedAbsentCutoff(day, today, now)) absentCount++;
          else pendingCount++;
        }
        const completed = presentCount + lateCount + absentCount;
        const percentage = completed ? `${((presentCount + lateCount) / completed * 100).toFixed(1)}%` : "0.0%";
        return [student.index_number, student.full_name, `${student.grade?.name || "—"} / ${student.division?.name || "—"}`, eligible.length, presentCount + lateCount, lateCount, absentCount, pendingCount, percentage];
      });
      summary = `Students: ${rows.length} | Attendance percentage counts PRESENT + LATE as attended`;
    } else if (kind === "student") {
      const student = roster[0];
      title = "Individual Student Attendance History";
      subtitle = `Month: ${month} | Student: ${student?.full_name || "—"} | Index: ${student?.index_number || "—"}`;
      columns = [{ label: "Date", width: 1 }, { label: "Entry", width: 1 }, { label: "Exit", width: 1 }, { label: "Status", width: 1.2 }, { label: "Admin note", width: 3 }];
      rows = daysInMonth(month).filter((day) => (!student?.registration_date || student.registration_date <= day) && day <= today).map((day) => {
        const entry = recordMap.get(`${student.id}|${day}`);
        const exit = exitMap.get(`${student.id}|${day}`);
        const status = entry?.status ?? (passedAbsentCutoff(day, today, now) ? "absent" : "pending");
        return [day, entry?.absence_generated ? "—" : displayTime(entry?.scan_time), displayTime(exit?.scan_time), status.toUpperCase(), entry?.is_manual_edit ? entry.edit_reason || "Admin edited" : "—"];
      }).reverse();
    } else if (kind === "scans") {
      title = "RFID Scan Activity";
      const nextDate = addOneDay(date);
      const scans = studentIds.length ? await fetchAll(() => supabase.from("attendance_scan_events")
        .select("id, rfid_uid, scanned_at, verification_status, attendance_type, attendance_status, verification_message, student:students(full_name, index_number), device:attendance_devices(device_name)")
        .gte("scanned_at", `${date}T00:00:00+05:30`).lt("scanned_at", `${nextDate}T00:00:00+05:30`)
        .in("student_id", studentIds)
        .order("scanned_at", { ascending: true })) : [];
      columns = [{ label: "Time", width: 1 }, { label: "RFID UID", width: 1.5 }, { label: "Student", width: 2.5 }, { label: "Index", width: 1 }, { label: "Result", width: 1.5 }, { label: "Attendance", width: 1.5 }, { label: "Device", width: 1.5 }];
      rows = scans.map((scan, index) => [displayTime(scan.scanned_at), role === "super_admin" ? scan.rfid_uid : "Restricted", scan.student?.full_name || "Unknown", scan.student?.index_number || "—", scan.verification_status, `${scan.attendance_type || "—"} / ${scan.attendance_status || "—"}`, scan.device?.device_name || "—"]);
      summary = `Raw RFID scan events: ${scans.length}`;
    }

    const pdf = createAttendancePdf({ title, subtitle, columns, rows, summary, generatedAt: new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", dateStyle: "medium", timeStyle: "short" }).format(new Date()) });
    const suffix = kind === "monthly" || kind === "student" ? month : date;
    const filename = `KNCC_${kind}_attendance_${suffix}.pdf`;
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: any) {
    console.error("[attendance-pdf] generation failed", error);
    return NextResponse.json({ error: error?.message || "Could not generate the report PDF." }, { status: 500 });
  }
}
