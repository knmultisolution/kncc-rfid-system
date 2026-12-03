"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge, statusTone } from "@/components/ui/badge";
import { Download, FileBarChart, Loader2, Search, CalendarDays, Users, FileDown } from "lucide-react";
import toast from "react-hot-toast";
import { formatDate, formatDateTime, formatTime, cn } from "@/lib/utils";
import { downloadCsv } from "@/lib/csv";
import { useRolePermission } from "@/lib/use-role-permission";

type ReportTab = "daily" | "monthly" | "grade" | "class" | "student" | "scans";
type AnyRow = Record<string, any>;

const TABS: { key: ReportTab; label: string }[] = [
  { key: "daily", label: "Daily Attendance" },
  { key: "monthly", label: "Monthly Summary" },
  { key: "grade", label: "Grade-wise" },
  { key: "class", label: "Class-wise" },
  { key: "student", label: "Student History" },
  { key: "scans", label: "Scan Activity" },
];

function sriLankaDate() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function sriLankaTime() {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

function monthDates(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from({ length: lastDay }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

function studentClassKey(student: AnyRow) {
  return student.class_id || `${student.grade_id ?? "unassigned"}|${student.division_id ?? "unassigned"}`;
}

function studentClassName(student: AnyRow) {
  const grade = student.grade?.name ?? "Unassigned grade";
  const division = student.division?.name ?? "Unassigned class";
  return `${grade} - ${division}`;
}

function filterRosterRows(rows: AnyRow[], searchText: string, gradeId: string, classId: string) {
  const q = searchText.trim().toLowerCase();
  return rows.filter((row) => {
    const student = row.student;
    const matchesText = !q || [student?.full_name, student?.index_number, student?.student_code, row.name].filter(Boolean).join(" ").toLowerCase().includes(q);
    const matchesGrade = !gradeId || student?.grade_id === gradeId;
    const matchesClass = !classId || studentClassKey(student ?? {}) === classId;
    return matchesText && matchesGrade && matchesClass;
  });
}

function timeForReport(value: string | null | undefined) {
  return value ? formatTime(value) : "—";
}

async function fetchAllPages(makeQuery: () => any) {
  const rows: AnyRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    const page = (data ?? []) as AnyRow[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

export default function ReportsPage() {
  const supabase = useMemo(() => createClient(), []);
  const { allowed: canExportReports } = useRolePermission("reports.export");
  const [tab, setTab] = useState<ReportTab>("daily");
  const [loading, setLoading] = useState(true);
  const [date, setDate] = useState(sriLankaDate());
  const [month, setMonth] = useState(sriLankaDate().slice(0, 7));
  const [students, setStudents] = useState<AnyRow[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [search, setSearch] = useState("");
  const [gradeFilter, setGradeFilter] = useState("");
  const [classFilter, setClassFilter] = useState("");
  const [lateAfterTime, setLateAfterTime] = useState("08:30");
  const [dailyRows, setDailyRows] = useState<AnyRow[]>([]);
  const [monthlyRows, setMonthlyRows] = useState<AnyRow[]>([]);
  const [gradeRows, setGradeRows] = useState<AnyRow[]>([]);
  const [classRows, setClassRows] = useState<AnyRow[]>([]);
  const [studentRows, setStudentRows] = useState<AnyRow[]>([]);
  const [scanRows, setScanRows] = useState<AnyRow[]>([]);
  const [pdfDownloading, setPdfDownloading] = useState("");

  const runReport = useCallback(async () => {
    setLoading(true);
    try {
      const rangeStart = tab === "monthly" || tab === "student" ? `${month}-01` : date;
      const rangeEnd = tab === "monthly" || tab === "student" ? monthDates(month).at(-1)! : date;

      const rosterPromise = fetchAllPages(() => supabase.from("students")
        .select("id, full_name, index_number, student_code, grade_id, division_id, class_id, registration_date, status, grade:grades(name), division:divisions(name)")
        .eq("status", "active").order("full_name", { ascending: true }));

      const recordsPromise = fetchAllPages(() => supabase.from("attendance_records")
        .select("id, student_id, attendance_date, scan_time, attendance_type, status, is_manual_edit, absence_generated, edit_reason, device_id")
        .gte("attendance_date", rangeStart).lte("attendance_date", rangeEnd)
        .order("attendance_date", { ascending: true }).order("scan_time", { ascending: true }));


      const scansPromise = tab === "scans"
        ? fetchAllPages(() => supabase.from("attendance_scan_events")
          .select("*, student:students(full_name, index_number), device:attendance_devices(device_name)")
          .gte("scanned_at", `${date}T00:00:00+05:30`).lt("scanned_at", `${new Date(new Date(`${date}T12:00:00+05:30`).getTime() + 86400000).toISOString().slice(0, 10)}T00:00:00+05:30`)
          .order("scanned_at", { ascending: true }))
        : Promise.resolve([] as AnyRow[]);

      const [roster, records, scans] = await Promise.all([rosterPromise, recordsPromise, scansPromise]);
      const cutoff = "08:30";
      setLateAfterTime(cutoff);
      setStudents(roster);
      setScanRows(scans);

      // The school operates seven days per week. Attendance never depends on a calendar.
      const workingDay = (_day: string) => true;
      const today = sriLankaDate();
      const clock = sriLankaTime();
      // Late begins after 08:30; an unscanned student becomes absent at 08:35.
      const cutoffPassed = (day: string) => day < today || (day === today && clock >= "08:35");
      const entryMap = new Map<string, AnyRow>();
      const exitMap = new Map<string, AnyRow>();
      for (const record of records) {
        const key = `${record.student_id}|${record.attendance_date}`;
        if (record.attendance_type === "entry") entryMap.set(key, record);
        if (record.attendance_type === "exit") exitMap.set(key, record);
      }

      const makeDailyRows = (day: string) => {
        if (!workingDay(day)) return [];
        return roster.filter((student) => !student.registration_date || student.registration_date <= day).map((student) => {
          const key = `${student.id}|${day}`;
          const record = entryMap.get(key);
          const status = record?.status ?? (cutoffPassed(day) ? "absent" : "pending");
          return {
            id: record?.id ?? `missing-${key}`,
            student,
            student_id: student.id,
            attendance_date: day,
            attendance_type: "entry",
            status,
            scan_time: record?.absence_generated ? null : record?.scan_time ?? null,
            is_manual_edit: record?.is_manual_edit ?? false,
            edit_reason: record?.edit_reason ?? null,
          };
        });
      };

      const dayRows = makeDailyRows(date);
      setDailyRows(dayRows);

      const gradeMap = new Map<string, AnyRow>();
      const classMap = new Map<string, AnyRow>();
      for (const row of dayRows) {
        const gradeName = row.student.grade?.name ?? "Unassigned grade";
        const groupKey = studentClassKey(row.student);
        const className = studentClassName(row.student);
        if (!gradeMap.has(row.student.grade_id ?? "unassigned")) gradeMap.set(row.student.grade_id ?? "unassigned", { id: row.student.grade_id ?? "unassigned", name: gradeName, total: 0, present: 0, late: 0, absent: 0, pending: 0 });
        if (!classMap.has(groupKey)) classMap.set(groupKey, { id: groupKey, grade_id: row.student.grade_id, name: className, total: 0, present: 0, late: 0, absent: 0, pending: 0 });
        for (const group of [gradeMap.get(row.student.grade_id ?? "unassigned")!, classMap.get(groupKey)!]) {
          group.total += 1;
          if (row.status === "present") group.present += 1;
          else if (row.status === "late") group.late += 1;
          else if (row.status === "absent") group.absent += 1;
          else group.pending += 1;
        }
      }
      setGradeRows(Array.from(gradeMap.values()).sort((a, b) => a.name.localeCompare(b.name)));
      setClassRows(Array.from(classMap.values()).sort((a, b) => a.name.localeCompare(b.name)));

      const dates = monthDates(month).filter((day) => day <= today && workingDay(day));
      const monthly = roster.map((student) => {
        const eligibleDays = dates.filter((day) => !student.registration_date || student.registration_date <= day);
        let present = 0, late = 0, absent = 0, pending = 0;
        for (const day of eligibleDays) {
          const record = entryMap.get(`${student.id}|${day}`);
          if (record?.status === "present") present++;
          else if (record?.status === "late") late++;
          else if (record?.status === "absent") absent++;
          else if (cutoffPassed(day)) absent++;
          else pending++;
        }
        const completedDays = present + late + absent;
        return { student, student_id: student.id, present, late, absent, pending, working_days: eligibleDays.length, completed_days: completedDays, attendance_percentage: completedDays ? Math.round(((present + late) / completedDays) * 1000) / 10 : 0 };
      });
      setMonthlyRows(monthly);

      if (selectedStudentId) {
        const chosen = roster.find((student) => student.id === selectedStudentId);
        const history = chosen ? dates.filter((day) => !chosen.registration_date || chosen.registration_date <= day).map((day) => {
          const key = `${selectedStudentId}|${day}`;
          const entry = entryMap.get(key);
          const exit = exitMap.get(key);
          const status = entry?.status ?? (cutoffPassed(day) ? "absent" : "pending");
          return { attendance_date: day, entry_time: entry?.absence_generated ? null : entry?.scan_time ?? null, exit_time: exit?.scan_time ?? null, status, is_manual_edit: entry?.is_manual_edit ?? false, edit_reason: entry?.edit_reason ?? null };
        }) : [];
        setStudentRows(history.reverse());
      } else setStudentRows([]);
    } catch (error: any) {
      toast.error(error.message ?? "Failed to load report");
      setDailyRows([]); setMonthlyRows([]); setGradeRows([]); setClassRows([]); setStudentRows([]); setScanRows([]);
    } finally {
      setLoading(false);
    }
  }, [supabase, tab, date, month, selectedStudentId]);

  useEffect(() => { void runReport(); }, [runReport]);

  const gradeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const student of students) if (student.grade_id) map.set(student.grade_id, student.grade?.name ?? "Grade");
    return Array.from(map.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [students]);

  const classOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const student of students) map.set(studentClassKey(student), studentClassName(student));
    return Array.from(map.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [students]);

  const q = search.trim().toLowerCase();
  const filteredDaily = useMemo(() => filterRosterRows(dailyRows, search, gradeFilter, classFilter), [dailyRows, search, gradeFilter, classFilter]);
  const filteredMonthly = useMemo(() => filterRosterRows(monthlyRows, search, gradeFilter, classFilter), [monthlyRows, search, gradeFilter, classFilter]);
  const filteredStudent = studentRows;
  const filteredScans = useMemo(() => scanRows.filter((row) => !q || [row.rfid_uid, row.student?.full_name, row.student?.index_number, row.verification_status, row.device?.device_name].filter(Boolean).join(" ").toLowerCase().includes(q)), [scanRows, q]);
  const filteredGradeRows = useMemo(() => gradeRows.filter((row) => (!gradeFilter || row.id === gradeFilter) && (!q || row.name.toLowerCase().includes(q))), [gradeRows, gradeFilter, q]);
  const filteredClassRows = useMemo(() => classRows.filter((row) => (!classFilter || row.id === classFilter) && (!gradeFilter || row.grade_id === gradeFilter) && (!q || row.name.toLowerCase().includes(q))), [classRows, classFilter, gradeFilter, q]);
  const selectedStudent = students.find((student) => student.id === selectedStudentId);

  const currentRows = tab === "daily" ? filteredDaily : tab === "monthly" ? filteredMonthly : tab === "grade" ? filteredGradeRows : tab === "class" ? filteredClassRows : tab === "student" ? filteredStudent : filteredScans;
  const summary = tab === "daily" ? {
    total: filteredDaily.length,
    present: filteredDaily.filter((row) => row.status === "present" || row.status === "late").length,
    late: filteredDaily.filter((row) => row.status === "late").length,
    absent: filteredDaily.filter((row) => row.status === "absent").length,
  } : null;

  function exportCsv() {
    if (tab === "daily") downloadCsv(`KNCC_daily_attendance_${date}.csv`, filteredDaily.map((row) => ({ date, student: row.student.full_name, index_number: row.student.index_number, grade: row.student.grade?.name ?? "", class: row.student.division?.name ?? "", status: row.status, entry_time: row.scan_time ?? "" })));
    else if (tab === "monthly") downloadCsv(`KNCC_monthly_attendance_${month}.csv`, filteredMonthly.map((row) => ({ student: row.student.full_name, index_number: row.student.index_number, working_days: row.working_days, present_including_late: row.present + row.late, late: row.late, absent: row.absent, attendance_percentage: row.attendance_percentage })));
    else if (tab === "grade") downloadCsv(`KNCC_grade_report_${date}.csv`, filteredGradeRows);
    else if (tab === "class") downloadCsv(`KNCC_class_report_${date}.csv`, filteredClassRows);
    else if (tab === "student") downloadCsv(`KNCC_student_history_${month}.csv`, filteredStudent.map((row) => ({ date: row.attendance_date, entry: row.entry_time ?? "", exit: row.exit_time ?? "", status: row.status, manual_edit: row.is_manual_edit, reason: row.edit_reason ?? "" })));
    else downloadCsv(`KNCC_scan_activity_${date}.csv`, filteredScans.map((row) => ({ time: row.scanned_at, uid: row.rfid_uid, student: row.student?.full_name ?? "Unknown", index_number: row.student?.index_number ?? "", verification: row.verification_status, attendance_type: row.attendance_type ?? "", attendance_status: row.attendance_status ?? "", device: row.device?.device_name ?? "" })));
  }

  async function downloadPdf(kind: string) {
    setPdfDownloading(kind);
    try {
      const params = new URLSearchParams({
        kind,
        date,
        month,
        ...(gradeFilter ? { gradeId: gradeFilter } : {}),
        ...(classFilter ? { classId: classFilter } : {}),
        ...(kind === "student" && selectedStudentId ? { studentId: selectedStudentId } : {}),
      });
      const response = await fetch(`/api/reports/pdf?${params.toString()}`, { method: "GET", cache: "no-store" });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || "PDF download failed.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `KNCC_${kind}_${kind === "monthly" || kind === "student" ? month : date}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      toast.success("PDF downloaded successfully");
    } catch (error: any) {
      toast.error(error.message || "Could not download PDF");
    } finally {
      setPdfDownloading("");
    }
  }

  const reportTitle = TABS.find((item) => item.key === tab)?.label ?? "Attendance Report";
  const selectedPeriod = tab === "monthly" || tab === "student" ? month : date;

  return <div>
    <div><PageHeader title="Attendance Reports" description="Daily, monthly, grade-wise, class-wise and individual attendance. Late scans count as attended; students without an entry scan become absent after 08:35 AM every day." action={canExportReports ? <div className="flex flex-wrap gap-2">{tab === "daily" ? <><button className="btn-primary" onClick={() => void downloadPdf("present")} disabled={loading || !!pdfDownloading}><FileDown className="h-4 w-4" /> {pdfDownloading === "present" ? "Preparing..." : "Present PDF"}</button><button className="btn-outline" onClick={() => void downloadPdf("absent")} disabled={loading || !!pdfDownloading}><FileDown className="h-4 w-4" /> {pdfDownloading === "absent" ? "Preparing..." : "Absent PDF"}</button></> : <button className="btn-primary" onClick={() => void downloadPdf(tab)} disabled={loading || !!pdfDownloading || (tab === "student" && !selectedStudentId)}><FileDown className="h-4 w-4" /> {pdfDownloading ? "Preparing PDF..." : "Download PDF"}</button>}<button className="btn-outline" onClick={exportCsv} disabled={loading || currentRows.length === 0}><Download className="h-4 w-4" /> Export CSV</button></div> : undefined} /></div>

    <div className="mb-4 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800 print:hidden">{TABS.map((item) => <button key={item.key} onClick={() => setTab(item.key)} className={cn("rounded-md px-3 py-2 text-sm font-medium", tab === item.key ? "bg-white text-brand-700 shadow-sm dark:bg-slate-900 dark:text-brand-400" : "text-slate-600 dark:text-slate-300")}>{item.label}</button>)}</div>

    <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
      <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Filters</span>
      {(tab === "daily" || tab === "grade" || tab === "class" || tab === "scans") && <input aria-label="Report date" type="date" className="input w-48" value={date} onChange={(event) => setDate(event.target.value)} />}
      {(tab === "monthly" || tab === "student") && <input aria-label="Report month" type="month" className="input w-48" value={month} onChange={(event) => setMonth(event.target.value)} />}
      {(tab === "daily" || tab === "monthly" || tab === "grade" || tab === "class") && <select className="input w-44" value={gradeFilter} onChange={(event) => setGradeFilter(event.target.value)}><option value="">All grades</option>{gradeOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      {(tab === "daily" || tab === "monthly" || tab === "class") && <select className="input w-48" value={classFilter} onChange={(event) => setClassFilter(event.target.value)}><option value="">All classes</option>{classOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      {tab === "student" && <select className="input min-w-64" value={selectedStudentId} onChange={(event) => setSelectedStudentId(event.target.value)}><option value="">Select a student…</option>{students.map((student) => <option key={student.id} value={student.id}>{student.full_name} — {student.index_number}</option>)}</select>}
      <div className="relative min-w-[220px] flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Search student, index or class…" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
    </div>

    {loading ? <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-brand-600" /></div> : <div className="report-paper">
      <div className="mb-5 hidden border-b border-slate-300 pb-4 print:block"><div className="flex items-center gap-4"><img src="/school-logo.png" alt="School logo" className="h-16 w-16 object-contain" /><div><h1 className="text-xl font-bold text-slate-900">KN/Kilinochchi Central College</h1><p className="text-sm text-slate-600">RFID Attendance Management System</p><p className="mt-1 text-xs text-slate-500">{reportTitle} · {selectedPeriod} · Generated {formatDateTime(new Date().toISOString())}</p>{selectedStudent && <p className="text-xs text-slate-500">Student: {selectedStudent.full_name} ({selectedStudent.index_number})</p>}</div></div></div>

      {tab === "daily" && <>
        {summary && <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4"><div className="card p-3"><p className="text-xs text-slate-500">Students</p><p className="text-2xl font-semibold">{summary.total}</p></div><div className="card p-3"><p className="text-xs text-slate-500">Present (incl. Late)</p><p className="text-2xl font-semibold text-emerald-600">{summary.present}</p></div><div className="card p-3"><p className="text-xs text-slate-500">Late</p><p className="text-2xl font-semibold text-amber-600">{summary.late}</p></div><div className="card p-3"><p className="text-xs text-slate-500">Absent</p><p className="text-2xl font-semibold text-red-600">{summary.absent}</p></div></div>}
        {filteredDaily.length === 0 ? <EmptyState icon={FileBarChart} title="No students found" description="No active students match the selected filters." /> : <div className="card overflow-x-auto"><div className="border-b border-slate-200 px-4 py-3 text-xs text-slate-500">Late after {lateAfterTime} · Automatic absent after 08:35 · Every calendar day is a working day · {filteredDaily.length} students</div><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-3">#</th><th className="px-3 py-3">Student / Index</th><th className="px-3 py-3">Grade</th><th className="px-3 py-3">Class</th><th className="px-3 py-3">Entry time</th><th className="px-3 py-3">Status</th><th className="px-3 py-3">Edit</th></tr></thead><tbody>{filteredDaily.map((row, index) => <tr key={row.id} className="border-t border-slate-100"><td className="px-3 py-2.5 text-slate-400">{index + 1}</td><td className="px-3 py-2.5"><p className="font-medium">{row.student.full_name}</p><p className="text-xs text-slate-400">{row.student.index_number}</p></td><td className="px-3 py-2.5">{row.student.grade?.name ?? "—"}</td><td className="px-3 py-2.5">{row.student.division?.name ?? "—"}</td><td className="px-3 py-2.5">{timeForReport(row.scan_time)}</td><td className="px-3 py-2.5"><Badge tone={row.status === "pending" ? "slate" : statusTone(row.status)}>{row.status === "pending" ? "Not marked yet" : row.status}</Badge></td><td className="px-3 py-2.5 text-xs">{row.is_manual_edit ? "Admin edited" : "—"}</td></tr>)}</tbody></table></div>}
      </>}

      {tab === "monthly" && <>{filteredMonthly.length === 0 ? <EmptyState icon={CalendarDays} title="No students found" description="No active students match the selected filters." /> : <div className="card overflow-x-auto print:border-slate-300 print:shadow-none"><div className="border-b border-slate-200 p-4 text-sm"><strong>{month}</strong> · Every date is a working day. Present attendance includes both on-time and late entry scans.</div><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-3">Student</th><th className="px-3 py-3">Working days</th><th className="px-3 py-3">Present incl. Late</th><th className="px-3 py-3">Late (included)</th><th className="px-3 py-3">Absent</th><th className="px-3 py-3">Pending</th><th className="px-3 py-3">Attendance %</th></tr></thead><tbody>{filteredMonthly.map((row) => <tr key={row.student_id} className="border-t border-slate-100"><td className="px-3 py-2.5"><p className="font-medium">{row.student.full_name}</p><p className="text-xs text-slate-400">{row.student.index_number}</p></td><td className="px-3 py-2.5">{row.working_days}</td><td className="px-3 py-2.5 text-emerald-700">{row.present + row.late}</td><td className="px-3 py-2.5 text-amber-700">{row.late}</td><td className="px-3 py-2.5 text-red-700">{row.absent}</td><td className="px-3 py-2.5">{row.pending}</td><td className="px-3 py-2.5 font-semibold">{row.attendance_percentage}%</td></tr>)}</tbody></table></div>}</>}

      {tab === "grade" && <>{filteredGradeRows.length === 0 ? <EmptyState icon={Users} title="No grade data" description="No active students match the selected date and filters." /> : <div className="card overflow-x-auto print:border-slate-300 print:shadow-none"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Grade</th><th className="px-4 py-3">Students</th><th className="px-4 py-3">Present incl. Late</th><th className="px-4 py-3">Late</th><th className="px-4 py-3">Absent</th><th className="px-4 py-3">Pending</th></tr></thead><tbody>{filteredGradeRows.map((row) => <tr key={row.id} className="border-t border-slate-100"><td className="px-4 py-3 font-medium">{row.name}</td><td className="px-4 py-3">{row.total}</td><td className="px-4 py-3">{row.present + row.late}</td><td className="px-4 py-3">{row.late}</td><td className="px-4 py-3">{row.absent}</td><td className="px-4 py-3">{row.pending}</td></tr>)}</tbody></table></div>}</>}

      {tab === "class" && <>{filteredClassRows.length === 0 ? <EmptyState icon={Users} title="No class data" description="No active students match the selected date and filters." /> : <div className="card overflow-x-auto print:border-slate-300 print:shadow-none"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Class</th><th className="px-4 py-3">Students</th><th className="px-4 py-3">Present incl. Late</th><th className="px-4 py-3">Late</th><th className="px-4 py-3">Absent</th><th className="px-4 py-3">Pending</th></tr></thead><tbody>{filteredClassRows.map((row) => <tr key={row.id} className="border-t border-slate-100"><td className="px-4 py-3 font-medium">{row.name}</td><td className="px-4 py-3">{row.total}</td><td className="px-4 py-3">{row.present + row.late}</td><td className="px-4 py-3">{row.late}</td><td className="px-4 py-3">{row.absent}</td><td className="px-4 py-3">{row.pending}</td></tr>)}</tbody></table></div>}</>}

      {tab === "student" && !selectedStudentId ? <EmptyState icon={Search} title="Select a student" description="Choose a student to view their date-wise monthly attendance history." /> : tab === "student" && filteredStudent.length === 0 ? <EmptyState icon={FileBarChart} title="No attendance history" description="No attendance dates are available for this student in the selected month." /> : tab === "student" && <div className="card overflow-x-auto print:border-slate-300 print:shadow-none"><div className="border-b border-slate-200 p-4"><p className="font-semibold">{selectedStudent?.full_name}</p><p className="text-xs text-slate-500">Index: {selectedStudent?.index_number} · {selectedStudent?.grade?.name ?? ""} {selectedStudent?.division?.name ?? ""}</p></div><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Entry</th><th className="px-4 py-3">Exit</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Edit note</th></tr></thead><tbody>{filteredStudent.map((row) => <tr key={row.attendance_date} className="border-t border-slate-100"><td className="px-4 py-3">{formatDate(`${row.attendance_date}T12:00:00+05:30`)}</td><td className="px-4 py-3">{timeForReport(row.entry_time)}</td><td className="px-4 py-3">{timeForReport(row.exit_time)}</td><td className="px-4 py-3"><Badge tone={row.status === "pending" ? "slate" : statusTone(row.status)}>{row.status === "pending" ? "Not marked" : row.status}</Badge></td><td className="px-4 py-3 text-xs text-slate-500">{row.is_manual_edit ? row.edit_reason || "Admin edited" : "—"}</td></tr>)}</tbody></table></div>}

      {tab === "scans" && <>{filteredScans.length === 0 ? <EmptyState icon={FileBarChart} title="No scan activity" description={`No raw scans for ${formatDate(`${date}T12:00:00+05:30`)}.`} /> : <div className="card overflow-x-auto print:border-slate-300 print:shadow-none"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-3">#</th><th className="px-3 py-3">Time</th><th className="px-3 py-3">UID</th><th className="px-3 py-3">Student</th><th className="px-3 py-3">Verification</th><th className="px-3 py-3">Attendance</th><th className="px-3 py-3">Device</th></tr></thead><tbody>{filteredScans.map((row, index) => <tr key={row.id} className="border-t border-slate-100"><td className="px-3 py-2">{index + 1}</td><td className="px-3 py-2">{formatTime(row.scanned_at)}</td><td className="px-3 py-2 font-mono text-xs">{row.rfid_uid}</td><td className="px-3 py-2">{row.student?.full_name ?? "Unknown"}<div className="text-xs text-slate-400">{row.student?.index_number ?? "—"}</div></td><td className="px-3 py-2">{row.verification_status}</td><td className="px-3 py-2">{row.attendance_type ? `${row.attendance_type} / ${row.attendance_status ?? ""}` : "—"}</td><td className="px-3 py-2">{row.device?.device_name ?? "—"}</td></tr>)}</tbody></table></div>}</>}
    </div>}
  </div>;
}
