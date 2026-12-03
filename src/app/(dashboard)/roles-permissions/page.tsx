"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { ShieldCheck, Plus, Loader2, Trash2, Pencil } from "lucide-react";
import { RolePermissionEditor } from "@/components/permissions/role-permission-editor";
import toast from "react-hot-toast";
import type { Profile, SchoolClass, Grade } from "@/types";

export default function RolesPermissionsPage() {
  const supabase = createClient();
  const [teachers, setTeachers] = useState<Profile[]>([]);
  const [heads, setHeads] = useState<Profile[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [teacherAssignments, setTeacherAssignments] = useState<any[]>([]);
  const [headAssignments, setHeadAssignments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [assignModal, setAssignModal] = useState<"teacher" | "head" | null>(null);
  const [form, setForm] = useState({ profile_id: "", class_id: "", grade_id: "" });
  const [saving, setSaving] = useState(false);
  const [editingHeadAssignment, setEditingHeadAssignment] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    const [{ data: profiles }, { data: c }, { data: g }, { data: ta }, { data: sha }] = await Promise.all([
      supabase.from("profiles").select("*").eq("status", "approved").in("role", ["teacher", "sectional_head"]),
      supabase.from("classes").select("*, grade:grades(*), division:divisions(*)").order("created_at"),
      supabase.from("grades").select("*").order("display_order"),
      supabase.from("teacher_assignments").select("*, teacher:profiles(*), class:classes(*, grade:grades(*), division:divisions(*))"),
      supabase.from("sectional_head_assignments").select("*, sectional_head:profiles(*), grade:grades(*), class:classes(*, grade:grades(*), division:divisions(*))"),
    ]);
    setTeachers(((profiles as Profile[]) ?? []).filter((p) => p.role === "teacher"));
    setHeads(((profiles as Profile[]) ?? []).filter((p) => p.role === "sectional_head"));
    setClasses((c as SchoolClass[]) ?? []);
    setGrades((g as Grade[]) ?? []);
    setTeacherAssignments(ta ?? []);
    setHeadAssignments(sha ?? []);
    setLoading(false);
  }

  useEffect(() => {
    load();
  }, []);

  function openAssign(kind: "teacher" | "head") {
    setEditingHeadAssignment(null);
    setAssignModal(kind);
    setForm({ profile_id: "", class_id: "", grade_id: "" });
  }

  function openReassignHead(assignment: any) {
    setEditingHeadAssignment(assignment.id);
    setAssignModal("head");
    setForm({ profile_id: assignment.sectional_head_id, class_id: "", grade_id: assignment.grade_id });
  }

  async function handleAssign(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    if (assignModal === "teacher") {
      const { error } = await supabase.from("teacher_assignments").insert({ teacher_id: form.profile_id, class_id: form.class_id });
      setSaving(false);
      if (error) {
        toast.error(error.message.toLowerCase().includes("unique") ? "This teacher already has a class assignment." : error.message);
        return;
      }
      toast.success("Teacher assigned to one class");
    } else {
      if (!form.grade_id) {
        setSaving(false);
        toast.error("Select a grade for the Sectional Head.");
        return;
      }
      const { error } = editingHeadAssignment
        ? await supabase.from("sectional_head_assignments").update({ grade_id: form.grade_id }).eq("id", editingHeadAssignment)
        : await supabase.from("sectional_head_assignments").insert({
            sectional_head_id: form.profile_id,
            grade_id: form.grade_id,
          });
      setSaving(false);
      if (error) {
        toast.error(error.message);
        return;
      }
      toast.success(editingHeadAssignment ? "Sectional Head grade updated" : "Sectional Head assigned to one grade");
    }
    setAssignModal(null);
    setEditingHeadAssignment(null);
    load();
  }

  async function removeTeacherAssignment(id: string) {
    const { error } = await supabase.from("teacher_assignments").delete().eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Assignment removed");
    load();
  }

  async function removeHeadAssignment(id: string) {
    const { error } = await supabase.from("sectional_head_assignments").delete().eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Assignment removed");
    load();
  }

  const assignedTeacherIds = new Set(teacherAssignments.map((a) => a.teacher_id));
  const assignedHeadIds = new Set(headAssignments.map((a) => a.sectional_head_id));
  const availableTeachers = teachers.filter((t) => !assignedTeacherIds.has(t.id));
  const availableHeads = heads.filter((h) => !assignedHeadIds.has(h.id));

  return (
    <div>
      <PageHeader
        title="Roles & Permissions"
        description="Configure module access for each role and assign teachers and Sectional Heads to their school scopes."
      />

      <RolePermissionEditor />

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-brand-600" /></div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Teacher → Class Assignments</h3>
              <button className="btn-outline" onClick={() => openAssign("teacher")} disabled={!availableTeachers.length || !classes.length}>
                <Plus className="h-4 w-4" /> Assign
              </button>
            </div>
            {teacherAssignments.length === 0 ? (
              <EmptyState icon={ShieldCheck} title="No teacher assignments yet" description="Assign each Teacher to one class so they only see that class's students and attendance." />
            ) : (
              <div className="space-y-2">
                {teacherAssignments.map((a) => (
                  <div key={a.id} className="card flex items-center justify-between p-3 text-sm">
                    <div>
                      <p className="font-medium text-slate-900 dark:text-slate-100">{a.teacher?.full_name}</p>
                      <p className="text-xs text-slate-400">{a.class?.grade?.name} - {a.class?.division?.name}</p>
                    </div>
                    <button onClick={() => removeTeacherAssignment(a.id)} className="rounded p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sectional Head Scopes</h3>
              <button className="btn-outline" onClick={() => openAssign("head")} disabled={!availableHeads.length || !grades.length}>
                <Plus className="h-4 w-4" /> Assign
              </button>
            </div>
            {headAssignments.length === 0 ? (
              <EmptyState icon={ShieldCheck} title="No Sectional Head scopes yet" description="Assign each Sectional Head to one grade. They will see all classes and students in that grade." />
            ) : (
              <div className="space-y-2">
                {headAssignments.map((a) => (
                  <div key={a.id} className="card flex items-center justify-between p-3 text-sm">
                    <div>
                      <p className="font-medium text-slate-900 dark:text-slate-100">{a.sectional_head?.full_name}</p>
                      <p className="text-xs text-slate-400">
                        {a.class ? `${a.class.grade?.name} - ${a.class.division?.name}` : a.grade ? `All of ${a.grade.name}` : "—"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button title="Change assigned grade" onClick={() => openReassignHead(a)} className="rounded p-1.5 text-brand-600 hover:bg-brand-50 dark:hover:bg-brand-950"><Pencil className="h-4 w-4" /></button>
                      <button title="Remove grade assignment" onClick={() => removeHeadAssignment(a.id)} className="rounded p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <Modal open={!!assignModal} onClose={() => { setAssignModal(null); setEditingHeadAssignment(null); }} title={assignModal === "teacher" ? "Assign Teacher to Class" : editingHeadAssignment ? "Change Sectional Head Grade" : "Assign Sectional Head"}>
        <form onSubmit={handleAssign} className="space-y-4">
          <div>
            <label className="label">{assignModal === "teacher" ? "Teacher" : "Sectional Head"}</label>
            <select className="input" required disabled={!!editingHeadAssignment} value={form.profile_id} onChange={(e) => setForm({ ...form, profile_id: e.target.value })}>
              <option value="">Select user</option>
              {(assignModal === "teacher" ? availableTeachers : editingHeadAssignment ? heads : availableHeads).map((p) => (
                <option key={p.id} value={p.id}>{p.full_name}</option>
              ))}
            </select>
          </div>
          {assignModal === "teacher" ? (
            <div>
              <label className="label">Class</label>
              <select className="input" required value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
                <option value="">Select class</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.grade?.name} - {c.division?.name}</option>)}
              </select>
            </div>
          ) : (
            <div>
              <label className="label">Grade</label>
              <select className="input" required value={form.grade_id} onChange={(e) => setForm({ ...form, grade_id: e.target.value })}>
                <option value="">Select grade</option>
                {grades.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-400">The Sectional Head will see all classes within this grade.</p>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAssignModal(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
