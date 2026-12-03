import type { UserRole } from "@/types";

export type PermissionKey =
  | "dashboard.view"
  | "live_attendance.view"
  | "students.view"
  | "students.manage"
  | "academics.manage"
  | "rfid_cards.manage"
  | "attendance.view"
  | "attendance.edit"
  | "reports.view"
  | "reports.export"
  | "comments.view"
  | "comments.add"
  | "rfid_devices.manage"
  | "offline_sync.manage"
  | "users.manage"
  | "access_requests.manage"
  | "roles_permissions.manage"
  | "audit_logs.view"
  | "settings.manage";

export interface PermissionDefinition {
  key: PermissionKey;
  label: string;
  description: string;
  category: string;
  routePrefix?: string;
  routePrefixes?: string[];
  superAdminOnly?: boolean;
}

export const PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  { key: "dashboard.view", label: "Dashboard", description: "Open the school overview and summary cards.", category: "Overview", routePrefix: "/dashboard" },
  { key: "live_attendance.view", label: "Live attendance", description: "View current RFID attendance activity.", category: "Overview", routePrefix: "/live-attendance" },
  { key: "students.view", label: "View students", description: "View student records within the user's assigned scope.", category: "Academic records", routePrefix: "/students" },
  { key: "students.manage", label: "Manage students", description: "Create, update and archive student records. Permanent deletion is disabled to protect history.", category: "Academic records", superAdminOnly: true },
  { key: "academics.manage", label: "Manage grades, divisions and classes", description: "Manage the school's academic structure.", category: "Academic records", routePrefix: "/classes", routePrefixes: ["/grades", "/divisions"], superAdminOnly: true },
  { key: "rfid_cards.manage", label: "Manage RFID cards", description: "Register, assign, disable and replace RFID cards.", category: "Devices", routePrefix: "/rfid-cards", superAdminOnly: true },
  { key: "attendance.view", label: "View attendance", description: "Open attendance records within the user's assigned scope.", category: "Attendance", routePrefix: "/attendance" },
  { key: "attendance.edit", label: "Edit attendance records", description: "Manually change attendance records. Restricted to Super Admin.", category: "Attendance", superAdminOnly: true },
  { key: "reports.view", label: "View reports", description: "Open daily, monthly, class and student reports.", category: "Attendance", routePrefix: "/reports" },
  { key: "reports.export", label: "Export reports", description: "Download PDF or CSV reports for the data the user is allowed to view.", category: "Attendance" },
  { key: "comments.view", label: "View comments", description: "Read comments for students within the user's assigned scope.", category: "Attendance", routePrefix: "/comments" },
  { key: "comments.add", label: "Add comments", description: "Add comments to students within the user's assigned scope.", category: "Attendance" },
  { key: "rfid_devices.manage", label: "Manage RFID devices", description: "View device health and manage attendance terminals.", category: "Devices", routePrefix: "/rfid-devices", superAdminOnly: true },
  { key: "offline_sync.manage", label: "Manage offline sync", description: "Review and manage pending offline attendance syncs.", category: "Devices", routePrefix: "/offline-sync", superAdminOnly: true },
  { key: "users.manage", label: "Manage users", description: "Manage user profiles, roles and account status.", category: "Administration", routePrefix: "/users", superAdminOnly: true },
  { key: "access_requests.manage", label: "Manage access requests", description: "Approve or reject new account requests.", category: "Administration", routePrefix: "/admin/access-requests", superAdminOnly: true },
  { key: "roles_permissions.manage", label: "Manage roles and permissions", description: "Configure role permissions and staff assignments.", category: "Administration", routePrefix: "/roles-permissions", superAdminOnly: true },
  { key: "audit_logs.view", label: "View audit logs", description: "Review administrative and data-change history.", category: "Administration", routePrefix: "/audit-logs", superAdminOnly: true },
  { key: "settings.manage", label: "Manage settings", description: "Change school and attendance rules.", category: "Administration", routePrefix: "/settings", superAdminOnly: true },
];

const SHARED_STAFF_PERMISSIONS: PermissionKey[] = [
  "dashboard.view",
  "live_attendance.view",
  "students.view",
  "attendance.view",
  "reports.view",
  "reports.export",
  "comments.view",
  "comments.add",
];

export const ROLE_DEFAULTS: Record<UserRole, PermissionKey[]> = {
  super_admin: PERMISSION_DEFINITIONS.map((permission) => permission.key),
  principal: [...SHARED_STAFF_PERMISSIONS],
  sectional_head: [...SHARED_STAFF_PERMISSIONS],
  teacher: [...SHARED_STAFF_PERMISSIONS],
};

export const ROLE_OPTIONS: { value: UserRole; label: string }[] = [
  { value: "super_admin", label: "Super Admin" },
  { value: "principal", label: "Principal" },
  { value: "sectional_head", label: "Sectional Head" },
  { value: "teacher", label: "Teacher" },
];

export function getPermissionForPath(path: string): PermissionKey | undefined {
  const routes = PERMISSION_DEFINITIONS.flatMap((permission) =>
    [permission.routePrefix, ...(permission.routePrefixes ?? [])]
      .filter((prefix): prefix is string => Boolean(prefix))
      .map((prefix) => ({ prefix, key: permission.key }))
  ).sort((a, b) => b.prefix.length - a.prefix.length);
  return routes.find(({ prefix }) => path === prefix || path.startsWith(`${prefix}/`))?.key;
}

export function defaultPermissionEnabled(role: UserRole, key: PermissionKey): boolean {
  return ROLE_DEFAULTS[role].includes(key);
}
